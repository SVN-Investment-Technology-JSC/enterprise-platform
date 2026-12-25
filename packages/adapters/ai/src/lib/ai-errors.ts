/**
 * Lỗi của adapter AI, mang mã máy để tầng gọi đổi sang câu tiếng Việt và mã HTTP. Không bao giờ chứa nội dung tài liệu.
 */
export type AiErrorCode =
  | 'CONTRACT_SCANNED_UNSUPPORTED'
  | 'CONTRACT_FORMAT_UNSUPPORTED'
  | 'CONTRACT_TOO_LARGE'
  | 'CONTRACT_EMPTY'
  | 'AI_BUSY'
  | 'AI_UNAVAILABLE'
  | 'AI_INVALID_OUTPUT';

export class AiAdapterError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = 'AiAdapterError';
  }
}
