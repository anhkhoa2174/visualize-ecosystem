#include <pthread.h>
#include <stdatomic.h>
atomic_int ready;
void *f(void *p){ while (!atomic_load(&ready)) {} return p; }
void *g(void *p){ atomic_store(&ready, 1); return p; }
int main(void){ pthread_t a, b; pthread_create(&a,0,f,0); pthread_create(&b,0,g,0); pthread_join(a,0); pthread_join(b,0); return 0; }
