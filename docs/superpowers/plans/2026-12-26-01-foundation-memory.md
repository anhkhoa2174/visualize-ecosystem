# Nền tảng và bộ nhớ (bước 0 + bước 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Xác nhận phần rủi ro nhất của thiết kế, rồi làm một VS Code extension dùng được: bấm nút trên file C/C++, tua từng bước, xem stack/heap/pointer và lời giải thích lỗi bộ nhớ.

**Architecture:** Extension build file bằng GCC, chạy dưới GDB với script Python và thư viện `libviz.so` nạp qua `LD_PRELOAD`, ghi ra trace JSONL. Một lượt AddressSanitizer riêng bổ sung lỗi bộ nhớ. Detector và webview chỉ đọc trace, không biết tới GDB.

**Tech Stack:** TypeScript, esbuild, vitest + jsdom, webview TypeScript thuần + SVG, Python trong GDB, C11 cho `libviz`.

**Spec:** `docs/superpowers/specs/2026-12-26-cpp-memory-deadlock-visualizer-design.md`

## Lộ trình

| Kế hoạch | Nội dung | Trạng thái |
|---|---|---|
| **01 (file này)** | Bước 0: thử nghiệm rủi ro. Bước 1: bộ nhớ | chi tiết |
| 02 | Bước 2: thread, mutex, deadlock | viết chi tiết sau Task 1 |
| 03 | Bước 3: fd, socket, `epoll`, client giả lập | viết chi tiết sau Task 1 |

Kế hoạch 02 và 03 phụ thuộc cách điều khiển thread mà Task 1 chứng minh được, nên chưa viết chi tiết. Phạm vi của chúng ở cuối file. Bản đầu chỉ phát hành khi xong cả ba.

## Global Constraints

- Chỉ Linux và WSL, x86-64, glibc. GCC tối thiểu 12 (cần `-ftrivial-auto-var-init`).
- Cờ build: `-g3 -O0 -fno-omit-frame-pointer -pthread -ftrivial-auto-var-init=pattern`.
- File build nằm trong thư mục tạm, không ghi vào project của người dùng.
- Giới hạn mặc định 1.000 bước; thời hạn lượt ghi 60 giây. Cả hai chỉnh được.
- Không gửi gì ra mạng. Không thu thập dữ liệu sử dụng. Không tự cài phần mềm.
- Không chắc thì không kết luận: detector trả về rỗng thay vì đoán.
- Chữ hiện cho người dùng là tiếng Việt, chỉ nằm trong `src/i18n/vi.ts`.
- Hình đọc được ở theme sáng và tối, không chỉ dựa vào màu.
- Gọi tiến trình bằng mảng tham số, không ghép chuỗi shell.

## Review Focus

1. **Đường dẫn có dấu cách và tiếng Việt** (`Bài tập 1/con trỏ.c`): build và ghi bình thường. → Task 3, 5
2. **Chương trình đọc `scanf`:** nhận dữ liệu từ ô nhập; hết dữ liệu thì gặp EOF, không treo. → Task 5
3. **Chương trình không bao giờ xong** (`while(1);`, `sleep(1000)`): dừng đúng hạn, giữ các bước đã ghi, không để sót tiến trình. → Task 5
4. **Dữ liệu vòng hoặc rất lớn** (danh sách liên kết vòng, mảng một triệu phần tử): trace có giới hạn, hình vẫn hiện. → Task 6, 9
5. **File chưa lưu hoặc sửa sau khi chạy:** lưu trước khi build; sửa sau đó thì báo hình đã cũ. → Task 10

## Cấu trúc file

```
package.json  tsconfig.json  esbuild.mjs  vitest.config.ts
native/libviz/viz.h          ABI sự kiện, hằng số mẫu byte
native/libviz/alloc.c        theo dõi malloc/free/new/delete
recorder/record.py           vòng lặp step, ghi trace
recorder/values.py           giá trị GDB → JSON
recorder/heap.py             bảng vùng nhớ từ sự kiện libviz
recorder/asan_hits.py        đếm lần chạy của dòng lỗi
src/trace/types.ts  src/trace/parse.ts
src/toolchain.ts  src/build.ts  src/process.ts
src/record.ts  src/asan.ts  src/pipeline.ts
src/detectors/{index,types,nullDeref,dangling,asanMemory,doubleFree,leak,returnLocal}.ts
src/i18n/vi.ts
src/extension.ts  src/panel.ts
webview/{main,model,render}.ts  webview/style.css
samples/memory/*.c, *.cpp    mẫu lỗi và mẫu đã sửa
test/                        cùng tên module, đuôi .test.ts
```

`libviz.so` được build trên máy người dùng bằng GCC có sẵn, lưu trong global storage của extension, tên chứa hash mã nguồn và phiên bản GCC.

---

### Task 1: Thử nghiệm rủi ro (điểm dừng)

Code trong `spikes/` là code bỏ đi, không được import từ phần chính.

**Files:**
- Create: `.gitignore`, `spikes/sched/{sched.c,abba.c,run.py,check.sh}`, `spikes/client/{echo.c,client.py,check.sh}`, `spikes/RESULT.md`

**Interfaces:**
- Produces: `spikes/RESULT.md` ghi cơ chế nhường lượt, cách GDB đi theo thread đang giữ lượt, số liệu đo. Kế hoạch 02 và 03 dựa vào đó.

- [ ] **Step 1:** `git init`, `.gitignore` gồm `node_modules/ dist/ out/ *.vsix .vscode-test/`. Commit thiết kế và kế hoạch.
- [ ] **Step 2:** Viết `abba.c`: thread A khóa `m1` rồi `m2`, thread B khóa `m2` rồi `m1`, không có `sleep`.
- [ ] **Step 3:** Viết `sched.c` (`LD_PRELOAD`): một lượt chạy duy nhất giữa các thread, dùng futex. Nhường lượt trước mỗi `pthread_mutex_lock` theo dãy số trong biến môi trường `VIZ_SCHEDULE` (ví dụ `0,1,0,1`). Thread sắp chờ nhường lượt. Có vòng chờ thì gọi `viz_deadlock()`. Đổi lượt thì gọi `viz_switched(int thread)`, hai hàm này là chỗ GDB đặt breakpoint.
- [ ] **Step 4:** Viết `run.py` cho GDB: `step` thread đang giữ lượt, in `thread:line`, chuyển thread khi gặp `viz_switched`, dừng ở `viz_deadlock`.
- [ ] **Step 5:** Chạy `spikes/sched/check.sh`: 20 lần cùng một lịch dưới GDB.
  Đạt khi: 20/20 lần tới `viz_deadlock` và 20 dãy `thread:line` giống hệt nhau.
- [ ] **Step 6:** Viết `echo.c` (server `epoll` một thread, non-blocking) và `client.py` chạy hai client theo kịch bản: 1 kết nối, 2 kết nối, 1 gửi `a\n`, 2 gửi `b\n`, 1 đóng, 2 đóng. Hành động kế chỉ chạy khi server đang chờ trong `epoll_wait`.
- [ ] **Step 7:** Chạy `spikes/client/check.sh`: 20 lần dưới GDB.
  Đạt khi: 20/20 lần cùng một dãy sự kiện `epoll_wait`, không lần nào treo quá 10 giây.
- [ ] **Step 8:** Ghi `spikes/RESULT.md`, commit `spike: verify thread scheduling and simulated client under gdb`.
- [ ] **Step 9: DỪNG.** Báo kết quả cho chủ dự án. Một trong hai phần không đạt thì xem lại thiết kế trước khi làm Task 2.

---

### Task 2: Khung project và định dạng trace

**Files:**
- Create: `package.json`, `tsconfig.json`, `esbuild.mjs`, `vitest.config.ts`, `src/trace/types.ts`, `src/trace/parse.ts`
- Test: `test/trace/parse.test.ts`

**Interfaces:**
- Produces: `parseTrace(jsonl: string): Trace` và các kiểu sau. Python ghi đúng các tên này.

```ts
export interface Trace { header: Header; steps: Step[]; end: End }
export interface Header { kind: 'header'; version: 1; source: string; language: 'c' | 'cpp'; args: string[]; maxSteps: number }
export interface Step {
  kind: 'step'; index: number; thread: number; line: number; func: string;
  lineStart: boolean;          // pc ở đầu dòng; dùng để đếm số lần chạy dòng
  frames: Frame[];             // [0] là frame trong cùng
  heap: HeapBlock[]; stdout: string;   // stdout: phần mới kể từ bước trước
}
export interface Frame { id: string; func: string; line: number; vars: Variable[] }
export interface Variable { name: string; type: string; addr: string | null; state: 'ok' | 'uninitialized' | 'unreadable'; value: Value | null }
export type PointerStatus = 'null' | 'valid' | 'freed' | 'dead-frame' | 'unknown';
export type Value =
  | { kind: 'scalar'; text: string }
  | { kind: 'pointer'; addr: string; status: PointerStatus; blockId?: number; offset?: number; text?: string }
  | { kind: 'struct'; fields: Variable[] }
  | { kind: 'array'; items: Value[]; total: number }
  | { kind: 'raw'; text: string };
export interface HeapBlock { id: number; addr: string; size: number; state: 'live' | 'freed'; allocLine: number; freeLine?: number; type?: string; value: Value | null }
export type EndReason = 'exit' | 'signal' | 'double-free' | 'step-limit' | 'timeout' | 'stopped';
export interface End { kind: 'end'; reason: EndReason; exitCode?: number; signal?: string; line?: number }
```

- [ ] **Step 1: Test lỗi trước.** Các test:
  - `parses header, steps and end`
  - `treats a missing end line as stopped`: `end` là `{kind:'end', reason:'stopped'}`
  - `ignores a truncated last line`: tiến trình bị dừng giữa lúc ghi, các bước trước vẫn còn
  - `rejects an unknown version`: `version: 2` thì throw thông báo chứa `version 2`
- [ ] **Step 2:** `npx vitest run test/trace` → FAIL.
- [ ] **Step 3:** Tạo khung project (script `build`, `test`, `typecheck`; `engines.vscode` là `^1.90.0`) và cài `parseTrace`.
- [ ] **Step 4:** `npm run typecheck && npx vitest run test/trace` → PASS.
- [ ] **Step 5:** Commit `feat: add trace format and parser`.

---

### Task 3: Kiểm tra công cụ và build

**Files:**
- Create: `src/process.ts`, `src/toolchain.ts`, `src/build.ts`
- Test: `test/toolchain.test.ts`, `test/build.test.ts`

**Interfaces:**
- Produces:

```ts
// process.ts
export interface RunResult { code: number | null; signal: string | null; stdout: string; stderr: string; timedOut: boolean }
export function run(cmd: string, args: string[], opts?: { cwd?: string; env?: NodeJS.ProcessEnv; stdin?: string; timeoutMs?: number; signal?: AbortSignal }): Promise<RunResult>
// toolchain.ts
export type Problem = 'missing-gcc' | 'missing-g++' | 'missing-gdb' | 'old-gcc' | 'gdb-no-python' | 'unsupported-platform'
export function checkToolchain(language: 'c' | 'cpp', exec?: typeof run): Promise<Problem[]>
export function installCommand(problems: Problem[], osRelease: string): string | null
// build.ts
export interface CompilerDiagnostic { file: string; line: number; column: number; severity: 'error' | 'warning'; message: string; flag?: string }
export interface BuildResult { ok: boolean; binary: string; diagnostics: CompilerDiagnostic[] }
export function buildProgram(o: { source: string; outDir: string; extraFlags: string[]; sanitize: boolean }): Promise<BuildResult>
export function buildLibviz(o: { nativeDir: string; cacheDir: string }): Promise<string>   // đường dẫn .so
```

- [ ] **Step 1: Test `toolchain`:** GCC 11 → `old-gcc`; thiếu GDB trên Debian → `sudo apt install -y gdb`; Fedora dùng `sudo dnf install -y`; distro lạ → `null`.
- [ ] **Step 2: Test `build`:**
  - `builds from a path with spaces and Vietnamese letters`: file `Bài tập 1/con trỏ.c` → `ok: true`
  - `reports errors with position`: thiếu `;` → có `severity:'error'` đúng dòng, `ok: false`
  - `keeps warning flags`: `return &x;` → `flag === '-Wreturn-local-addr'`
  - `writes nothing next to the source`: thư mục nguồn không có file mới
- [ ] **Step 3:** `npx vitest run test/toolchain.test.ts test/build.test.ts` → FAIL.
- [ ] **Step 4:** Cài đặt. Chẩn đoán lấy bằng `-fdiagnostics-format=json`, luôn thêm `-Wall`. `sanitize` thêm `-fsanitize=address`. `run` tạo process group riêng, hết hạn hoặc bị hủy thì `SIGKILL` cả group.
- [ ] **Step 5:** Chạy lại → PASS. Commit `feat: check toolchain and build programs`.

---

### Task 4: `libviz` theo dõi cấp phát

**Files:**
- Create: `native/libviz/viz.h`, `native/libviz/alloc.c`
- Test: `test/native/alloc.test.ts`, `test/native/alloc_probe.c`

**Interfaces:**
- Produces: ABI để GDB đọc trực tiếp từ bộ nhớ.

```c
enum { VIZ_ALLOC = 1, VIZ_FREE = 2 };
struct viz_event { uint32_t kind, thread; uint64_t block_id, addr, size, caller; };  // 40 byte
extern struct viz_event viz_events[65536];     // vòng tròn, chỉ số = count % 65536
extern uint64_t viz_event_count;
void viz_double_free(void *p);                 // noinline, GDB đặt breakpoint
#define VIZ_FILL_NEW   0xFE                    // trùng mẫu của -ftrivial-auto-var-init=pattern
#define VIZ_FILL_FREED 0xFD
```

Quyết định:
- Chặn `malloc calloc realloc free strdup strndup posix_memalign aligned_alloc` và mọi dạng `operator new/delete`.
- Chỉ phát sự kiện khi lời gọi đến từ file chạy chính, hoặc đi qua `operator new`. Nhờ vậy buffer của `printf` không hiện lên hình.
- `realloc` luôn cấp vùng mới, chép, rồi free vùng cũ.
- Vùng đã free được ghi đè `0xFD` và giữ lại tới tổng 64 MiB, cũ nhất ra trước.
- Double free: gọi `viz_double_free`, rồi `abort()`. Con trỏ không quen thì chuyển cho `free` thật.
- Bảng quản lý nằm ngoài vùng nhớ người dùng. `dlsym` gọi `calloc` lúc khởi động được phục vụ từ buffer tĩnh.
- Constructor đặt `stdout` không đệm, để output khớp từng bước và không mất khi crash.

- [ ] **Step 1: Test.** `alloc_probe.c` tự tìm `viz_events` bằng `dlsym` và in sự kiện. Kiểm tra:
  - `malloc(20)` rồi `free` → một ALLOC size 20, một FREE cùng `block_id`
  - byte sau `malloc` là `0xFE`, sau `calloc` là `0`, sau `free` là `0xFD`
  - free rồi malloc cùng cỡ → địa chỉ khác
  - `realloc` giữ nội dung cũ, phát ALLOC mới và FREE cũ
  - `printf` lần đầu không phát sự kiện
  - double free → kết thúc bằng `SIGABRT`
- [ ] **Step 2:** `npx vitest run test/native` → FAIL.
- [ ] **Step 3:** Cài `alloc.c`, build bằng `-std=gnu11 -O2 -g -shared -fPIC`. → PASS.
- [ ] **Step 4:** Commit `feat: track allocations with a preload library`.

---

### Task 5: Lượt ghi: bước, frame, output, giới hạn

**Files:**
- Create: `recorder/record.py`, `src/record.ts`
- Test: `test/record.test.ts`

**Interfaces:**
- Consumes: `buildProgram`, `buildLibviz`, `run`, `parseTrace`.
- Produces:

```ts
export interface RecordOptions { source: string; binary: string; libviz: string; workDir: string; args: string[]; stdin: string; maxSteps: number; timeoutMs: number; signal?: AbortSignal }
export function record(o: RecordOptions): Promise<Trace>
```

Quyết định, đã thử trên GDB 16.3:
- Gọi `gdb -nx -q -batch -x record.py`, cấu hình truyền qua file JSON có đường dẫn trong biến `VIZ_CONFIG`.
- `set exec-wrapper env LD_PRELOAD=...`; tham số và đường dẫn đi qua `shlex.quote`; stdin/stdout nối vào file bằng chuyển hướng trong `run`.
- Dùng `step` cùng `skip -gfi /usr/include/*`. Dừng ở file khác file nguồn thì `finish`.
- `lineStart` là `frame.find_sal().pc == frame.pc()`.
- Ghi và `flush` từng dòng JSONL, để dừng giữa chừng vẫn dùng được.
- `End.reason` là `timeout` hoặc `stopped` do TypeScript điền khi nó đã giết GDB.
- Bước này chỉ ghi biến dạng `raw`; Task 6 thay bằng giá trị có cấu trúc.
- Chương trình tạo thread: chỉ theo thread chính cho tới kế hoạch 02.

- [ ] **Step 1: Test:**
  - `records every line of a loop`: vòng `for` ba lần → dòng thân có đúng 3 bước `lineStart`
  - `records nested calls`: đệ quy `fact(3)` → sâu nhất 4 frame, `id` mỗi frame giữ nguyên qua các bước
  - `attaches output to the step that printed it`
  - `feeds stdin and reaches EOF`: `scanf` hai lần, stdin `5\n` → lần hai trả về EOF, `reason:'exit'`
  - `stops at the step limit`: `maxSteps: 50` → 50 bước, `reason:'step-limit'`
  - `keeps steps after a crash`: ghi vào NULL → `reason:'signal'`, `signal:'SIGSEGV'`, `line` đúng dòng lỗi
  - `times out in a blocking call`: `sleep(1000)`, `timeoutMs: 3000` → `reason:'timeout'`, còn các bước trước, không còn tiến trình con
  - `can be stopped`: hủy bằng `AbortSignal` → `reason:'stopped'`
  - `works in a path with spaces and Vietnamese letters`
  - `passes arguments unchanged`: `["a b'c", "$HOME"]`
- [ ] **Step 2:** `npx vitest run test/record.test.ts` → FAIL.
- [ ] **Step 3:** Cài đặt → PASS.
- [ ] **Step 4:** Commit `feat: record program steps with gdb`.

---

### Task 6: Giá trị, pointer và heap

**Files:**
- Create: `recorder/values.py`, `recorder/heap.py`
- Modify: `recorder/record.py`
- Test: `test/values.test.ts`

**Interfaces:**
- Consumes: ABI của Task 4, `record()` của Task 5.
- Produces: `Variable`, `Value`, `HeapBlock` điền đủ như Task 2. Trong Python: `convert(value: gdb.Value, ctx: Context) -> dict`, `HeapTable.update(line: int) -> None`, `HeapTable.find(addr: int) -> tuple[Block, int] | None`.

Quy tắc:
- **Chưa khởi tạo:** dòng khai báo ≥ dòng hiện tại trong frame trong cùng, hoặc mọi byte là `0xFE` và kích thước ≥ 4. Kiểu nhỏ hơn 4 byte chỉ dùng điều kiện đầu. Tham số hàm luôn là `ok`.
- **Trạng thái pointer:** 0 → `null`; trong vùng heap → `valid`/`freed` kèm `blockId`, `offset`; trong stack và thấp hơn `rsp - 128` → `dead-frame`; trỏ tới biến đang sống hoặc biến toàn cục → `valid`; còn lại → `unknown`. Một biến pointer đã là `dead-frame` thì giữ vậy cho tới khi giá trị của nó đổi.
- **Kiểu của vùng heap:** lấy từ pointer có kiểu cụ thể trỏ vào đầu vùng. Chưa có thì `value` là `null`; hình hiện kích thước. Kiểu đã biết được nhớ cho tới khi vùng bị free. Vùng `freed` luôn có `value: null`.
- **`allocLine`, `freeLine`** là dòng của bước đang chạy khi sự kiện xuất hiện.
- **Giới hạn mỗi bước:** 100 phần tử mỗi mảng (`total` giữ số thật), 500 vùng heap, sâu 6 cấp struct, chuỗi 200 ký tự. Pointer không bao giờ được đi theo đệ quy; heap là danh sách phẳng, nên dữ liệu vòng không gây lặp.
- `char*` có thêm `text`; byte không phải UTF-8 viết dạng `\xNN`.
- STL qua pretty-printer của libstdc++: chuỗi thành `scalar`, container thành `array`, map thành `array` gồm struct `key`/`value`. Printer lỗi thì dùng `raw`.
- Đọc bộ nhớ lỗi → `state:'unreadable'`, phần còn lại vẫn ghi.
- Biến toàn cục của file nguồn nằm trong một frame cuối danh sách, `func: '(global)'`.

- [ ] **Step 1: Test:**
  - `links two pointers to one block`: `p`, `q` cùng `blockId`
  - `marks both as freed after free`: cả hai `status:'freed'`, block `state:'freed'`, `value:null`
  - `marks variables before and after assignment`: `int x; ... x = 3;` → `uninitialized` rồi `ok` với `3`
  - `keeps interior offsets`: `a + 2` trên `int[5]` → `offset: 8`
  - `flags a pointer to a finished frame`: `int *p=&x; return p;` → `dead-frame`, vẫn vậy sau một lời gọi hàm khác
  - `handles a cyclic list`: hai node trỏ nhau → hai block, trace dưới 1 MB
  - `caps a million-element array`: 100 `items`, `total: 1000000`
  - `shows std::vector, std::string and std::map by content`
  - `escapes invalid UTF-8`
  - `falls back to raw for unreadable data without losing other variables`
- [ ] **Step 2:** `npx vitest run test/values.test.ts` → FAIL.
- [ ] **Step 3:** Cài đặt → PASS. Chạy lại `test/record.test.ts` → PASS.
- [ ] **Step 4:** Commit `feat: record pointers, heap blocks and structured values`.

---

### Task 7: Lượt AddressSanitizer

**Files:**
- Create: `src/asan.ts`, `recorder/asan_hits.py`
- Test: `test/asan.test.ts`

**Interfaces:**
- Consumes: `buildProgram({sanitize: true})`, `run`.
- Produces:

```ts
export type AsanKind = 'use-after-free' | 'heap-overflow' | 'stack-overflow-write' | 'global-overflow' | 'stack-use-after-return' | 'double-free' | 'other'
export interface AsanReport { kind: AsanKind; access: 'read' | 'write' | null; line: number; occurrence: number | null; allocLine: number | null; freeLine: number | null; variable: string | null; offsetText: string | null }
export interface LeakReport { leaks: { bytes: number; count: number; allocLine: number }[] }
export interface MemoryCheck { error: AsanReport | null; leaks: LeakReport | null; completed: boolean }
export function parseAsan(stderr: string, source: string): { error: AsanReport | null; leaks: LeakReport | null }
export function checkMemory(o: { source: string; binary: string; workDir: string; args: string[]; stdin: string; timeoutMs: number; signal?: AbortSignal }): Promise<MemoryCheck>
```

Quyết định:
- Lượt 1 chạy trực tiếp với `ASAN_OPTIONS=detect_leaks=1:detect_stack_use_after_return=1`.
- Có lỗi thì lượt 2 chạy dưới GDB với `detect_leaks=0`: breakpoint ở dòng lỗi có `ignore_count` lớn, dừng ở `__asan::ReportGenericError` hoặc `__asan::ReportDoubleFree`, đọc `hit_count` làm `occurrence`. Lượt này trục trặc thì `occurrence: null`.
- Dòng lấy từ frame đầu tiên thuộc file nguồn. Không có frame nào thì `kind:'other'`.
- Hết hạn thì `completed: false`, không kết luận gì về leak.

- [ ] **Step 1: Test:**
  - `finds which loop iteration overflowed`: `for (i=0;i<=5;i++) a[i]=...` trên `malloc(5*sizeof(int))` → `heap-overflow`, `write`, `occurrence: 6`
  - `reports alloc, free and use lines of a use-after-free`
  - `names the variable of a stack overflow`
  - `reports a leak at main's end`: `int *p=malloc(4); *p=1; return 0;` → một leak 4 byte, đúng dòng
  - `reports no leak when a global still points to the block`
  - `returns nothing for a correct program`
  - `does not claim leaks after a timeout`
- [ ] **Step 2:** `npx vitest run test/asan.test.ts` → FAIL.
- [ ] **Step 3:** Cài đặt → PASS.
- [ ] **Step 4:** Commit `feat: check memory errors with address sanitizer`.

---

### Task 8: Detector và lời giải thích

**Files:**
- Create: `src/detectors/*.ts`, `src/i18n/vi.ts`, `src/pipeline.ts`
- Test: `test/detectors.test.ts`, `test/pipeline.test.ts`

**Interfaces:**
- Consumes: `Trace`, `MemoryCheck`, `CompilerDiagnostic`.
- Produces:

```ts
export type FindingId = 'null-deref' | 'dangling' | 'use-after-free' | 'out-of-bounds' | 'double-free' | 'leak' | 'return-local'
export interface Finding { id: FindingId; severity: 'error' | 'note'; line: number; step: number | null; blockIds: number[]; variables: string[]; params: Record<string, string | number> }
export interface AnalysisInput { trace: Trace; memory: MemoryCheck | null; diagnostics: CompilerDiagnostic[] }
export interface Detector { id: string; run(input: AnalysisInput): Finding[] }
export function analyze(input: AnalysisInput): Finding[]
export function stepForOccurrence(trace: Trace, line: number, occurrence: number | null): number | null
export function explain(f: Finding): { what: string; cause: string; fix: string }
export interface VisualizeOptions { source: string; args: string[]; stdin: string; maxSteps: number; timeoutMs: number; extraFlags: string[]; recordOnly: boolean; signal?: AbortSignal }
export type VisualizeResult = { ok: false; diagnostics: CompilerDiagnostic[] } | { ok: true; trace: Trace; findings: Finding[]; memoryChecked: boolean }
export function visualize(o: VisualizeOptions, dirs: { extensionDir: string; cacheDir: string }): Promise<VisualizeResult>
```

Quy tắc:
- `stepForOccurrence` đếm các bước `lineStart` của dòng đó. Không đủ số lần hoặc `occurrence` là `null` thì trả về `null`: finding chỉ gắn vào dòng.
- `blockIds` từ ASan chỉ điền khi đúng một block trong bước đó khớp `allocLine`. `variables` chỉ điền khi đúng một pointer trỏ vào block đó.
- `dangling` là `note`, báo một lần cho mỗi biến, ở bước đầu tiên nó thành `freed`.
- `null-deref` cần `SIGSEGV` và một biến pointer `null` có tên xuất hiện trên dòng lỗi. Không có thì không kết luận.
- `return-local` thay `null-deref` khi có cảnh báo `-Wreturn-local-addr` và pointer null nhận giá trị từ hàm đó; cũng báo khi ASan cho `stack-use-after-return`.
- `double-free` lấy từ `End.reason`; bỏ báo cáo ASan trùng.
- Chương trình tạo thread: mọi finding từ ASan có `step: null`.

Lời giải thích trong `vi.ts` (`{}` là `params`):

| id | what | cause | fix |
|---|---|---|---|
| null-deref | `{name}` đang là NULL nhưng chương trình vẫn truy cập vùng nhớ nó trỏ tới. | Dòng {line} dùng `{name}` khi nó chưa trỏ tới đâu cả. | Gán địa chỉ hợp lệ, hoặc kiểm tra khác NULL trước khi dùng. |
| dangling | `{name}` vẫn giữ địa chỉ của vùng nhớ đã giải phóng. | Vùng này được giải phóng ở dòng {freeLine}. Chưa phải lỗi nếu không dùng lại. | Gán `{name} = NULL` sau khi free để tránh dùng nhầm. |
| use-after-free | Chương trình dùng vùng nhớ đã giải phóng. | Cấp phát ở dòng {allocLine}, giải phóng ở dòng {freeLine}, nhưng dòng {line} vẫn dùng. | Chỉ giải phóng sau lần dùng cuối cùng. |
| out-of-bounds | Chương trình truy cập ra ngoài vùng nhớ được cấp. | Dòng {line} truy cập vị trí {offsetText}. | Kiểm tra điều kiện vòng lặp và chỉ số. Mảng n phần tử có chỉ số từ 0 tới n-1. |
| double-free | Một vùng nhớ bị giải phóng hai lần. | Đã giải phóng ở dòng {freeLine}, rồi lại giải phóng ở dòng {line}. | Mỗi vùng chỉ free một lần. Quy định rõ phần nào của code chịu trách nhiệm giải phóng. |
| leak | {bytes} byte không được giải phóng khi chương trình kết thúc. | Cấp phát ở dòng {allocLine}, sau đó không còn cách nào truy cập để giải phóng. | Gọi free/delete khi dùng xong. Trong C++, ưu tiên `std::unique_ptr` hoặc container. |
| return-local | Hàm trả về địa chỉ của biến cục bộ. | Biến đó hết tồn tại ngay khi hàm ở dòng {line} kết thúc. | Trả về giá trị, dùng vùng nhớ cấp phát động, hoặc nhận vùng nhớ từ nơi gọi. |

- [ ] **Step 1: Test từng detector** bằng trace viết tay: một trường hợp phát hiện, một trường hợp đã sửa không báo, và:
  - `free(p); return 0;` → một `note` `dangling`, không có `error`
  - `return &x;` rồi dùng → `return-local`, không có `null-deref`
  - hai block cùng `allocLine` → `blockIds` rỗng
  - SIGSEGV không rõ nguyên nhân → không có finding
- [ ] **Step 2: Test pipeline:** lỗi biên dịch → `ok:false`; `recordOnly: true` → không chạy ASan, `memoryChecked:false`; ASan hỏng → vẫn có trace.
- [ ] **Step 3:** `npx vitest run test/detectors.test.ts test/pipeline.test.ts` → FAIL.
- [ ] **Step 4:** Cài đặt → PASS.
- [ ] **Step 5:** Commit `feat: detect and explain memory errors`.

---

### Task 9: Webview

**Files:**
- Create: `webview/model.ts`, `webview/render.ts`, `webview/main.ts`, `webview/style.css`
- Test: `test/webview/model.test.ts`, `test/webview/render.test.ts` (jsdom)

**Interfaces:**
- Consumes: `Trace`, `Finding`, `explain`.
- Produces:

```ts
export interface ViewModel { step: number; total: number; line: number; frames: FrameView[]; blocks: BlockView[]; arrows: { from: string; to: string; status: PointerStatus }[]; findings: FindingView[]; output: string; ending: string | null }
export function buildViewModel(trace: Trace, findings: Finding[], step: number): ViewModel   // FrameView, BlockView, FindingView khai báo cùng file; mỗi ô có id và changed: boolean
export function render(root: HTMLElement, vm: ViewModel): void
export type ToWebview = { type: 'load'; trace: Trace; findings: Finding[]; memoryChecked: boolean } | { type: 'goToLine'; line: number } | { type: 'stale' } | { type: 'progress'; text: string }
export type FromWebview = { type: 'ready' } | { type: 'step'; line: number } | { type: 'rerun' } | { type: 'stop' }
```

Quyết định:
- Stack bên trái, heap bên phải, mũi tên SVG ở giữa. Frame trong cùng nằm trên. Bên dưới là lời giải thích, output, thanh tua.
- `freed`: viền đứt, chữ "đã free", nội dung `??`. `null`: ký hiệu `∅`. `uninitialized`: chữ "chưa khởi tạo". `dead-frame` và `freed`: mũi tên đứt nét. Ô vừa đổi có viền đậm.
- Phím `←` `→` đi từng bước, `Home` `End` tới đầu và cuối.
- Mảng hiện 20 phần tử đầu, bấm để mở tới giới hạn trong trace, luôn ghi tổng số thật.
- Finding có `step` thì có nút nhảy tới bước đó. `step: null` thì ghi "chỉ biết dòng, không rõ bước".
- Không có finding: "Chưa nhận ra lỗi nào trong lần chạy này." Không viết rằng chương trình đúng.
- Màu lấy từ biến theme của VS Code. Dữ liệu chương trình chỉ đưa vào bằng `textContent`. CSP chỉ cho script có nonce.

- [ ] **Step 1: Test model:** `changed` đúng khi giá trị đổi; hai pointer cùng block → hai mũi tên cùng đích; output cộng dồn; `ending` đúng cho từng `EndReason`; finding của bước khác không hiện như lỗi hiện tại.
- [ ] **Step 2: Test render:** `escapes program data` (chuỗi `<img onerror=...>` hiện thành chữ); mỗi trạng thái có nhãn chữ; mảng một triệu phần tử chỉ tạo 20 ô; không finding thì hiện đúng câu trên.
- [ ] **Step 3:** `npx vitest run test/webview` → FAIL. Cài đặt → PASS.
- [ ] **Step 4:** Commit `feat: render memory view`.

---

### Task 10: Ghép vào VS Code

**Files:**
- Create: `src/extension.ts`, `src/panel.ts`, `test/vscode/smoke.test.ts`
- Modify: `package.json` (commands, menus, configuration)

**Interfaces:**
- Consumes: `visualize`, `checkToolchain`, `installCommand`, `ToWebview`, `FromWebview`.
- Produces: lệnh `cppviz.visualizeFile`; `export class VizPanel { static show(ctx: vscode.ExtensionContext, doc: vscode.TextDocument): VizPanel; run(): Promise<void>; dispose(): void }`.

Cấu hình: `cppviz.maxSteps` 1000, `cppviz.timeoutSeconds` 60, `cppviz.extraCompileFlags` `[]`, `cppviz.recordOnly` false, `cppviz.runOnSave` false.

Hành vi:
- Lệnh có ở thanh tiêu đề editor và Command Palette khi ngôn ngữ là `c` hoặc `cpp`. File chưa lưu thì lưu trước; file untitled thì yêu cầu lưu.
- Lần đầu dùng: báo rằng chương trình được chạy nhiều lần nên tác dụng phụ (ghi file, gửi mạng) lặp lại; nút "Tiếp tục", "Chỉ chạy một lần" (bật `recordOnly`), "Hủy".
- Tham số và stdin nhập trong ô ở đầu panel, nhớ theo file trong workspace state.
- Thiếu công cụ: hiện lệnh cài và nút "Sao chép lệnh". Không tự chạy.
- Lỗi biên dịch vào Problems và bị xóa ở lần build thành công sau.
- Tô sáng dòng của bước đang xem. Bấm một dòng trong editor thì nhảy tới lần chạy kế tiếp của dòng đó tính từ bước đang xem; không còn lần nào thì đứng yên.
- Sửa file → gửi `stale`. Đóng panel hoặc bấm Dừng → hủy `AbortSignal`, mọi tiến trình con kết thúc.
- Không kích hoạt trong workspace chưa được tin cậy (`untrustedWorkspaces.supported: false`).

- [ ] **Step 1: Smoke test** bằng `@vscode/test-electron`: mở mẫu, gọi lệnh, đợi panel báo `ready` và nhận `load`; sửa file → panel nhận `stale`; file có thay đổi chưa lưu → bản được build là bản mới; đóng panel lúc đang chạy → không còn tiến trình `gdb` do test mở.
- [ ] **Step 2:** `npm run test:vscode` → FAIL. Cài đặt → PASS.
- [ ] **Step 3:** Commit `feat: add visualize command and panel`.

---

### Task 11: Bộ mẫu, nghiệm thu, đóng gói

**Files:**
- Create: `samples/memory/{null,use_after_free,out_of_bounds,double_free,leak,return_local}_{bad,fixed}.c`, bản `.cpp` cho `use_after_free`, `leak`, `out_of_bounds`, `samples/memory/steps200.c`, `test/acceptance.test.ts`, `README.md`

**Interfaces:**
- Consumes: `visualize`.

- [ ] **Step 1: Test nghiệm thu:** mỗi mẫu `_bad` cho đúng một `error` với `id` và `line` mong đợi; mỗi mẫu `_fixed` không có `error` nào; chạy hai lần cho cùng findings và cùng dãy `line`.
- [ ] **Step 2: Test tốc độ:** `steps200.c`, `recordOnly: true`, từ lúc gọi `visualize` tới khi `buildViewModel` xong dưới 10 giây, không tính lần build `libviz` đầu tiên.
- [ ] **Step 3:** `npm test` → mọi test PASS. Mẫu nào sai thì sửa ở module gây lỗi, không nới điều kiện test.
- [ ] **Step 4:** README tiếng Việt: cách cài, cách dùng, giới hạn đã biết theo mục 8 của thiết kế.
- [ ] **Step 5:** `npx @vscode/vsce package`, kiểm tra `.vsix` có `native/` và `recorder/`, không có `spikes/` và `test/`.
- [ ] **Step 6:** Commit `feat: add memory samples and package extension`.
- [ ] **Step 7: Chủ dự án dùng thử** bản `.vsix` với `use_after_free_bad.c` ở theme sáng và tối, rồi góp ý trước kế hoạch 02.

---

## Phạm vi kế hoạch 02 và 03

**02, thread và deadlock:** lịch thread trong `libviz` theo cơ chế của Task 1; mutex, condition variable, `join`; lượt dò (50 lịch, 10 giây, mỗi lịch 2 giây); phân biệt deadlock và "bị kẹt"; phát hiện vòng lặp chờ cờ; khung Threads; ba detector mutex; nghiệm thu 20/20 lần và ví dụ `cell_lock`.

**03, fd, socket, `epoll`:** theo dõi fd; trạng thái sẵn sàng hỏi từ kernel; client giả lập và ô sửa kịch bản; `SO_REUSEADDR`; trạng thái "server đang rảnh"; khung File descriptors; năm detector fd; nghiệm thu echo server 20/20 lần; buổi thử với một người đang học C.

Cả hai mở rộng `Step` và `EndReason` bằng trường tùy chọn, để trace của kế hoạch 01 vẫn đọc được.
