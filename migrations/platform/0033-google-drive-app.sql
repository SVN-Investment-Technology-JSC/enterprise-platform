-- Ứng dụng OAuth Google dùng chung của SVN cho tính năng "Google Drive cá nhân" (khu Tài liệu). Một dòng cho cả hệ thống,
-- Super admin cấu hình trên web. Mã bí mật (client secret) chỉ lưu dạng mã hoá (AES-256-GCM, khoá GOOGLE_DRIVE_SECRET_KEY trên máy chủ),
-- không bao giờ trả ra API. Chưa có dòng nào thì coi như chưa cấu hình: giao diện người dùng ẩn tính năng.
-- Bật/tắt theo từng công ty qua tính năng `feature.google_drive` của danh mục hạn mức (không cần bảng mới).
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS subscription_schema.platform_google_drive_app (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  client_id varchar(255),
  client_secret_enc text,
  -- Khoá trình duyệt và mã dự án của Google Picker (không phải bí mật, hạn chế theo tên miền ở Google Cloud).
  picker_api_key varchar(255),
  picker_app_id varchar(64),
  -- picker: chọn tệp bằng Google Picker (scope drive.file). browse: duyệt đầy đủ (scope drive.readonly, cần Google xác minh).
  mode varchar(10) NOT NULL DEFAULT 'picker' CHECK (mode IN ('picker', 'browse')),
  mobile_return_url varchar(500),
  redirect_uri varchar(500),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
