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
pthread_mutex_t m=PTHREAD_MUTEX_INITIALIZER;
void *w(void *p){ pthread_mutex_unlock(&m); return 0; }
int main(void){ pthread_t t; pthread_mutex_lock(&m); pthread_create(&t,0,w,0); pthread_join(t,0);
  pthread_mutex_lock(&m); puts("ok"); pthread_mutex_unlock(&m); return 0; }
