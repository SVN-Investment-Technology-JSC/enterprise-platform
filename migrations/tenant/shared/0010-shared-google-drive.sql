-- 0010: Google Drive cá nhân của khu Tài liệu. Mỗi người dùng tự kết nối Google Drive của mình (OAuth), thêm LỐI TẮT tới tệp trên
-- Drive (chỉ lưu thông tin tham chiếu, tệp vẫn ở Google, không tính dung lượng ERP), tuỳ chọn nhập bản sao vào Tài liệu và xuất tệp
-- ERP lên Drive. Chỉ thêm bảng và chỉ mục (IF NOT EXISTS) nên chạy lại an toàn; bản app cũ bỏ qua các bảng này.
--
--  - google_drive_connections: một dòng cho một người dùng. Refresh token luôn ở dạng MÃ HOÁ (AES-256-GCM, khoá GOOGLE_DRIVE_SECRET_KEY,
--    gắn với (tenant, người dùng)); không có API nào trả nó ra, không ghi nhật ký.
--  - google_drive_oauth_states: phiên đăng nhập Google đang chờ (state + PKCE), sống vài phút, xoá khi dùng xong.
--  - google_drive_shortcuts: lối tắt của người tạo; có thể đặt vào một thư mục Tài liệu để người khác thấy (mỗi người mở bằng
--    tài khoản Google của chính họ).
--  - google_drive_transfers: hàng đợi nhập bản sao / xuất lên Drive (mỗi dòng một tệp), có thể chạy lại khi máy chủ khởi động lại.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS shared_schema.google_drive_connections (
    user_id           UUID PRIMARY KEY,
    google_sub        VARCHAR(80),
    email             VARCHAR(320) NOT NULL,
    display_name      VARCHAR(255),
    scope_level       VARCHAR(10) NOT NULL CHECK (scope_level IN ('file', 'readonly')),
    scope             TEXT NOT NULL DEFAULT '',
    refresh_token_enc TEXT NOT NULL,
    state             VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'revoked', 'error')),
    last_error        VARCHAR(500),
    connected_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS shared_schema.google_drive_oauth_states (
    state_hash   CHAR(64) PRIMARY KEY,
    user_id      UUID NOT NULL,
    verifier_enc TEXT NOT NULL,
    scope_level  VARCHAR(10) NOT NULL CHECK (scope_level IN ('file', 'readonly')),
    return_to    VARCHAR(10) NOT NULL DEFAULT 'web' CHECK (return_to IN ('web', 'mobile')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_google_drive_oauth_states_expires
    ON shared_schema.google_drive_oauth_states (expires_at);

CREATE TABLE IF NOT EXISTS shared_schema.google_drive_shortcuts (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id     UUID NOT NULL,
    owner_name        VARCHAR(255) NOT NULL DEFAULT '',
    drive_file_id     VARCHAR(200) NOT NULL,
    name              VARCHAR(500) NOT NULL,
    mime_type         VARCHAR(150) NOT NULL DEFAULT 'application/octet-stream',
    is_folder         BOOLEAN NOT NULL DEFAULT false,
    size_bytes        BIGINT,
    web_view_link     TEXT,
    icon_link         TEXT,
    thumbnail_link    TEXT,
    drive_owner       VARCHAR(255),
    drive_modified_at TIMESTAMPTZ,
    -- Thư mục Tài liệu chứa lối tắt; rỗng là chỉ nằm trong "Google Drive của tôi". Thư mục bị xoá hẳn (dọn Thùng rác) thì lối tắt đặt
    -- trong đó đi theo (chỉ là tham chiếu, tệp trên Drive không bị động tới); dùng CASCADE để không vướng chỉ mục duy nhất ở dưới.
    folder_id         UUID REFERENCES shared_schema.folders(id) ON DELETE CASCADE,
    status            VARCHAR(12) NOT NULL DEFAULT 'unknown' CHECK (status IN ('ok', 'no_access', 'missing', 'unknown')),
    checked_at        TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_google_drive_shortcuts_owner_file_folder
    ON shared_schema.google_drive_shortcuts (owner_user_id, drive_file_id, COALESCE(folder_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS idx_google_drive_shortcuts_folder
    ON shared_schema.google_drive_shortcuts (folder_id) WHERE folder_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_google_drive_shortcuts_owner
    ON shared_schema.google_drive_shortcuts (owner_user_id, lower(name));

CREATE TABLE IF NOT EXISTS shared_schema.google_drive_transfers (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    batch_id              UUID NOT NULL,
    user_id               UUID NOT NULL,
    -- Quyền của người tạo lúc xếp hàng (không chứa bí mật); lượt chạy nền dựng lại danh tính từ đây.
    actor                 JSONB NOT NULL DEFAULT '{}'::jsonb,
    direction             VARCHAR(10) NOT NULL CHECK (direction IN ('import', 'export')),
    status                VARCHAR(10) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
    name                  VARCHAR(500) NOT NULL,
    -- Nhập: tệp trên Drive + thư mục Tài liệu đích. Xuất: tài liệu nguồn + thư mục Drive đích (rỗng là "SVN ERP").
    drive_file_id         VARCHAR(200),
    drive_mime_type       VARCHAR(150),
    export_format         VARCHAR(10),
    erp_folder_id         UUID,
    document_id           UUID,
    version_id            UUID,
    drive_folder_id       VARCHAR(200),
    web_view_link         TEXT,
    size_bytes            BIGINT,
    error                 VARCHAR(500),
    attempts              INTEGER NOT NULL DEFAULT 0,
    locked_until          TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_google_drive_transfers_user
    ON shared_schema.google_drive_transfers (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_google_drive_transfers_batch
    ON shared_schema.google_drive_transfers (batch_id);
CREATE INDEX IF NOT EXISTS idx_google_drive_transfers_pending
    ON shared_schema.google_drive_transfers (status, locked_until) WHERE status IN ('queued', 'running');
