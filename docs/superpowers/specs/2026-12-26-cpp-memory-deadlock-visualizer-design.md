# Thiết kế: VS Code extension minh họa bộ nhớ, deadlock và epoll/socket cho C/C++

Ngày: 2026-12-26. Trạng thái: chờ duyệt.

Ký hiệu: **[Đã chốt]** là điều chủ dự án đã quyết định. **[Đề xuất]** là phần người viết thiết kế tự chọn, có thể sửa khi duyệt.

## 1. Mục đích

Người học C/C++ thường không thấy được chuyện gì xảy ra trong bộ nhớ và giữa các thread. Extension này chạy chương trình thật, rồi vẽ stack, heap, pointer, thread, lock, file descriptor và `epoll` ngay cạnh code, kèm lời giải thích.

**Người dùng tiêu biểu [Đã chốt]:** người muốn làm tốt vị trí kỹ sư C trên Linux, ví dụ tin tuyển dụng của Viettel High Tech (phần mềm trạm 4G/5G/6G, `epoll`, `pthread`, từ 2 năm kinh nghiệm C). Vì vậy C và `pthread` quan trọng ngang C++.

**Ví dụ chủ đạo [Đề xuất]**, lấy ý từ đoạn code trong tin tuyển dụng:

```c
while (running) {
    n = epoll_wait(epfd, ev, MAX, -1);
    pthread_mutex_lock(&cell_lock);
}
```

Không có `unlock`. Với mutex mặc định trên glibc, vòng lặp thứ hai sẽ treo vì thread chờ chính nó. Extension phải cho thấy điều này: thread giữ `cell_lock`, chờ `cell_lock`, mũi tên quay về chính nó.

## 2. Mục tiêu của bản đầu

1. Mở một file `.c` hoặc `.cpp`, bấm một nút, xem được hình mà không cần cấu hình gì thêm nếu máy đã có GCC và GDB.
2. Tiến, lùi và nhảy tới bất kỳ bước nào đã ghi.
3. Vẽ được stack, heap, pointer, thread và mutex. Kiểu dữ liệu chưa hỗ trợ riêng vẫn hiện ở dạng thô.
4. Nhận ra và giải thích các lỗi trong mục 6.
5. Tái hiện ổn định các deadlock mẫu trong mục 9.
6. **[Đã chốt]** Vẽ file descriptor, socket và `epoll`, với client giả lập để server mẫu có dữ liệu mà không cần viết thêm chương trình.

### Không làm trong bản đầu

- Mode cho người làm lâu năm: project CMake, gắn vào tiến trình đang chạy, lọc dữ liệu lớn.
- Phần giải thích riêng cho UDP, SCTP, `select`, `poll`, `io_uring`. Các fd loại này vẫn hiện trong bảng fd ở dạng chung.
- Phát hiện race condition và lost wakeup; giải thích move, slicing, iterator, vòng `shared_ptr`.
- macOS, Windows thuần. Bản đầu chỉ có Linux và WSL, x86-64, glibc.
- Tài khoản, server, thu thập dữ liệu sử dụng, hoặc gửi code ra ngoài.

### Điều phải tránh

- **Giải thích sai.** Không chắc thì nói "chưa nhận ra lỗi", không đoán.
- Hứa rằng chương trình không có lỗi. Extension chỉ nói về lần chạy đã ghi.
- Hình rối tới mức người học phải học cách đọc hình trước khi hiểu code.

## 3. Trải nghiệm

```
┌─ main.c ─────────────────┬─ Memory View ──────────────────────┐
│ 5  int *p = malloc(4);   │ STACK main()       HEAP            │
│ 6  *p = 42;              │  p │  ●─┼──────▶ ┌────┐            │
│ 7  int *q = p;           │  q │  ●─┼──────▶ │ ?? │ đã free    │
│ 8  free(p);              │                    └────┘            │
│ 9▶ printf("%d", *q);     │ ⚠ q trỏ tới vùng nhớ đã giải phóng  │
│                          │   ở dòng 8.                        │
│                          │ ◀ lùi     bước 5/6     tiến ▶      │
└──────────────────────────┴────────────────────────────────────┘

┌─ Threads ─────────────────────────────────────────────────────┐
│   Thread A ──chờ──▶ mutex 2 ──đang giữ bởi──▶ Thread B        │
│      ▲                                            │           │
│      └──đang giữ bởi── mutex 1 ◀──────chờ─────────┘           │
└───────────────────────────────────────────────────────────────┘
```

```
┌─ File descriptors / epoll ────────────────────────────────────┐
│ fd 3  listen :8080                                            │
│ fd 4  epoll ── theo dõi ─▶ fd 3 (IN)   fd 5 (IN, ET)          │
│ fd 5  TCP client 1    chưa đọc: 6 byte    ● sẵn sàng          │
│                                                               │
│ epoll_wait trả về 1 sự kiện: fd 5 IN                          │
│ Client 1:  ✓ kết nối   ✓ gửi "hello\n"   ○ đóng               │
└───────────────────────────────────────────────────────────────┘
```

- Khung fd chỉ hiện khi chương trình có dùng tới, để ví dụ pointer đơn giản không bị rối.
- Lệnh **"Visualize this file"** có trên thanh tiêu đề editor và Command Palette.
- Lần đầu dùng, extension kiểm tra GCC và GDB. Thiếu gì thì hiện lệnh cài để người dùng tự chạy, không tự cài.
- Dòng code của bước đang xem được tô sáng. Bấm vào một dòng để nhảy tới lần chạy kế tiếp của dòng đó.
- Thay đổi so với bước trước được làm nổi. Biến chưa được gán hiện là "chưa khởi tạo" nếu xác định được, không hiện như một giá trị có nghĩa.
- Khi file được sửa, hình cũ được đánh dấu "đã cũ". Người dùng bấm để chạy lại; tự chạy lại khi lưu là tùy chọn, mặc định tắt vì chương trình có thể có tác dụng phụ.
- Dữ liệu vào từ `stdin` và tham số dòng lệnh nhập trong một ô trước khi chạy. Output hiện theo từng bước.
- Có nút Dừng. Các bước đã ghi trước khi dừng vẫn xem được.
- Lời giải thích bằng tiếng Việt trước **[Đề xuất]**. Chuỗi chữ tách riêng để thêm tiếng Anh sau.

## 4. Các cách đã cân nhắc

| Cách | Được | Mất |
|---|---|---|
| A. Chỉ GDB | Đơn giản, đọc đúng kiểu C++ | Khó theo dõi heap và lock, khó tái hiện deadlock |
| B. Chèn code bằng Clang | Nhanh, chi tiết | Khó làm nhất, phải xử lý nhiều cú pháp C++ |
| **C. GDB cộng thư viện theo dõi** | Biết chính xác vùng nhớ và lock, điều khiển được thứ tự thread | Phải ghép hai nguồn dữ liệu, thư viện phụ thuộc hệ điều hành |

**[Đã chốt] Chọn C**, vì A yếu đúng ở deadlock, điểm khác biệt chính, còn B tốn quá nhiều công cho bản đầu.

## 5. Cấu trúc

```
file .c/.cpp
   │  build
   ├──▶ (1) Lượt dò deadlock: thư viện theo dõi, không có GDB
   ├──▶ (2) Lượt kiểm tra bộ nhớ: AddressSanitizer, không có GDB
   └──▶ (3) Lượt ghi: GDB + thư viện theo dõi, theo lịch thread từ (1)
                    │
              Trace (các bước đã ghi)
                    │
              Bộ nhận diện lỗi (từng lỗi là một module)
                    │
              Webview trong VS Code
```

Trace có định dạng riêng, có số phiên bản. Bộ nhận diện và phần vẽ chỉ đọc trace, không biết tới GDB. Nhờ vậy sau này có thể thêm nguồn dữ liệu khác cho mode chuyên sâu.

### Build
`gcc`/`g++` với `-g3 -O0 -fno-omit-frame-pointer -pthread`, có ô thêm cờ. File build nằm trong thư mục tạm, không ghi vào project. Lỗi biên dịch hiện ở Problems.

### Thư viện theo dõi
Thư viện `.so` nạp bằng `LD_PRELOAD`, có hai việc:
- **Ghi sự kiện:** `malloc/calloc/realloc/free`, `new/delete`, tạo và join thread, các thao tác mutex và condition variable. `std::thread` và `std::mutex` trên libstdc++ đi qua `pthread` nên được theo dõi cùng cách. Vùng nhớ đã free được giữ lại trong một giới hạn, để địa chỉ không bị dùng lại ngay làm hình khó hiểu.
- **Điều khiển lịch thread:** mỗi lúc chỉ một thread chạy, và chỉ đổi thread tại điểm đồng bộ hoặc lời gọi có thể chờ (`epoll_wait`, `read`, `sleep`...). Thread sắp chờ phải nhường lượt. Lời gọi chờ mà thư viện không biết thì xử lý bằng thời hạn.

Khi các thread chờ nhau thành vòng (tính cả `join`), thư viện báo **deadlock**. Khi mọi thread đều đứng mà không có vòng (chủ lock đã thoát, chờ condition variable không ai đánh thức), thư viện báo **bị kẹt**, chỉ mô tả ai đang chờ gì. Cả hai đều kết thúc lượt chạy và được lưu lịch để phát lại.

Chương trình chờ bằng vòng lặp trên biến cờ hoặc atomic (`while (!ready);`) không được hỗ trợ: thread đó không bao giờ nhường lượt. Extension phải phát hiện chạy quá thời hạn mà không tới điểm đồng bộ nào và nói rõ lý do.

### Vùng nhớ đã free
Thư viện ghi đè vùng đã free bằng một mẫu rác trước khi giữ lại, và hình hiện `??`. Như vậy extension không làm use-after-free trông như vẫn chạy đúng. Output vẫn có thể khác lần chạy bình thường, và giao diện phải nói điều đó. Double free thì dừng chương trình, giống glibc.

### File descriptor, socket và epoll
Thư viện theo dõi việc tạo, nhân bản và đóng fd; `bind/listen/accept/connect`; đọc và ghi; chế độ non-blocking; `epoll_create1/epoll_ctl/epoll_wait`. Hỗ trợ đầy đủ: TCP, Unix stream socket, pipe, `eventfd`, `timerfd`.

Ở mỗi bước, trace ghi: bảng fd, danh sách fd mà từng `epoll` theo dõi cùng cờ level/edge-triggered, fd nào đang sẵn sàng, số byte chưa đọc, và kết quả lần `epoll_wait` gần nhất. Trạng thái sẵn sàng phải hỏi từ kernel mà không tiêu thụ dữ liệu, không tự suy ra.

**Client giả lập [Đề xuất]:** người dùng chọn kịch bản có sẵn (một client gửi rồi đóng, hai client xen kẽ, gửi dữ liệu thành nhiều mảnh) hoặc sửa danh sách hành động: kết nối, gửi, chờ phản hồi, đóng. Extension chỉ kết nối tới cổng mà chương trình vừa mở, và chỉ qua loopback hoặc Unix socket. Hành động kế tiếp chỉ xảy ra khi mọi thread của chương trình đều đang chờ, để lần chạy nào cũng cho cùng thứ tự.

Khi mọi thread đang chờ sự kiện từ fd và kịch bản đã hết, đó là kết thúc bình thường kiểu **"server đang rảnh"**, không phải deadlock hay bị kẹt.

Chương trình được chạy lại nhiều lần nên cổng có thể còn bận. Thư viện tự bật `SO_REUSEADDR` khi `bind` và giao diện ghi rõ điều này, vì chương trình chạy ngoài extension có thể gặp lỗi "Address already in use".

### Lượt dò deadlock
Chạy tối đa 50 lịch thread khác nhau hoặc 10 giây, tùy điều kiện nào tới trước; mỗi lịch tối đa 2 giây, lịch bị cắt được đếm riêng là "không kết thúc" **[Đề xuất]**. Gặp deadlock thì lưu lịch đó cho lượt ghi phát lại. Không gặp thì dùng lịch mặc định và ghi rõ đã thử bao nhiêu lịch. Chương trình một thread chỉ chạy một lần.

Vì chương trình được chạy nhiều lần, lần đầu dùng extension phải báo trước rằng mọi tác dụng phụ (ghi file, gửi mạng) cũng lặp lại. Có tùy chọn chỉ chạy lượt ghi.

### Lượt ghi
Script Python bên trong GDB chạy từng dòng code của người dùng, bỏ qua code thư viện. Mỗi bước ghi: thread, dòng, các stack frame, biến, vùng heap tới được, trạng thái lock và output. Kiểu STL dùng pretty-printer của libstdc++.

Giới hạn mặc định 1.000 bước **[Đề xuất]**, chỉnh được. Chạm giới hạn thì dừng và nói rõ.

### Lượt AddressSanitizer
Build riêng, không nạp thư viện theo dõi. Báo cáo được gắn vào bước theo dòng code và lần chạy thứ mấy của dòng đó. Vùng nhớ liên quan được xác định qua dòng cấp phát và thứ tự cấp phát; tên biến chỉ nêu khi trong trace có đúng một pointer trỏ vào vùng đó. Không khớp chắc chắn thì chỉ hiện ở dòng code.

Với chương trình nhiều thread, lượt này không điều khiển lịch nên chỉ là cố gắng tối đa: có thời hạn, và kết quả chỉ hiện ở dòng code, không gắn vào bước.

## 6. Lỗi phải giải thích được trong bản đầu

| Lỗi | Nguồn nhận biết |
|---|---|
| Dùng null pointer | tín hiệu lỗi trong lượt ghi |
| Dangling pointer | pointer nằm trong vùng đã free. Chỉ là ghi chú trên hình, **chưa phải lỗi** cho tới khi bị dùng |
| Use-after-free, tràn mảng | AddressSanitizer |
| Double free | thư viện theo dõi |
| Memory leak | LeakSanitizer ở lượt ASan, chỉ khi chương trình kết thúc bình thường |
| Trả về địa chỉ biến cục bộ | một trong hai: (a) cảnh báo `-Wreturn-local-addr`, GCC trả về NULL nên giải thích này thay cho thông báo null pointer; (b) pointer còn trỏ vào frame đã kết thúc và bị dùng |
| Deadlock giữa nhiều thread | vòng chờ trong thư viện |
| Tự khóa lại mutex đang giữ | thread chờ chính nó |
| Thread kết thúc khi còn giữ mutex | sự kiện thread và lock |
| Dùng fd đã đóng | lời gọi trả về `EBADF` trên fd từng được mở |
| Rò fd | client đã đóng, chương trình đã đọc được 0 byte nhưng không `close` tới khi kết thúc |
| Edge-triggered mà không đọc hết | quay lại `epoll_wait` khi fd ET còn byte chưa đọc và chưa gặp `EAGAIN` |
| Không xử lý client ngắt kết nối | cùng một fd ở trạng thái đóng được báo sẵn sàng liên tục qua nhiều vòng |
| Lời gọi đọc/ghi làm đứng vòng lặp sự kiện | thread chạy `epoll` bị chờ trong `read/write/accept` trên fd blocking |

Giữ mutex trong lúc chờ `epoll_wait` chỉ là ghi chú, không phải lỗi, trừ khi nó dẫn tới deadlock.

Mỗi lời giải thích có ba phần: chuyện gì xảy ra, dòng nào gây ra, cách sửa thường gặp. Mỗi lỗi là một module độc lập: nhận trace, trả về bước, đối tượng liên quan và lời giải thích.

## 7. Khi có trục trặc

- Biến không đọc được: hiện "không đọc được", các phần khác vẫn vẽ.
- Chương trình crash: giữ mọi bước tới lúc crash, bước cuối là chỗ crash.
- Chương trình chạy mãi: dừng theo giới hạn bước, thời hạn, hoặc nút Dừng.
- Lịch thread không phát lại được, ví dụ do phụ thuộc mạng: vẫn hiện trace, kèm thông báo.
- Dừng hoặc đóng panel: tắt hết tiến trình con mà extension đã mở.

## 8. Giới hạn đã biết

- Chạy từng dòng bằng GDB chậm, chỉ hợp với chương trình nhỏ.
- Dò deadlock không chứng minh được là không có deadlock.
- Semaphore, rwlock và lock tự viết bằng atomic chưa được điều khiển hay giải thích.
- Bản đầu giúp hiểu nền tảng và luyện phỏng vấn. Nó chưa gắn được vào codebase lớn như phần mềm trạm phát sóng; đó là việc của mode chuyên sâu.

## 9. Khi nào coi là xong

Bộ chương trình mẫu, mỗi mẫu có bản C, có thêm bản C++ khi phù hợp:

1. Mỗi lỗi ở mục 6 có ít nhất một mẫu bị lỗi và một mẫu đã sửa. Mẫu lỗi phải được nhận ra đúng; mẫu đã sửa không được báo nhầm.
2. Mẫu hai thread khóa hai mutex ngược thứ tự ra deadlock 20/20 lần chạy.
3. Ví dụ chủ đạo ở mục 1, có nguồn sự kiện để `epoll_wait` trả về mỗi vòng, cho thấy đúng thread tự chờ chính nó.
4. Echo server dùng `epoll` với hai client giả lập: hiện đúng fd, trạng thái sẵn sàng và số byte chưa đọc ở từng bước, và cho cùng thứ tự sự kiện 20/20 lần chạy.
5. Mẫu một thread 200 bước hiện hình đầu tiên trong 10 giây trên máy phát triển, không tính lượt ASan **[Đề xuất]**.
6. Một người đang học C, chưa được hướng dẫn, xem mẫu deadlock và nói lại được ai chờ ai; xem mẫu echo server và nói lại được vì sao `epoll_wait` trả về.

Kiểm thử tự động so trace của các mẫu với kết quả mong đợi, sau khi bỏ địa chỉ và giá trị thay đổi mỗi lần chạy.

## 10. Thứ tự làm và phần sau bản đầu [Đề xuất]

Bản đầu chỉ phát hành khi đủ cả ba phần, nhưng làm và kiểm thử lần lượt:

- **Bước 0:** thử điều khiển lịch nhiều thread và client giả lập cùng GDB, vì đây là phần rủi ro nhất. Không ổn thì xem lại thiết kế trước khi làm giao diện.
- **Bước 1:** bộ nhớ, tua từng bước, webview.
- **Bước 2:** thread, mutex, deadlock.
- **Bước 3:** fd, socket, `epoll`, client giả lập.

Sau bản đầu:

1. UDP, SCTP, `poll`, `io_uring`.
2. Race condition, lost wakeup, semaphore, rwlock.
3. **Mode chuyên sâu [Đã chốt là sẽ có]:** project nhiều file, gắn vào phiên debug, đọc chương trình đang treo.
4. Object C++: copy/move, `shared_ptr`, iterator, slicing.
5. Tích hợp công cụ khác theo phản hồi người dùng.

## 11. Để người làm tự quyết

Thư viện vẽ và framework webview, cách lưu trace gọn, cách GDB và thư viện báo hiệu cho nhau, thuật toán chọn lịch thread, bố cục và màu cụ thể (phải đọc được ở cả theme sáng, tối, và không chỉ dựa vào màu), tên extension.

Máy phát triển là Debian trên WSL2, có GCC 14.2, GDB 16.3, Node 22.23.2 và npm 10.9.8.

Đã thử nhanh ngày 2026-12-26 với ví dụ chủ đạo (một thread, code bỏ đi): GDB chạy từng dòng và đọc biến được cùng lúc với thư viện `LD_PRELOAD`; thư viện báo đúng dòng `lock` lần hai trước khi chương trình treo. Chưa thử điều khiển lịch nhiều thread và lượt AddressSanitizer.
