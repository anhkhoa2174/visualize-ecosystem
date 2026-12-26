#include <errno.h>
#include <pthread.h>
int main_body(int type){
    pthread_mutexattr_t a; pthread_mutex_t m; pthread_mutexattr_init(&a); pthread_mutexattr_settype(&a, type); pthread_mutex_init(&m, &a);
    pthread_mutex_lock(&m); int r = pthread_mutex_lock(&m); pthread_mutex_unlock(&m); if (!r) pthread_mutex_unlock(&m); return r;
}
void *f(void *p){ return p; }
int main(void){ pthread_t t; pthread_create(&t,0,f,0); pthread_join(t,0);
    return !(main_body(PTHREAD_MUTEX_RECURSIVE) == 0 && main_body(PTHREAD_MUTEX_ERRORCHECK) == EDEADLK); }
