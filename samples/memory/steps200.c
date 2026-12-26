/* Khoảng 200 bước, dùng để đo tốc độ. */
int main(void) {
    int a[50];
    int sum = 0;
    for (int i = 0; i < 65; i++) {
        a[i % 50] = i;
        sum += a[i % 50];
    }
    return sum == 0;
}
