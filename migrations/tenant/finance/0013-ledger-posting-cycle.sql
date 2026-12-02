-- Huỷ ghi sổ phiếu từ hồ sơ Quy trình: phiếu được đảo bút toán rồi ghi sổ LẠI trên cùng một dòng phiếu (giữ mã chính thức).
-- Ràng buộc cũ `UNIQUE (voucher_id, account_id, is_reversal)` chỉ cho mỗi phiếu ghi sổ một lần và đảo một lần cho mỗi tài khoản,
-- nên lần ghi sổ lại sẽ trùng. Thêm số lượt `cycle` (mặc định 1) vào khoá: lượt 1 là ghi sổ đầu và đảo đầu, lượt 2 là ghi sổ lại và
-- đảo lại... Mỗi lượt vẫn chỉ ghi một lần và đảo một lần cho mỗi tài khoản. Sổ cái vẫn chỉ thêm (trigger cấm sửa/xoá giữ nguyên).
-- Tương thích ngược: dòng cũ nhận cycle = 1; bản app cũ không biết cột, chèn dòng mới với cycle = 1 và vẫn qua ràng buộc mới.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE finance_schema.ledger_entries
    ADD COLUMN IF NOT EXISTS cycle INTEGER NOT NULL DEFAULT 1;

ALTER TABLE finance_schema.ledger_entries
    DROP CONSTRAINT IF EXISTS uq_finance_ledger_voucher_account;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'uq_finance_ledger_voucher_account_cycle'
           AND conrelid = 'finance_schema.ledger_entries'::regclass
    ) THEN
        ALTER TABLE finance_schema.ledger_entries
            ADD CONSTRAINT uq_finance_ledger_voucher_account_cycle UNIQUE (voucher_id, account_id, is_reversal, cycle);
    END IF;
END
$$;
