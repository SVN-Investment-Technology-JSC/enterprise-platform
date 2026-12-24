-- Tra ngược đối tượng liên quan: từ một hồ sơ của module khác (ví dụ hợp đồng bán) ra các dự án, công việc đang gắn nó.
-- Hai index có sẵn đi theo dự án và theo công việc nên không phục vụ được chiều này.
-- Chỉ thêm index; dữ liệu và bản app cũ không bị ảnh hưởng.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE INDEX IF NOT EXISTS idx_related_objects_object ON workspace_schema.related_objects (kind, object_id);
