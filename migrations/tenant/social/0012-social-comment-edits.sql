-- 0012: lưu bản cũ khi người kiểm duyệt sửa bình luận của người khác (trước đây chỉ đặt `edited_at`, bản gốc mất hẳn và không biết ai sửa).
-- Mỗi lần sửa ghi một dòng: nội dung trước khi sửa, người sửa, thời điểm. Bình luận bị xoá thì dòng đi theo (ON DELETE CASCADE).
-- Chỉ thêm bảng và chỉ mục (IF NOT EXISTS) nên chạy lại an toàn; bản app cũ bỏ qua bảng này.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS social_schema.comment_edits (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    comment_id    UUID NOT NULL REFERENCES social_schema.comments(id) ON DELETE CASCADE,
    edited_by     UUID NOT NULL,
    previous_body TEXT NOT NULL,
    edited_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_social_comment_edits_comment
    ON social_schema.comment_edits (comment_id, edited_at DESC);
