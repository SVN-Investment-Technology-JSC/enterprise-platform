SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

-- Số chứng từ kho đọc được, đánh tuần tự theo loại và tháng: PN-2026-12-0001, PX-2026-12-0001, PC-..., PDC-...
-- (<tiền tố>-<năm>-<tháng>-<4 số>, đánh số lại từ 1 mỗi tháng theo ngày chứng từ). Thay mã cũ dạng
-- PN-1796892655643-DB82A6 vốn không đối chiếu được với chứng từ giấy.
--
-- Bộ đếm là một dòng bảng tăng trong cùng giao dịch tạo chứng từ: hai người tạo song song cùng loại và tháng
-- xếp hàng chờ nhau nên không trùng số; giao dịch lùi thì số cũng lùi. Chứng từ đã có KHÔNG bị đổi số.
-- Chạy lại được: bảng IF NOT EXISTS, bộ đếm chỉ tăng lên tới số lớn nhất đang có (GREATEST).

CREATE TABLE IF NOT EXISTS inventory_schema.document_counters (
    prefix VARCHAR(10) NOT NULL,
    period CHAR(6) NOT NULL CHECK (period ~ '^[0-9]{4}(0[1-9]|1[0-2])$'),
    last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
    PRIMARY KEY (prefix, period)
);

-- Đồng bộ bộ đếm với số đã cấp theo dạng mới (nếu đã có), để số kế tiếp luôn lớn hơn số lớn nhất.
INSERT INTO inventory_schema.document_counters (prefix, period, last_value)
SELECT m[1], m[2] || m[3], MAX(m[4]::int)
  FROM inventory_schema.stock_documents d,
       LATERAL regexp_match(d.code, '^(PN|PX|PC|PDC)-([0-9]{4})-(0[1-9]|1[0-2])-([0-9]{4,})$') AS m
 WHERE m IS NOT NULL AND length(m[4]) <= 9
 GROUP BY m[1], m[2] || m[3]
ON CONFLICT (prefix, period) DO UPDATE
   SET last_value = GREATEST(inventory_schema.document_counters.last_value, EXCLUDED.last_value);
