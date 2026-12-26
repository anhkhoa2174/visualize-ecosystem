#include <memory>
int main() {
    auto data = std::make_unique<int[]>(10);
    data[0] = 1;
    return 0;
}
