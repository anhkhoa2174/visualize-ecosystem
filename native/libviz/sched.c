/* Lets one thread run at a time and switches only at synchronisation points, so a run can be replayed.
 * Does nothing until the program creates its first thread. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/futex.h>
#include <pthread.h>
#include <sched.h>
#include <semaphore.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>
#include "viz.h"

#define MAX_CHOICES 100000
#define SPIN_LIMIT 20000
#define REAL(name) static __typeof__(&name) real; if (!real) real = (__typeof__(&name))dlsym(RTLD_NEXT, #name)
/* condition variables have an old ABI version that dlsym would pick */
#define REAL_COND(name) static __typeof__(&name) real; if (!real) real = (__typeof__(&name))dlvsym(RTLD_NEXT, #name, "GLIBC_2.3.2"); \
    if (!real) real = (__typeof__(&name))dlsym(RTLD_NEXT, #name)

struct viz_thread viz_threads[VIZ_MAX_THREADS] = {{.state = VIZ_T_READY}};
struct viz_lock viz_locks[VIZ_MAX_LOCKS];
uint32_t viz_thread_count = 1, viz_lock_count, viz_current;
void *viz_entry;
uint32_t viz_tids[VIZ_MAX_THREADS];
uint64_t viz_handles[VIZ_MAX_THREADS];
uint32_t viz_outcome;

static struct info {
    pthread_t handle;
    void *(*fn)(void *);
    void *arg;
    void *cond_mutex;
    int timed, signalled;
} info[VIZ_MAX_THREADS];

static atomic_int turn;      /* id allowed to run; -1 once control is given up */
static int active, unsupported, unsupported_overflow;
static __thread uint32_t me;
static uint32_t choices[MAX_CHOICES];
static uint32_t n_choices;
static atomic_uint decisions;
static uint32_t spins;

__attribute__((noinline)) void viz_switched(uint32_t thread) { __asm__ volatile("" ::"r"(thread)); }
__attribute__((noinline)) void viz_blocked(uint32_t outcome) { __asm__ volatile("" ::"r"(outcome)); }

uint32_t viz_thread_id(void) { return me; }
void viz_real_lock(void *m) { REAL(pthread_mutex_lock); real(m); }
void viz_real_unlock(void *m) { REAL(pthread_mutex_unlock); real(m); }

static int tracked(void) { return !unsupported_overflow && viz_threads[me].state != VIZ_T_DONE; }
static int controlled(void) { return active && viz_threads[me].state != VIZ_T_DONE; }

/* ---- result file: written with syscalls only, it may run from any state ---- */
static void write_result(const char *outcome) {
    const char *path = getenv("VIZ_RESULT");
    if (!path) return;
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0600);
    if (fd < 0) return;
    char buf[256];
    #define PUT(...) do { int n = snprintf(buf, sizeof buf, __VA_ARGS__); if (write(fd, buf, n) != n) goto done; } while (0)
    PUT("{\"outcome\":\"%s\",\"threads\":%u,\"unsupported\":%s,\"schedule\":[", outcome, viz_thread_count, unsupported ? "true" : "false");
    for (uint32_t i = 0; i < n_choices; i++) PUT("%s%u", i ? "," : "", choices[i]);
    PUT("],\"waits\":[");
    for (uint32_t i = 0, first = 1; i < viz_thread_count; i++) {
        struct viz_thread *t = &viz_threads[i];
        const char *kind = t->state == VIZ_T_MUTEX ? "mutex" : t->state == VIZ_T_COND ? "cond" : t->state == VIZ_T_JOIN ? "join" : 0;
        if (!kind) continue;
        int owner = t->state == VIZ_T_JOIN ? (int)t->target_thread : -1;
        for (uint32_t j = 0; t->state == VIZ_T_MUTEX && j < viz_lock_count; j++)
            if (viz_locks[j].addr == t->waits_on) owner = viz_locks[j].owner;
        PUT("%s{\"thread\":%u,\"kind\":\"%s\",\"addr\":\"0x%llx\",\"owner\":%d}", first ? "" : ",", i, kind, (unsigned long long)t->waits_on, owner);
        first = 0;
    }
    PUT("]}\n");
done:
    close(fd);
}

static void give_up(uint32_t outcome) {
    viz_outcome = outcome;
    write_result(outcome == VIZ_OUT_DEADLOCK ? "deadlock" : "stuck");
    viz_blocked(outcome);
    _exit(0);
}

/* too many threads or locks: stop controlling and let everything run */
static void release_all(void) {
    unsupported = unsupported_overflow = 1;
    active = 0;
    atomic_store(&turn, -1);
    syscall(SYS_futex, &turn, FUTEX_WAKE_PRIVATE, 1 << 30, 0, 0, 0);
}

static struct viz_lock *lock_of(void *m) {
    for (uint32_t i = 0; i < viz_lock_count; i++)
        if (viz_locks[i].addr == (uintptr_t)m) return &viz_locks[i];
    if (viz_lock_count == VIZ_MAX_LOCKS) return 0;
    viz_locks[viz_lock_count] = (struct viz_lock){(uintptr_t)m, -1, 0};
    return &viz_locks[viz_lock_count++];
}

static int runnable(uint32_t i) {
    struct viz_thread *t = &viz_threads[i];
    struct viz_lock *l;
    switch (t->state) {
    case VIZ_T_READY:
    case VIZ_T_OTHER: return 1;
    case VIZ_T_MUTEX: l = lock_of((void *)t->waits_on); return !l || l->owner < 0;
    case VIZ_T_JOIN: return viz_threads[t->target_thread].state == VIZ_T_DONE;
    case VIZ_T_COND: l = lock_of(info[i].cond_mutex); return info[i].timed && (!l || l->owner < 0);
    default: return 0;
    }
}

/* follows "waits for" edges from the current thread back to itself */
static int in_cycle(void) {
    uint32_t at = me;
    for (uint32_t step = 0; step < viz_thread_count; step++) {
        struct viz_thread *t = &viz_threads[at];
        int next = -1;
        if (t->state == VIZ_T_MUTEX) {
            struct viz_lock *l = lock_of((void *)t->waits_on);
            next = l ? l->owner : -1;
        } else if (t->state == VIZ_T_JOIN && viz_threads[t->target_thread].state != VIZ_T_DONE) {
            next = t->target_thread;
        }
        if (next < 0) return 0;
        if ((uint32_t)next == me) return 1;
        at = next;
    }
    return 0;
}

/* VIZ_SCHEDULE replays recorded choices; VIZ_SEED picks them: 0 rotates, others are a fixed PRNG */
static int chosen(const uint32_t *ready, int n) {
    static const char *schedule;
    static int seed = -1, init;
    static uint64_t state;
    if (!init) {
        init = 1;
        schedule = getenv("VIZ_SCHEDULE");
        if (getenv("VIZ_SEED")) { seed = atoi(getenv("VIZ_SEED")); state = 0x9E3779B97F4A7C15ull * (seed + 1); }
    }
    if (schedule && *schedule) {
        char *end;
        long v = strtol(schedule, &end, 10);
        schedule = *end == ',' ? end + 1 : end;
        return (int)v;
    }
    if (seed == 0) {
        for (int i = 0; i < n; i++) if (ready[i] > me) return ready[i];
        return ready[0];
    }
    if (seed > 0) {
        state ^= state << 13; state ^= state >> 7; state ^= state << 17;
        return ready[state % n];
    }
    return -1;
}

static void wait_turn(void) {
    int cur;
    while ((cur = atomic_load(&turn)) != (int)me) {
        if (cur < 0) return;
        syscall(SYS_futex, &turn, FUTEX_WAIT_PRIVATE, cur, 0, 0, 0);
    }
    viz_current = me;
    viz_switched(me);
}

static void give(uint32_t to) {
    atomic_store(&turn, (int)to);
    syscall(SYS_futex, &turn, FUTEX_WAKE_PRIVATE, 1 << 30, 0, 0, 0);
}

/* A decision point. `yielding` asks for another thread if one can run. */
static void reschedule(int yielding) {
    uint32_t ready[VIZ_MAX_THREADS];
    int n = 0, others = 0, alive = 0;
    atomic_fetch_add(&decisions, 1);
    for (uint32_t i = 0; i < viz_thread_count; i++) {
        if (viz_threads[i].state != VIZ_T_DONE) alive++;
        if (runnable(i)) { ready[n++] = i; if (viz_threads[i].state != VIZ_T_OTHER) others++; }
    }
    if (!n) {
        if (alive) give_up(VIZ_OUT_STUCK);
        return;
    }
    spins = others ? 0 : spins + 1;
    if (spins > SPIN_LIMIT) give_up(VIZ_OUT_STUCK);

    int pick = -1;
    if (n > 1) {
        pick = chosen(ready, n);
        int ok = 0;
        for (int i = 0; i < n; i++) if ((int)ready[i] == pick) ok = 1;
        if (!ok) pick = -1;
    }
    if (pick < 0) {
        int current = runnable(me);
        if (current && !yielding) pick = me;
        for (int i = 0; pick < 0 && i < n; i++) if (ready[i] != me) pick = ready[i];
        if (pick < 0) pick = ready[0];
    }
    if (n > 1 && n_choices < MAX_CHOICES) choices[n_choices++] = pick;
    if ((uint32_t)pick == me) return;
    int finished = viz_threads[me].state == VIZ_T_DONE;
    give(pick);
    if (!finished) wait_turn();
}

/* ---- threads ---- */
static void finished(void) {
    if (!controlled()) return;
    viz_threads[me].state = VIZ_T_DONE;
    reschedule(0);
}

static void *trampoline(void *p) {
    me = (uint32_t)(uintptr_t)p;
    viz_tids[me] = syscall(SYS_gettid);
    int cur;
    while ((cur = atomic_load(&turn)) != (int)me && cur >= 0)
        syscall(SYS_futex, &turn, FUTEX_WAIT_PRIVATE, cur, 0, 0, 0);
    viz_current = me;
    viz_entry = (void *)info[me].fn;
    viz_switched(me);
    void *r = info[me].fn(info[me].arg);
    finished();
    return r;
}

static void *watchdog(void *unused) {
    unsigned last = 0, quiet = 0;
    for (;;) {
        struct timespec tick = {0, 100000000};
        syscall(SYS_nanosleep, &tick, 0);
        unsigned now = atomic_load(&decisions);
        quiet = now == last ? quiet + 1 : 0;
        last = now;
        if (quiet < 15) continue;
        int alive = 0;
        for (uint32_t i = 0; i < viz_thread_count; i++) alive += viz_threads[i].state != VIZ_T_DONE;
        if (alive >= 2) { write_result("no-progress"); _exit(0); }
    }
    return unused;
}

static void forked(void) { active = 0; unsupported_overflow = 1; atomic_store(&turn, -1); unsetenv("VIZ_RESULT"); }

__attribute__((constructor)) static void start(void) {
    viz_tids[0] = syscall(SYS_gettid);
    viz_handles[0] = (uint64_t)pthread_self();
    pthread_atfork(0, 0, forked);
}

__attribute__((destructor)) static void at_exit_result(void) { write_result("done"); }

int pthread_create(pthread_t *handle, const pthread_attr_t *attr, void *(*fn)(void *), void *arg) {
    REAL(pthread_create);
    if (!active && !unsupported && viz_thread_count == 1) {
        active = 1;
        viz_tids[0] = syscall(SYS_gettid);
        if (getenv("VIZ_WATCHDOG")) { pthread_t w; real(&w, 0, watchdog, 0); pthread_detach(w); }
    }
    if (active && viz_thread_count == VIZ_MAX_THREADS) release_all();
    if (!active) return real(handle, attr, fn, arg);
    uint32_t id = viz_thread_count;
    info[id] = (struct info){.fn = fn, .arg = arg};
    viz_threads[id] = (struct viz_thread){.state = VIZ_T_READY};
    viz_thread_count++;
    int r = real(handle, attr, trampoline, (void *)(uintptr_t)id);
    if (r) { viz_thread_count--; return r; }
    info[id].handle = *handle;
    viz_handles[id] = (uint64_t)info[id].handle;
    reschedule(0);
    return 0;
}

__attribute__((noreturn)) void pthread_exit(void *value) {
    static __typeof__(&pthread_exit) real;
    if (!real) real = (__typeof__(&pthread_exit))dlsym(RTLD_NEXT, "pthread_exit");
    finished();
    real(value);
    __builtin_unreachable();
}

int pthread_join(pthread_t handle, void **value) {
    REAL(pthread_join);
    if (controlled())
        for (uint32_t i = 1; i < viz_thread_count; i++)
            if (pthread_equal(info[i].handle, handle)) {
                viz_threads[me] = (struct viz_thread){VIZ_T_JOIN, i, 0};
                if (in_cycle()) give_up(VIZ_OUT_DEADLOCK);
                reschedule(0);
                viz_threads[me].state = VIZ_T_READY;
                break;
            }
    return real(handle, value);
}

/* ---- mutexes ---- */
static void acquire(struct viz_lock *l, void *m) {
    viz_threads[me] = (struct viz_thread){VIZ_T_MUTEX, 0, (uintptr_t)m};
    if (in_cycle()) give_up(VIZ_OUT_DEADLOCK);
    reschedule(0);
    viz_threads[me] = (struct viz_thread){.state = VIZ_T_READY};
    l->owner = me;
}

int pthread_mutex_lock(pthread_mutex_t *m) {
    REAL(pthread_mutex_lock);
    if (!tracked() || (m->__data.__kind & 128)) return real(m);  /* shared between processes */
    struct viz_lock *l = lock_of(m);
    if (!l) { release_all(); return real(m); }
    if (l->owner == (int)me) {
        int kind = m->__data.__kind & 3;
        if (kind == PTHREAD_MUTEX_RECURSIVE_NP) { l->depth++; return real(m); }
        if (kind == PTHREAD_MUTEX_ERRORCHECK_NP) return EDEADLK;
    }
    acquire(l, m);
    return real(m);
}

int pthread_mutex_trylock(pthread_mutex_t *m) {
    REAL(pthread_mutex_trylock);
    int r = real(m);
    if (!r && tracked()) {
        struct viz_lock *l = lock_of(m);
        if (l) { if (l->owner == (int)me) l->depth++; else l->owner = me; }
    }
    return r;
}

/* a mutex built at a reused address starts out free */
int pthread_mutex_init(pthread_mutex_t *m, const pthread_mutexattr_t *attr) {
    REAL(pthread_mutex_init);
    for (uint32_t i = 0; i < viz_lock_count; i++)
        if (viz_locks[i].addr == (uintptr_t)m) viz_locks[i] = (struct viz_lock){(uintptr_t)m, -1, 0};
    return real(m, attr);
}

/* a timed lock may give up, so it never counts as waiting */
int pthread_mutex_clocklock(pthread_mutex_t *m, clockid_t clock, const struct timespec *until) {
    REAL(pthread_mutex_clocklock);
    if (!controlled()) return real(m, clock, until);
    reschedule(1);
    int r = pthread_mutex_trylock(m);
    return r == EBUSY ? ETIMEDOUT : r;
}
int pthread_mutex_timedlock(pthread_mutex_t *m, const struct timespec *until) {
    REAL(pthread_mutex_timedlock);
    if (!controlled()) return real(m, until);
    reschedule(1);
    int r = pthread_mutex_trylock(m);
    return r == EBUSY ? ETIMEDOUT : r;
}

int pthread_mutex_unlock(pthread_mutex_t *m) {
    REAL(pthread_mutex_unlock);
    if (!tracked()) return real(m);
    struct viz_lock *l = lock_of(m);
    if (l && l->owner == (int)me) { if (l->depth) l->depth--; else l->owner = -1; }
    int r = real(m);
    if (controlled()) reschedule(0);
    return r;
}

/* ---- condition variables are emulated: nobody ever sleeps inside libc ---- */
static int cond_block(pthread_cond_t *c, pthread_mutex_t *m, int timed) {
    struct viz_lock *l = lock_of(m);
    info[me].cond_mutex = m;
    info[me].timed = timed;
    info[me].signalled = 0;
    if (l) l->owner = -1;
    viz_real_unlock(m);
    viz_threads[me] = (struct viz_thread){VIZ_T_COND, 0, (uintptr_t)c};
    reschedule(0);
    int timed_out = timed && !info[me].signalled;
    viz_threads[me] = (struct viz_thread){.state = VIZ_T_READY};
    if (l) l->owner = me;
    viz_real_lock(m);
    return timed_out ? ETIMEDOUT : 0;
}

static void wake(pthread_cond_t *c, int all) {
    for (uint32_t i = 0; i < viz_thread_count; i++)
        if (viz_threads[i].state == VIZ_T_COND && viz_threads[i].waits_on == (uintptr_t)c) {
            viz_threads[i] = (struct viz_thread){VIZ_T_MUTEX, 0, (uintptr_t)info[i].cond_mutex};
            info[i].signalled = 1;
            if (!all) break;
        }
    reschedule(0);
}

int pthread_cond_wait(pthread_cond_t *c, pthread_mutex_t *m) {
    REAL_COND(pthread_cond_wait);
    return controlled() ? cond_block(c, m, 0) : real(c, m);
}
int pthread_cond_timedwait(pthread_cond_t *c, pthread_mutex_t *m, const struct timespec *until) {
    REAL_COND(pthread_cond_timedwait);
    return controlled() ? cond_block(c, m, 1) : real(c, m, until);
}
int pthread_cond_clockwait(pthread_cond_t *c, pthread_mutex_t *m, clockid_t clock, const struct timespec *until) {
    REAL(pthread_cond_clockwait);
    return controlled() ? cond_block(c, m, 1) : real(c, m, clock, until);
}
int pthread_cond_signal(pthread_cond_t *c) {
    REAL_COND(pthread_cond_signal);
    if (!controlled()) return real(c);
    wake(c, 0);
    return 0;
}
int pthread_cond_broadcast(pthread_cond_t *c) {
    REAL_COND(pthread_cond_broadcast);
    if (!controlled()) return real(c);
    wake(c, 1);
    return 0;
}

/* ---- not supported yet: keep the program moving by trying and yielding ---- */
#define RETRY(try_call) do { unsupported = 1; \
        while ((r = try_call) == EBUSY || (r == -1 && errno == EAGAIN)) { viz_threads[me].state = VIZ_T_OTHER; reschedule(1); } \
        viz_threads[me].state = VIZ_T_READY; } while (0)

int sem_wait(sem_t *s) {
    REAL(sem_wait);
    if (!controlled()) return real(s);
    int r;
    RETRY(sem_trywait(s));
    return r;
}
int pthread_rwlock_rdlock(pthread_rwlock_t *l) {
    REAL(pthread_rwlock_rdlock);
    if (!controlled()) return real(l);
    int r;
    RETRY(pthread_rwlock_tryrdlock(l));
    return r;
}
int pthread_rwlock_wrlock(pthread_rwlock_t *l) {
    REAL(pthread_rwlock_wrlock);
    if (!controlled()) return real(l);
    int r;
    RETRY(pthread_rwlock_trywrlock(l));
    return r;
}

/* ---- sleeping is a request to let others run ---- */
static int let_others_run(void) {
    if (!controlled()) return 0;
    for (uint32_t i = 0; i < viz_thread_count; i++)
        if (i != me && runnable(i)) { reschedule(1); return 1; }
    return 0;
}
int sched_yield(void) { return let_others_run() ? 0 : (int)syscall(SYS_sched_yield); }
int nanosleep(const struct timespec *t, struct timespec *left) {
    REAL(nanosleep);
    return let_others_run() ? 0 : real(t, left);
}
int clock_nanosleep(clockid_t c, int flags, const struct timespec *t, struct timespec *left) {
    REAL(clock_nanosleep);
    return let_others_run() ? 0 : real(c, flags, t, left);
}
unsigned sleep(unsigned seconds) {
    REAL(sleep);
    return let_others_run() ? 0 : real(seconds);
}
int usleep(useconds_t us) {
    REAL(usleep);
    return let_others_run() ? 0 : real(us);
}
