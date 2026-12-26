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
pthread_mutex_t m=PTHREAD_MUTEX_INITIALIZER; int ready;
int get(void){ pthread_mutex_lock(&m); int r=ready; pthread_mutex_unlock(&m); return r; }
void *poller(void *p){ while(!get()) usleep(1000); return 0; }
void *setter(void *p){ pthread_mutex_lock(&m); ready=1; pthread_mutex_unlock(&m); return 0; }
int main(void){ pthread_t a,b,c; pthread_create(&a,0,poller,0); pthread_create(&b,0,poller,0); pthread_create(&c,0,setter,0);
  pthread_join(a,0); pthread_join(b,0); pthread_join(c,0); puts("ok"); return 0; }
