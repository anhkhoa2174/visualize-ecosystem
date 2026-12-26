// Hai thread khóa hai mutex theo thứ tự ngược nhau (AB-BA): có lúc chờ nhau mãi.
#include <pthread.h>
#include <stdio.h>

pthread_mutex_t accounts = PTHREAD_MUTEX_INITIALIZER;
pthread_mutex_t journal = PTHREAD_MUTEX_INITIALIZER;
int balance = 100, entries = 0;

void *pay(void *arg) {
    pthread_mutex_lock(&accounts);
    pthread_mutex_lock(&journal);
    balance -= 10;
    entries++;
    pthread_mutex_unlock(&journal);
    pthread_mutex_unlock(&accounts);
    return arg;
}

void *audit(void *arg) {
    pthread_mutex_lock(&journal);
    pthread_mutex_lock(&accounts);
    printf("%d entries, balance %d\n", entries, balance);
    pthread_mutex_unlock(&accounts);
    pthread_mutex_unlock(&journal);
    return arg;
}

int main(void) {
    pthread_t a, b;
    pthread_create(&a, NULL, pay, NULL);
    pthread_create(&b, NULL, audit, NULL);
    pthread_join(a, NULL);
    pthread_join(b, NULL);
    return 0;
}
