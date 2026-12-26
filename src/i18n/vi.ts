/** Every user-visible string lives here. */
import type { Finding } from '../detectors/types';
import type { EndReason, LockState, ThreadState } from '../trace/types';

function offset(encoded: string | number | undefined, variable: string | number | undefined): string {
  const [side, bytes, size] = String(encoded ?? '').split(':');
  if (size) {
    const where = side === 'after' ? 'sau' : 'trước';
    return bytes === '0' ? `ngay ${where} vùng nhớ ${size} byte` : `${where} vùng nhớ ${size} byte, cách ${bytes} byte`;
  }
  return variable ? `ngoài phạm vi của \`${variable}\`` : 'ngoài phạm vi được cấp';
}

/** "1:m2>2:m1": each thread and the mutex (or `join`) it waits on, in cycle order. */
function cycleText(encoded: string): string {
  const items = encoded.split(/>(?=\d+:)/).map(item => {
    const at = item.indexOf(':');
    return { id: item.slice(0, at), lock: item.slice(at + 1) };
  });
  return items.map((t, i) => {
    const next = items[(i + 1) % items.length];
    const held = items[(i + items.length - 1) % items.length].lock;
    if (t.lock === 'join') return `Thread ${t.id} chờ thread ${next.id} kết thúc.`;
    return held === 'join' ? `Thread ${t.id} chờ ${t.lock} do thread ${next.id} giữ.`
      : `Thread ${t.id} giữ ${held}, chờ ${t.lock} do thread ${next.id} giữ.`;
  }).join(' ');
}

function waitText(threads: ThreadState[], locks: LockState[]): string {
  const waits = threads.flatMap(t => {
    if (t.state === 'mutex') return [`thread ${t.id} chờ ${locks.find(l => l.id === t.waitsOn)?.name ?? 'mutex'}`];
    if (t.state === 'join') return [`thread ${t.id} chờ thread ${t.joins} kết thúc`];
    if (t.state === 'cond') return [`thread ${t.id} chờ condition variable`];
    return [];
  }).join('; ');
  return waits ? ` ${waits[0].toUpperCase()}${waits.slice(1)}.` : '';
}

export function explain(f: Finding): { what: string; cause: string; fix: string } {
  const p = f.params;
  const name = p.name ?? 'con trỏ';
  const line = p.line ?? f.line;
  const freedAt = p.freeLine ? `ở dòng ${p.freeLine}` : 'trước đó';
  switch (f.id) {
    case 'null-deref': return {
      what: `\`${name}\` đang là NULL nhưng chương trình vẫn truy cập vùng nhớ nó trỏ tới.`,
      cause: `Dòng ${line} dùng \`${name}\` khi nó chưa trỏ tới đâu cả.`,
      fix: 'Gán địa chỉ hợp lệ, hoặc kiểm tra khác NULL trước khi dùng.' };
    case 'dangling': return {
      what: `\`${name}\` vẫn giữ địa chỉ của vùng nhớ đã giải phóng.`,
      cause: `Vùng này được giải phóng ${freedAt}. Chưa phải lỗi nếu không dùng lại.`,
      fix: `Gán \`${name} = NULL\` sau khi free để tránh dùng nhầm.` };
    case 'use-after-free': return {
      what: 'Chương trình dùng vùng nhớ đã giải phóng.',
      cause: `${p.allocLine ? `Cấp phát ở dòng ${p.allocLine}, g` : 'G'}iải phóng ${freedAt}, nhưng dòng ${line} vẫn dùng.`,
      fix: 'Chỉ giải phóng sau lần dùng cuối cùng.' };
    case 'out-of-bounds': return {
      what: 'Chương trình truy cập ra ngoài vùng nhớ được cấp.',
      cause: `Dòng ${line} truy cập vị trí ${offset(p.offset, p.variable)}.`,
      fix: 'Kiểm tra điều kiện vòng lặp và chỉ số. Mảng n phần tử có chỉ số từ 0 tới n-1.' };
    case 'double-free': return {
      what: 'Một vùng nhớ bị giải phóng hai lần.',
      cause: `Đã giải phóng ${freedAt}, rồi lại giải phóng ở dòng ${line}.`,
      fix: 'Mỗi vùng chỉ free một lần. Quy định rõ phần nào của code chịu trách nhiệm giải phóng.' };
    case 'leak': return {
      what: `${p.bytes ?? 'Một số'} byte không được giải phóng khi chương trình kết thúc.`,
      cause: `Cấp phát ở dòng ${p.allocLine ?? f.line}, sau đó không còn cách nào truy cập để giải phóng.`,
      fix: 'Gọi free/delete khi dùng xong. Trong C++, ưu tiên `std::unique_ptr` hoặc container.' };
    case 'memory-error': {
      const kind = String(p.error ?? '');
      if (kind.startsWith('alloc-dealloc-mismatch')) return {
        what: 'Cấp phát và giải phóng không cùng cặp.',
        cause: `Dòng ${line} giải phóng bằng cách không khớp với cách cấp phát.`,
        fix: '`new` đi với `delete`, `new[]` đi với `delete[]`, `malloc` đi với `free`.' };
      if (kind.includes('free')) return {
        what: 'Giải phóng một địa chỉ không phải do cấp phát động.',
        cause: `Dòng ${line} free/delete một biến trên stack, biến toàn cục hoặc địa chỉ ở giữa vùng nhớ.`,
        fix: 'Chỉ giải phóng đúng con trỏ mà malloc/new đã trả về.' };
      return {
        what: 'AddressSanitizer phát hiện lỗi bộ nhớ.',
        cause: `Dòng ${line}: ${kind || 'lỗi không rõ loại'}.`,
        fix: 'Tra tên lỗi này trong tài liệu AddressSanitizer.' };
    }
    case 'deadlock': return {
      what: 'Các thread đang chờ nhau thành vòng, không thread nào đi tiếp được.',
      cause: cycleText(String(p.cycle)),
      fix: 'Khóa các mutex theo cùng một thứ tự ở mọi nơi, hoặc dùng `std::scoped_lock`.' };
    case 'self-deadlock': return {
      what: `Thread ${p.thread} chờ chính mutex nó đang giữ.`,
      cause: `Dòng ${line} khóa \`${p.lock}\` lần nữa khi chưa mở.`,
      fix: 'Gọi unlock trước khi khóa lại; kiểm tra mọi nhánh và vòng lặp đều mở khóa.' };
    case 'exit-holding-lock': return {
      what: `Thread ${p.thread} kết thúc khi còn giữ \`${p.lock}\`.`,
      cause: p.waiter === undefined ? `Chưa thread nào chờ \`${p.lock}\`, nhưng thread nào khóa nó sau này sẽ chờ mãi.`
        : `Thread ${p.waiter} chờ \`${p.lock}\` mãi.`,
      fix: 'Mở khóa trên mọi đường thoát; trong C++ dùng `std::lock_guard`.' };
    case 'return-local': return {
      what: 'Hàm trả về địa chỉ của biến cục bộ.',
      cause: p.returnLine
        ? `Biến đó hết tồn tại ngay khi hàm ở dòng ${p.returnLine} kết thúc.`
        : `Dòng ${line} dùng địa chỉ của biến cục bộ sau khi hàm chứa nó đã kết thúc.`,
      fix: 'Trả về giá trị, dùng vùng nhớ cấp phát động, hoặc nhận vùng nhớ từ nơi gọi.' };
  }
}

export const endText = (reason: EndReason,
  detail: { exitCode?: number; signal?: string; line?: number; threads?: ThreadState[]; locks?: LockState[]; self?: boolean }): string => {
  const at = detail.line ? ` ở dòng ${detail.line}` : '';
  switch (reason) {
    case 'exit': return `Chương trình kết thúc (mã ${detail.exitCode ?? '?'}).`;
    case 'signal': return `Chương trình bị dừng do ${detail.signal ?? 'tín hiệu lỗi'}${at}.`;
    case 'double-free': return `Chương trình bị dừng vì giải phóng hai lần${at}.`;
    case 'step-limit': return 'Đã tới giới hạn số bước hoặc dung lượng. Phần còn lại không được ghi.';
    case 'timeout': return 'Quá thời hạn. Chỉ xem được các bước đã ghi.';
    case 'stopped': return 'Đã dừng. Chỉ xem được các bước đã ghi.';
    case 'recorder-error': return 'Công cụ ghi gặp lỗi giữa chừng. Chỉ xem được các bước đã ghi.';
    case 'deadlock': return detail.self ? `Deadlock${at}: thread đang chờ chính mutex nó giữ.`
      : `Deadlock${at}: các thread đang chờ nhau thành vòng.`;
    case 'stuck': return `Chương trình bị kẹt${at}: không thread nào đi tiếp được.${waitText(detail.threads ?? [], detail.locks ?? [])}`;
  }
};

export const ui = {
  stack: 'Stack', heap: 'Heap', untyped: 'chưa rõ kiểu', notTyped: 'chưa có con trỏ có kiểu trỏ tới', truncated: 'output bị cắt',
  nextLine: (n: number) => `Sắp chạy dòng ${n}`, freedStamp: 'ĐÃ FREE', emptyHeap: 'Chưa cấp phát vùng nào', emptyFrame: 'Không có biến',
  inThisRun: 'Trong lần chạy này', inputs: 'Tham số & dữ liệu vào', first: 'Về đầu', last: 'Tới cuối',
  checking: 'Đang kiểm tra lỗi bộ nhớ…', checkOff: 'Kiểm tra lỗi bộ nhớ đang TẮT, nên use-after-free, tràn mảng và leak sẽ không được phát hiện.',
  checkIncomplete: 'Lượt kiểm tra lỗi bộ nhớ không chạy xong (quá thời hạn hoặc gặp trục trặc).', enableCheck: 'Bật kiểm tra', checkBlocked: 'Không kiểm tra lỗi bộ nhớ vì chương trình bị kẹt, chưa chạy hết.', global: 'Biến toàn cục', freed: 'đã free', uninitialized: 'chưa khởi tạo',
  unreadable: 'không đọc được', deadFrame: 'frame đã kết thúc', unknown: 'địa chỉ lạ', bytes: 'byte',
  noFinding: 'Chưa nhận ra lỗi nào trong lần chạy này.',
  lineOnly: 'chỉ biết dòng, không rõ bước', jump: 'Tới bước này', fix: 'Cách sửa', output: 'Output',
  step: 'bước', back: 'Lùi một bước', next: 'Tiến một bước', rerun: 'Chạy lại', stop: 'Dừng', stale: 'Code đã sửa, hình này đã cũ.',
  showMore: (shown: number, total: number) => `hiện ${shown}/${total} phần tử`,
  changedOutput: 'Chạy dưới công cụ: vùng đã free bị ghi đè nên output có thể khác khi chạy bình thường.',
  args: 'Tham số', stdin: 'Dữ liệu vào (stdin)', noSteps: 'Không ghi được bước nào.',
  running: 'Đang biên dịch và chạy…', failed: (message: string) => `Không chạy được: ${message}`,
  firstRun: 'Extension chạy chương trình của bạn nhiều lần (ghi từng bước, rồi kiểm tra bộ nhớ). Chương trình nhiều thread có thể được chạy tới 50 lần để thử các thứ tự chạy. Mọi tác dụng phụ như ghi file hay gửi mạng sẽ lặp lại.',
  continue: 'Tiếp tục', onlyOnce: 'Chạy ít lần hơn (tắt kiểm tra lỗi)', copyCommand: 'Sao chép lệnh',
  missingTools: (list: string) => `Thiếu công cụ: ${list}.`, saveFirst: 'Hãy lưu file trước khi visualize.',
};

export const threadText = {
  title: 'Threads', name: (id: number) => `Thread ${id}`,
  state: { running: 'đang chạy', ready: 'sẵn sàng', mutex: 'đang chờ mutex', cond: 'chờ condition variable', join: 'chờ thread khác', other: 'đang ngủ hoặc nhường lượt', done: 'đã kết thúc' },
  free: '🔓 chưa khóa', lockedBy: (id: number) => `🔒 Thread ${id} giữ`, cond: 'condition variable',
  joining: (id: number) => `chờ Thread ${id} kết thúc`, holds: (names: string) => `giữ ${names}`, waits: (name: string) => `chờ ${name}`,
  cycle: 'Vòng chờ nhau', waitsFor: 'chờ', heldBy: 'giữ bởi', waitsForEnd: 'chờ kết thúc',
  noneFound: (n: number) => `Đã thử ${n} thứ tự chạy, không thấy deadlock. Điều này không chứng minh chương trình không thể deadlock.`,
  foundAfter: (n: number) => `Deadlock này chỉ xảy ra với một số thứ tự chạy; hình đang chiếu một thứ tự như vậy (tìm thấy ở lần thử thứ ${n}). Chạy bình thường có thể không gặp.`,
  unfinished: (n: number) => `${n} lần không kết thúc kịp.`,
  unsupported: 'Chương trình chờ bằng cách mà công cụ chưa theo dõi đầy đủ (future, semaphore, rwlock…) hoặc có quá nhiều thread/mutex, nên kết quả có thể thiếu.',
  stuckOrder: 'Chỗ kẹt này phụ thuộc vào thứ tự các thread chạy; hình đang chiếu một thứ tự chạy gây kẹt. Chạy bình thường có thể không gặp.',
  missed: (kind: 'deadlock' | 'stuck') => `Đã tìm thấy ${kind === 'deadlock' ? 'deadlock' : 'chỗ kẹt'} ở một thứ tự chạy, nhưng phần được ghi dừng trước khi tới đó. Tăng cppviz.maxSteps hoặc cppviz.timeoutSeconds để xem.`,
  nextLine: (id: number, line: number) => `Thread ${id} sắp chạy dòng ${line}`,
  ran: (id: number, line: number) => `Thread ${id}, dòng ${line} vừa chạy`,
  turn: (id: number) => `Đến lượt Thread ${id}.`,
  created: (id: number) => `Tạo Thread ${id}.`,
  ended: (id: number) => `Thread ${id} kết thúc.`,
  locked: (id: number, name: string) => `Thread ${id} khóa \`${name}\`.`,
  unlocked: (id: number, name: string) => `Thread ${id} mở khóa \`${name}\`.`,
  blockedOn: (id: number, name: string, owner: number | null) => `Thread ${id} phải chờ \`${name}\`${owner === null ? '' : ` (Thread ${owner} đang giữ)`}.`,
  blockedCond: (id: number) => `Thread ${id} ngủ chờ condition variable.`,
  blockedJoin: (id: number, target: number) => `Thread ${id} chờ Thread ${target} kết thúc.`,
};

/** Sentences about what one executed line did. */
export const story = {
  ran: (line: number) => `Dòng ${line} vừa chạy`,
  nothingYet: 'Chưa chạy dòng nào. Bấm ▶ để chạy từng dòng.',
  nothingVisible: 'Không có thay đổi nào trong bộ nhớ.',
  allocated: (size: number, at: string) => `Cấp phát ${size} byte trên heap, ở địa chỉ \`${at}\`.`,
  freed: (size: number, at: string, holders: string) =>
    `Giải phóng ${size} byte ở \`${at}\`.${holders ? ` ${holders} vẫn giữ địa chỉ này nhưng không còn được dùng nữa.` : ''}`,
  received: (name: string, at: string) => `\`${name}\` nhận địa chỉ \`${at}\`, tức là trỏ tới vùng đó.`,
  copied: (name: string, at: string, from: string) => `\`${name}\` chép địa chỉ \`${at}\` từ \`${from}\`: cả hai cùng trỏ một chỗ.`,
  nulled: (name: string) => `\`${name}\` được đặt thành NULL: không trỏ đi đâu.`,
  assigned: (name: string, value: string) => `\`${name}\` được gán \`${value}\`.`,
  changed: (name: string, from: string, to: string) => `\`${name}\`: \`${from}\` → \`${to}\`.`,
  updated: (name: string) => `\`${name}\` thay đổi.`,
  stored: (value: string, at: string) => `Ghi \`${value}\` vào vùng nhớ ở \`${at}\`.`,
  updatedBlock: (at: string) => `Vùng nhớ ở \`${at}\` thay đổi.`,
  entered: (func: string, args: string) => `Vào hàm \`${func}\`${args ? ` với ${args}` : ''}.`,
  left: (func: string) => `Thoát hàm \`${func}\`.`,
  printed: (text: string) => `In ra màn hình: \`${text}\`.`,
  markAlloc: (step: number) => `Bước ${step}: cấp phát`,
  markFree: (step: number) => `Bước ${step}: giải phóng`,
  markError: (step: number) => `Bước ${step}: lỗi`,
};
