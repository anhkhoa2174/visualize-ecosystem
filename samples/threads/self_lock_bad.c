// Vòng lặp sự kiện khóa cell_lock mỗi lần thức dậy nhưng quên mở: lần thứ hai nó tự chờ chính mình.
#include <pthread.h>
#include <stdio.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <unistd.h>

pthread_mutex_t cell_lock = PTHREAD_MUTEX_INITIALIZER;
int handled = 0;

int main(void) {
    int epfd = epoll_create1(0);
    int fd = eventfd(3, EFD_SEMAPHORE);   // ba sự kiện đang chờ sẵn
    struct epoll_event ev = {.events = EPOLLIN}, ready[4];
    epoll_ctl(epfd, EPOLL_CTL_ADD, fd, &ev);

    while (handled < 3) {
        int n = epoll_wait(epfd, ready, 4, 1000);
        if (n <= 0) break;
        pthread_mutex_lock(&cell_lock);   // lỗi: không có unlock trong vòng lặp
        unsigned long long one;
        if (read(fd, &one, sizeof one) > 0) handled++;
    }
    printf("handled %d\n", handled);
    return 0;
}
