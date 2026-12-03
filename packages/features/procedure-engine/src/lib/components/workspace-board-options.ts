import {
  isProcedureHistoryOpen,
  type ProcedureInstance,
  type ProcedureRaciRole,
} from '@enterprise-platform/contracts-procedure-engine';

/**
 * Nhãn và lựa chọn của màn "Hồ sơ xử lý", dùng chung cho giao diện cũ và giao diện A (`case-layout-a`), để hai giao
 * diện lọc, sắp xếp và hiện trạng thái giống hệt nhau.
 */

export const STATUS_LABEL: Record<ProcedureInstance['status'], string> = {
  running: 'Đang xử lý',
  completed: 'Hoàn thành',
  rejected: 'Từ chối',
  cancelled: 'Đã huỷ',
  reversed: 'Đã huỷ hiệu lực',
};

/** Hồ sơ lịch sử chuyển từ 1Office mà lúc chuyển còn đang xử lý bên 1Office. */
export const HISTORY_OPEN_LABEL = 'Đang xử lý ở 1Office';

/** Nhãn trạng thái của một hồ sơ; hồ sơ lịch sử còn đang xử lý ghi rõ nơi xử lý (không phải tới lượt người xem). */
export function instanceStatusLabel(instance: Pick<ProcedureInstance, 'status' | 'sourceType'>): string {
  return isProcedureHistoryOpen(instance) ? HISTORY_OPEN_LABEL : STATUS_LABEL[instance.status];
}

export const STEP_STATUS_LABEL: Record<string, string> = {
  pending: 'Chờ xử lý',
  running: 'Đang thực hiện',
  completed: 'Hoàn thành',
  rejected: 'Từ chối',
  returned: 'Trả lại',
  skipped: 'Nhánh không đi',
  cancelled: 'Đã huỷ',
};

/**
 * Tên vai bằng lời cho người xem (chip "Bạn · Khởi tạo" ở cửa sổ hồ sơ), cùng cách gọi với thẻ "Việc cần làm" của
 * Dashboard (S · Khởi tạo, R · Xem xét, E · Thực thi, C · Kiểm soát, A · Phê duyệt); I gọi là "Theo dõi".
 */
export const ROLE_HUMAN_LABEL: Record<ProcedureRaciRole, string> = {
  S: 'Khởi tạo',
  R: 'Xem xét',
  E: 'Thực thi',
  C: 'Kiểm soát',
  A: 'Phê duyệt',
  I: 'Theo dõi',
};

export const SLA_FILTER_OPTIONS = [
  { value: 'all', label: 'SLA: Tất cả' },
  { value: 'breached', label: 'Quá hạn' },
  { value: 'warning', label: 'Sắp đến hạn' },
  { value: 'ok', label: 'Còn hạn' },
  { value: 'none', label: 'Không cài' },
];

export const PAGE_SIZE_OPTIONS = [15, 30, 45, 60].map((size) => ({ value: String(size), label: `${size} / trang` }));
