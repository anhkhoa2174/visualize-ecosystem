#include <stdlib.h>
int main(void) {
    int *p = malloc(sizeof *p);
    int *q = p;
    free(p);
    free(q); /* LỖI */
    return 0;
}
