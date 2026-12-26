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
struct acct { int bal; pthread_mutex_t lk; };
struct arg { struct acct *a,*b; };
void *xfer(void *v){ struct arg *x=v;
  pthread_mutex_lock(&x->a->lk);
  pthread_mutex_lock(&x->b->lk);
  x->a->bal--; x->b->bal++;
  pthread_mutex_unlock(&x->b->lk);
  pthread_mutex_unlock(&x->a->lk); return 0; }
int main(void){ pthread_t t,u; struct acct *A=calloc(1,sizeof*A),*B=calloc(1,sizeof*B);
  struct arg p={A,B},q={B,A};
  pthread_create(&t,0,xfer,&p); pthread_create(&u,0,xfer,&q); pthread_join(t,0); pthread_join(u,0); return 0; }
