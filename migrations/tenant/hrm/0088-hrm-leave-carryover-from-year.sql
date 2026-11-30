-- Phép năm lũy kế: ghi nhận năm bắt đầu áp dụng lũy kế để chỉ cộng dồn khi qua năm.
-- Bật lũy kế giữa năm N thì lần chuyển đầu tiên là cuối năm N sang năm N+1, không cộng ngay phép N-1 vào quỹ năm N.
-- Dòng cũ để NULL (không giới hạn năm) nên hành vi hiện tại không đổi; chỉ thêm cột nên bản app cũ vẫn chạy được.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE hrm_schema.leave_types ADD COLUMN IF NOT EXISTS carryover_from_year integer;
