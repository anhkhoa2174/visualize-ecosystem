#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "viz.h"

int main(int argc, char **argv) {
    struct viz_event *ev = dlsym(RTLD_DEFAULT, "viz_events");
    uint64_t *count = dlsym(RTLD_DEFAULT, "viz_event_count");
    if (!ev || !count) return 2;
    if (argc > 1) { void *d = malloc(8); free(d); free(d); return 0; }

    printf("first printf\n");
    uint64_t after_printf = *count;

    unsigned char *m = malloc(20);
    int fill_new = m[0];
    free(m);
    int fill_freed = m[0];
    unsigned char *again = malloc(20);
    int reused = again == m;
    unsigned char *c = calloc(4, 1);
    char *r = malloc(8);
    strcpy(r, "hello");
    char *r2 = realloc(r, 4096);
    int kept = strcmp(r2, "hello") == 0 && r2 != r;
    char *s = strdup("abc");
    (void)s;

    printf("R %llu %d %d %d %d %d\n", (unsigned long long)after_printf, fill_new, fill_freed, reused, c[0], kept);
    for (uint64_t i = 0; i < *count; i++)
        printf("E %u %llu %llu %d\n", ev[i].kind, (unsigned long long)ev[i].block_id, (unsigned long long)ev[i].size, ev[i].caller != 0);
    return 0;
}
