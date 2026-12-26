# Thread và deadlock (bước 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tua được chương trình nhiều thread, thấy ai giữ và ai chờ mutex nào, và tái hiện được deadlock lần nào cũng giống nhau.

**Architecture:** `libviz` thêm bộ điều khiển thread: mỗi lúc một thread chạy, chỉ đổi tại điểm đồng bộ, mọi lựa chọn được ghi thành "lịch". Lượt dò chạy chương trình không có GDB với nhiều lịch; lượt ghi phát lại lịch tìm được dưới GDB. Trace mở rộng bằng trường tùy chọn.

**Tech Stack:** như kế hoạch 01 (C11 cho `libviz`, Python trong GDB, TypeScript, vitest).

**Spec:** `docs/superpowers/specs/2026-12-26-cpp-memory-deadlock-visualizer-design.md` (mục 5, 6, 7, 9)

## Global Constraints

- Linux và WSL, x86-64, glibc, GCC ≥ 12.
- Lượt dò: tối đa 50 lịch hoặc 10 giây, tùy cái nào tới trước; mỗi lịch tối đa 2 giây, lịch bị cắt đếm riêng là "không kết thúc".
- Chương trình một thread chỉ chạy như trước: không có lượt dò.
- Cùng chương trình, cùng đầu vào thì ra cùng kết quả: không dùng thời gian hay số ngẫu nhiên không cố định để chọn lịch.
- Không chắc thì không kết luận. Không hứa rằng chương trình không có deadlock.
- Chữ cho người dùng là tiếng Việt, chỉ nằm trong `src/i18n/vi.ts`.
- Trace của kế hoạch 01 vẫn đọc được: chỉ thêm trường tùy chọn và giá trị `EndReason` mới.

## Review Focus

1. **Mutex đệ quy hoặc errorcheck khóa hai lần:** không được báo tự deadlock. → Task 1
2. **`std::thread`, lambda, `std::lock_guard`, `std::condition_variable`:** theo được như `pthread`. → Task 2
3. **Semaphore, rwlock, chờ bằng vòng lặp atomic:** không treo im lặng; nói rõ chưa hỗ trợ hoặc "không kết thúc". → Task 1, 3
4. **Thread `detach`, `pthread_exit`, `main` kết thúc khi thread khác còn chạy:** kết thúc bình thường, không báo "bị kẹt". → Task 1
5. **Nhiều thread chạy cùng một hàm:** mỗi bước ghi đúng thread. → Task 2

## Cấu trúc file

```
native/libviz/sched.c        bộ điều khiển thread, ghi và phát lại lịch
native/libviz/viz.h          thêm ABI trạng thái thread và lock
recorder/threads.py          đi theo thread đang giữ lượt, chụp trạng thái
src/search.ts                lượt dò nhiều lịch
src/detectors/locks.ts       ba detector mutex
webview/threads.ts           dựng và vẽ khung Threads
samples/threads/             mẫu lỗi và mẫu đã sửa
```

## Quyết định về bộ điều khiển thread

- Không làm gì cho tới lần `pthread_create` đầu tiên.
- **Điểm quyết định:** sau `pthread_create`; trước `mutex_lock`; sau `mutex_unlock`; `cond_wait/signal/broadcast`; `join`; thread kết thúc; `sleep/usleep/nanosleep/sched_yield`.
- **Lựa chọn** chỉ được ghi khi có từ 2 thread chạy được. Lịch là dãy số thread, truyền vào qua `VIZ_SCHEDULE`. Hết dãy thì giữ thread hiện tại nếu còn chạy được, không thì lấy số nhỏ nhất.
- **Condition variable** được mô phỏng: nhả mutex, đợi `signal`, khóa lại; không gọi `pthread_cond_wait` thật. `timedwait/clockwait` luôn được coi là có thể hết hạn.
- **Khóa lại mutex đang giữ:** gọi `pthread_mutex_trylock` thật để biết loại. Trả 0 là đệ quy, `EDEADLK` là errorcheck, `EBUSY` là tự deadlock.
- **`trylock`** không bao giờ chờ. `sem_wait` và `rwlock` thử bằng bản `try*`, không được thì nhường lượt; đánh dấu "dùng công cụ chưa hỗ trợ".
- `alloc.c` phải gọi mutex thật qua `dlsym(RTLD_NEXT, …)`, không đi qua bộ điều khiển. Số thread trong sự kiện cấp phát dùng chung nguồn với bộ điều khiển.
- **Kết cục** ghi ra file `VIZ_RESULT` dạng một dòng JSON.

---

### Task 1: Bộ điều khiển thread trong `libviz`

**Files:**
- Create: `native/libviz/sched.c`
- Modify: `native/libviz/viz.h`, `native/libviz/alloc.c`
- Test: `test/native/sched.test.ts`, `test/native/sched/*.c`

**Interfaces:**
- Produces: biến môi trường `VIZ_SCHEDULE="1,2,1"`, `VIZ_RESULT=<file>`, và ABI cho GDB:

```c
enum { VIZ_T_UNUSED, VIZ_T_READY, VIZ_T_MUTEX, VIZ_T_COND, VIZ_T_JOIN, VIZ_T_OTHER, VIZ_T_DONE };
struct viz_thread { uint32_t state, target_thread; uint64_t waits_on; };   /* 16 byte */
struct viz_lock { uint64_t addr; int32_t owner; uint32_t depth; };         /* 16 byte, owner -1 là rảnh */
extern struct viz_thread viz_threads[64];  extern uint32_t viz_thread_count;
extern struct viz_lock viz_locks[256];     extern uint32_t viz_lock_count;
extern uint32_t viz_current;  extern void *viz_entry;
void viz_switched(uint32_t thread);   /* thread vừa nhận lượt tự gọi */
void viz_blocked(uint32_t outcome);   /* 1 = deadlock, 2 = bị kẹt */
```

```json
{"outcome":"done|deadlock|stuck|no-progress","schedule":[1,2],"threads":3,"unsupported":false,
 "waits":[{"thread":1,"kind":"mutex","addr":"0x..","owner":2}]}
```

Quyết định: **deadlock** là vòng trong đồ thị chờ (mutex → chủ, `join` → đích). **Bị kẹt** là không thread nào chạy được mà không có vòng. Một thread giám sát không tham gia lịch ghi `no-progress` khi còn ≥2 thread mà 1,5 giây không có điểm quyết định nào. Quá 64 thread hoặc 256 mutex thì tắt điều khiển và đặt `unsupported`.

- [ ] **Step 1: Test** (chạy trực tiếp với `LD_PRELOAD`, không GDB), mỗi test một chương trình C nhỏ:
  - `finds AB-BA with a given schedule`: `outcome:"deadlock"`, hai `waits` trỏ vào nhau
  - `same schedule gives the same result 20 times`
  - `default schedule finishes the AB-BA program`
  - `reports self-deadlock on relock` (một phần tử trong `waits`, `owner` bằng chính nó)
  - `does not report recursive or errorcheck relock`
  - `reports stuck when the lock owner has exited` → `"stuck"`
  - `producer and consumer finish with a condition variable`
  - `join, detach, pthread_exit and main returning early all end with done`
  - `semaphore and rwlock programs finish and set unsupported`
  - `spinning on an atomic flag gives no-progress`
  - `single-threaded program writes threads 1`
  - các test cấp phát của kế hoạch 01 vẫn qua
- [ ] **Step 2:** `npx vitest run test/native` → FAIL.
- [ ] **Step 3:** Cài `sched.c` bằng futex như `spikes/sched/sched.c` (viết lại, không chép code thử). → PASS.
- [ ] **Step 4:** Commit `feat: schedule threads in libviz and detect wait cycles`.

---

### Task 2: Lượt ghi đi theo nhiều thread (điểm dừng)

**Files:**
- Create: `recorder/threads.py`
- Modify: `recorder/record.py`, `recorder/values.py`, `src/record.ts`, `src/trace/types.ts`
- Test: `test/threads.test.ts`

**Interfaces:**
- Consumes: ABI của Task 1.
- Produces:

```ts
export interface LockState { id: string; name: string; owner: number | null }
export interface ThreadState {
  id: number; state: 'running' | 'ready' | 'mutex' | 'cond' | 'join' | 'other' | 'done';
  waitsOn?: string;          // LockState.id
  joins?: number;
  holds: string[];           // LockState.id
  frames: Frame[];           // rỗng khi done
}
// Step thêm: threads?: ThreadState[]; locks?: LockState[]   (chỉ khi đã tạo thread)
//   Step.thread là thread đang chạy; Step.frames là stack của nó
// EndReason thêm: 'deadlock' | 'stuck'
export interface RecordOptions { /* như cũ */ schedule?: number[] }
```

Quyết định:
- Breakpoint ở `viz_switched` và `viz_blocked`. Sau khi đổi lượt: nếu thread có frame người dùng thì đặt breakpoint tạm **riêng cho thread đó** ở frame gần nhất; thread mới chưa có frame người dùng thì đặt breakpoint tạm riêng cho nó ở **mọi hàm của file nguồn** (nhờ vậy `std::thread` và lambda cũng theo được).
- `skip -gfi` thư mục `native/libviz` để `step` không đi vào thư viện.
- Tên mutex: tên biến toàn cục hoặc `biến.trường` nếu địa chỉ nằm trong biến đã biết, không thì `mutex 1`, `mutex 2` theo thứ tự xuất hiện.
- Stack của thread không chạy được ghi lại, dùng chung giới hạn phần tử mỗi bước. Phạm vi stack lấy theo `sp` của từng thread trong `/proc/<pid>/maps`.
- `lineStart` giữ nguyên nghĩa; `stepForOccurrence` không dùng cho chương trình nhiều thread.

- [ ] **Step 1: Test:**
  - `records both threads with locks held and awaited` (AB-BA, lịch cho trước): bước cuối có hai thread `mutex`, `waitsOn` chéo nhau, `name` là `m1`, `m2`; `end.reason:'deadlock'`
  - `replays the same trace 20 times`: dãy `thread:line` giống hệt
  - `keeps threads apart in a shared function`: hai thread cùng chạy `worker(int id)`, mỗi bước `id` khớp `thread`
  - `follows std::thread with a lambda and lock_guard`
  - `follows a condition variable handoff`
  - `shows the self-deadlock of the job-ad loop`: ví dụ `cell_lock` ở mục 1 của thiết kế, có `eventfd` để `epoll_wait` trả về
  - `single-threaded traces have no threads field`
- [ ] **Step 2:** `npx vitest run test/threads.test.ts` → FAIL.
- [ ] **Step 3:** Cài đặt → PASS; chạy lại `test/record.test.ts`, `test/values.test.ts`, `test/review.test.ts`.
- [ ] **Step 4:** Commit `feat: record every thread and its locks`.
- [ ] **Step 5: DỪNG nếu** phát lại không giống 20/20, hoặc không theo được `std::thread`. Báo chủ dự án trước khi làm tiếp.

---

### Task 3: Lượt dò deadlock

**Files:**
- Create: `src/search.ts`
- Modify: `src/pipeline.ts`, `src/panel.ts`, `src/messages.ts`
- Test: `test/search.test.ts`, `test/pipeline.test.ts`

**Interfaces:**
- Consumes: `VIZ_SCHEDULE`, `VIZ_RESULT`, `run`, `record({schedule})`.
- Produces:

```ts
export interface SearchResult { outcome: 'deadlock' | 'stuck' | 'none' | 'single-thread'; schedule: number[];
  tried: number; unfinished: number; unsupported: boolean }
export function searchSchedules(o: { binary: string; libviz: string; workDir: string; source: string;
  args: string[]; stdin: string; signal?: AbortSignal; maxSchedules?: number; budgetMs?: number }): Promise<SearchResult>
// VisualizeResult ok thêm: search?: SearchResult
```

Quyết định:
- Chỉ dò khi file chạy có import `pthread_create` (`nm -D`).
- Thứ tự lịch cố định: (1) mặc định; (2) đổi lượt xoay vòng ở mọi điểm quyết định; (3) các lịch sinh bằng PRNG với seed 1, 2, 3… Thư viện nhận `VIZ_SEED` và trả lại dãy đã chọn để phát lại.
- Dừng ở lịch đầu tiên ra `deadlock`. Chỉ có `stuck` thì giữ lịch `stuck` đầu tiên và dò tiếp tìm deadlock.
- Không tìm thấy gì thì ghi bằng lịch mặc định.
- `recordOnly` bỏ lượt dò. Lượt ASan bị bỏ khi kết cục là `deadlock` hoặc `stuck`.
- Câu cảnh báo lần đầu nói rõ chương trình nhiều thread có thể chạy tới 50 lần.

- [ ] **Step 1: Test:**
  - `finds the AB-BA deadlock 20 out of 20 times`
  - `finds a three-thread cycle`
  - `reports none and how many were tried for a correct program`
  - `counts a schedule that never ends as unfinished and stays within 10 seconds`
  - `skips the search for single-threaded programs`
  - `can be cancelled`
  - `pipeline replays the found schedule`: `trace.end.reason:'deadlock'`
- [ ] **Step 2:** `npx vitest run test/search.test.ts test/pipeline.test.ts` → FAIL.
- [ ] **Step 3:** Cài đặt → PASS.
- [ ] **Step 4:** Commit `feat: search thread schedules for deadlocks`.

---

### Task 4: Detector và lời giải thích

**Files:**
- Create: `src/detectors/locks.ts`
- Modify: `src/detectors/index.ts`, `src/detectors/types.ts`, `src/i18n/vi.ts`
- Test: `test/detectors.test.ts`

**Interfaces:**
- Consumes: `Step.threads`, `Step.locks`, `End.reason`.
- Produces: `FindingId` thêm `'deadlock' | 'self-deadlock' | 'exit-holding-lock'`; `params.cycle` dạng `"1:m1>2:m2"` (thread:mutex đang chờ).

| id | what | cause | fix |
|---|---|---|---|
| deadlock | Các thread đang chờ nhau thành vòng, không thread nào đi tiếp được. | Mỗi mục: "Thread {a} giữ {x}, chờ {y} do thread {b} giữ." | Khóa các mutex theo cùng một thứ tự ở mọi nơi, hoặc dùng `std::scoped_lock`. |
| self-deadlock | Thread {a} chờ chính mutex nó đang giữ. | Dòng {line} khóa `{m}` lần nữa khi chưa mở. | Gọi unlock trước khi khóa lại; kiểm tra mọi nhánh và vòng lặp đều mở khóa. |
| exit-holding-lock | Thread {a} kết thúc khi còn giữ `{m}`. | Thread {b} chờ `{m}` mãi. | Mở khóa trên mọi đường thoát; trong C++ dùng `std::lock_guard`. |

Quy tắc: `exit-holding-lock` cũng báo dạng `note` khi thread thoát còn giữ khóa mà chưa ai chờ. Kết cục "bị kẹt" không có vòng và không do chủ lock đã thoát thì không có finding; câu kết thúc liệt kê ai chờ gì.

- [ ] **Step 1: Test** bằng trace viết tay: mỗi id một trường hợp phát hiện và một trường hợp không báo; chờ condition variable mãi không sinh finding; câu kết thúc của `deadlock` và `stuck`.
- [ ] **Step 2:** `npx vitest run test/detectors.test.ts` → FAIL. Cài đặt → PASS.
- [ ] **Step 3:** Commit `feat: explain deadlocks`.

---

### Task 5: Khung Threads

**Files:**
- Create: `webview/threads.ts`
- Modify: `webview/model.ts`, `webview/render.ts`, `webview/style.css`, `src/i18n/vi.ts`
- Test: `test/webview/threads.test.ts`

**Interfaces:**
- Consumes: `ThreadState`, `LockState`, `SearchResult`.
- Produces: `ViewModel` thêm `threads: ThreadView[]; cycle: string[] | null; searchNote: string | null`.

Quyết định:
- Khung Threads nằm trên hình bộ nhớ: mỗi thread một thẻ ghi trạng thái bằng chữ, mutex đang giữ, mutex đang chờ. Thread đang chạy có nhãn "đang chạy".
- Khi có vòng chờ, vẽ chuỗi `Thread 1 → chờ → m2 → giữ bởi → Thread 2 → … → Thread 1`.
- Stack chia theo thread; thread đang chạy mở, thread khác thu gọn, bấm để mở.
- Dòng "Sắp chạy" ghi kèm thread.
- `searchNote`: "Đã thử {n} thứ tự chạy, không thấy deadlock. Điều này không chứng minh chương trình không thể deadlock." kèm số "không kết thúc" và cảnh báo công cụ chưa hỗ trợ.
- Chương trình một thread: giao diện y như cũ.

- [ ] **Step 1: Test:** trạng thái có chữ; vòng chờ đúng thứ tự; tự deadlock là vòng một thread; một thread thì không có khung Threads; tên mutex đi qua `textContent`.
- [ ] **Step 2:** `npx vitest run test/webview` → FAIL. Cài đặt → PASS.
- [ ] **Step 3:** Chụp màn hình mẫu AB-BA ở theme sáng và tối, tự xem lại.
- [ ] **Step 4:** Commit `feat: show threads and the wait cycle`.

---

### Task 6: Mẫu, nghiệm thu, đóng gói

**Files:**
- Create: `samples/threads/{abba,self_lock,exit_holding,three_way}_{bad,fixed}.c`, `abba_{bad,fixed}.cpp`, `test/acceptance-threads.test.ts`
- Modify: `README.md`, `package.json` (0.2.0)

- [ ] **Step 1: Test nghiệm thu:** mỗi mẫu `_bad` ra đúng một `error` với `id` mong đợi; mỗi mẫu `_fixed` không có `error` và chạy tới `exit`; `abba_bad.c` ra deadlock 20/20 lần qua `visualize`.
- [ ] **Step 2:** `npm test && npm run test:vscode` → PASS.
- [ ] **Step 3:** README: cách dùng và giới hạn (semaphore, rwlock, atomic, chỉ thử một số thứ tự chạy).
- [ ] **Step 4:** Đóng gói `.vsix` 0.2.0. Commit `feat: add thread samples`.
- [ ] **Step 5: Chủ dự án dùng thử** `abba_bad.c` và ví dụ `cell_lock`.
