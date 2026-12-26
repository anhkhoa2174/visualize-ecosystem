/* Tracks the program's heap. Loaded with LD_PRELOAD. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <link.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <unistd.h>
#include "viz.h"

extern void *__libc_malloc(size_t);
extern void *__libc_calloc(size_t, size_t);
extern void *__libc_realloc(void *, size_t);
extern void *__libc_memalign(size_t, size_t);
extern void __libc_free(void *);

#define QUARANTINE_BYTES (64u << 20)

struct viz_event viz_events[VIZ_EVENT_CAP];
uint64_t viz_event_count;

__attribute__((noinline)) void viz_double_free(void *p) { __asm__ volatile("" ::"r"(p)); }

/* open-addressing table of tracked blocks; keys are user pointers */
struct block { uintptr_t addr; uint64_t id, size; int freed; };
#define TOMBSTONE ((uintptr_t)1)
static struct block *table;
static size_t cap, used;
static uint64_t next_id = 1;

struct node { uintptr_t addr; struct node *next; };
static struct node *q_head, *q_tail;
static size_t q_bytes;

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static uintptr_t exe_lo, exe_hi;

static int find_exe(struct dl_phdr_info *info, size_t size, void *data) {
    (void)size; (void)data;
    for (int i = 0; i < info->dlpi_phnum; i++) {
        const ElfW(Phdr) *ph = &info->dlpi_phdr[i];
        if (ph->p_type != PT_LOAD || !(ph->p_flags & PF_X)) continue;
        uintptr_t lo = info->dlpi_addr + ph->p_vaddr, hi = lo + ph->p_memsz;
        if (!exe_lo || lo < exe_lo) exe_lo = lo;
        if (hi > exe_hi) exe_hi = hi;
    }
    return 1; /* the first object is the executable */
}

__attribute__((constructor)) static void viz_init(void) {
    dl_iterate_phdr(find_exe, 0);
    setvbuf(stdout, 0, _IONBF, 0); /* output must appear at the step that printed it */
}

static int from_program(void *caller) {
    return (uintptr_t)caller >= exe_lo && (uintptr_t)caller < exe_hi;
}

static struct block *lookup(uintptr_t addr) {
    if (!cap) return 0;
    for (size_t i = (addr >> 4) % cap;; i = (i + 1) % cap) {
        if (table[i].addr == addr) return &table[i];
        if (!table[i].addr) return 0;
    }
}

static void place(struct block *t, size_t n, struct block b) {
    size_t i = (b.addr >> 4) % n;
    while (t[i].addr > TOMBSTONE) i = (i + 1) % n;
    t[i] = b;
}

static void insert(uintptr_t addr, uint64_t id, uint64_t size) {
    if ((used + 1) * 2 > cap) {
        size_t n = cap ? cap * 4 : 1024;
        struct block *t = __libc_calloc(n, sizeof *t);
        if (!t) abort();
        used = 0;
        for (size_t i = 0; i < cap; i++)
            if (table[i].addr > TOMBSTONE) { place(t, n, table[i]); used++; }
        __libc_free(table);
        table = t;
        cap = n;
    }
    place(table, cap, (struct block){addr, id, size, 0});
    used++;
}

static void emit(uint32_t kind, const struct block *b, void *caller) {
    static __thread uint32_t tid;
    static uint32_t threads;
    if (!tid) tid = ++threads;
    viz_events[viz_event_count % VIZ_EVENT_CAP] =
        (struct viz_event){kind, tid - 1, b->id, b->addr, b->size, (uintptr_t)caller};
    viz_event_count++;
}

/* fill < 0 keeps the contents (calloc) */
static void *track(void *p, size_t size, int fill, void *caller) {
    if (!p) return p;
    if (fill >= 0) memset(p, fill, size);
    pthread_mutex_lock(&lock);
    struct block *old = lookup((uintptr_t)p);
    if (old) old->addr = TOMBSTONE; /* libc handed the address out again */
    insert((uintptr_t)p, next_id++, size);
    emit(VIZ_ALLOC, lookup((uintptr_t)p), caller);
    pthread_mutex_unlock(&lock);
    return p;
}

static void quarantine(uintptr_t addr, size_t size) {
    struct node *n = __libc_malloc(sizeof *n);
    if (!n) return;
    *n = (struct node){addr, 0};
    if (q_tail) q_tail->next = n; else q_head = n;
    q_tail = n;
    q_bytes += size;
    while (q_bytes > QUARANTINE_BYTES && q_head && q_head != q_tail) {
        struct node *old = q_head;
        struct block *b = lookup(old->addr);
        q_head = old->next;
        if (b && b->freed) {
            q_bytes -= b->size;
            __libc_free((void *)old->addr);
            b->addr = TOMBSTONE;
        }
        __libc_free(old);
    }
}

static void release(void *p, void *caller) {
    if (!p) return;
    pthread_mutex_lock(&lock);
    struct block *b = lookup((uintptr_t)p);
    if (!b) {
        pthread_mutex_unlock(&lock);
        __libc_free(p);
        return;
    }
    if (b->freed) {
        pthread_mutex_unlock(&lock);
        viz_double_free(p);
        abort();
    }
    b->freed = 1;
    emit(VIZ_FREE, b, caller);
    memset(p, VIZ_FILL_FREED, b->size);
    quarantine((uintptr_t)p, b->size);
    pthread_mutex_unlock(&lock);
}

#define CALLER __builtin_return_address(0)

void *malloc(size_t n) {
    void *p = __libc_malloc(n);
    return from_program(CALLER) ? track(p, n, VIZ_FILL_NEW, CALLER) : p;
}
void *calloc(size_t a, size_t b) {
    void *p = __libc_calloc(a, b);
    return from_program(CALLER) ? track(p, a * b, -1, CALLER) : p;
}
void free(void *p) { release(p, CALLER); }

void *realloc(void *old, size_t n) {
    void *caller = CALLER;
    if (!old) {
        void *p = __libc_malloc(n);
        return from_program(caller) ? track(p, n, VIZ_FILL_NEW, caller) : p;
    }
    if (!n) { release(old, caller); return 0; }
    pthread_mutex_lock(&lock);
    struct block *b = lookup((uintptr_t)old);
    size_t old_size = b ? b->size : 0;
    int freed = b && b->freed;
    pthread_mutex_unlock(&lock);
    if (freed) { viz_double_free(old); abort(); }
    if (!b) {
        void *p = __libc_realloc(old, n);
        return from_program(caller) ? track(p, n, -1, caller) : p;
    }
    void *p = __libc_malloc(n);
    if (!p) return 0;
    track(p, n, VIZ_FILL_NEW, caller);
    memcpy(p, old, old_size < n ? old_size : n);
    release(old, caller);
    return p;
}

static void *copy_string(const char *s, size_t len, void *caller) {
    char *p = __libc_malloc(len + 1);
    if (!p) return 0;
    memcpy(p, s, len);
    p[len] = 0;
    return from_program(caller) ? track(p, len + 1, -1, caller) : p;
}
char *strdup(const char *s) { return copy_string(s, strlen(s), CALLER); }
char *strndup(const char *s, size_t n) { return copy_string(s, strnlen(s, n), CALLER); }

static void *aligned(size_t align, size_t n, void *caller) {
    void *p = __libc_memalign(align, n);
    return from_program(caller) ? track(p, n, VIZ_FILL_NEW, caller) : p;
}
void *aligned_alloc(size_t align, size_t n) { return aligned(align, n, CALLER); }
int posix_memalign(void **out, size_t align, size_t n) {
    if (align % sizeof(void *) || (align & (align - 1))) return EINVAL;
    void *p = aligned(align, n, CALLER);
    if (!p) return ENOMEM;
    *out = p;
    return 0;
}

/* operator new/delete (Itanium names). Always tracked: containers allocate from library code.
 * On failure the real libstdc++ operator runs, so bad_alloc and new_handler behave as usual. */
static void *cxx_new(const char *name, size_t n, size_t align, void *caller) {
    void *p = align ? __libc_memalign(align, n ? n : 1) : __libc_malloc(n ? n : 1);
    if (p) return track(p, n, VIZ_FILL_NEW, caller);
    if (align) {
        void *(*real)(size_t, size_t) = dlsym(RTLD_NEXT, name);
        return real(n, align);
    }
    void *(*real)(size_t) = dlsym(RTLD_NEXT, name);
    return real(n);
}
static void *cxx_new_nothrow(size_t n, void *caller) {
    void *p = __libc_malloc(n ? n : 1);
    return p ? track(p, n, VIZ_FILL_NEW, caller) : 0;
}
void *_Znwm(size_t n) { return cxx_new("_Znwm", n, 0, CALLER); }
void *_Znam(size_t n) { return cxx_new("_Znam", n, 0, CALLER); }
void *_ZnwmRKSt9nothrow_t(size_t n, const void *t) { (void)t; return cxx_new_nothrow(n, CALLER); }
void *_ZnamRKSt9nothrow_t(size_t n, const void *t) { (void)t; return cxx_new_nothrow(n, CALLER); }
void *_ZnwmSt11align_val_t(size_t n, size_t a) { return cxx_new("_ZnwmSt11align_val_t", n, a, CALLER); }
void *_ZnamSt11align_val_t(size_t n, size_t a) { return cxx_new("_ZnamSt11align_val_t", n, a, CALLER); }
void _ZdlPv(void *p) { release(p, CALLER); }
void _ZdaPv(void *p) { release(p, CALLER); }
void _ZdlPvm(void *p, size_t n) { (void)n; release(p, CALLER); }
void _ZdaPvm(void *p, size_t n) { (void)n; release(p, CALLER); }
void _ZdlPvRKSt9nothrow_t(void *p, const void *t) { (void)t; release(p, CALLER); }
void _ZdaPvRKSt9nothrow_t(void *p, const void *t) { (void)t; release(p, CALLER); }
void _ZdlPvSt11align_val_t(void *p, size_t a) { (void)a; release(p, CALLER); }
void _ZdaPvSt11align_val_t(void *p, size_t a) { (void)a; release(p, CALLER); }
void _ZdlPvmSt11align_val_t(void *p, size_t n, size_t a) { (void)n; (void)a; release(p, CALLER); }
void _ZdaPvmSt11align_val_t(void *p, size_t n, size_t a) { (void)n; (void)a; release(p, CALLER); }
