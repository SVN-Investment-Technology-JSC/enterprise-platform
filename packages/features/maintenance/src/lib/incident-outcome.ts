import type {
  MaintenanceMatrix,
  MaintenanceMatrixAsset,
  MaintenanceOccurrence,
} from '@enterprise-platform/contracts-maintenance';
import { describeDispatchFailure } from './maintenance-messages';

/**
 * Thiết bị có thể ghi nhận sự cố: máy chủ chấp nhận mọi thiết bị có trong Kho, không chỉ thiết bị đã có lịch bảo trì
 * (`rows`). Thiết bị của Kho chưa có lịch nằm ở `availableAssets`, nên phải gộp cả hai, nếu không người dùng không báo
 * được sự cố cho máy chưa vào kế hoạch.
 */
export function incidentAssets(
  matrix: Pick<MaintenanceMatrix, 'rows' | 'availableAssets'>,
): MaintenanceMatrixAsset[] {
  const byCode = new Map<string, MaintenanceMatrixAsset>();
  for (const row of matrix.rows) byCode.set(row.asset.code, row.asset);
  for (const asset of matrix.availableAssets ?? []) if (!byCode.has(asset.code)) byCode.set(asset.code, asset);
  return [...byCode.values()].sort((left, right) => left.name.localeCompare(right.name, 'vi'));
}

/** Lý do lưu ở phiếu đang chờ gửi lại có dạng `Đang thử lại (2/5): Procedure API trả về 503.`; bỏ phần đếm lượt. */
const RETRY_PREFIX = /^Đang thử lại \(\d+\/\d+\):\s*/;

export interface IncidentOutcomeNotice {
  readonly title: string;
  readonly description: string;
}

/**
 * Điều cần nói với người dùng sau khi sự cố đã được lưu: Quy trình chưa tạo được phiếu (từ chối hoặc đang thử lại) và
 * tệp đính kèm chưa tải lên. Sự cố luôn đã lưu, nên lời báo nói rõ điều đó và việc cần làm tiếp. Không có gì cần nói
 * thì trả `undefined`.
 */
export function describeIncidentOutcome(
  created: Pick<MaintenanceOccurrence, 'status' | 'failureReason'>,
  failedFiles: readonly string[] = [],
): IncidentOutcomeNotice | undefined {
  const parts: string[] = [];
  let title: string | undefined;

  if (created.status === 'failed') {
    title = 'Đã ghi nhận sự cố nhưng Quy trình chưa tạo được phiếu';
    const reason = describeDispatchFailure(created.failureReason?.replace(RETRY_PREFIX, ''));
    parts.push(reason || 'Quy trình chưa nhận yêu cầu.');
    parts.push('Sự cố vẫn được lưu. Mở chi tiết sự cố, xử lý nguyên nhân rồi bấm Thử lại.');
  } else if (created.status === 'dispatch_pending') {
    title = 'Đã ghi nhận sự cố, phiếu bên Quy trình chưa tạo xong';
    const reason = describeDispatchFailure(created.failureReason?.replace(RETRY_PREFIX, ''));
    if (reason) parts.push(reason);
    parts.push('Hệ thống đang tự thử lại; xem kết quả trong chi tiết sự cố.');
  }

  if (failedFiles.length > 0) {
    title ??= 'Đã ghi nhận sự cố nhưng chưa tải lên được tệp đính kèm';
    parts.push(`Chưa tải lên được: ${failedFiles.join(', ')}. Mở chi tiết sự cố để tải lại các tệp này.`);
  }

  return title ? { title, description: parts.join(' ') } : undefined;
}
