#include <pthread.h>
pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER; pthread_cond_t c = PTHREAD_COND_INITIALIZER; int items, total;
void *cons(void *p){ for (int i = 0; i < 5; i++) { pthread_mutex_lock(&m); while (!items) pthread_cond_wait(&c, &m); items--; total++; pthread_mutex_unlock(&m); } return p; }
void *prod(void *p){ for (int i = 0; i < 5; i++) { pthread_mutex_lock(&m); items++; pthread_cond_signal(&c); pthread_mutex_unlock(&m); } return p; }
int main(void){ pthread_t x, y; pthread_create(&x,0,cons,0); pthread_create(&y,0,prod,0); pthread_join(x,0); pthread_join(y,0); return total != 5; }
