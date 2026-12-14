/**
 * Ghi âm cuộc gọi/cuộc họp trên máy người dùng: phần logic thuần (không đụng trình duyệt) để thử nghiệm được. Bản ghi chỉ nằm trong bộ nhớ
 * máy người ghi cho tới khi người đó lưu về máy; không tải lên máy chủ. Chỉ người ghi thấy mình đang ghi; người khác trong phòng
 * không được báo (không có tín hiệu nào gửi đi). Hợp đồng: docs/internal-calls.md, mục "Ghi âm cuộc gọi".
 */

/* ------------------------------------------------------------ trạng thái ghi */

export type RecordingStatus = 'idle' | 'starting' | 'recording' | 'stopping';

export interface RecordingState {
  readonly status: RecordingStatus;
  /** Lúc bắt đầu ghi (ms), có khi `recording` / `stopping`. */
  readonly startedAt: number | null;
}

export type RecordingEvent =
  | { readonly type: 'start' }
  | { readonly type: 'started'; readonly at: number }
  | { readonly type: 'failed' }
  | { readonly type: 'stop' }
  | { readonly type: 'stopped' };

export const RECORDING_IDLE: RecordingState = { status: 'idle', startedAt: null };

/**
 * Máy trạng thái ghi: `idle → starting → recording → stopping → idle`. Sự kiện không hợp lệ với trạng thái hiện tại thì giữ nguyên (bấm hai
 * lần, cuộc gọi kết thúc đúng lúc đang dừng...). `failed` từ bất kỳ đâu về `idle`.
 */
export function nextRecordingState(state: RecordingState, event: RecordingEvent): RecordingState {
  switch (event.type) {
    case 'start':
      return state.status === 'idle' ? { status: 'starting', startedAt: null } : state;
    case 'started':
      return state.status === 'starting' ? { status: 'recording', startedAt: event.at } : state;
    case 'failed':
      return RECORDING_IDLE;
    case 'stop':
      return state.status === 'recording' ? { status: 'stopping', startedAt: state.startedAt } : state;
    case 'stopped':
      return state.status === 'stopping' ? RECORDING_IDLE : state;
    default:
      return state;
  }
}

/* ------------------------------------------------------------ lưu tệp */

/**
 * Bước của hộp lưu bản ghi sau khi dừng: `choose` = "Lưu bản ghi âm vào đâu?" (bấm để mở hộp chọn nơi lưu); `confirm-discard` = người dùng
 * vừa huỷ hộp chọn (hoặc bấm Bỏ), hỏi lại "Bỏ bản ghi âm này?" để không mất nhầm.
 */
export type RecordingSaveStep = 'choose' | 'confirm-discard';

/** Kết quả một lần lưu: đã ghi vào nơi chọn; đã tải xuống (trình duyệt không có hộp chọn nơi lưu); huỷ hộp chọn; cần bấm tay (trình duyệt đòi thao tác của người dùng); lỗi. */
export type RecordingSaveResult = 'saved' | 'downloaded' | 'cancelled' | 'needs-gesture' | 'failed';

/** Bước tiếp theo sau một lần lưu: `null` = xong (bỏ bản ghi khỏi bộ nhớ). */
export function nextSaveStep(result: RecordingSaveResult): RecordingSaveStep | null {
  if (result === 'saved' || result === 'downloaded') return null;
  if (result === 'cancelled') return 'confirm-discard';
  return 'choose';
}

/* ------------------------------------------------------------ định dạng */

export interface RecordingFormat {
  /** Loại truyền cho `MediaRecorder` (rỗng = để trình duyệt tự chọn). */
  readonly mimeType: string;
  readonly extension: string;
}

/**
 * Thứ tự ưu tiên: AAC trong MP4 (.m4a: nghe được ngay trên Windows, iPhone, Android, Zalo, Zoom... không cần cài thêm; Chrome/Edge/WebView2
 * từ bản 126 và Safari ghi được), rồi Opus trong WebM (trình duyệt cũ hơn, Firefox: Windows không mở được nếu chưa cài codec), rồi Opus trong Ogg.
 */
const FORMAT_CANDIDATES: readonly RecordingFormat[] = [
  { mimeType: 'audio/mp4;codecs=mp4a.40.2', extension: 'm4a' },
  { mimeType: 'audio/mp4', extension: 'm4a' },
  { mimeType: 'audio/webm;codecs=opus', extension: 'webm' },
  { mimeType: 'audio/webm', extension: 'webm' },
  { mimeType: 'audio/ogg;codecs=opus', extension: 'ogg' },
];

/** Chọn định dạng ghi theo `MediaRecorder.isTypeSupported`; không có loại nào thì để trình duyệt tự chọn (đuôi suy ra sau từ loại thật). */
export function pickRecordingFormat(isTypeSupported: (type: string) => boolean): RecordingFormat {
  for (const candidate of FORMAT_CANDIDATES) {
    try {
      if (isTypeSupported(candidate.mimeType)) return candidate;
    } catch {
      // trình duyệt lạ ném lỗi khi hỏi: thử loại sau
    }
  }
  return { mimeType: '', extension: 'webm' };
}

/** Đuôi tệp theo loại thật của bản ghi (`MediaRecorder.mimeType`), dùng khi trình duyệt tự chọn loại. */
export function extensionForMime(mimeType: string, fallback = 'webm'): string {
  const base = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (base === 'audio/webm' || base === 'video/webm') return 'webm';
  if (base === 'audio/mp4' || base === 'video/mp4' || base === 'audio/x-m4a' || base === 'audio/aac') return 'm4a';
  if (base === 'audio/ogg') return 'ogg';
  return fallback;
}

/** Loại cơ bản (bỏ `;codecs=...`) cho hộp chọn nơi lưu và `Blob`. */
export function baseMimeType(mimeType: string, extension: string): string {
  const base = mimeType.split(';')[0]?.trim().toLowerCase();
  if (base) return base;
  return extension === 'm4a' ? 'audio/mp4' : extension === 'ogg' ? 'audio/ogg' : 'audio/webm';
}

/* ------------------------------------------------------------ tên tệp */

const MAX_SLUG = 60;

/** Bỏ dấu tiếng Việt, chữ thường, chỉ giữ chữ/số, nối bằng `-` (tên tệp đi được trên mọi hệ điều hành). */
export function slugForFile(text: string): string {
  const plain = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return plain.slice(0, MAX_SLUG).replace(/-+$/g, '');
}

const pad = (value: number) => String(value).padStart(2, '0');

/** `yyyyMMdd-HHmm` theo giờ máy người dùng. */
export function recordingStamp(at: Date): string {
  return `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`;
}

/** Tên mặc định của bản ghi: `ghi-am-<tên cuộc gọi hoặc người kia>-<yyyyMMdd-HHmm>.<đuôi>`. */
export function recordingFileName(title: string, at: Date, extension: string): string {
  const slug = slugForFile(title) || 'cuoc-goi';
  const ext = extension.replace(/^\.+/, '').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'webm';
  return `ghi-am-${slug}-${recordingStamp(at)}.${ext}`;
}

/** Dung lượng dễ đọc cho hộp lưu. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}
