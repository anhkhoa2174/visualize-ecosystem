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
sem_t a,b;
void *x(void *p){ sem_wait(&a); usleep(1); sem_wait(&b); sem_post(&b); sem_post(&a); return 0; }
void *y(void *p){ sem_wait(&b); usleep(1); sem_wait(&a); sem_post(&a); sem_post(&b); return 0; }
int main(void){ pthread_t t,u; sem_init(&a,0,1); sem_init(&b,0,1); pthread_create(&t,0,x,0); pthread_create(&u,0,y,0); pthread_join(t,0); pthread_join(u,0); puts("ok"); return 0; }
