// Đã sửa: std::scoped_lock khóa cả hai mà không deadlock, bất kể thứ tự viết.
#include <cstdio>
#include <mutex>
#include <thread>

std::mutex accounts, journal;
int balance = 100;

int main() {
    std::thread pay([] {
        std::scoped_lock both(accounts, journal);
        balance -= 10;
    });
    std::thread audit([] {
        std::scoped_lock both(journal, accounts);
        std::printf("balance %d\n", balance);
    });
    pay.join();
    audit.join();
    return 0;
}
