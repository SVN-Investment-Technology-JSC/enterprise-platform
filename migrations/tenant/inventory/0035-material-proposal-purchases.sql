SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- Nối đề xuất vật tư với hồ sơ mua của Quy trình để theo dõi phần thiếu đã mua và đã nhập bao nhiêu.
-- Phiếu chỉ lưu mã hồ sơ (id và mã của hồ sơ Quy trình, không khoá ngoại sang schema khác); số đặt mua và số đã nhập
-- tính lúc đọc từ Quy trình và chứng từ nhập mua. Một hồ sơ mua chỉ gắn vào một đề xuất để số nhập không bị tính hai lần.
CREATE TABLE IF NOT EXISTS inventory_schema.material_proposal_purchases (
    proposal_id UUID NOT NULL REFERENCES inventory_schema.material_proposals(id) ON DELETE CASCADE,
    instance_id UUID NOT NULL,
    order_code VARCHAR(150) NOT NULL,
    linked_by UUID,
    linked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (proposal_id, instance_id),
    CONSTRAINT uq_material_proposal_purchases_instance UNIQUE (instance_id)
);

-- Ngày cần hàng của từng dòng (lấy từ ngày giao dự kiến của đơn bán), để người mua biết dòng nào gấp.
ALTER TABLE inventory_schema.material_proposal_lines
    ADD COLUMN IF NOT EXISTS needed_on DATE;
