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
pthread_mutex_t m=PTHREAD_MUTEX_INITIALIZER; pthread_cond_t c=PTHREAD_COND_INITIALIZER; int ready;
void *w(void *p){ pthread_mutex_lock(&m); ready=1; pthread_cond_signal(&c); pthread_mutex_unlock(&m); return 0; }
int main(void){ pthread_t t; pthread_create(&t,0,w,0);
  pthread_mutex_lock(&m);
  while(!ready){ struct timespec ts; clock_gettime(CLOCK_REALTIME,&ts); ts.tv_sec+=1;
    int r=pthread_cond_timedwait(&c,&m,&ts);
    if(r==ETIMEDOUT) puts("waiting...");
  }
  pthread_mutex_unlock(&m); pthread_join(t,0); puts("ok"); return 0; }
