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
pthread_mutex_t m=PTHREAD_MUTEX_INITIALIZER; int n;
void *w(void *p){
  for(int i=0;i<400;i++){
    pthread_mutex_lock(&m);
    n++;
    pthread_mutex_unlock(&m);
  }
  pthread_mutex_lock(&m);
  pthread_mutex_lock(&m);
  return 0; }
int main(void){ pthread_t t;
  pthread_create(&t,0,w,0);
  pthread_join(t,0); return 0; }
