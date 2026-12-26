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
pthread_once_t o=PTHREAD_ONCE_INIT; int n;
void init(void){ usleep(1000); n++; }
void *w(void *p){ pthread_once(&o,init); return 0; }
int main(void){ pthread_t t,u; pthread_create(&t,0,w,0); pthread_create(&u,0,w,0); pthread_join(t,0); pthread_join(u,0); printf("%d\n",n); return 0; }
