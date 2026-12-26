/* Vòng lặp chạy thừa một lần. */
#include <stdlib.h>
int main(void) {
    int *a = malloc(5 * sizeof *a);
    for (int i = 0; i <= 5; i++) {
        a[i] = i * i; /* LỖI */
    }
    free(a);
    return 0;
}
