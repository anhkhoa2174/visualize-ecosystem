# C/C++ Memory Visualizer

Xem stack, heap, pointer và lỗi bộ nhớ ngay cạnh code C/C++. Bản 0.2 có phần **bộ nhớ** và **thread/deadlock**; `epoll` và socket sẽ có ở bản sau.

## Cài đặt
Cần Linux hoặc WSL (x86-64), GCC từ 12 trở lên, GDB có Python. Trên Debian/Ubuntu: `sudo apt install -y gcc g++ gdb`.

Trong VS Code (với WSL: cửa sổ đang kết nối WSL): **Extensions → ⋯ → Install from VSIX…**, chọn file `.vsix`. Hoặc chạy `code --install-extension cpp-memory-visualizer-0.2.0.vsix`.

## Cách dùng
1. Mở một file `.c` hoặc `.cpp`, bấm biểu tượng con mắt trên thanh tiêu đề (hoặc lệnh **Memory: Visualize this file**).
2. Tua bằng nút trên thanh công cụ, thanh trượt, phím `←` `→` `Home` `End`, hoặc bấm vào một dòng code để tới lần chạy kế tiếp của dòng đó.
3. Nhập tham số và dữ liệu `stdin` ở đầu panel rồi bấm **Chạy lại**.

Mẫu để thử nằm trong `samples/memory/` và `samples/threads/` (file `_bad` có lỗi, `_fixed` đã sửa).

## Thread và deadlock
- Chương trình nhiều thread được chạy thử nhiều thứ tự (tối đa 50 lần hoặc 10 giây) để tìm thứ tự gây deadlock, rồi ghi lại đúng thứ tự đó. Mỗi lúc chỉ một thread chạy, đổi lượt ở các điểm đồng bộ (tạo thread, khóa, mở khóa, condition variable, join, sleep).
- Panel hiện thẻ từng thread (hàm đang chạy, mutex đang giữ, đang chờ), stack riêng của mỗi thread, mutex ghi rõ thread nào giữ, và chuỗi **vòng chờ** khi bị deadlock.
- Nhận ra: deadlock vòng, tự khóa hai lần, thread thoát khi còn giữ khóa.
- "Đã thử N thứ tự chạy, không thấy deadlock" không chứng minh chương trình không thể deadlock.
- Thread đang chờ dữ liệu (`read`, `recv`, `accept`, `poll`, `select`, `epoll_wait`, `sigwait`, barrier, `future`…) nhường lượt cho thread khác. Với chương trình có I/O, thứ tự chạy giữa các lần ghi có thể khác nhau đôi chút.

## Lưu ý
Chương trình của bạn **chạy thật trên máy, và chạy hơn một lần** (dò thứ tự thread, ghi từng bước, kiểm tra bộ nhớ, đếm lần lặp bị lỗi). Đừng chạy code bạn không tin tưởng.

## Giới hạn đã biết
- Lỗi trong dòng `while`/`for` hoặc trong chương trình nhiều thread chỉ chỉ ra dòng, không gắn vào bước.
- Mảng lớn và đệ quy sâu bị cắt bớt khi hiển thị; trace dừng ở khoảng 30 MB.
- Chạy từng dòng bằng GDB chậm, chỉ hợp với chương trình nhỏ, một file. Mặc định ghi 1.000 bước, thời hạn 60 giây.
- Vòng lặp viết gọn trên **một dòng** được coi là một bước; nếu nó chạy mãi thì chỉ dừng khi hết thời hạn hoặc bấm Dừng.
- Chưa hiển thị được semaphore, rwlock, spinlock, `std::atomic`, khóa giữa các tiến trình; data race không được phát hiện. Tối đa 64 thread và 256 mutex.
- Trong chương trình nhiều thread, lỗi bộ nhớ chỉ chỉ ra dòng, không rõ bước; lượt kiểm tra bộ nhớ chạy theo thứ tự của hệ điều hành, và bị bỏ qua khi chương trình bị kẹt.
- Tắt kiểm tra lỗi (`cppviz.recordOnly`) cũng tắt lượt dò deadlock.
- "Chưa nhận ra lỗi nào" không có nghĩa là chương trình đúng: extension chỉ nói về lần chạy đã ghi.
- Lỗi khi crash bên trong hàm thư viện (ví dụ `strlen(NULL)`) chưa được giải thích.
- Vùng đã free bị ghi đè, nên output có thể khác khi chạy bình thường.

## Phát triển
`npm install`, `npm test`, `npm run test:vscode`, `npx @vscode/vsce package`.
