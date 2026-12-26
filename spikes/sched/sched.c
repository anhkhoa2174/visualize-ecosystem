/* spike: one run token shared by all threads */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <linux/futex.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <sys/syscall.h>
#include <unistd.h>

#define MAXT 16
#define REAL(n) static __typeof__(&n) real; if (!real) real = (__typeof__(&n))dlsym(RTLD_NEXT, #n)

struct thr { pthread_t h; int used, done, joining; pthread_mutex_t *wants; void *(*fn)(void *); void *arg; };
static struct thr T[MAXT] = {{.used = 1, .joining = -1}};
static struct { pthread_mutex_t *m; int owner; } L[64];
static int nlocks;
static atomic_int turn;
static __thread int me;
int viz_current;
void *viz_entry;

__attribute__((noinline)) void viz_switched(int t) { __asm__ volatile("" ::"r"(t)); }
__attribute__((noinline)) void viz_deadlock(void) { __asm__ volatile(""); }

static int lockidx(pthread_mutex_t *m) {
    for (int i = 0; i < nlocks; i++) if (L[i].m == m) return i;
    L[nlocks].m = m; L[nlocks].owner = -1;
    return nlocks++;
}
static int runnable(int i) {
    struct thr *t = &T[i];
    if (!t->used || t->done) return 0;
    if (t->wants && L[lockidx(t->wants)].owner >= 0) return 0;
    if (t->joining >= 0 && !T[t->joining].done) return 0;
    return 1;
}
static int next_from_schedule(void) {
    static const char *s;
    static int init;
    if (!init) { s = getenv("VIZ_SCHEDULE"); init = 1; }
    if (!s || !*s) return -1;
    char *end;
    int v = (int)strtol(s, &end, 10);
    s = *end == ',' ? end + 1 : end;
    return v;
}
static void wait_turn(void) {
    int cur;
    while ((cur = atomic_load(&turn)) != me)
        syscall(SYS_futex, &turn, FUTEX_WAIT_PRIVATE, cur, 0, 0, 0);
    viz_current = me;
    viz_switched(me);
}
static void give(int to) {
    atomic_store(&turn, to);
    syscall(SYS_futex, &turn, FUTEX_WAKE_PRIVATE, MAXT, 0, 0, 0);
}
static void reschedule(void) {
    int pick = next_from_schedule();
    if (pick < 0 || pick >= MAXT || !runnable(pick)) {
        pick = runnable(me) ? me : -1;
        for (int i = 0; pick < 0 && i < MAXT; i++) if (runnable(i)) pick = i;
    }
    if (pick < 0) { if (!T[me].done) { viz_deadlock(); _exit(42); } return; }
    if (pick == me) return;
    int finished = T[me].done;
    give(pick);
    if (!finished) wait_turn();
}
int pthread_mutex_lock(pthread_mutex_t *m) {
    REAL(pthread_mutex_lock);
    int i = lockidx(m);
    T[me].wants = m;
    reschedule();
    T[me].wants = 0;
    L[i].owner = me;
    return real(m);
}
int pthread_mutex_unlock(pthread_mutex_t *m) {
    REAL(pthread_mutex_unlock);
    L[lockidx(m)].owner = -1;
    return real(m);
}
static void *trampoline(void *p) {
    me = (int)(long)p;
    int cur;
    while ((cur = atomic_load(&turn)) != me)
        syscall(SYS_futex, &turn, FUTEX_WAIT_PRIVATE, cur, 0, 0, 0);
    viz_current = me;
    viz_entry = (void *)T[me].fn;
    viz_switched(me);
    void *r = T[me].fn(T[me].arg);
    T[me].done = 1;
    reschedule();
    return r;
}
int pthread_create(pthread_t *h, const pthread_attr_t *a, void *(*fn)(void *), void *arg) {
    REAL(pthread_create);
    int i = 1;
    while (T[i].used) i++;
    T[i] = (struct thr){.used = 1, .joining = -1, .fn = fn, .arg = arg};
    int r = real(h, a, trampoline, (void *)(long)i);
    T[i].h = *h;
    return r;
}
int pthread_join(pthread_t h, void **ret) {
    REAL(pthread_join);
    for (int i = 1; i < MAXT; i++)
        if (T[i].used && pthread_equal(T[i].h, h)) { T[me].joining = i; reschedule(); T[me].joining = -1; }
    return real(h, ret);
}
