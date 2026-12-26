// Thread trả về sớm khi gặp lỗi mà quên mở khóa: ai khóa sau đó sẽ chờ mãi.
#include <pthread.h>
#include <stdio.h>

pthread_mutex_t queue_lock = PTHREAD_MUTEX_INITIALIZER;
int queued = 0;

void *producer(void *arg) {
    int item = *(int *)arg;
    pthread_mutex_lock(&queue_lock);
    if (item < 0)
        return NULL;                       // lỗi: thoát khi còn giữ queue_lock
    queued += item;
    pthread_mutex_unlock(&queue_lock);
    return NULL;
}

int main(void) {
    int item = -1;
    pthread_t t;
    pthread_create(&t, NULL, producer, &item);
    pthread_join(t, NULL);
    pthread_mutex_lock(&queue_lock);
    printf("queued %d\n", queued);
    pthread_mutex_unlock(&queue_lock);
    return 0;
}
