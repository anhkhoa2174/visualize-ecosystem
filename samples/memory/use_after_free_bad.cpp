#include <cstdio>
struct Box { int value; };
int main() {
    Box *a = new Box{42};
    Box *b = a;
    delete a;
    std::printf("%d\n", b->value); /* LỖI */
    return 0;
}
