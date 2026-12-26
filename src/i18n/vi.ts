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
    case 'step-limit': return 'Đã tới giới hạn số bước. Phần còn lại không được ghi.';
    case 'timeout': return 'Quá thời hạn. Chỉ xem được các bước đã ghi.';
    case 'stopped': return 'Đã dừng. Chỉ xem được các bước đã ghi.';
  }
};

export const ui = {
  stack: 'STACK', heap: 'HEAP', global: 'Biến toàn cục', freed: 'đã free', uninitialized: 'chưa khởi tạo',
  unreadable: 'không đọc được', deadFrame: 'frame đã kết thúc', unknown: 'địa chỉ lạ', bytes: 'byte',
  noFinding: 'Chưa nhận ra lỗi nào trong lần chạy này.', notChecked: 'Lượt kiểm tra bộ nhớ chưa chạy xong hoặc đã tắt.',
  lineOnly: 'chỉ biết dòng, không rõ bước', jump: 'Tới bước này', fix: 'Cách sửa', output: 'Output',
  step: 'bước', back: '◀ lùi', next: 'tiến ▶', rerun: 'Chạy lại', stop: 'Dừng', stale: 'Code đã sửa, hình này đã cũ.',
  showMore: (shown: number, total: number) => `hiện ${shown}/${total} phần tử`,
  changedOutput: 'Chạy dưới công cụ: vùng đã free bị ghi đè nên output có thể khác khi chạy bình thường.',
  args: 'Tham số', stdin: 'Dữ liệu vào (stdin)', noSteps: 'Không ghi được bước nào.',
  running: 'Đang biên dịch và chạy…', failed: (message: string) => `Không chạy được: ${message}`,
  firstRun: 'Extension chạy chương trình của bạn nhiều lần (ghi từng bước, rồi kiểm tra bộ nhớ). Mọi tác dụng phụ như ghi file hay gửi mạng sẽ lặp lại.',
  continue: 'Tiếp tục', onlyOnce: 'Chỉ chạy một lần', copyCommand: 'Sao chép lệnh',
  missingTools: (list: string) => `Thiếu công cụ: ${list}.`, saveFirst: 'Hãy lưu file trước khi visualize.',
};
