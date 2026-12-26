#include <stdlib.h>
int main(void) {
    int *p = malloc(10 * sizeof *p); /* LỖI */
    p[0] = 1;
    return 0;
}
