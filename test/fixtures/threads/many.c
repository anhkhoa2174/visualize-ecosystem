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
void *work(void *p){ return p; }
int main(void){
  for(long i=0;i<100;i++){
    pthread_t t;
    pthread_create(&t,0,work,(void*)i);
    pthread_join(t,0);
  }
  puts("end"); return 0; }
