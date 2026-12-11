-- Chia sẻ vị trí và hành trình trong chat. Tin vị trí vẫn là tin loại 'text' (nhắn, trả lời, thông báo, đếm chưa đọc chạy như cũ; bản app cũ thấy chữ
-- kèm link bản đồ); `location_meta` mang dữ liệu có cấu trúc (toạ độ, nhãn, thời hạn chia sẻ trực tiếp). Chia sẻ trực tiếp ghi thêm các điểm của hành
-- trình vào `location_points`. Chỉ thêm cột/bảng mới, không đổi dữ liệu cũ.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE chat_schema.messages ADD COLUMN IF NOT EXISTS location_meta jsonb;

CREATE TABLE IF NOT EXISTS chat_schema.location_points (
  message_id uuid NOT NULL REFERENCES chat_schema.messages (id) ON DELETE CASCADE,
  seq integer NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  accuracy real,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, seq),
  CONSTRAINT ck_chat_location_points_lat CHECK (lat BETWEEN -90 AND 90),
  CONSTRAINT ck_chat_location_points_lng CHECK (lng BETWEEN -180 AND 180)
);

COMMENT ON COLUMN chat_schema.messages.location_meta IS 'Tin chia sẻ vị trí: {lat,lng,accuracy,label,startedAt,updatedAt,liveUntil,endedAt,distanceMeters}; NULL = tin thường';
COMMENT ON TABLE chat_schema.location_points IS 'Các điểm của hành trình khi chia sẻ vị trí trực tiếp (tối đa theo hạn mức ở dịch vụ chat)';
