/* spike: tell the driver when the server is about to block in epoll_wait */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/epoll.h>
#include <unistd.h>

__attribute__((noinline)) void viz_idle(void) { __asm__ volatile(""); }

int epoll_wait(int ep, struct epoll_event *ev, int max, int timeout) {
    static int (*real)(int, struct epoll_event *, int, int);
    static int req = -1, ack = -1;
    static FILE *log;
    if (!real) {
        real = dlsym(RTLD_NEXT, "epoll_wait");
        req = open(getenv("VIZ_REQ"), O_WRONLY);
        ack = open(getenv("VIZ_ACK"), O_RDONLY);
        log = fopen(getenv("VIZ_LOG"), "w");
    }
    int n = real(ep, ev, max, 0);
    while (n == 0) {
        char c = 'i';
        if (write(req, &c, 1) != 1 || read(ack, &c, 1) != 1 || c == 'e') { viz_idle(); _exit(0); }
        n = real(ep, ev, max, 1000);   /* the action is already done; wait for delivery */
    }
    for (int i = 0; i < n; i++) fprintf(log, "[%d:%x]", ev[i].data.fd, ev[i].events);
    fputc(' ', log);
    fflush(log);
    return n;
}
