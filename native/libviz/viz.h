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

#endif
