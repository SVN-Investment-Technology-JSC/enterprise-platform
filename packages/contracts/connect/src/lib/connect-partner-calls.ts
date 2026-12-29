import { partnerItemId } from './connect-partner.js';

/*
 * Cầu nối tài khoản ERP (docs/connect-tai-khoan-erp.md): GỌI / HỌP và THÔNG BÁO của hội thoại mình là KHÁCH ở doanh nghiệp khác, phía ERP.
 */

/**
 * Sự kiện socket NHÂN VIÊN (socket ERP thường): một sự kiện cuộc gọi phía khách (`call.incoming`, `call.state`) của chính mình ở doanh nghiệp B. Bao thư có
 * `tenantId` = B, `userId` = mã khách của mình ở B (`PartnerTenant.customerId`), `data` = {@link ConnectPartnerCallSignal}. Bọc tên riêng để màn cuộc gọi NỘI BỘ của ERP
 * (nghe `call.*`) không bao giờ đổ chuông cuộc gọi phía khách.
 */
export const CONNECT_PARTNER_CALL_EVENT = 'connect.partner.call';

export interface ConnectPartnerCallSignal {
  /** Tên sự kiện gốc của cuộc gọi phía khách (`call.incoming`, `call.state`...). */
  readonly type: string;
  /** Thân gốc: `CallIncoming` (call.incoming) hoặc `CallState` (call.state), bản đã lọc cho khách. */
  readonly data: unknown;
}

/** Gốc REST cuộc gọi phía khách qua cầu nối (realtime-api, phiên ERP): cùng hậu tố với `/api/connect/v1/calls`. */
export function connectPartnerCallRestRoot(tenantCode: string): string {
  return `/api/realtime/v1/connect-partner/${encodeURIComponent(tenantCode)}/calls`;
}

export type ConnectPartnerCallAction = 'accept' | 'decline' | 'end' | 'heartbeat' | 'token' | 'events' | 'add';

export function connectPartnerCallRestPath(tenantCode: string, callId: string, action: ConnectPartnerCallAction): string {
  return `${connectPartnerCallRestRoot(tenantCode)}/${encodeURIComponent(callId)}/${action}`;
}

export function connectPartnerMeetingJoinPath(tenantCode: string, meetingId: string): string {
  return `${connectPartnerCallRestRoot(tenantCode)}/meetings/${encodeURIComponent(meetingId)}/join`;
}

/**
 * Sự kiện tích hợp (tenant = công ty A của người nhận): báo người dùng ERP A có tin / thông báo mới trong hội thoại mình là khách ở doanh nghiệp B. Worker của B phát
 * sau khi tính người nhận theo đúng luật đẩy cho khách (bỏ người đang xem, tắt tiếng, đã rời); worker của A gửi Web Push trình duyệt, realtime-api báo trợ lý máy tính.
 * KHÔNG gửi FCM (app điện thoại đã nhận FCM của B qua thiết bị đăng ký bằng cầu nối).
 */
export const CONNECT_PARTNER_NOTICE_EVENT = 'connect.partner.notice';

export interface ConnectPartnerNoticePayload {
  /** Người dùng ERP ở công ty A (tenant của sự kiện). */
  readonly userId: string;
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly conversationId: string;
  /** Sự kiện gốc ở B (`connect.message.sent` / `connect.notice`): khử trùng. */
  readonly sourceEventId: string;
  readonly kind: 'message' | 'notice';
  /** Chữ dựng sẵn ở B (đã theo cài đặt ẩn xem trước của B và của khách). */
  readonly title: string;
  readonly body: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TENANT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Đọc thân `connect.partner.notice`; sai dạng thì null. */
export function parsePartnerNotice(raw: unknown): ConnectPartnerNoticePayload | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const v = raw as Record<string, unknown>;
  const text = (key: string, max: number) => (typeof v[key] === 'string' ? (v[key] as string).slice(0, max) : '');
  const userId = text('userId', 64);
  const conversationId = text('conversationId', 64);
  const sourceEventId = text('sourceEventId', 64);
  const tenantCode = text('tenantCode', 63);
  if (!UUID.test(userId) || !UUID.test(conversationId) || !UUID.test(sourceEventId) || !TENANT.test(tenantCode)) return null;
  const title = text('title', 200);
  if (!title) return null;
  return {
    userId: userId.toLowerCase(),
    tenantCode,
    tenantName: text('tenantName', 200),
    conversationId: conversationId.toLowerCase(),
    sourceEventId: sourceEventId.toLowerCase(),
    kind: v['kind'] === 'notice' ? 'notice' : 'message',
    title,
    body: text('body', 500),
  };
}

/** Đường mở hội thoại trong ERP (web và trợ lý máy tính): tab Khách hàng của khung chat, đúng mục `p~<mã-dn>~<id>`. */
export function partnerNoticeLink(tenantCode: string, conversationId: string): string {
  return `/dashboard#chat/khach/${partnerItemId(tenantCode, conversationId.toLowerCase())}`;
}
