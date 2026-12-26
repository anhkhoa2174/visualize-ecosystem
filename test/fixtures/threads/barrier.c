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
pthread_barrier_t b;
void *w(void *p){ pthread_barrier_wait(&b); return 0; }
int main(void){ pthread_t t[2]; pthread_barrier_init(&b,0,3); for(int i=0;i<2;i++) pthread_create(&t[i],0,w,0);
  pthread_barrier_wait(&b); for(int i=0;i<2;i++) pthread_join(t[i],0); puts("ok"); return 0; }
