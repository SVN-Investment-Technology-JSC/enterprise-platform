'use client';

import {
  CRM_DUPLICATE_TAX_CODE,
  type CustomerSummary,
  type TaxCodeMatch,
} from '@enterprise-platform/contracts-crm';
import { toast } from '@enterprise-platform/shared-ui';
import { Plus } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import {
  createCustomer,
  errorMessage,
  findTaxCodeMatches,
  type CrmApiError,
} from '../crm-api';
import { useCanWrite } from '../crm-context';
import { taxCodeLooksValid } from '../sales.model';
import styles from '../sales.module.scss';
import { Callout, FormSection } from '../ui';
import { CrmDialog, Field } from './crm-ui';

/** Phần của khách hàng mà các ô chọn cần: đủ để dựng một lựa chọn (tên, mã). */
export type CustomerRef = Pick<CustomerSummary, 'id' | 'code' | 'name'>;

export const QUICK_ADD_CUSTOMER_LABEL = 'Thêm khách hàng nhanh';

/** Thêm khách vào danh sách tuỳ chọn nếu chưa có (khách vừa tạo hoặc vừa chọn từ cảnh báo trùng). */
export function withCustomer<T extends CustomerRef>(
  list: readonly T[],
  customer: CustomerRef,
): readonly (T | CustomerRef)[] {
  return list.some((item) => item.id === customer.id)
    ? list
    : [customer, ...list];
}

const text = (value: string) => (value.trim() ? value.trim() : null);

/**
 * Ô chọn khách hàng kèm dấu + thêm nhanh ngay bên phải: chưa có khách thì thêm tại chỗ, không rời form đang nhập.
 * Dấu + chỉ hiện với người được tạo khách (cùng quyền với trang Khách hàng: `crm.opportunity.write` hoặc quản trị
 * tenant); không có quyền thì chỉ còn ô chọn. `onChosen` nhận khách vừa tạo, hoặc khách đã có mà người dùng chọn
 * khi MST trùng: nơi dùng thêm khách vào danh sách tuỳ chọn và chọn luôn.
 */
export function QuickAddCustomer({
  children,
  disabled = false,
  onChosen,
}: {
  /** Ô chọn khách hàng (`SearchableSelect`). */
  children: ReactNode;
  disabled?: boolean;
  onChosen: (customer: CustomerRef) => void;
}) {
  const canCreate = useCanWrite();
  const [open, setOpen] = useState(false);
  if (!canCreate) return <>{children}</>;
  return (
    <div className={styles.selectWithQuickAdd}>
      {children}
      <button
        type="button"
        className={styles.quickAddButton}
        aria-label={QUICK_ADD_CUSTOMER_LABEL}
        title={QUICK_ADD_CUSTOMER_LABEL}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Plus size={16} aria-hidden />
      </button>
      {open ? (
        <QuickAddCustomerDialog
          onClose={() => setOpen(false)}
          onChosen={(customer) => {
            setOpen(false);
            onChosen(customer);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Hộp thoại thêm khách hàng gọn: chỉ tên (bắt buộc) và mã số thuế; mã khách tự sinh, phần còn lại bổ sung sau ở trang
 * Khách hàng. MST trùng khách đã có thì liệt kê khách đó để chọn, thay vì tạo thêm; vẫn tạo được nếu là khách khác
 * (ví dụ chi nhánh). Hộp mở chồng lên form đang nhập nên form dưới giữ nguyên dữ liệu.
 */
export function QuickAddCustomerDialog({
  onClose,
  onChosen,
}: {
  onClose: () => void;
  onChosen: (customer: CustomerRef) => void;
}) {
  const [name, setName] = useState('');
  const [taxCode, setTaxCode] = useState('');
  const [matches, setMatches] = useState<readonly TaxCodeMatch[]>([]);
  const [nameError, setNameError] = useState<string>();
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const taxCodeError = taxCodeLooksValid(taxCode)
    ? undefined
    : 'Mã số thuế gồm 10 số hoặc 10 số-3 số.';

  // Cảnh báo trùng MST ngay khi nhập xong một MST hợp lệ.
  useEffect(() => {
    const value = taxCode.trim();
    if (!value || !taxCodeLooksValid(value)) {
      setMatches([]);
      return undefined;
    }
    let alive = true;
    const timer = setTimeout(() => {
      findTaxCodeMatches(value)
        .then((found) => alive && setMatches(found))
        .catch(() => alive && setMatches([]));
    }, 400);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [taxCode]);

  async function submit() {
    if (!name.trim()) return setNameError('Vui lòng nhập tên khách hàng.');
    if (taxCodeError) return;
    setSubmitting(true);
    setError(undefined);
    try {
      // Có khách trùng MST đang hiện mà người dùng vẫn bấm "Vẫn tạo mới" thì đó là xác nhận.
      const saved = await createCustomer({
        name: name.trim(),
        taxCode: text(taxCode),
        confirmDuplicateTaxCode: matches.length > 0,
      });
      toast.success(`Đã tạo khách hàng ${saved.code}.`);
      onChosen(saved);
    } catch (cause) {
      const apiError = cause as CrmApiError;
      if (apiError.code === CRM_DUPLICATE_TAX_CODE) {
        // Có người vừa tạo cùng MST sau lần kiểm: hiện khách đó, người dùng chọn hoặc bấm lại để vẫn tạo.
        setMatches(apiError.matches ?? []);
        setError(
          'Mã số thuế đã có ở khách hàng khác. Chọn khách đã có, hoặc bấm "Vẫn tạo mới" nếu đúng là khách khác.',
        );
      } else {
        setError(errorMessage(cause, 'Không tạo được khách hàng.'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title="Thêm khách hàng"
      subtitle="Mã khách tự sinh. Thông tin khác bổ sung sau ở trang Khách hàng."
      submitLabel={matches.length ? 'Vẫn tạo mới' : 'Lưu'}
      submitting={submitting}
      dirty={Boolean(name.trim() || taxCode.trim())}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection columns={1}>
        <Field label="Tên khách hàng" required error={nameError}>
          <input
            className={styles.input}
            value={name}
            maxLength={300}
            placeholder="Tên công ty hoặc cá nhân"
            onChange={(event) => {
              setName(event.target.value);
              if (nameError && event.target.value.trim())
                setNameError(undefined);
            }}
          />
        </Field>
        <Field label="Mã số thuế" error={taxCodeError}>
          <input
            className={styles.input}
            value={taxCode}
            maxLength={14}
            inputMode="numeric"
            placeholder="0101234567 hoặc 0101234567-001"
            onChange={(event) => setTaxCode(event.target.value)}
          />
        </Field>
        {matches.length ? (
          <div>
            <Callout
              tone="warning"
              role="alert"
              title="Mã số thuế đã có ở khách hàng khác"
            >
              <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
                {matches.map((match) => (
                  <li key={match.id}>
                    <span className={styles.mono}>{match.code}</span>{' '}
                    {match.name}{' '}
                    <button
                      type="button"
                      className={styles.linkButton}
                      onClick={() => onChosen(match)}
                    >
                      Chọn khách này
                    </button>
                  </li>
                ))}
              </ul>
            </Callout>
          </div>
        ) : null}
      </FormSection>
    </CrmDialog>
  );
}

/** Lựa chọn cho ô chọn khách từ một khách (nhãn là tên, mã để ở mô tả cho tìm theo mã). */
export const customerChoice = (customer: CustomerRef) => ({
  value: customer.id,
  label: customer.name,
  description: customer.code,
});
