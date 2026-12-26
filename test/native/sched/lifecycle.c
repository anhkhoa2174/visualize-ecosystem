#include <pthread.h>
#include <unistd.h>
pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER;
void *quit(void *p){ pthread_mutex_lock(&m); pthread_mutex_unlock(&m); pthread_exit(p); }
void *loose(void *p){ pthread_mutex_lock(&m); usleep(1000); pthread_mutex_unlock(&m); return p; }
int main(void){ pthread_t a, b, d; pthread_create(&a,0,quit,0); pthread_create(&b,0,loose,0); pthread_detach(b);
    pthread_join(a,0); pthread_create(&d,0,loose,0); return 0; }
