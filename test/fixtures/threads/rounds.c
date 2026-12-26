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
void *work(void *p){ printf("w%ld\n",(long)p); return 0; }
int main(void){
  for(int r=0;r<3;r++){ pthread_t t[2];
    for(long i=0;i<2;i++) pthread_create(&t[i],0,work,(void*)i);
    for(int i=0;i<2;i++) pthread_join(t[i],0);
  }
  puts("end"); return 0; }
