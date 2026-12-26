# C/C++ Memory Visualizer

Xem stack, heap, pointer và lỗi bộ nhớ ngay cạnh code C/C++. Bản 0.1 mới có phần **bộ nhớ**; thread, deadlock, `epoll` và socket sẽ có ở bản sau.

## Cài đặt
Cần Linux hoặc WSL (x86-64), GCC từ 12 trở lên, GDB có Python. Trên Debian/Ubuntu: `sudo apt install -y gcc g++ gdb`.

Trong VS Code (với WSL: cửa sổ đang kết nối WSL): **Extensions → ⋯ → Install from VSIX…**, chọn file `.vsix`. Hoặc chạy `code --install-extension cpp-memory-visualizer-0.1.1.vsix`.

## Cách dùng
1. Mở một file `.c` hoặc `.cpp`, bấm biểu tượng con mắt trên thanh tiêu đề (hoặc lệnh **Memory: Visualize this file**).
2. Tua bằng nút trên thanh công cụ, thanh trượt, phím `←` `→` `Home` `End`, hoặc bấm vào một dòng code để tới lần chạy kế tiếp của dòng đó.
3. Nhập tham số và dữ liệu `stdin` ở đầu panel rồi bấm **Chạy lại**.

Mẫu để thử nằm trong `samples/memory/` (file `_bad` có lỗi, `_fixed` đã sửa).

## Lưu ý
Chương trình của bạn **chạy thật trên máy, và chạy hơn một lần** (ghi từng bước, kiểm tra bộ nhớ, đếm lần lặp bị lỗi). Đừng chạy code bạn không tin tưởng.

## Giới hạn đã biết
- Lỗi trong dòng `while`/`for` hoặc trong chương trình nhiều thread chỉ chỉ ra dòng, không gắn vào bước.
- Mảng lớn và đệ quy sâu bị cắt bớt khi hiển thị; trace dừng ở khoảng 30 MB.
- Chạy từng dòng bằng GDB chậm, chỉ hợp với chương trình nhỏ, một file. Mặc định ghi 1.000 bước, thời hạn 60 giây.
- Vòng lặp viết gọn trên **một dòng** được coi là một bước; nếu nó chạy mãi thì chỉ dừng khi hết thời hạn hoặc bấm Dừng.
- Chương trình nhiều thread: mới theo dõi thread chính; lỗi bộ nhớ chỉ chỉ ra dòng, không rõ bước.
- "Chưa nhận ra lỗi nào" không có nghĩa là chương trình đúng: extension chỉ nói về lần chạy đã ghi.
- Lỗi khi crash bên trong hàm thư viện (ví dụ `strlen(NULL)`) chưa được giải thích.
- Vùng đã free bị ghi đè, nên output có thể khác khi chạy bình thường.

## Phát triển
`npm install`, `npm test`, `npm run test:vscode`, `npx @vscode/vsce package`.
