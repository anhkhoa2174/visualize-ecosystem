/* p và q cùng trỏ một vùng; free(p) làm q thành dangling. */
#include <stdio.h>
#include <stdlib.h>
int main(void) {
    int *p = malloc(sizeof *p);
    *p = 42;
    int *q = p;
    free(p);
    printf("%d\n", *q); /* LỖI */
    return 0;
}
