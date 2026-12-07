-- Sửa đơn từ SAU KHI đã duyệt (người có thẩm quyền duyệt, nhân sự, quản trị): đơn giữ trạng thái đã duyệt, hậu quả được tính lại.
--  - request_post_approval_edits: lịch sử điều chỉnh BẤT BIẾN, mỗi lần sửa một dòng (ai, lúc nào, lý do, từng trường cũ -> mới,
--    hậu quả đã tính lại, ảnh chụp trước / sau). Chỉ thêm; trigger chặn UPDATE / DELETE / TRUNCATE.
--  - request_post_approval_settings: công tắc "Cho phép người duyệt sửa sau khi duyệt" theo loại đơn (mặc định bật; không có dòng
--    nghĩa là bật). Tắt thì chỉ người có quyền hrm.request.edit_approved sửa được loại đơn đó.
-- Chạy lại được; bản app cũ không đọc hai bảng này nên tương thích ngược.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS hrm_schema.request_post_approval_edits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  request_kind text NOT NULL,
  request_id uuid NOT NULL,
  -- Nhóm nhiều khoản (nghỉ nhiều khoản, OT nhiều khoảng): mã nhóm của đơn lúc sửa; các khoản sửa cùng lần dùng chung batch_id.
  group_id uuid,
  batch_id uuid NOT NULL,
  -- Số thứ tự lần sửa của chính đơn này (1, 2, 3...).
  edit_no integer NOT NULL CHECK (edit_no > 0),
  employee_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  actor_name text NOT NULL,
  -- APPROVE_ALL | MANAGER_SCOPE | APPROVER_OF_RECORD | EDIT_PERMISSION: căn cứ thẩm quyền của người sửa.
  actor_basis text NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  -- [{field,label,before,after}]
  changes jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- [{code,label,detail,data}]: quỹ phép +/-, giờ OT, ca phân loại, mốc chấm công sinh lại...
  consequences jsonb NOT NULL DEFAULT '[]'::jsonb,
  before_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  after_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT request_post_approval_edits_no_uq UNIQUE (tenant_id, request_kind, request_id, edit_no)
);

CREATE UNIQUE INDEX IF NOT EXISTS request_post_approval_edits_idem_uq
  ON hrm_schema.request_post_approval_edits (tenant_id, request_kind, request_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS request_post_approval_edits_group_idx
  ON hrm_schema.request_post_approval_edits (tenant_id, group_id, created_at)
  WHERE group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS request_post_approval_edits_batch_idx
  ON hrm_schema.request_post_approval_edits (tenant_id, batch_id);
CREATE INDEX IF NOT EXISTS request_post_approval_edits_employee_idx
  ON hrm_schema.request_post_approval_edits (tenant_id, employee_id, created_at DESC);

CREATE OR REPLACE FUNCTION hrm_schema.request_post_approval_edits_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Lịch sử điều chỉnh đơn sau duyệt chỉ được thêm, không sửa hoặc xoá' USING ERRCODE = 'P0001';
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS request_post_approval_edits_no_change ON hrm_schema.request_post_approval_edits;
CREATE TRIGGER request_post_approval_edits_no_change
  BEFORE UPDATE OR DELETE ON hrm_schema.request_post_approval_edits
  FOR EACH ROW EXECUTE FUNCTION hrm_schema.request_post_approval_edits_immutable();
DROP TRIGGER IF EXISTS request_post_approval_edits_no_truncate ON hrm_schema.request_post_approval_edits;
CREATE TRIGGER request_post_approval_edits_no_truncate
  BEFORE TRUNCATE ON hrm_schema.request_post_approval_edits
  FOR EACH STATEMENT EXECUTE FUNCTION hrm_schema.request_post_approval_edits_immutable();

CREATE TABLE IF NOT EXISTS hrm_schema.request_post_approval_settings (
  tenant_id uuid NOT NULL,
  request_kind text NOT NULL,
  approvers_may_edit boolean NOT NULL DEFAULT true,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, request_kind)
);
