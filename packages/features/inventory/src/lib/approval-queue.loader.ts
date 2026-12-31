import type { StockDocument, StockDocumentPage } from '@enterprise-platform/contracts-inventory';
import { SHOW_PROCEDURE_REQUISITIONS, buildQueue, type QueueItem, type QueueViewer } from './approval-queue.model';
import { currentUserId } from './current-user';
import { loadMaterialProposals, loadProcedureRequisitions, loadPurchaseOrders, loadPurchaseReceipts, loadStockDocuments } from './inventory-api';

/**
 * Tải và dựng hàng đợi "Cần xử lý" (bảy nguồn song song). Dùng chung cho màn Cần xử lý và khu "Phiếu kho" của Tổng quan để
 * hai nơi luôn cho cùng một danh sách và cùng số việc "Chờ tôi xử lý".
 */

const RECENT_DOCUMENT_LIMIT = 60;
const LIST_LIMIT = 200;

/** Tên nguồn dữ liệu theo đúng thứ tự gọi, để báo nguồn nào không tải được mà vẫn hiện phần còn lại. */
const SOURCE_NAMES = ['phiếu nhập, xuất kho chờ duyệt', 'phiếu nháp và phiếu yêu cầu xuất', 'phiếu kho gần đây', 'đề xuất vật tư', 'đơn mua', 'hồ sơ mua từ Quy trình', 'yêu cầu cấp vật tư từ Quy trình'] as const;

function settledValue<T>(result: PromiseSettledResult<T>, fallback: T): T {
  return result.status === 'fulfilled' ? result.value : fallback;
}

function pageItems(result: PromiseSettledResult<StockDocumentPage>): readonly StockDocument[] {
  return result.status === 'fulfilled' ? (result.value.items ?? []) : [];
}

/** Nguồn đọc từ phân hệ Quy trình (qua API nội bộ): lỗi thường do Quy trình chưa chạy hoặc chưa kết nối. */
const PROCEDURE_SOURCES: readonly string[] = SHOW_PROCEDURE_REQUISITIONS ? [SOURCE_NAMES[5], SOURCE_NAMES[6]] : [SOURCE_NAMES[5]];

/** Lý do ngắn của một lần tải lỗi: lấy câu máy chủ trả về, bỏ câu lộ địa chỉ hay mã bí mật, cắt gọn. */
export function shortFailureReason(cause: unknown): string | undefined {
  const text = (cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '').trim().replace(/\s+/g, ' ');
  if (!text || /https?:\/\/|token|bearer|secret|password/i.test(text)) return undefined;
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

/**
 * Câu báo khi có nguồn không tải được: tên nguồn, lý do nếu máy chủ nêu được, và giải thích ngắn cho phần Quy trình để
 * người dùng không hiểu nhầm là mất dữ liệu (các nguồn còn lại vẫn đủ).
 */
export function queueLoadWarning(failed: readonly string[], tail = 'Danh sách có thể còn thiếu.', reasons: Readonly<Record<string, string>> = {}): string | undefined {
  if (failed.length === 0) return undefined;
  const procedureDown = failed.some((name) => PROCEDURE_SOURCES.includes(name));
  const names = failed.map((name) => (reasons[name] ? `${name} (${reasons[name]})` : name)).join(', ');
  const hint = procedureDown
    ? ' Hồ sơ mua là hồ sơ đề nghị mua hàng lập ở Quy trình, Kho nhập hàng theo hồ sơ đó; Kho đọc qua phân hệ Quy trình nên có thể phân hệ này đang tắt hoặc chưa kết nối. Các việc khác vẫn đầy đủ.' + (SHOW_PROCEDURE_REQUISITIONS ? ' Yêu cầu cấp vật tư là hồ sơ xin xuất vật tư lập ở Quy trình, Kho cấp hàng theo hồ sơ đó.' : '')
    : '';
  return `Chưa tải được: ${names}. ${tail}${hint}`;
}

export interface LoadedQueue {
  readonly items: QueueItem[];
  /** Tên các nguồn không tải được (danh sách có thể còn thiếu). */
  readonly failed: readonly string[];
  /** Lý do ngắn theo tên nguồn (chỉ có khi máy chủ nêu được). */
  readonly reasons: Readonly<Record<string, string>>;
}

export async function loadApprovalQueue(viewer: QueueViewer): Promise<LoadedQueue> {
  // Không biết người xem (đọc /me lỗi) thì chỉ thiếu phiếu Nháp của chính họ, phần còn lại của hàng đợi vẫn đủ.
  const userId = viewer.userId ?? (await Promise.resolve().then(currentUserId).catch(() => undefined));
  const results = await Promise.allSettled([
    loadStockDocuments({ status: 'PENDING', limit: LIST_LIMIT }),
    // Mọi phiếu Nháp: phiếu yêu cầu xuất là việc của thủ kho, phiếu nháp thường chỉ hiện cho người lập (xem `documentQueueItem`).
    loadStockDocuments({ status: 'DRAFT', limit: LIST_LIMIT }),
    loadStockDocuments({ limit: RECENT_DOCUMENT_LIMIT }),
    loadMaterialProposals(),
    loadPurchaseOrders(),
    loadPurchaseReceipts(),
    // Ẩn tạm (SHOW_PROCEDURE_REQUISITIONS = false): không gọi API, nguồn trả rỗng và không bị tính là lỗi.
    SHOW_PROCEDURE_REQUISITIONS ? loadProcedureRequisitions() : Promise.resolve([]),
  ]);
  const failed = results.flatMap((result, index) => (result.status === 'rejected' ? [SOURCE_NAMES[index]] : []));
  const reasons: Record<string, string> = {};
  results.forEach((result, index) => {
    const reason = result.status === 'rejected' ? shortFailureReason(result.reason) : undefined;
    if (reason) reasons[SOURCE_NAMES[index]] = reason;
  });
  const [pending, requests, recent, proposals, orders, receipts, requisitions] = results;
  const items = buildQueue(
    {
      documents: [...pageItems(pending), ...pageItems(requests), ...pageItems(recent)],
      proposals: settledValue(proposals, []),
      orders: settledValue(orders, []),
      receipts: settledValue(receipts, []),
      requisitions: settledValue(requisitions, []),
    },
    { ...viewer, userId },
  );
  return { items, failed, reasons };
}
