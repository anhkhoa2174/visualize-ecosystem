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
sigset_t s;
void *w(void *p){ int g; sigwait(&s,&g); printf("sig %d\n",g); return 0; }
int main(void){ pthread_t t; sigemptyset(&s); sigaddset(&s,SIGUSR1); pthread_sigmask(SIG_BLOCK,&s,0); pthread_create(&t,0,w,0); usleep(1000); pthread_kill(t,SIGUSR1); pthread_join(t,0); return 0; }
