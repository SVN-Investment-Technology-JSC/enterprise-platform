/**
 * @jest-environment jsdom
 */
import type { QuoteVersion } from '@enterprise-platform/contracts-crm';
import { render, screen } from '@testing-library/react';
import { QuoteDetailsBlock } from './quote-details-block';
import { quoteDetailsOf } from './quote-form-edit.model';
import { fixtureVersion } from '../quote-layout/quote-layout.fixtures';

jest.mock('../crm-api', () => ({
  listQuoteExtraFieldLabels: () => Promise.resolve([]),
  getMyQuoteSavedFields: () => Promise.resolve({ fields: [], updatedAt: null }),
  saveMyQuoteSavedFields: () => Promise.resolve({ fields: [], updatedAt: null }),
  errorMessage: (_cause: unknown, fallback: string) => fallback,
}));
jest.mock('../sales.module.scss', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, key) => String(key) }),
}));
jest.mock('./quote-workspace.module.scss', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, key) => String(key) }),
}));
jest.mock('./quote-form-parts', () => ({
  CustomFieldsEditor: () => <div data-testid="custom-fields" />,
  FeesEditor: () => <div />,
  OrderAmountField: () => <div />,
}));
jest.mock('../ui', () => ({
  FormSection: ({ title, children }: { title: string; children: unknown }) => (
    <section aria-label={title}>{children as never}</section>
  ),
  InfoItem: ({ label, children }: { label: string; children: unknown }) => (
    <div>
      <span>{label}</span>
      <span>{children as never}</span>
    </div>
  ),
  InfoList: ({ children }: { children: unknown }) => (
    <div>{children as never}</div>
  ),
  IconAction: ({ label }: { label: string }) => (
    <button type="button" aria-label={label} />
  ),
}));
jest.mock('../components/crm-ui', () => ({
  Field: ({ children }: { children: unknown }) => (
    <div>{children as never}</div>
  ),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: { info: jest.fn() },
  VnNumberInput: () => <input />,
}));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({
  DatePickerInput: () => <input />,
}));

const version = (): QuoteVersion =>
  fixtureVersion({
    form: {
      ...fixtureVersion().form,
      extraFields: [
        { id: 'aaaa1111', label: 'Bảo hành', type: 'TEXT', value: '12 tháng' },
      ],
    },
  });

const props = (editable: boolean) => ({
  open: true,
  onToggle: () => undefined,
  editable,
  value: quoteDetailsOf(version()),
  onChange: () => undefined,
  fields: [],
  missing: [],
  modes: { discount: 'LINE' as const, tax: 'LINE' as const },
  version: version(),
});

describe('QuoteDetailsBlock: trường thêm nhanh', () => {
  it('báo giá sửa được: có nút Thêm trường và dòng đã lưu', () => {
    render(<QuoteDetailsBlock {...props(true)} />);
    expect(screen.getByRole('button', { name: /Thêm trường/ })).toBeTruthy();
    expect(
      (screen.getByLabelText('Tên trường 1') as HTMLInputElement).value,
    ).toBe('Bảo hành');
  });

  it('chỉ xem (đã chốt, ngoài phạm vi sửa): không có nút +, vẫn thấy trường', () => {
    render(<QuoteDetailsBlock {...props(false)} />);
    expect(screen.queryByRole('button', { name: /Thêm trường/ })).toBeNull();
    expect(screen.queryByLabelText('Tên trường 1')).toBeNull();
    expect(screen.getByText('Bảo hành')).toBeTruthy();
    expect(screen.getByText('12 tháng')).toBeTruthy();
  });
});
