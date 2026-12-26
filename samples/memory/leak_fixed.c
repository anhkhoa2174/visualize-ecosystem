#include <stdlib.h>
int main(void) {
    int *p = malloc(10 * sizeof *p);
    p[0] = 1;
    free(p);
    return 0;
}
