import type { ProcedureSettingsEntry } from '@enterprise-platform/contracts-procedure-engine';
import type {
  ProcedureDefinition,
  ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';

export const PROCEDURE_STORE = Symbol('PROCEDURE_STORE');
export const PROCEDURE_CLOCK = Symbol('PROCEDURE_CLOCK');
export const PROCEDURE_ID_GENERATOR = Symbol('PROCEDURE_ID_GENERATOR');

export interface ProcedureTenantState {
  definitions: ProcedureDefinition[];
  instances: ProcedureInstance[];
  idempotency: Record<string, string>;
}

/** Chạy SQL trong ĐÚNG transaction của `ProcedureStore.transaction` (cùng kết nối, cùng commit / rollback). */
export interface ProcedureTransactionDb {
  query<TRow = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: TRow[]; rowCount: number | null }>;
}

export interface ProcedureTransactionContext {
  /**
   * Chỉ có ở kho PostgreSQL. Cho các bảng nằm ngoài `ProcedureTenantState` (như `attachments`) ghi cùng giao dịch với
   * state, để việc ở bảng đó và dòng nhật ký của hồ sơ cùng thành công hoặc cùng huỷ. Kho trong bộ nhớ không có.
   */
  readonly db?: ProcedureTransactionDb;
}

export interface ProcedureStore {
  read(tenantId: string): Promise<ProcedureTenantState>;
  transaction<TValue>(
    tenantId: string,
    operation: (state: ProcedureTenantState, context: ProcedureTransactionContext) => Promise<TValue> | TValue,
  ): Promise<TValue>;
  /**
   * Cấu hình module nằm ngoài `ProcedureTenantState` một cách có chủ đích.
   *
   * State đó được ghi lại toàn bộ ở mỗi transaction runtime; nhét cấu hình vào
   * đó thì mỗi lần duyệt một bước cũng ghi đè cấu hình, và ngược lại.
   */
  listSettings(tenantId: string): Promise<ProcedureSettingsEntry<unknown>[]>;
  /**
   * Upsert kèm kiểm tra version. Trả `undefined` khi dòng đã tồn tại mà
   * `expectedVersion` không khớp — bên gọi biến nó thành 409 thay vì ghi đè im
   * lặng lên thay đổi của người khác.
   */
  putSetting(
    tenantId: string,
    key: string,
    value: unknown,
    updatedBy: string,
    expectedVersion?: number,
  ): Promise<ProcedureSettingsEntry<unknown> | undefined>;
  /**
   * Hồ sơ lịch sử chỉ xem (chuyển từ 1Office), đọc thẳng bằng truy vấn có phân trang. Chúng KHÔNG có trong
   * `read()`/`transaction()`: state trong bộ nhớ chỉ gồm hồ sơ của máy chạy quy trình. Kho không có lịch sử thì bỏ trống.
   */
  listHistory?(tenantId: string, filter: ProcedureHistoryFilter): Promise<ProcedureHistoryRows>;
  /** Một hồ sơ lịch sử theo id (snapshot đầy đủ), hoặc `undefined`. Chưa soát quyền: bên gọi soát. */
  readHistoryInstance?(tenantId: string, instanceId: string): Promise<ProcedureInstance | undefined>;
}

export interface ProcedureHistoryFilter {
  /** Vắng: mọi hồ sơ (quản trị can thiệp). Có: chỉ hồ sơ người này khởi tạo hoặc có tên ở một bước (vai khác S). */
  readonly participantId?: string;
  /** Vắng: mọi trạng thái. `running`: còn đang xử lý ở 1Office lúc chuyển. */
  readonly status?: 'running' | 'completed' | 'cancelled';
  readonly query?: string;
  /** Mốc mở hồ sơ, ISO; `to` là mốc loại trừ. */
  readonly startedFrom?: string;
  readonly startedBefore?: string;
  readonly sort: 'newest' | 'oldest';
  readonly offset: number;
  readonly limit: number;
}

export interface ProcedureHistoryRows {
  readonly items: ProcedureInstance[];
  readonly total: number;
  readonly counts: { readonly running: number; readonly completed: number; readonly cancelled: number; readonly total: number };
}

export interface ProcedureClock {
  now(): Date;
}

export interface ProcedureIdGenerator {
  next(): string;
}
