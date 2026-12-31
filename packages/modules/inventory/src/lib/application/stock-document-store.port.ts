import type {
  MovementCounterparty,
  PostedStockDocument,
  StockDocument,
  StockDocumentLineDirection,
  StockDocumentListQuery,
  StockDocumentLotInput,
  StockDocumentPage,
  StockDocumentType,
  QualityStatus,
} from '@enterprise-platform/contracts-inventory';
import type { ReturnedLineUsage } from '../domain/sales-return-policy.js';
import type { PostingOrigin } from '../domain/stock-document-policy.js';

export const STOCK_DOCUMENT_STORE = Symbol('STOCK_DOCUMENT_STORE');

/** Dòng đã chuẩn hoá: chiều đã suy theo loại chứng từ, số lượng đã kiểm dương. */
export interface StockDocumentLineDraft {
  readonly materialCode: string;
  readonly quantity: number;
  readonly direction: StockDocumentLineDirection;
  readonly unitCost: number;
  /** Dòng xuất trừ vào giữ hàng này; chỉ có ở chứng từ xuất. */
  readonly reservationId?: string;
  /** Serial đã bỏ khoảng trắng, không lặp, đúng bằng số lượng. */
  readonly serials?: readonly string[];
  /** Lô đã chuẩn hoá: số lô viết hoa; dòng xuất chỉ có số lô. */
  readonly lot?: StockDocumentLotInput;
  /**
   * Chỉ khi dòng nhập tạo lô MỚI: trạng thái chất lượng của lô (nhập trả vào kho
   * cách ly tạo lô Chờ kiểm định). Lô đã có thì giữ trạng thái của nó.
   */
  readonly newLotQuality?: QualityStatus;
  /** Số lô gốc để chép ngày sản xuất, hạn dùng, nhà cung cấp sang lô mới. */
  readonly copyLotFrom?: string;
  /** Dòng nhập trả: id dòng xuất gốc để lấy giá vốn. */
  readonly sourceLineId?: string;
  readonly note?: string;
}

export interface NewStockDocumentInput {
  readonly docType: StockDocumentType;
  readonly warehouseCode: string;
  readonly targetWarehouseCode?: string;
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly idempotencyKey?: string;
  /**
   * Dấu nội dung yêu cầu của API nội bộ. Có thì gọi lại cùng khoá mà khác dấu bị
   * 409; không có (màn Kho, đường cũ) thì cùng khoá trả chứng từ cũ như trước.
   */
  readonly requestHash?: string;
  readonly documentDate?: string;
  readonly note?: string;
  readonly createdBy: string;
  readonly lines: readonly StockDocumentLineDraft[];
}

/** Tuỳ chọn khi ghi sổ ngay lúc tạo. */
export interface PostOptions {
  /**
   * Trạng thái chất lượng của hàng nhận vào (serial nhập); nhập trả qua API nội
   * bộ dùng Chờ kiểm định để hàng không tính vào khả dụng.
   */
  readonly inboundQuality?: QualityStatus;
  /**
   * Nhập lại hàng đã xuất ra hiện trường (tháo khỏi thiết bị, thanh lý về kho):
   * bút toán nhập ghi loại RETURN và lịch sử serial ghi RETURN như đường cũ.
   */
  readonly returnToStock?: boolean;
  /**
   * Dòng xuất của mặt hàng theo serial mà chưa ghi serial: tự chọn đủ số serial
   * Trong kho, Đạt tại kho xuất (serial nhập trước, rồi theo số serial), khoá
   * FOR UPDATE trong cùng transaction ghi sổ. Không đủ thì 400 SERIALS_REQUIRED.
   * Dùng cho đường lắp cũ không gửi serial.
   */
  readonly autoPickSerials?: boolean;
  /** Nơi nhập đến từ / nơi xuất đi đến (nhà cung cấp, bộ phận, khách…), ghi lên các dòng sổ cái của chứng từ. */
  readonly counterparty?: MovementCounterparty;
  /**
   * Đường ghi sổ được miễn bước duyệt (danh sách trắng ở `stock-document-policy`).
   * Không khai thì chứng từ cần duyệt không ghi sổ ngay: `createAndPost` để nó ở
   * Chờ duyệt và trả `transactions: []` (ISS-BE-006).
   */
  readonly origin?: PostingOrigin;
  /**
   * Chứng từ điều chỉnh của kiểm kê (ADJUSTMENT nguồn `stocktake`): kiểm kê phản ánh tồn THỰC TẾ nên dòng giảm chỉ cần tồn
   * thực tế không âm, KHÔNG bị chặn vì phần giữ chỗ hay hàng không Đạt (khả dụng được phép âm). Chỉ nhận cho đúng loại
   * chứng từ đó; loại khác khai cờ này thì lỗi. Mọi chứng từ khác giữ nguyên kiểm tồn khả dụng.
   */
  readonly physicalCount?: boolean;
  /**
   * Tenant không áp dụng bước duyệt cho loại chứng từ này (`documents.approval`, mặc định hoặc riêng theo nhóm):
   * chứng từ ghi sổ ngay như loại có nguồn đã duyệt. Chỉ service đặt từ cài đặt của tenant; mặc định không đặt (ISS-BE-006).
   */
  readonly approvalWaivedFor?: (docType: StockDocumentType) => boolean;
}

export interface StockDocumentPatch {
  readonly warehouseCode?: string;
  readonly targetWarehouseCode?: string;
  readonly documentDate?: string;
  readonly note?: string;
  readonly lines?: readonly StockDocumentLineDraft[];
}

/**
 * Việc store làm trên chứng từ đã khoá, do hàm `decide` của service trả về sau
 * khi kiểm máy trạng thái trên bản ghi mới nhất.
 */
export type StockDocumentChange =
  | { readonly kind: 'update'; readonly patch: StockDocumentPatch; /** Người sửa, ghi vào nhật ký. */ readonly actorId?: string }
  | {
      readonly kind: 'transition';
      readonly to: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
      readonly actorId: string;
      readonly reason?: string;
      /**
       * Người làm ghi vào sự kiện huỷ (`inventory.stock-document.cancelled`); không khai thì là `actorId`. Phân hệ khác
       * huỷ thay mà không gửi người làm thì `null` (không ghi id hệ thống vào sự kiện).
       */
      readonly eventActorId?: string | null;
      /** Phân hệ nguồn tự huỷ qua API nội bộ: ghi `cancelledBySource` vào sự kiện huỷ. */
      readonly bySource?: boolean;
      /**
       * Chỉ với `to: 'APPROVED'`: duyệt xong ghi sổ luôn trong CÙNG transaction. Ghi sổ lỗi (thiếu tồn...) thì cả duyệt
       * lẫn ghi sổ cùng rollback, chứng từ vẫn Chờ duyệt.
       */
      readonly postAfter?: boolean;
    }
  /** Người lập thu hồi chứng từ Chờ duyệt về Nháp (chưa ghi sổ nên không đụng tồn); ghi nhật ký `WITHDRAWN`. */
  | { readonly kind: 'withdraw'; readonly actorId: string }
  | { readonly kind: 'post'; readonly actorId: string };

/** Chứng từ tìm theo khoá chống lặp (ISS-BE-031): đủ để biết đã cấp chưa và đối dấu nội dung. */
export interface IdempotentDocumentRef {
  readonly id: string;
  readonly code: string;
  readonly status: StockDocument['status'];
  readonly idempotencyKey: string;
  readonly requestHash?: string;
  readonly sourceType?: string;
  readonly sourceId?: string;
}

/** Số liệu đọc dưới khoá chứng từ xuất gốc để lập phiếu nhập trả theo nó. */
export interface ReturnDraftContext {
  /** Mã chứng từ đảo của chứng từ gốc; chưa bị đảo thì null. */
  readonly reversedByCode: string | null;
  /** Các dòng nhập trả chưa huỷ (chưa bị đảo) đang tham chiếu dòng của chứng từ gốc. */
  readonly returned: readonly ReturnedLineUsage[];
}

export interface StockDocumentStore {
  list(tenantId: string, query: StockDocumentListQuery): Promise<StockDocumentPage>;
  /** Tìm theo id (UUID) hoặc theo mã chứng từ. */
  get(tenantId: string, key: string): Promise<StockDocument | null>;
  /**
   * Chứng từ có khoá chống lặp đúng bằng một khoá gốc, hoặc bắt đầu bằng `<khoá gốc>:`
   * (các chứng từ con của cùng một yêu cầu). Không có thì mảng rỗng.
   */
  findByIdempotencyPrefixes(
    tenantId: string,
    prefixes: readonly string[],
  ): Promise<IdempotentDocumentRef[]>;
  /** Chứng từ của các nguồn (`source_type`, `source_id`), kèm dòng; mới nhất trước trong mỗi nguồn. */
  listBySources(tenantId: string, sourceType: string, sourceIds: readonly string[]): Promise<StockDocument[]>;
  /** Tạo chứng từ Nháp. Có `idempotencyKey` đã dùng thì trả chứng từ cũ. */
  create(tenantId: string, input: NewStockDocumentInput): Promise<StockDocument>;
  /**
   * Khoá chứng từ `FOR UPDATE`, gọi `decide` trên bản mới nhất rồi áp thay đổi,
   * tất cả trong một transaction. `decide` ném lỗi thì không gì được ghi.
   */
  change(
    tenantId: string,
    key: string,
    decide: (current: StockDocument) => StockDocumentChange,
    options?: PostOptions,
  ): Promise<PostedStockDocument>;
  /**
   * Tạo và ghi sổ ngay trong cùng một transaction (đường API cũ, chứng từ một dòng).
   * Chứng từ cần duyệt mà không có nguồn miễn thì chỉ tạo và gửi duyệt (Chờ duyệt).
   */
  createAndPost(
    tenantId: string,
    input: NewStockDocumentInput,
    postedBy: string,
    options?: PostOptions,
  ): Promise<PostedStockDocument>;
  /**
   * Phiếu nhập trả NHÁP theo một chứng từ xuất đã ghi sổ, trong một transaction: khoá chứng từ gốc; khoá chống lặp đã
   * có thì trả phiếu đã tạo (khác `requestHash` thì 409); không thì gọi `build` trên chứng từ gốc đã khoá cùng phần đã
   * nhập trả, rồi tạo phiếu theo kết quả. `build` ném lỗi thì không gì được ghi.
   */
  createReturnDraft(
    tenantId: string,
    originalKey: string,
    replay: { readonly idempotencyKey: string; readonly requestHash: string },
    build: (original: StockDocument, context: ReturnDraftContext) => NewStockDocumentInput,
  ): Promise<StockDocument>;
  /**
   * Tạo chứng từ đảo của chứng từ gốc và ghi sổ ngay, trong một transaction.
   * `check` chạy trên chứng từ gốc đã khoá.
   */
  reverse(
    tenantId: string,
    key: string,
    actorId: string,
    check: (original: StockDocument) => void,
  ): Promise<PostedStockDocument>;
}
