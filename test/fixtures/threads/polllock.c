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
pthread_mutex_t m=PTHREAD_MUTEX_INITIALIZER; int done;
void *w(void *p){ pthread_mutex_lock(&m); done=1; pthread_mutex_unlock(&m); return 0; }
int main(void){ pthread_t t; pthread_create(&t,0,w,0);
  for(;;){
    pthread_mutex_lock(&m);
    int d=done;
    pthread_mutex_unlock(&m);
    if(d) break;
  }
  pthread_join(t,0); puts("ok"); return 0; }
