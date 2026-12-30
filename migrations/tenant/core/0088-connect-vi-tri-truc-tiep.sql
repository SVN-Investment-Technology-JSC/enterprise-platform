-- 0088: ERP Connect — chia sẻ vị trí TRỰC TIẾP trong chat với khách (như chat nội bộ, migration core 0047).
-- * Tin vị trí vẫn là tin 'text' của `connect_schema.messages`; cột `location_meta` (0064) nay mang thêm thời hạn chia sẻ trực tiếp
--   ({lat,lng,accuracy,label,startedAt,updatedAt,liveUntil,endedAt,distanceMeters}). Tin vị trí tĩnh cũ ({lat,lng,accuracy,label}) đọc như cũ.
-- * `location_points`: các điểm hành trình của một lần chia sẻ trực tiếp (người gửi báo vị trí mới khi còn hạn). Xoá tin thì xoá điểm.
-- Chỉ thêm bảng mới; chạy lại nhiều lần vẫn an toàn; api cũ không đọc bảng mới. Không gán quyền.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS connect_schema.location_points (
  message_id uuid NOT NULL REFERENCES connect_schema.messages (id) ON DELETE CASCADE,
  seq integer NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  accuracy real,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, seq),
  CONSTRAINT ck_connect_location_points_lat CHECK (lat BETWEEN -90 AND 90),
  CONSTRAINT ck_connect_location_points_lng CHECK (lng BETWEEN -180 AND 180)
);

COMMENT ON TABLE connect_schema.location_points IS 'Các điểm hành trình khi chia sẻ vị trí trực tiếp trong chat với khách (tối đa theo hạn mức ở dịch vụ Connect)';
