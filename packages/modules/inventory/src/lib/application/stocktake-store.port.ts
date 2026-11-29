import type {
  StocktakeLine,
  StocktakeLineAudit,
  StocktakeLinesResult,
  StocktakeListQuery,
  StocktakePage,
  StocktakeReservationShortfall,
  StocktakeScopeType,
  StocktakeSession,
  StockDocument,
  UpdateStocktakeLineInput,
} from '@enterprise-platform/contracts-inventory';
import type { NewStockDocumentInput } from './stock-document-store.port.js';

export const STOCKTAKE_STORE = Symbol('STOCKTAKE_STORE');

export interface NewStocktakeInput {
  readonly title: string;
  readonly warehouseCode: string;
  readonly stocktakeDate?: string;
  readonly scopeType: StocktakeScopeType;
  readonly scopeCategories?: readonly string[];
  readonly scopeMaterialCodes?: readonly string[];
  readonly leadAuditor?: string;
  readonly auditors?: readonly string[];
  readonly note?: string;
  readonly createdBy: string;
}

export interface StocktakeLineFilter {
  readonly status?: StocktakeLine['status'];
  readonly search?: string;
  readonly hasDiffOnly?: boolean;
}

/** Người thao tác, ghi lên nhật ký sửa số đếm (`operator` giới hạn 100 ký tự). */
export interface StocktakeActor {
  readonly id: string;
  readonly name: string;
}

/** Đổi trạng thái đợt sang một trong các trạng thái này, kèm người làm và lý do nếu có. */
export interface StocktakeTransition {
  readonly to: 'COUNTING' | 'PENDING_APPROVAL' | 'APPROVED' | 'CANCELLED';
  readonly actorId: string;
  readonly reason?: string;
}

/** Việc ghi sổ kiểm kê nguyên tử: service chỉ khai luật, store chạy cả chuỗi trong một transaction. */
export interface StocktakePostPlan {
  readonly actorId: string;
  /** Chạy trên đợt đã khoá `FOR UPDATE` (đợt chưa Đã ghi sổ); ném lỗi nếu không được ghi sổ. */
  readonly check: (current: StocktakeSession) => void;
  /**
   * Dựng chứng từ điều chỉnh từ các dòng của đợt đã khoá; `undefined` khi không có dòng chênh lệch.
   * Ném lỗi (dòng lô, serial thiếu chi tiết...) thì không gì được ghi.
   */
  readonly buildDocument: (
    current: StocktakeSession,
    lines: readonly StocktakeLine[],
  ) => NewStockDocumentInput | undefined;
}

export interface StocktakePostOutcome {
  readonly session: StocktakeSession;
  /**
   * Chứng từ điều chỉnh vừa ghi sổ. Vắng khi đợt không có chênh lệch HOẶC đợt đã Đã ghi sổ từ trước (`replayed`):
   * khi đó bên gọi đọc chứng từ theo `session.documentId`.
   */
  readonly document?: StockDocument;
  /** Đợt đã Đã ghi sổ trước lời gọi này: không làm gì thêm. */
  readonly replayed: boolean;
  /** Vật tư có giữ chỗ không còn đủ hàng sau điều chỉnh giảm của đợt (khả dụng âm). */
  readonly reservationShortfalls: readonly StocktakeReservationShortfall[];
}

/**
 * Kho lưu kiểm kê. Mọi thao tác đổi dữ liệu khoá đợt `FOR UPDATE`, gọi `check`
 * trên bản ghi mới nhất (nên ném lỗi nếu không hợp lệ) rồi áp thay đổi, tất cả
 * trong một transaction.
 */
export interface StocktakeStore {
  list(tenantId: string, query: StocktakeListQuery): Promise<StocktakePage>;
  /** Tìm theo id (UUID) hoặc mã đợt. */
  get(tenantId: string, key: string): Promise<StocktakeSession | null>;
  lines(tenantId: string, key: string, filter?: StocktakeLineFilter): Promise<StocktakeLine[]>;
  audits(tenantId: string, key: string): Promise<StocktakeLineAudit[]>;
  create(tenantId: string, input: NewStocktakeInput): Promise<StocktakeSession>;
  /**
   * Chụp số tồn sổ sách của phạm vi kiểm kê thành các dòng, đặt `snapshot_at` và
   * chuyển sang Đang kiểm đếm. Phạm vi không có vật tư nào thì ném lỗi.
   */
  start(
    tenantId: string,
    key: string,
    actorId: string,
    check: (current: StocktakeSession) => void,
  ): Promise<StocktakeLinesResult>;
  /** Ghi số đếm của một hoặc nhiều dòng, tính chênh lệch và ghi nhật ký khi số đếm đổi. */
  saveLines(
    tenantId: string,
    key: string,
    actor: StocktakeActor,
    updates: readonly UpdateStocktakeLineInput[],
    check: (current: StocktakeSession) => void,
  ): Promise<StocktakeLinesResult>;
  transition(
    tenantId: string,
    key: string,
    change: StocktakeTransition,
    check: (current: StocktakeSession, lines: readonly StocktakeLine[]) => void,
  ): Promise<StocktakeSession>;
  /**
   * Ghi sổ cân kho NGUYÊN TỬ: trong MỘT transaction khoá đợt, kiểm `check`, dựng và ghi sổ chứng từ điều chỉnh (khoá
   * chống lặp `stocktake:<id>`, tồn thực tế, không chặn vì giữ chỗ) rồi đánh dấu đợt Đã ghi sổ. Lỗi ở bất kỳ bước
   * nào thì rollback cả ba: không có chứng từ mồ côi, không có đợt Đã ghi sổ mà thiếu chứng từ. Đợt đã Đã ghi sổ thì
   * trả `replayed` và không đổi gì.
   */
  postAtomically(tenantId: string, key: string, plan: StocktakePostPlan): Promise<StocktakePostOutcome>;
  /**
   * Đánh dấu Đã ghi sổ và gắn chứng từ điều chỉnh (nếu có). Đường cũ hai giao dịch, không còn dùng cho ghi sổ kiểm kê;
   * giữ lại cho tương thích.
   */
  markPosted(
    tenantId: string,
    key: string,
    input: { readonly documentId?: string; readonly actorId: string },
    check: (current: StocktakeSession) => void,
  ): Promise<StocktakeSession>;
}
