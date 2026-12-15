/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { QuoteSignatureSection, SAVE_MY_SIGNATURE_TEXT } from './quote-signature-section';
import { EMPTY_SIGNATURE_STATE, type SignatureState } from './quote-signature.model';

const mockSave = jest.fn();
const mockToast = { success: jest.fn(), error: jest.fn() };

jest.mock('../crm-api', () => ({
  errorMessage: (_cause: unknown, fallback: string) => fallback,
  saveMyQuoteSignature: (...args: unknown[]) => mockSave(...args),
}));
jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('./quote-workspace.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('../components/crm-ui', () => ({
  Field: ({ label, children }: { label: string; children: unknown }) => (
    <label>
      {label}
      {children as never}
    </label>
  ),
}));
jest.mock('../ui', () => ({
  InfoList: ({ children }: { children: unknown }) => <div>{children as never}</div>,
  InfoItem: ({ label, children }: { label: string; children: unknown }) => (
    <div>
      <span>{label}</span>
      <span>{children as never}</span>
    </div>
  ),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: { success: (...args: unknown[]) => mockToast.success(...args), error: (...args: unknown[]) => mockToast.error(...args) },
}));

let latest: SignatureState;
function Harness({ initial = EMPTY_SIGNATURE_STATE, editable = true }: { initial?: SignatureState; editable?: boolean }) {
  const [value, setValue] = useState(initial);
  latest = value;
  return <QuoteSignatureSection value={value} onChange={setValue} editable={editable} />;
}

const FILLED: SignatureState = { name: 'Nguyễn Văn An', title: 'Trưởng phòng KD', phone: '0912 345 678', email: 'an@x.vn', lines: 'Zalo: 0912' };

describe('QuoteSignatureSection', () => {
  beforeEach(() => {
    mockSave.mockReset().mockResolvedValue({ signature: null, updatedAt: null });
    mockToast.success.mockReset();
    mockToast.error.mockReset();
  });

  it('thu gọn mặc định, ghi tóm tắt; chưa có chữ ký thì nói rõ', () => {
    const { unmount } = render(<Harness initial={FILLED} />);
    expect(screen.getByText('Nguyễn Văn An · Trưởng phòng KD · 0912 345 678')).toBeTruthy();
    expect(screen.queryByLabelText(/Họ tên/)).toBeNull();
    unmount();
    render(<Harness />);
    expect(screen.getByText('Chưa có chữ ký')).toBeTruthy();
  });

  it('mở ra sửa tại chỗ (chỉ đổi báo giá này)', () => {
    render(<Harness initial={FILLED} />);
    fireEvent.click(screen.getByRole('button', { name: /Chữ ký báo giá/ }));
    fireEvent.change(screen.getByLabelText(/Họ tên/), { target: { value: 'An Khác' } });
    fireEvent.change(screen.getByLabelText(/Dòng khác/), { target: { value: 'a\nb' } });
    expect(latest).toMatchObject({ name: 'An Khác', lines: 'a\nb' });
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('"Lưu làm chữ ký của tôi" gửi chữ ký đang nhập', async () => {
    render(<Harness initial={FILLED} />);
    fireEvent.click(screen.getByRole('button', { name: /Chữ ký báo giá/ }));
    fireEvent.click(screen.getByRole('button', { name: SAVE_MY_SIGNATURE_TEXT }));
    await waitFor(() => expect(mockSave).toHaveBeenCalled());
    expect(mockSave).toHaveBeenCalledWith({ name: 'Nguyễn Văn An', title: 'Trưởng phòng KD', phone: '0912 345 678', email: 'an@x.vn', lines: ['Zalo: 0912'] });
    await waitFor(() => expect(mockToast.success).toHaveBeenCalled());
  });

  it('chữ ký quá giới hạn thì báo lỗi, không gọi server', () => {
    render(<Harness initial={{ ...FILLED, lines: '1\n2\n3\n4\n5\n6' }} />);
    fireEvent.click(screen.getByRole('button', { name: /Chữ ký báo giá/ }));
    fireEvent.click(screen.getByRole('button', { name: SAVE_MY_SIGNATURE_TEXT }));
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining('tối đa 5'));
  });

  it('chỉ xem: không có nút lưu, không có ô nhập', () => {
    render(<Harness initial={FILLED} editable={false} />);
    fireEvent.click(screen.getByRole('button', { name: /Chữ ký báo giá/ }));
    expect(screen.queryByRole('button', { name: SAVE_MY_SIGNATURE_TEXT })).toBeNull();
    expect(screen.queryByLabelText(/Họ tên/)).toBeNull();
    expect(screen.getByText('an@x.vn')).toBeTruthy();
  });
});
