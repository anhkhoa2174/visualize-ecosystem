#include <stdlib.h>
int *make(void) {
    int *x = malloc(sizeof *x);
    *x = 7;
    return x;
}
int main(void) {
    int *p = make();
    *p = 8;
    free(p);
    return 0;
}
