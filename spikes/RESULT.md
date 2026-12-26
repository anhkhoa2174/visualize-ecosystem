# Kết quả thử nghiệm rủi ro (2026-12-26, GDB 16.3, GCC 14.2, WSL2)

Code trong `spikes/` là code bỏ đi.

## Điều khiển thread: ĐẠT
- `sched/check.sh`: 20/20 lần tới deadlock, 20 dãy `thread:line` giống hệt nhau (~0,4 giây mỗi lần).
- Lịch mặc định chạy hết chương trình, 3/3 lần giống nhau (không có deadlock giả).

Cơ chế cho kế hoạch 02:
- Một lượt chạy duy nhất bằng futex; điểm đổi lượt ở lock, join, thread kết thúc.
- Thread vừa nhận lượt tự gọi `viz_switched()`; GDB đặt breakpoint ở đó nên tự chuyển sang đúng thread.
- Về lại code người dùng bằng breakpoint tạm ở frame người dùng gần nhất; thread mới thì ở hàm bắt đầu (`viz_entry`).
- `step` ra khỏi hàm thread dừng trong `trampoline`: recorder phải `continue`.

Chưa thử: condition variable, detach, `pthread_exit`, hơn 3 thread, breakpoint tạm khi nhiều thread cùng ở một địa chỉ.

## Client giả lập và epoll: ĐẠT
- `client/check.sh`: 20/20 lần cùng dãy sự kiện `epoll_wait`, kết thúc ở "server rảnh" (~1,4 giây mỗi lần).

Cơ chế cho kế hoạch 03:
- Thư viện gọi `epoll_wait` với timeout 0; không có gì thì báo driver, đợi driver làm xong hành động, rồi mới chờ thật.
- Client phải đọc hết phản hồi trước khi đóng. Đóng khi còn dữ liệu chưa đọc làm kernel gửi RST, server thấy `EPOLLERR|EPOLLHUP` thay vì đóng bình thường.
- Cổng cố định 18765; bản thật phải lấy cổng từ `bind`.

Chưa thử: nhiều thread cùng với client giả lập, gửi dữ liệu nhiều mảnh, edge-triggered.
