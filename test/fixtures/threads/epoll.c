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
int fd[2]; pthread_mutex_t lk=PTHREAD_MUTEX_INITIALIZER; int cnt;
void *loop(void *p){ int ep=epoll_create1(0); struct epoll_event ev={.events=EPOLLIN},out[4]; epoll_ctl(ep,EPOLL_CTL_ADD,fd[0],&ev);
  int n=epoll_wait(ep,out,4,-1); char b[8]; read(fd[0],b,8); pthread_mutex_lock(&lk); cnt+=n; pthread_mutex_unlock(&lk); return 0; }
int main(void){ pthread_t t; pipe(fd); pthread_create(&t,0,loop,0);
  usleep(1000); write(fd[1],"hi",2); pthread_join(t,0); printf("cnt %d\n",cnt); return 0; }
