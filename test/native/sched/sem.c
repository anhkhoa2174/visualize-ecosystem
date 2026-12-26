#include <pthread.h>
#include <semaphore.h>
sem_t s; pthread_rwlock_t rw = PTHREAD_RWLOCK_INITIALIZER; int n;
void *f(void *p){ sem_wait(&s); pthread_rwlock_rdlock(&rw); pthread_rwlock_unlock(&rw); return p; }
int main(void){ pthread_t t; sem_init(&s,0,0); pthread_rwlock_wrlock(&rw); pthread_create(&t,0,f,0); sem_post(&s); pthread_rwlock_unlock(&rw); pthread_join(t,0); return 0; }
