/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { QuoteSignatureSection, SAVE_MY_SIGNATURE_TEXT } from './quote-signature-section';

const mockSave = jest.fn();
const mockToast = { success: jest.fn(), error: jest.fn() };

jest.mock('../crm-api', () => ({
  errorMessage: (_cause: unknown, fallback: string) => fallback,
  saveMyQuoteSignature: (...args: unknown[]) => mockSave(...args),
}));
jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('./quote-workspace.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: { success: (...args: unknown[]) => mockToast.success(...args), error: (...args: unknown[]) => mockToast.error(...args) },
}));

let latest = '';
function Harness({ initial = '', editable = true }: { initial?: string; editable?: boolean }) {
  const [value, setValue] = useState(initial);
  latest = value;
  return <QuoteSignatureSection value={value} onChange={setValue} editable={editable} />;
}

const FILLED = 'Nguyễn Văn An\nTrưởng phòng KD\nSĐT: 0912 345 678\nan@x.vn';

describe('QuoteSignatureSection (một ô văn bản)', () => {
  beforeEach(() => {
    mockSave.mockReset().mockResolvedValue({ signature: null, updatedAt: null });
    mockToast.success.mockReset();
    mockToast.error.mockReset();
  });

  it('thu gọn mặc định, tóm tắt là dòng đầu; chưa có chữ ký thì nói rõ', () => {
    const { unmount } = render(<Harness initial={FILLED} />);
    expect(screen.getByText('Nguyễn Văn An')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    unmount();
    render(<Harness />);
    expect(screen.getByText('Chưa có chữ ký')).toBeTruthy();
  });

  it('mở ra chỉ có MỘT ô nhập (có gợi ý), sửa tại chỗ không gọi server', () => {
    render(<Harness initial={FILLED} />);
    fireEvent.click(screen.getByRole('button', { name: /Chữ ký báo giá/ }));
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(box.placeholder).toContain('Họ tên');
    fireEvent.change(box, { target: { value: 'An Khác\nDEV' } });
    expect(latest).toBe('An Khác\nDEV');
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('"Lưu làm chữ ký của tôi" gửi nội dung đang nhập', async () => {
    render(<Harness initial={`  ${FILLED}  \n\n`} />);
    fireEvent.click(screen.getByRole('button', { name: /Chữ ký báo giá/ }));
    fireEvent.click(screen.getByRole('button', { name: SAVE_MY_SIGNATURE_TEXT }));
    await waitFor(() => expect(mockSave).toHaveBeenCalledWith({ signature: FILLED }));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalled());
  });

  it('nội dung quá giới hạn thì báo lỗi, không gọi server', () => {
    render(<Harness initial={Array.from({ length: 11 }, (_, i) => `d${i}`).join('\n')} />);
    fireEvent.click(screen.getByRole('button', { name: /Chữ ký báo giá/ }));
    fireEvent.click(screen.getByRole('button', { name: SAVE_MY_SIGNATURE_TEXT }));
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining('10 dòng'));
  });

  it('chỉ xem: không có nút lưu, không có ô nhập', () => {
    render(<Harness initial={FILLED} editable={false} />);
    fireEvent.click(screen.getByRole('button', { name: /Chữ ký báo giá/ }));
    expect(screen.queryByRole('button', { name: SAVE_MY_SIGNATURE_TEXT })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText(/an@x\.vn/)).toBeTruthy();
  });
});
