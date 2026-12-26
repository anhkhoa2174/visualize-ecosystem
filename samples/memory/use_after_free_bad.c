/* p và q cùng trỏ một vùng; free(p) làm q thành dangling. */
#include <stdio.h>
#include <stdlib.h>

#include <stdlib.h>

int *create_pointer(void) {
    int *k = malloc(3 * sizeof *k);
    if (k == NULL) {
        return NULL;
    }

    return k;
}

int main(void) {
    int* t = create_pointer();
    int *p = malloc(sizeof *p);
    *p = 42;
    int *q = p;
    free(p);
    printf("%d\n", *q); /* LỖI */
    return 0;
}
