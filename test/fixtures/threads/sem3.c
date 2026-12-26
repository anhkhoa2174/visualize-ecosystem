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
sem_t items; pthread_mutex_t m=PTHREAD_MUTEX_INITIALIZER; int n;
void *cons(void *p){ sem_wait(&items); pthread_mutex_lock(&m); n--; pthread_mutex_unlock(&m); return 0; }
void *prod(void *p){ for(int i=0;i<2;i++){ pthread_mutex_lock(&m); n++; pthread_mutex_unlock(&m); sem_post(&items);} return 0; }
int main(void){ pthread_t a,b,c; sem_init(&items,0,0);
  pthread_create(&a,0,cons,0); pthread_create(&b,0,cons,0); pthread_create(&c,0,prod,0);
  pthread_join(a,0); pthread_join(b,0); pthread_join(c,0); printf("n=%d\n",n); return 0; }
