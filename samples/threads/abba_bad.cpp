// Hai std::thread khóa hai std::mutex theo thứ tự ngược nhau.
#include <cstdio>
#include <mutex>
#include <thread>

std::mutex accounts, journal;
int balance = 100;

int main() {
    std::thread pay([] {
        std::lock_guard<std::mutex> a(accounts);
        std::lock_guard<std::mutex> j(journal);
        balance -= 10;
    });
    std::thread audit([] {
        std::lock_guard<std::mutex> j(journal);
        std::lock_guard<std::mutex> a(accounts);
        std::printf("balance %d\n", balance);
    });
    pay.join();
    audit.join();
    return 0;
}
