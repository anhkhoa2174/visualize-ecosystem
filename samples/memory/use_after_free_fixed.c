#include <stdio.h>
#include <stdlib.h>
int main(void) {
    int *p = malloc(sizeof *p);
    *p = 42;
    int *q = p;
    printf("%d\n", *q);
    free(p);
    return 0;
}
