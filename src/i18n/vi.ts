/** Every user-visible string lives here. */
import type { Finding } from '../detectors/types';
import type { EndReason } from '../trace/types';

function offset(encoded: string | number | undefined, variable: string | number | undefined): string {
  const [side, bytes, size] = String(encoded ?? '').split(':');
  if (size) {
    const where = side === 'after' ? 'sau' : 'trước';
    return bytes === '0' ? `ngay ${where} vùng nhớ ${size} byte` : `${where} vùng nhớ ${size} byte, cách ${bytes} byte`;
  }
  return variable ? `ngoài phạm vi của \`${variable}\`` : 'ngoài phạm vi được cấp';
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
    case 'return-local': return {
      what: 'Hàm trả về địa chỉ của biến cục bộ.',
      cause: p.returnLine
        ? `Biến đó hết tồn tại ngay khi hàm ở dòng ${p.returnLine} kết thúc.`
        : `Dòng ${line} dùng địa chỉ của biến cục bộ sau khi hàm chứa nó đã kết thúc.`,
      fix: 'Trả về giá trị, dùng vùng nhớ cấp phát động, hoặc nhận vùng nhớ từ nơi gọi.' };
  }
}

export const endText = (reason: EndReason, detail: { exitCode?: number; signal?: string; line?: number }): string => {
  const at = detail.line ? ` ở dòng ${detail.line}` : '';
  switch (reason) {
    case 'exit': return `Chương trình kết thúc (mã ${detail.exitCode ?? '?'}).`;
    case 'signal': return `Chương trình bị dừng do ${detail.signal ?? 'tín hiệu lỗi'}${at}.`;
    case 'double-free': return `Chương trình bị dừng vì giải phóng hai lần${at}.`;
    case 'step-limit': return 'Đã tới giới hạn số bước hoặc dung lượng. Phần còn lại không được ghi.';
    case 'timeout': return 'Quá thời hạn. Chỉ xem được các bước đã ghi.';
    case 'stopped': return 'Đã dừng. Chỉ xem được các bước đã ghi.';
    case 'deadlock': return `Deadlock${at}: các thread đang chờ nhau thành vòng.`;
    case 'stuck': return `Chương trình bị kẹt${at}: không thread nào đi tiếp được.`;
  }
};

export const ui = {
  stack: 'Stack', heap: 'Heap', untyped: 'chưa rõ kiểu', notTyped: 'chưa có con trỏ có kiểu trỏ tới', truncated: 'output bị cắt',
  nextLine: (n: number) => `Sắp chạy dòng ${n}`, freedStamp: 'ĐÃ FREE', emptyHeap: 'Chưa cấp phát vùng nào', emptyFrame: 'Không có biến',
  inThisRun: 'Trong lần chạy này', inputs: 'Tham số & dữ liệu vào', first: 'Về đầu', last: 'Tới cuối',
  checking: 'Đang kiểm tra lỗi bộ nhớ…', checkOff: 'Kiểm tra lỗi bộ nhớ đang TẮT, nên use-after-free, tràn mảng và leak sẽ không được phát hiện.',
  checkIncomplete: 'Lượt kiểm tra lỗi bộ nhớ không chạy xong (quá thời hạn hoặc gặp trục trặc).', enableCheck: 'Bật kiểm tra', global: 'Biến toàn cục', freed: 'đã free', uninitialized: 'chưa khởi tạo',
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
