'use client';

import { FINANCE_ASSISTANT_ACTIONS } from '@enterprise-platform/contracts-finance';
import { AssistantFormHost, useAssistantAction, type AssistantActionContext } from '@enterprise-platform/feature-module-shell';
import { useState } from 'react';
import VoucherFormScreen from './voucher-form-screen';

interface OpenForm {
  readonly kind: 'RECEIPT' | 'PAYMENT';
  /** Bản nháp đầu và các lần Trợ lý sửa tiếp, theo thứ tự nhận. */
  readonly drafts: readonly Readonly<Record<string, unknown>>[];
  readonly report: AssistantActionContext['report'];
}

/**
 * Trang form nhúng của Tài chính (`/modules/finance/assistant/form`) mà card trong khung chat Trợ lý đặt trong iframe:
 * chính form tạo phiếu thu, phiếu chi, điền sẵn bản nháp.
 */
export function FinanceAssistantFormPage() {
  return (
    <AssistantFormHost>
      <AssistantVoucherForm />
    </AssistantFormHost>
  );
}

function AssistantVoucherForm() {
  /** `null`: đã báo kết quả về card. */
  const [open, setOpen] = useState<OpenForm | null>();

  const receive = (kind: OpenForm['kind']) => (draft: Readonly<Record<string, unknown>>, context: AssistantActionContext) =>
    setOpen((current) => (current === null ? null : { kind, drafts: [...(current?.drafts ?? []), draft], report: context.report }));
  useAssistantAction(FINANCE_ASSISTANT_ACTIONS.createPayment.key, receive('PAYMENT'));
  useAssistantAction(FINANCE_ASSISTANT_ACTIONS.createReceipt.key, receive('RECEIPT'));

  if (!open) return open === null ? null : <p role="status" className="text-sm text-slate-500">Đang tải…</p>;
  return (
    // Form tự có lề ngang: bỏ lề của khung card.
    <div className="-mx-3">
      <VoucherFormScreen
        kind={open.kind}
        assistant={{
          drafts: open.drafts,
          report: (outcome, detail) => {
            open.report(outcome, detail);
            setOpen(null);
          },
        }}
      />
    </div>
  );
}
