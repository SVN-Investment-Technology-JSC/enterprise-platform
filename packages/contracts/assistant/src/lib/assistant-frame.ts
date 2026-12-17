/**
 * Tin nhắn `postMessage` giữa khung ERP (ModuleShell), khung chat Trợ lý (iframe) và trang form nhúng trong card của
 * khung chat (iframe lồng, cùng tên miền ERP).
 *
 * Luồng một thao tác: khung chat đặt card chứa trang form nhúng của phân hệ (`assistantFormPath`) → trang báo
 * `formReady` → khung chat gửi `action` kèm bản nháp → trang mở chính form của phân hệ ngay trong card, điền sẵn →
 * người dùng lưu hoặc đóng → trang trả `result`; `formSize` báo chiều cao để card co giãn. Gửi lại `action` cùng
 * `requestId` thì form đang mở chỉ cập nhật các ô có trong bản nháp. Trang ERP phía sau không chuyển trang.
 * Bên nhận luôn kiểm `event.origin` (và `event.source`) trước khi đọc, và chỉ tin tin nhắn qua
 * `isAssistantFrameMessage`.
 */
export const ASSISTANT_MESSAGE = {
  /** Khung ERP báo trang đang mở (đường dẫn kèm query và hash). */
  page: 'savina-assistant:page',
  /** Khung chat đã sẵn sàng nhận tin. */
  ready: 'savina-assistant:ready',
  /** Khung chat xin đóng ngăn Trợ lý. */
  close: 'savina-assistant:close',
  /** Khung chat gửi bản nháp cho trang form nhúng trong card (lần đầu, và mỗi lần sửa tiếp). */
  action: 'savina-assistant:action',
  /** Trang form nhúng trả kết quả của thao tác. */
  result: 'savina-assistant:result',
  /** Khung ERP báo quyền trong công ty vừa đổi: khung chat lấy lại danh sách phím tắt. */
  refresh: 'savina-assistant:refresh',
  /** Khung ERP đẩy một câu hỏi vào khung chat, ví dụ "Tạo việc" từ một tin nhắn. */
  ask: 'savina-assistant:ask',
  /** Trang form nhúng trong card đã sẵn sàng nhận bản nháp (`action`). */
  formReady: 'savina-assistant:form-ready',
  /** Trang form nhúng báo chiều cao nội dung để card co giãn theo. */
  formSize: 'savina-assistant:form-size',
  /** Khung chat yêu cầu Trợ lý thao tác trực tiếp trên màn hình ERP hiện tại. */
  screenRun: 'savina-assistant:screen-run',
  /** Khung chat yêu cầu dừng phiên thao tác màn hình đang chạy. */
  screenStop: 'savina-assistant:screen-stop',
  /** Khung ERP báo tiến độ/kết quả phiên thao tác màn hình về khung chat. */
  screenStatus: 'savina-assistant:screen-status',
  /** Khung ERP báo khả năng bật/tắt thao tác màn hình cho khung chat khi sẵn sàng. */
  screenCapability: 'savina-assistant:screen-capability',
} as const;

export type AssistantMessageType =
  (typeof ASSISTANT_MESSAGE)[keyof typeof ASSISTANT_MESSAGE];

export interface AssistantActionRequest {
  /** `key` của thao tác đã khai báo bằng `defineAssistantActions`. */
  readonly key: string;
  /** Do Trợ lý sinh, để ghép kết quả trả về với yêu cầu. */
  readonly requestId: string;
  /**
   * Giá trị điền sẵn theo tên trường của request; popup vẫn kiểm lại như khi người dùng tự nhập. Gửi lại cùng
   * `requestId` khi form đang mở thì chỉ cập nhật các ô có trong bản nháp.
   */
  readonly draft: Readonly<Record<string, unknown>>;
  /** Trang đầy đủ của phân hệ có form này, để mở xem khi cần (khung chat không chuyển trang ERP). */
  readonly page?: string;
  /** Mã biến thể (loại đơn tuỳ chỉnh, quy trình) khi thao tác khai `variants`. */
  readonly variant?: string;
}

/**
 * - `saved`: người dùng đã lưu.
 * - `cancelled`: người dùng đóng popup.
 * - `unavailable`: phân hệ không có thao tác này lúc này (chưa sẵn sàng, hoặc người dùng không có quyền).
 * - `failed`: lưu lỗi; `message` là câu đọc được cho người dùng.
 */
export type AssistantActionOutcome = 'saved' | 'cancelled' | 'unavailable' | 'failed';

export interface AssistantActionResult {
  readonly requestId: string;
  readonly key: string;
  readonly outcome: AssistantActionOutcome;
  /** Mã bản ghi vừa tạo hoặc sửa, khi `saved`. */
  readonly id?: string;
  /** Tên ngắn của bản ghi để Trợ lý nhắc lại, ví dụ tiêu đề cuộc họp. */
  readonly label?: string;
  /** Đường dẫn mở bản ghi trong ERP. */
  readonly href?: string;
  readonly message?: string;
}

export interface AssistantAsk {
  readonly text: string;
  /** Phạm vi của câu hỏi, thay cho trang đang mở: đứng ở phân hệ khác vẫn mở được form của trang này. */
  readonly page: string;
}

/** Chế độ hỏi xác nhận trước khi Trợ lý bấm nút có thể thay đổi dữ liệu. */
export type ScreenConfirmMode = 'all-mutations' | 'destructive-only';

/** Trạng thái vòng đời của một phiên thao tác trực tiếp trên màn hình ERP. */
export type ScreenRunStatus = 'running' | 'confirming' | 'completed' | 'stopped' | 'error';

export interface AssistantScreenRunRequest {
  readonly runId: string;
  readonly task: string;
}

export interface AssistantScreenStopRequest {
  readonly runId?: string;
}

export interface AssistantScreenStatus {
  readonly runId: string;
  readonly status: ScreenRunStatus;
  readonly step?: number;
  readonly maxSteps?: number;
  readonly message?: string;
  readonly action?: string;
}

export interface AssistantScreenCapability {
  readonly enabled: boolean;
  readonly maxSteps: number;
  readonly confirmMode: ScreenConfirmMode;
}

export type AssistantFrameMessage =
  | { readonly type: typeof ASSISTANT_MESSAGE.page; readonly page: string }
  | { readonly type: typeof ASSISTANT_MESSAGE.ready }
  | { readonly type: typeof ASSISTANT_MESSAGE.close }
  | { readonly type: typeof ASSISTANT_MESSAGE.refresh }
  | ({ readonly type: typeof ASSISTANT_MESSAGE.ask } & AssistantAsk)
  | { readonly type: typeof ASSISTANT_MESSAGE.formReady; readonly requestId: string }
  | { readonly type: typeof ASSISTANT_MESSAGE.formSize; readonly requestId: string; readonly height: number }
  | ({ readonly type: typeof ASSISTANT_MESSAGE.action } & AssistantActionRequest)
  | ({ readonly type: typeof ASSISTANT_MESSAGE.result } & AssistantActionResult)
  | ({ readonly type: typeof ASSISTANT_MESSAGE.screenRun } & AssistantScreenRunRequest)
  | ({ readonly type: typeof ASSISTANT_MESSAGE.screenStop } & AssistantScreenStopRequest)
  | ({ readonly type: typeof ASSISTANT_MESSAGE.screenStatus } & AssistantScreenStatus)
  | ({ readonly type: typeof ASSISTANT_MESSAGE.screenCapability } & AssistantScreenCapability);

const OUTCOMES: readonly string[] = ['saved', 'cancelled', 'unavailable', 'failed'];
const SCREEN_CONFIRM_MODES: readonly string[] = ['all-mutations', 'destructive-only'];
const SCREEN_RUN_STATUSES: readonly string[] = ['running', 'confirming', 'completed', 'stopped', 'error'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function optionalNonNegativeFiniteNumber(value: unknown): boolean {
  return value === undefined || isNonNegativeFiniteNumber(value);
}

/** Kiểm hình dạng tin nhắn nhận qua `postMessage`; không thay cho việc kiểm `event.origin`. */
export function isAssistantFrameMessage(value: unknown): value is AssistantFrameMessage {
  if (!isRecord(value)) return false;
  switch (value['type']) {
    case ASSISTANT_MESSAGE.page:
      return typeof value['page'] === 'string';
    case ASSISTANT_MESSAGE.ready:
    case ASSISTANT_MESSAGE.close:
    case ASSISTANT_MESSAGE.refresh:
      return true;
    case ASSISTANT_MESSAGE.ask:
      return typeof value['text'] === 'string' && typeof value['page'] === 'string';
    case ASSISTANT_MESSAGE.formReady:
      return typeof value['requestId'] === 'string';
    case ASSISTANT_MESSAGE.formSize:
      return (
        typeof value['requestId'] === 'string' &&
        typeof value['height'] === 'number' &&
        Number.isFinite(value['height']) &&
        value['height'] >= 0
      );
    case ASSISTANT_MESSAGE.action:
      return (
        typeof value['key'] === 'string' &&
        typeof value['requestId'] === 'string' &&
        isRecord(value['draft']) &&
        optionalString(value['variant']) &&
        (value['page'] === undefined ||
          (typeof value['page'] === 'string' && value['page'].startsWith('/') && !value['page'].startsWith('//')))
      );
    case ASSISTANT_MESSAGE.result:
      return (
        typeof value['key'] === 'string' &&
        typeof value['requestId'] === 'string' &&
        OUTCOMES.includes(value['outcome'] as string) &&
        optionalString(value['id']) &&
        optionalString(value['label']) &&
        optionalString(value['href']) &&
        optionalString(value['message'])
      );
    case ASSISTANT_MESSAGE.screenRun:
      return isNonEmptyString(value['runId']) && isNonEmptyString(value['task']);
    case ASSISTANT_MESSAGE.screenStop:
      return value['runId'] === undefined || isNonEmptyString(value['runId']);
    case ASSISTANT_MESSAGE.screenStatus:
      return (
        isNonEmptyString(value['runId']) &&
        SCREEN_RUN_STATUSES.includes(value['status'] as string) &&
        optionalNonNegativeFiniteNumber(value['step']) &&
        optionalNonNegativeFiniteNumber(value['maxSteps']) &&
        optionalString(value['message']) &&
        optionalString(value['action'])
      );
    case ASSISTANT_MESSAGE.screenCapability:
      return (
        typeof value['enabled'] === 'boolean' &&
        isNonNegativeFiniteNumber(value['maxSteps']) &&
        SCREEN_CONFIRM_MODES.includes(value['confirmMode'] as string)
      );
    default:
      return false;
  }
}
