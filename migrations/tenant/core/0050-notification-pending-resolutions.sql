-- Dấu "việc đã xong" của thông báo cần xử lý (đơn đã duyệt, hồ sơ đã sang lượt khác, phiếu đã xử lý...).
-- Khi notification-worker xử lý song song sự kiện "cần xử lý" và sự kiện "việc xong" của CÙNG một bản ghi (hay gặp khi phát bù
-- hàng loạt sự kiện tồn), lượt xoá có thể chạy trước khi thông báo của vài người nhận kịp ghi, và thông báo đó nằm lại mãi
-- (sự cố 14/12/2026: 23 thông báo sót ở Savina). Lượt xoá ghi lại dấu ở đây; thông báo cần xử lý ghi sau mà sinh không muộn hơn
-- dấu thì không tạo nữa. Hai bên cùng khoá theo bản ghi (pg_advisory_xact_lock) nên không còn khe giữa xoá và ghi.
CREATE TABLE IF NOT EXISTS notification_schema.pending_resolutions (
  id bigserial PRIMARY KEY,
  module text NOT NULL,
  ref text NOT NULL,
  kinds text[],
  user_ids uuid[],
  except_event_id text,
  not_after timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pending_resolutions_ref_idx ON notification_schema.pending_resolutions (module, ref);
CREATE INDEX IF NOT EXISTS pending_resolutions_created_idx ON notification_schema.pending_resolutions (created_at);

-- Cùng khe như trên ở đường thu hồi/xoá tin: tin chat (lõi, công việc) hay trao đổi hồ sơ bị xoá trong lúc thông báo "nhắc đến
-- bạn" của tin đó đang được ghi thì thông báo ghi sau nằm lại với nội dung tin đã xoá. Lượt gỡ (luật có `remove`) ghi dấu ở đây;
-- thông báo của tin đã có dấu thì không tạo, không gộp vào thông báo cũ.
CREATE TABLE IF NOT EXISTS notification_schema.removed_messages (
  module text NOT NULL,
  source_type text NOT NULL,
  message_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (module, source_type, message_id)
);

CREATE INDEX IF NOT EXISTS removed_messages_created_idx ON notification_schema.removed_messages (created_at);
