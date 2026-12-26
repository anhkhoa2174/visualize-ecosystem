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
int fd[2];
void *w(void *p){ write(fd[1],"hi",2); return 0; }
int main(void){ pthread_t t; char b[8]; pipe(fd); pthread_create(&t,0,w,0);
  int n=read(fd[0],b,8); printf("got %d\n",n); pthread_join(t,0); return 0; }
