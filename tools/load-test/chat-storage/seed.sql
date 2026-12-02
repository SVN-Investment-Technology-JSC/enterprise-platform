-- Dữ liệu giả lập tin chat (một nguồn cho mọi phương án). Tham số: :N (số tin), :USERS, :CONVS.
-- Phân bố: độ dài tin trung vị ~7 từ (~40 ký tự), đuôi dài tới ~2.700 ký tự; 1% tin hệ thống; 2% tin đã xoá;
-- 10% có nhắc tên; 5% là trả lời; 5% có tệp; 3% có cảm xúc (trung bình 2 người); cuộc chung chiếm ~9% số tin,
-- phân bố tin theo cuộc rất lệch (một số ít cuộc rất đông).
DROP TABLE IF EXISTS stage, stage0, stage_att, stage_rx, stage_users, stage_conv CASCADE;

CREATE UNLOGGED TABLE stage_users AS SELECT g AS idx, gen_random_uuid() AS id FROM generate_series(1, :USERS) g;
CREATE UNLOGGED TABLE stage_conv AS
  SELECT g AS idx, gen_random_uuid() AS id,
         CASE WHEN g = 1 THEN 'company' WHEN g <= 61 THEN 'group' ELSE 'direct' END AS kind
    FROM generate_series(1, :CONVS) g;

CREATE UNLOGGED TABLE stage0 AS
SELECT n, gen_random_uuid() AS id,
       -- uuid v7: 48 bit mili giây + phiên bản 7 + ngẫu nhiên (sắp theo thời gian như id thật nếu đổi sang v7)
       (lpad(to_hex((extract(epoch FROM ts) * 1000)::bigint), 12, '0') || '7' || substr(md5(n::text), 1, 3)
         || substr('89ab', 1 + (n % 4), 1) || substr(md5(n::text), 5, 3) || substr(md5((n * 31)::text), 1, 12))::uuid AS id7,
       1 + floor(:CONVS * power(random(), 3))::int AS conv_idx,
       1 + floor(:USERS * power(random(), 1.5))::int AS user_idx,
       ts AS created_at, random() AS r_sys, random() AS r_men, random() AS r_rep, random() AS r_att, random() AS r_rx,
       random() AS r_del, random() AS r_edit, random() AS r_cli,
       sqrt(-2 * ln(1 - random())) * cos(2 * pi() * random()) AS z
  FROM (SELECT n, timestamptz '2026-01-01' + (n::float8 / :N) * interval '365 days' AS ts FROM generate_series(1, :N) n) t;
CREATE INDEX ON stage0 (n);

CREATE UNLOGGED TABLE stage AS
SELECT s.n, s.id, s.id7, c.id AS conv_id, u.id AS sender_id,
       CASE WHEN s.r_sys < 0.01 THEN 'system' ELSE 'text' END::varchar AS kind,
       CASE WHEN s.r_sys < 0.01 OR s.r_del < 0.02 THEN '' ELSE b.body END AS body,
       CASE WHEN s.r_sys >= 0.01 AND s.r_del >= 0.02 AND s.r_men < 0.10
            THEN ARRAY(SELECT DISTINCT x.id FROM generate_series(1, 1 + (s.n % 3)) k JOIN stage_users x ON x.idx = 1 + ((s.n::bigint * 7919 + k * 104729) % :USERS))
            ELSE '{}'::uuid[] END AS mentions,
       NULL::uuid AS reply_to_id, NULL::uuid AS reply_to_id7,
       CASE WHEN s.r_sys >= 0.01 AND s.r_cli < 0.95 THEN gen_random_uuid()::text END AS client_id,
       CASE WHEN s.r_sys < 0.01 THEN jsonb_build_object('type', 'member.added', 'userIds', jsonb_build_array(gen_random_uuid())) END AS system_event,
       s.r_edit < 0.03 AS is_edited, (s.r_del < 0.02 AND s.r_sys >= 0.01) AS is_deleted, s.created_at,
       CASE WHEN s.r_rep < 0.05 THEN 1 + floor(random() * 200)::int END AS reply_off, s.r_att, s.r_rx
  FROM stage0 s
  JOIN stage_conv c ON c.idx = s.conv_idx
  JOIN stage_users u ON u.idx = s.user_idx
  CROSS JOIN LATERAL (
    SELECT (SELECT string_agg(w[1 + floor(random() * array_length(w, 1))::int + 0 * g], ' ')
              FROM generate_series(1, LEAST(600, GREATEST(1, round(exp(ln(7) + 0.95 * s.z))::int))) g) AS body
      FROM (SELECT ARRAY['anh','chị','em','dạ','vâng','ok','cảm ơn','công việc','dự án','báo cáo','họp','chiều','sáng','mai','hôm nay',
        'khách hàng','hợp đồng','thanh toán','phiếu chi','đơn hàng','kho','vật tư','bảo trì','xe','lịch','tuần này','tháng này','gấp','duyệt',
        'kiểm tra','gửi','file','đính kèm','xem giúp','nhờ','anh ơi','chị ơi','em ơi','xong rồi','chưa','đã','sẽ','cần','không','có','được','nhé',
        'ạ','thế','nào','làm','nhanh','chậm','sớm','muộn','trưa','tối','nghỉ','phép','công tác','chấm công','lương','thưởng','quy trình','bước',
        'phê duyệt','từ chối','bổ sung','chỉnh sửa','hoàn thành','tiến độ','hạn','trễ','vấn đề','giải pháp','đề xuất','ý kiến','thống nhất',
        'địa điểm','thời gian','nhân viên','phòng ban','giám đốc','trưởng phòng','kế toán','nhân sự','kỹ thuật','vận hành','an toàn','điện',
        'nước','máy','thiết bị','mua','bán','giá','tiền','hoá đơn','số liệu','bảng','biểu','mẫu','in','ký','scan','email','điện thoại','zalo']::text[] AS w) q
  ) b;

UPDATE stage a SET reply_to_id = r.id, reply_to_id7 = r.id7 FROM stage0 r WHERE a.reply_off IS NOT NULL AND r.n = a.n - a.reply_off;
ALTER TABLE stage DROP COLUMN reply_off;
CREATE INDEX ON stage (n);

-- Tệp đính kèm (5% tin còn nguyên); khoá kho dài như thật.
CREATE UNLOGGED TABLE stage_att AS
SELECT gen_random_uuid() AS id, s.n, s.conv_id, s.sender_id AS uploaded_by,
       ('BaoCao_' || s.n || (ARRAY['.pdf','.xlsx','.docx','.png'])[1 + (s.n % 4)])::varchar AS file_name,
       (ARRAY['application/pdf','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.wordprocessingml.document','image/png'])[1 + (s.n % 4)]::varchar AS content_type,
       (20000 + floor(random() * 5000000))::bigint AS size_bytes,
       ('tenants/' || gen_random_uuid() || '/core/chat/' || s.conv_id || '/' || gen_random_uuid() || '/BaoCao_' || s.n)::varchar AS storage_key,
       (s.n % 4 = 3) AS is_image, s.created_at
  FROM stage s JOIN stage0 z ON z.n = s.n
 WHERE z.r_att < 0.05 AND NOT s.is_deleted AND s.kind = 'text';

-- Cảm xúc: 3% tin có, mỗi tin 1–3 người.
CREATE UNLOGGED TABLE stage_rx AS
SELECT s.n, u.id AS user_id, (ARRAY['like','love','haha','wow','sad','angry'])[1 + floor(random() * 6)::int] AS reaction, s.created_at
  FROM stage s JOIN stage0 z ON z.n = s.n
  CROSS JOIN LATERAL generate_series(1, 1 + floor(random() * 3)::int + 0 * s.n) k
  JOIN stage_users u ON u.idx = 1 + ((s.n::bigint * 31 + k * 17) % :USERS)
 WHERE z.r_rx < 0.03 AND NOT s.is_deleted AND s.kind = 'text';
ANALYZE stage; ANALYZE stage_att; ANALYZE stage_rx;
