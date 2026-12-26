#include <cstdio>
struct Box { int value; };
int main() {
    Box *a = new Box{42};
    Box *b = a;
    std::printf("%d\n", b->value);
    delete a;
    return 0;
}
