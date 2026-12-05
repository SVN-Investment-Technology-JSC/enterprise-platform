/**
 * Vào họp bằng link (docs/meeting-link-api.md): sự kiện socket `meeting.join` (client → máy chủ), ack là {@link CallAck}.
 *
 * Một lời gửi làm đủ: kiểm cuộc họp thuộc công ty của người gọi (hỏi core API `GET platform/v1/meetings/by-code/:code` bằng cookie của chính
 * họ), tạo phòng nếu chưa có (người đầu tiên), thêm người này vào phòng ở trạng thái `joined` (không đổ chuông, không cần ai mời), gắn socket
 * này vào phòng (socket ngắt thì tự rời) và báo `call.state` cho mọi người trong phòng (kể cả người vừa vào). Ack `ok: true` có `call` (có
 * `call.meeting`, không có `conversationId`); client rồi xin thẻ LiveKit bằng `POST realtime/v1/calls/:callId/token` như sau khi nhận máy.
 *
 * Từ đó phòng dùng y như cuộc gọi nhóm: `call.heartbeat` mỗi 20 giây, `call.moderate` (mute/kick/make-host), `call.add` (mời thêm, đổ chuông
 * ở thiết bị người được mời), `call.end` (rời; `all: true` của chủ phòng = kết thúc cho tất cả).
 */
export const CALL_MEETING_JOIN_CLIENT_EVENT = 'meeting.join';

export interface CallMeetingJoinMessage {
  /** Mã link 12 ký tự (chữ hoa/thường đều được; máy chủ tự chuẩn hoá). */
  readonly code: string;
}

/** Câu trả lời CHUNG khi cuộc họp không tồn tại / hết hạn / đã thu hồi / khác công ty (không lộ gì). */
export const MEETING_JOIN_NOT_FOUND_MESSAGE = 'Cuộc họp không tồn tại hoặc bạn không có quyền.';
