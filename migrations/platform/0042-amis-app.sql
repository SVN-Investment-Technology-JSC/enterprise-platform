-- Ứng dụng đối tác MISA dùng chung của SVN cho "Kết nối AMIS Kế toán" (Kho). Một dòng cho cả hệ thống, Super admin cấu hình trên web.
-- Client ID chỉ lưu dạng mã hoá (AES-256-GCM, khoá AMIS_SECRET_KEY trên máy chủ), không bao giờ trả ra API trình duyệt.
-- Bật/tắt theo từng công ty qua tính năng `feature.amis_accounting` của danh mục hạn mức. Thiết kế: docs/amis-ke-toan.md.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS subscription_schema.platform_amis_app (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  client_id_enc text,
  base_url varchar(255) NOT NULL DEFAULT 'https://developer.misa.vn/apis',
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
