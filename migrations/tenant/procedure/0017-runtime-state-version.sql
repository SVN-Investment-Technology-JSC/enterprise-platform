-- ===========================================================================
-- BỘ ĐẾM PHIÊN BẢN CHO STATE CỦA MÁY CHẠY QUY TRÌNH
--
-- Trước đây mỗi lần đọc state (gần như mọi request của module Quy trình) phải tải dòng runtime_state (~4 MB JSON ở
-- tenant lớn), mọi quy trình và snapshot của mọi hồ sơ đang chạy: 300–450 ms DB cho một lần đọc. Nay mỗi tiến trình
-- giữ bản state trong bộ nhớ và chỉ hỏi `version` + `xmin` của dòng runtime_state (một dòng, vài byte). Khớp thì dùng
-- bản trong bộ nhớ, lệch thì chỉ tải lại các dòng đã đổi (theo `xmin` của từng dòng).
--
-- Để không bỏ sót thay đổi nào:
--  * Kho Postgres của Quy trình tự tăng `version` mỗi lần ghi state (cùng transaction, đang giữ khoá FOR UPDATE).
--  * Mọi câu ghi khác vào `instances`, `definitions`, `versions` (migration dữ liệu, sửa tay bằng SQL, nhập lịch sử
--    1Office...) đi qua trigger BEFORE ... FOR EACH STATEMENT dưới đây: tăng `version` TRƯỚC khi đụng tới dòng nào,
--    nên lấy khoá dòng runtime_state theo đúng thứ tự như kho (runtime_state trước, bảng chiếu sau) và không tạo
--    deadlock với lần ghi của kho. Kho đặt `procedure.state_writer = on` (SET LOCAL) để trigger bỏ qua các câu của
--    chính nó, tránh hàng trăm lần UPDATE runtime_state trong một transaction.
--
-- Tương thích ngược: chỉ thêm cột (có DEFAULT, không viết lại bảng), hàm, trigger và chỉ mục. Bản app cũ không biết
-- cột `version`: trigger vẫn tăng nó mỗi khi bản cũ ghi bảng chiếu, còn `xmin` của dòng runtime_state đổi ở mọi lần
-- ghi, nên bản mới không bao giờ dùng nhầm state cũ. Tenant chưa có dòng runtime_state (chưa từng ghi state) thì kho
-- đọc thẳng như cũ cho tới lần ghi đầu tiên tạo dòng; không tạo sẵn dòng ở đây để không đổi gì với bên đang tự tạo nó.
-- ===========================================================================
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE procedure_schema.runtime_state
    ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 0;

COMMENT ON COLUMN procedure_schema.runtime_state.version IS
    'Tăng mỗi lần state của máy chạy quy trình đổi (kho Quy trình hoặc trigger trên instances/definitions/versions); tiến trình so với bản state trong bộ nhớ.';

CREATE OR REPLACE FUNCTION procedure_schema.bump_runtime_state_version()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF coalesce(current_setting('procedure.state_writer', true), '') <> 'on' THEN
        UPDATE procedure_schema.runtime_state SET version = version + 1 WHERE singleton = true;
    END IF;
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION procedure_schema.bump_runtime_state_version() IS
    'Ghi ngoài kho Quy trình vào instances/definitions/versions: tăng runtime_state.version để mọi tiến trình đọc lại phần đã đổi.';

DROP TRIGGER IF EXISTS procedure_instances_bump_state_version ON procedure_schema.instances;
CREATE TRIGGER procedure_instances_bump_state_version
    BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON procedure_schema.instances
    FOR EACH STATEMENT EXECUTE FUNCTION procedure_schema.bump_runtime_state_version();

DROP TRIGGER IF EXISTS procedure_definitions_bump_state_version ON procedure_schema.definitions;
CREATE TRIGGER procedure_definitions_bump_state_version
    BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON procedure_schema.definitions
    FOR EACH STATEMENT EXECUTE FUNCTION procedure_schema.bump_runtime_state_version();

DROP TRIGGER IF EXISTS procedure_versions_bump_state_version ON procedure_schema.versions;
CREATE TRIGGER procedure_versions_bump_state_version
    BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON procedure_schema.versions
    FOR EACH STATEMENT EXECUTE FUNCTION procedure_schema.bump_runtime_state_version();

-- Danh sách hồ sơ của máy chạy quy trình (bỏ lịch sử 1Office) theo thứ tự mở hồ sơ: dùng cho lần dò dòng đã đổi
-- (`id`, `xmin`) và câu so tập hồ sơ lúc ghi. Ở tenant có hàng nghìn hồ sơ lịch sử, quét tuần tự cả bảng để lấy vài
-- trăm dòng là phần lớn chi phí của câu này.
CREATE INDEX IF NOT EXISTS procedure_instance_engine_started_idx
    ON procedure_schema.instances (started_at DESC, id)
    WHERE source_type IS DISTINCT FROM 'oneoffice_history';
