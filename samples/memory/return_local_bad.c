/* Biến x biến mất khi make() kết thúc. */
int *make(void) {
    int x = 7;
    return &x;
}
int main(void) {
    int *p = make();
    *p = 8; /* LỖI */
    return 0;
}
