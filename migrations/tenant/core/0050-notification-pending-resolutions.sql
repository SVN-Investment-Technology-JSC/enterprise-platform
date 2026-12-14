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
