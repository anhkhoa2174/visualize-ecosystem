#ifndef VIZ_H
#define VIZ_H
#include <stdint.h>

enum { VIZ_ALLOC = 1, VIZ_FREE = 2 };
struct viz_event { uint32_t kind, thread; uint64_t block_id, addr, size, caller; };

#define VIZ_EVENT_CAP 65536
#define VIZ_FILL_NEW 0xFE   /* same pattern as -ftrivial-auto-var-init=pattern */
#define VIZ_FILL_FREED 0xFD

extern struct viz_event viz_events[VIZ_EVENT_CAP];  /* ring, index = count % cap */
extern uint64_t viz_event_count;
void viz_double_free(void *p);                      /* GDB sets a breakpoint here */

/* thread scheduler (sched.c) */
#define VIZ_MAX_THREADS 64
#define VIZ_MAX_LOCKS 256
enum { VIZ_T_UNUSED, VIZ_T_READY, VIZ_T_MUTEX, VIZ_T_COND, VIZ_T_JOIN, VIZ_T_OTHER, VIZ_T_DONE,
       VIZ_T_OUTSIDE /* blocked in the kernel without the turn */ };
enum { VIZ_OUT_DEADLOCK = 1, VIZ_OUT_STUCK = 2 };
struct viz_thread { uint32_t state, target_thread; uint64_t waits_on; };
struct viz_lock { uint64_t addr; int32_t owner; uint32_t depth; };
extern struct viz_thread viz_threads[VIZ_MAX_THREADS];
extern uint32_t viz_thread_count, viz_lock_count, viz_current;
extern struct viz_lock viz_locks[VIZ_MAX_LOCKS];
extern void *viz_entry;
extern uint32_t viz_tids[VIZ_MAX_THREADS];  /* kernel thread ids, to find the threads in GDB */
extern uint64_t viz_handles[VIZ_MAX_THREADS]; /* pthread_t values, to name them in the view */
extern uint32_t viz_outcome;                /* set before viz_blocked */
void viz_switched(uint32_t thread);   /* called by the thread that just got the turn */
void viz_blocked(uint32_t outcome);

/* internals shared with alloc.c: its own lock must not go through the scheduler */
void viz_real_lock(void *mutex);
void viz_real_unlock(void *mutex);
uint32_t viz_thread_id(void);

#endif
