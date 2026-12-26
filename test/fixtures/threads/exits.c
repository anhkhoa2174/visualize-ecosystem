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
void *w(void *p){ for(int i=0;i<3;i++) usleep(10); puts("w"); pthread_exit(0); }
int main(void){ pthread_t t,u; pthread_create(&t,0,w,0); pthread_detach(t); pthread_create(&u,0,w,0); puts("main leaves"); pthread_exit(0); }
