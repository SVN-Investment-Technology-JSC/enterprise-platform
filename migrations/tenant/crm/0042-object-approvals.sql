-- Duyệt hợp đồng bán và đơn bán theo Quy trình duyệt của Kinh doanh (Cấu hình → Phê duyệt → Quy trình duyệt).
--
-- `object_approvals`: mỗi lần trình duyệt một hợp đồng hoặc đơn bán là một dòng (PENDING chờ duyệt, APPROVED đã duyệt,
-- REJECTED bị từ chối kèm lý do, VOIDED hết hiệu lực vì đối tượng bị sửa sau khi duyệt). `procedure_links.source_id` của nguồn
-- `crm_contract_approval`, `crm_order_approval` là id dòng này, nên kết quả Quy trình áp vào đây như đã làm cho báo giá.
-- Một đối tượng chỉ có tối đa một lần trình đang chờ.
-- Idempotent: chạy lại không lỗi.

CREATE TABLE IF NOT EXISTS crm_schema.object_approvals (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    object_type  VARCHAR(16) NOT NULL CHECK (object_type IN ('CONTRACT', 'ORDER')),
    object_id    UUID NOT NULL,
    status       VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'VOIDED')),
    flow_id      UUID,
    flow_name    VARCHAR(300),
    submitted_by UUID NOT NULL,
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    decided_by   UUID,
    decided_at   TIMESTAMPTZ,
    reason       VARCHAR(2000),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_crm_object_approvals_object
    ON crm_schema.object_approvals (object_type, object_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_object_approvals_pending
    ON crm_schema.object_approvals (object_type, object_id) WHERE status = 'PENDING';

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_crm_procedure_links_source_type'
                  AND pg_get_constraintdef(oid) NOT LIKE '%crm_contract_approval%') THEN
        ALTER TABLE crm_schema.procedure_links DROP CONSTRAINT ck_crm_procedure_links_source_type;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_crm_procedure_links_source_type') THEN
        ALTER TABLE crm_schema.procedure_links
            ADD CONSTRAINT ck_crm_procedure_links_source_type
            CHECK (source_type IN ('crm_quote', 'crm_order_credit', 'crm_tender_plan', 'crm_business_plan',
                                   'crm_contract_approval', 'crm_order_approval'));
    END IF;
END $$;
