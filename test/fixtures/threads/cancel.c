#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
#include <semaphore.h>
#include <errno.h>
#include <time.h>
#include <string.h>
#include <signal.h>
#include <sys/epoll.h>
#include <sys/wait.h>
pthread_mutex_t m=PTHREAD_MUTEX_INITIALIZER; pthread_cond_t c=PTHREAD_COND_INITIALIZER;
void un(void*p){ pthread_mutex_unlock(p); }
void *w(void *p){ pthread_mutex_lock(&m); pthread_cleanup_push(un,&m); for(;;) pthread_cond_wait(&c,&m); pthread_cleanup_pop(1); return 0; }
int main(void){ pthread_t t; pthread_create(&t,0,w,0); usleep(1000); pthread_cancel(t); pthread_join(t,0); puts("ok"); return 0; }
