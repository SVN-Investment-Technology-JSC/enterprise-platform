-- Hồ sơ quy trình nhiều dự án: một hồ sơ có công việc ở NHIỀU dự án (mỗi dòng phân bổ một công việc), cùng trỏ về một hồ sơ.
--
-- `allocation_key`: khoá dòng phân bổ của công việc ở dự án PHỤ. Công việc chính của hồ sơ (và mọi liên kết cũ) để NULL, nên
-- mọi chỗ đang tìm "công việc của hồ sơ" (đính kèm, đổi công việc liên kết...) vẫn ra đúng một công việc như trước. Sự kiện cấp
-- hồ sơ (hoàn thành, mở lại, huỷ hiệu lực, xoá) áp cho mọi công việc của hồ sơ.
-- Chỉ thêm cột cho phép NULL; dữ liệu cũ giữ nguyên, bản app cũ không đọc cột này.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE workspace_schema.external_references ADD COLUMN IF NOT EXISTS allocation_key VARCHAR(100);

