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
#define N 4
sem_t empty,full; pthread_mutex_t m=PTHREAD_MUTEX_INITIALIZER; int buf[N],in,out;
void *prod(void *p){ for(int i=0;i<4;i++){ sem_wait(&empty); pthread_mutex_lock(&m); buf[in]=i; in=(in+1)%N; pthread_mutex_unlock(&m); sem_post(&full);} return 0; }
void *cons(void *p){ for(int i=0;i<2;i++){ sem_wait(&full); pthread_mutex_lock(&m); out=(out+1)%N; pthread_mutex_unlock(&m); sem_post(&empty);} return 0; }
int main(void){ pthread_t a,b,c; sem_init(&empty,0,N); sem_init(&full,0,0); pthread_create(&a,0,cons,0); pthread_create(&b,0,cons,0); pthread_create(&c,0,prod,0); pthread_join(a,0); pthread_join(b,0); pthread_join(c,0); puts("ok"); return 0; }
