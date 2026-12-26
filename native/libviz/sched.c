/* Lets one thread run at a time and switches only at synchronisation points, so a run can be replayed.
 * Does nothing until the program creates its first thread. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/futex.h>
#include <poll.h>
#include <signal.h>
#include <sys/epoll.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <pthread.h>
#include <sched.h>
#include <semaphore.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>
#include "viz.h"

#define MAX_CHOICES 100000
#define SPIN_LIMIT 300       /* decisions in a row where every thread is only retrying */
#define STREAK_LIMIT 50      /* decisions one thread may keep the turn while others wait */
#define RELEASED (-1)        /* turn: nobody is controlled any more */
#define IDLE (-2)            /* turn: everyone who could run is blocked in the kernel */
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
    uint64_t last_run;
} info[VIZ_MAX_THREADS];

static atomic_int turn;      /* id allowed to run, or RELEASED, or IDLE */
static atomic_flag guard = ATOMIC_FLAG_INIT;  /* a decision against the watchdog taking the turn away */
static uint64_t stamp;
static uint32_t streak;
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

static void come_back(void);
static int tracked(void) {
    if (viz_threads[me].state == VIZ_T_OUTSIDE) come_back();
    return !unsupported_overflow && viz_threads[me].state != VIZ_T_DONE;
}
static int controlled(void) {
    if (viz_threads[me].state == VIZ_T_OUTSIDE) come_back();
    return active && viz_threads[me].state != VIZ_T_DONE;
}
static void take_guard(void) { while (atomic_flag_test_and_set(&guard)) syscall(SYS_sched_yield); }
static void drop_guard(void) { atomic_flag_clear(&guard); }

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
    atomic_store(&turn, RELEASED);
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

/* VIZ_SCHEDULE (or a file named by VIZ_SCHEDULE_FILE) replays recorded choices;
 * VIZ_SEED picks them: 0 rotates, others are a fixed PRNG */
static const char *schedule_text(void) {
    static char buf[MAX_CHOICES * 3 + 1];
    const char *path = getenv("VIZ_SCHEDULE_FILE");
    if (!path) return getenv("VIZ_SCHEDULE");
    int fd = syscall(SYS_openat, -100 /* AT_FDCWD */, path, O_RDONLY);
    if (fd < 0) return 0;
    size_t used = 0;
    long n;
    while (used < sizeof buf - 1 && (n = syscall(SYS_read, fd, buf + used, sizeof buf - 1 - used)) > 0) used += n;
    close(fd);
    buf[used] = 0;
    return buf;
}

static int chosen(const uint32_t *ready, int n) {
    static const char *schedule;
    static int seed = -1, init;
    static uint64_t state;
    if (!init) {
        init = 1;
        schedule = schedule_text();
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

/* Who runs next. By default the current thread goes on, but not for ever; otherwise the one that
 * has waited longest, so no thread is starved. */
static int pick_next(const uint32_t *ready, int n, int yielding, int spinning) {
    int pick = -1;
    if (n > 1 && !spinning) {
        pick = chosen(ready, n);
        int ok = 0;
        for (int i = 0; i < n; i++) if ((int)ready[i] == pick) ok = 1;
        if (!ok) pick = -1;
    }
    if (pick < 0) {
        if (!yielding && streak < STREAK_LIMIT && runnable(me)) pick = me;
        for (int i = 0; (pick < 0 || (pick != (int)me && !runnable(pick))) && i < n; i++)
            if (ready[i] != me) pick = ready[i];
        if (pick != (int)me)
            for (int i = 0; i < n; i++)
                if (ready[i] != me && (pick < 0 || info[ready[i]].last_run < info[pick].last_run)) pick = ready[i];
        if (pick < 0) pick = ready[0];
    }
    /* choices made while everyone only retries are not part of the order: they are not recorded */
    if (n > 1 && !spinning && n_choices < MAX_CHOICES) choices[n_choices++] = pick;
    streak = pick == (int)me ? streak + 1 : 0;
    info[pick].last_run = ++stamp;
    return pick;
}

static void wait_turn(void) {
    int cur;
    while ((cur = atomic_load(&turn)) != (int)me) {
        if (cur == RELEASED) return;
        syscall(SYS_futex, &turn, FUTEX_WAIT_PRIVATE, cur, 0, 0, 0);
    }
    viz_current = me;
    viz_switched(me);
}

static void give(uint32_t to) {
    atomic_store(&turn, (int)to);
    syscall(SYS_futex, &turn, FUTEX_WAKE_PRIVATE, 1 << 30, 0, 0, 0);
}

/* a thread that was blocked in the kernel waits for the turn before it goes on */
static void come_back(void) {
    take_guard();
    viz_threads[me].state = VIZ_T_READY;
    int idle = IDLE;
    atomic_compare_exchange_strong(&turn, &idle, (int)me);
    drop_guard();
    wait_turn();
}

/* A decision point. `yielding` asks for another thread if one can run. */
static void reschedule(int yielding) {
    uint32_t ready[VIZ_MAX_THREADS];
    int n = 0, others = 0, alive = 0, outside = 0;
    take_guard();
    atomic_fetch_add(&decisions, 1);
    int leaving = viz_threads[me].state == VIZ_T_DONE || viz_threads[me].state == VIZ_T_OUTSIDE;
    for (uint32_t i = 0; i < viz_thread_count; i++) {
        if (viz_threads[i].state != VIZ_T_DONE) alive++;
        if (viz_threads[i].state == VIZ_T_OUTSIDE) outside++;
        if (runnable(i)) { ready[n++] = i; if (viz_threads[i].state != VIZ_T_OTHER) others++; }
    }
    if (!n) {
        if (!outside) {
            if (alive) give_up(VIZ_OUT_STUCK);
            drop_guard();
            return;
        }
        give(IDLE);
    } else {
        spins = others || outside ? 0 : spins + 1;
        if (spins > SPIN_LIMIT) give_up(VIZ_OUT_STUCK);
        int pick = pick_next(ready, n, yielding, spins > 0);
        if ((uint32_t)pick == me) { drop_guard(); return; }
        give(pick);
    }
    drop_guard();
    if (!leaving) wait_turn();
}

/* ---- threads ---- */
static void finished(void) {
    if (!controlled()) return;
    viz_threads[me].state = VIZ_T_DONE;
    reschedule(0);
}

static void finished_cleanup(void *unused) { (void)unused; finished(); }

static void *trampoline(void *p) {
    me = (uint32_t)(uintptr_t)p;
    viz_tids[me] = syscall(SYS_gettid);
    int cur;
    while ((cur = atomic_load(&turn)) != (int)me && cur != RELEASED)
        syscall(SYS_futex, &turn, FUTEX_WAIT_PRIVATE, cur, 0, 0, 0);
    viz_current = me;
    viz_entry = (void *)info[me].fn;
    viz_switched(me);
    void *r;
    pthread_cleanup_push(finished_cleanup, 0);  /* also runs for pthread_exit and cancellation */
    r = info[me].fn(info[me].arg);
    pthread_cleanup_pop(1);
    return r;
}

/* 'S' while a thread sleeps in the kernel; a thread stopped by GDB is 't' */
static char thread_state(uint32_t tid) {
    char path[64], buf[256];
    snprintf(path, sizeof path, "/proc/self/task/%u/stat", tid);
    int fd = syscall(SYS_openat, -100, path, O_RDONLY);
    if (fd < 0) return 0;
    long n = syscall(SYS_read, fd, buf, sizeof buf - 1);
    close(fd);
    if (n <= 0) return 0;
    buf[n] = 0;
    char *end = strrchr(buf, ')');
    return end ? end[2] : 0;
}

/* The turn holder is blocked in a call nobody wrapped (a future, pthread_once, ...): let someone else run. */
static void take_turn_away(unsigned seen) {
    int holder = atomic_load(&turn);
    take_guard();
    if (holder >= 0 && atomic_load(&decisions) == seen && atomic_load(&turn) == holder
        && viz_threads[holder].state != VIZ_T_DONE && thread_state(viz_tids[holder]) == 'S') {
        uint32_t ready[VIZ_MAX_THREADS];
        int n = 0;
        for (uint32_t i = 0; i < viz_thread_count; i++)
            if ((int)i != holder && runnable(i)) ready[n++] = i;
        if (n) {
            viz_threads[holder].state = VIZ_T_OUTSIDE;
            unsupported = 1;
            atomic_fetch_add(&decisions, 1);
            me = holder;  /* choose as the holder would have */
            give(pick_next(ready, n, 1, 0));
            me = 0;
        }
    }
    drop_guard();
}

static void *watchdog(void *report) {
    unsigned last = 0, quiet = 0, asleep = 0;
    for (;;) {
        struct timespec tick = {0, 20000000};
        syscall(SYS_nanosleep, &tick, 0);
        unsigned now = atomic_load(&decisions);
        quiet = now == last ? quiet + 1 : 0;
        int holder = atomic_load(&turn);
        asleep = quiet && holder >= 0 && thread_state(viz_tids[holder]) == 'S' ? asleep + 1 : 0;
        last = now;
        int alive = 0;
        for (uint32_t i = 0; i < viz_thread_count; i++) alive += viz_threads[i].state != VIZ_T_DONE;
        if (!alive || holder == RELEASED) return 0;  /* do not keep the process from ending */
        if (asleep >= 5) { take_turn_away(now); asleep = 0; }
        if (report && quiet >= 75 && alive >= 2) { write_result("no-progress"); _exit(0); }
    }
}

static void start_watchdog(int (*create)(pthread_t *, const pthread_attr_t *, void *(*)(void *), void *)) {
    sigset_t all, old;
    sigfillset(&all);
    pthread_sigmask(SIG_SETMASK, &all, &old);  /* signals belong to the program's threads */
    pthread_t w;
    if (!create(&w, 0, watchdog, getenv("VIZ_WATCHDOG"))) pthread_detach(w);
    pthread_sigmask(SIG_SETMASK, &old, 0);
}

static void forked(void) { active = 0; unsupported_overflow = 1; atomic_store(&turn, RELEASED); unsetenv("VIZ_RESULT"); }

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
        start_watchdog(real);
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

/* a joined thread's handle may be reused: the newest thread with it is the one meant */
static int thread_of(pthread_t handle) {
    for (uint32_t i = viz_thread_count; i-- > 1;)
        if (pthread_equal(info[i].handle, handle)) return i;
    return -1;
}

int pthread_join(pthread_t handle, void **value) {
    REAL(pthread_join);
    int i;
    if (controlled() && (i = thread_of(handle)) >= 0) {
        pthread_testcancel();
        viz_threads[me] = (struct viz_thread){VIZ_T_JOIN, i, 0};
        if (in_cycle()) give_up(VIZ_OUT_DEADLOCK);
        reschedule(0);
        viz_threads[me].state = VIZ_T_READY;
        pthread_testcancel();
    }
    return real(handle, value);
}

/* a cancelled thread that sleeps in our emulation is woken so that it can unwind */
int pthread_cancel(pthread_t handle) {
    REAL(pthread_cancel);
    int r = real(handle), i;
    if (r || !controlled() || (i = thread_of(handle)) < 0 || i == (int)me) return r;
    if (viz_threads[i].state == VIZ_T_COND) viz_threads[i] = (struct viz_thread){VIZ_T_MUTEX, 0, (uintptr_t)info[i].cond_mutex};
    else if (viz_threads[i].state == VIZ_T_JOIN) viz_threads[i].state = VIZ_T_READY;
    reschedule(0);
    return r;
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
    /* allowed to succeed for a plain mutex: it is free now, whoever unlocked it */
    if (!r && l && l->owner >= 0 && l->owner != (int)me && !(m->__data.__kind & 3)) { l->owner = -1; l->depth = 0; }
    if (controlled()) reschedule(0);
    return r;
}

/* ---- condition variables are emulated: nobody ever sleeps inside libc ---- */
static int cond_block(pthread_cond_t *c, pthread_mutex_t *m, int timed) {
    pthread_testcancel();  /* a cancel that arrived before the wait is acted on here */
    struct viz_lock *l = lock_of(m);
    info[me].cond_mutex = m;
    info[me].timed = timed;
    info[me].signalled = 0;
    if (l) l->owner = -1;
    viz_real_unlock(m);
    viz_threads[me] = (struct viz_thread){VIZ_T_COND, 0, (uintptr_t)c};
    reschedule(timed);
    if (timed && atomic_load(&turn) == (int)me && !info[me].signalled) {
        struct timespec pause = {0, 1000000};  /* nothing else to run: do not spin on the timeout */
        syscall(SYS_nanosleep, &pause, 0);
    }
    int timed_out = timed && !info[me].signalled;
    viz_threads[me] = (struct viz_thread){.state = VIZ_T_READY};
    if (l) l->owner = me;
    viz_real_lock(m);
    pthread_testcancel();  /* a cancelled waiter unwinds holding the mutex, as POSIX says */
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

/* ---- calls that may block: hand the turn over first, take it back afterwards ---- */
static void leave(void) {
    viz_threads[me].state = VIZ_T_OUTSIDE;
    reschedule(0);
}
static int would_block(int fd, short events) {
    int flags = fcntl(fd, F_GETFL);
    if (flags < 0 || (flags & O_NONBLOCK)) return 0;
    struct pollfd p = {fd, events, 0};
    struct timespec now = {0, 0};
    return syscall(SYS_ppoll, &p, 1, &now, 0, 0) == 0;
}
#define AWAY(condition, type, call) do { if (controlled() && (condition)) { leave(); type r_ = call; \
        int e_ = errno; come_back(); errno = e_; return r_; } } while (0)

ssize_t read(int fd, void *buf, size_t count) {
    REAL(read);
    AWAY(would_block(fd, POLLIN), ssize_t, real(fd, buf, count));
    return real(fd, buf, count);
}
ssize_t recv(int fd, void *buf, size_t count, int flags) {
    REAL(recv);
    AWAY(!(flags & MSG_DONTWAIT) && would_block(fd, POLLIN), ssize_t, real(fd, buf, count, flags));
    return real(fd, buf, count, flags);
}
ssize_t recvfrom(int fd, void *buf, size_t count, int flags, __SOCKADDR_ARG from, socklen_t *len) {
    REAL(recvfrom);
    AWAY(!(flags & MSG_DONTWAIT) && would_block(fd, POLLIN), ssize_t, real(fd, buf, count, flags, from, len));
    return real(fd, buf, count, flags, from, len);
}
int accept(int fd, __SOCKADDR_ARG addr, socklen_t *len) {
    REAL(accept);
    AWAY(would_block(fd, POLLIN), int, real(fd, addr, len));
    return real(fd, addr, len);
}
int accept4(int fd, __SOCKADDR_ARG addr, socklen_t *len, int flags) {
    REAL(accept4);
    AWAY(would_block(fd, POLLIN), int, real(fd, addr, len, flags));
    return real(fd, addr, len, flags);
}
int poll(struct pollfd *fds, nfds_t n, int timeout) {
    REAL(poll);
    int ready = real(fds, n, 0);
    if (ready || !timeout) return ready;
    AWAY(1, int, real(fds, n, timeout));
    return real(fds, n, timeout);
}
int select(int n, fd_set *in, fd_set *out, fd_set *err, struct timeval *timeout) {
    REAL(select);
    AWAY(!timeout || timeout->tv_sec || timeout->tv_usec, int, real(n, in, out, err, timeout));
    return real(n, in, out, err, timeout);
}
int epoll_wait(int epfd, struct epoll_event *events, int max, int timeout) {
    REAL(epoll_wait);
    int ready = real(epfd, events, max, 0);
    if (ready || !timeout) return ready;
    AWAY(1, int, real(epfd, events, max, timeout));
    return real(epfd, events, max, timeout);
}
int sigwait(const sigset_t *set, int *signal) {
    REAL(sigwait);
    AWAY(1, int, real(set, signal));
    return real(set, signal);
}
int pthread_barrier_wait(pthread_barrier_t *barrier) {
    REAL(pthread_barrier_wait);
    AWAY(1, int, real(barrier));
    return real(barrier);
}

/* ---- sleeping is a request to let others run ---- */
static int let_others_run(void) {
    if (!controlled()) return 0;
    pthread_testcancel();  /* sleeping is a cancellation point */
    int alive = 0, outside = 0;
    for (uint32_t i = 0; i < viz_thread_count; i++) {
        if (i != me && runnable(i)) { reschedule(1); return 1; }
        alive += viz_threads[i].state != VIZ_T_DONE;
        outside += viz_threads[i].state == VIZ_T_OUTSIDE;
    }
    if (alive < 2 || outside) return 0;  /* the time may matter: sleep for real */
    /* every other thread waits for this one: sleeping long would change nothing */
    struct timespec brief = {0, 10000000};
    syscall(SYS_nanosleep, &brief, 0);
    return 1;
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
