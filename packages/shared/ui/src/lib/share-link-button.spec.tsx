/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShareLinkButton, absoluteErpLink, copyTextToClipboard } from './share-link-button';

const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('./sonner', () => ({ toast: { success: (...a: unknown[]) => mockToast.success(...a), error: (...a: unknown[]) => mockToast.error(...a) } }));

describe('nút Chia sẻ link', () => {
  beforeEach(() => {
    mockToast.success.mockReset();
    mockToast.error.mockReset();
  });

  it('dựng link tuyệt đối từ đường dẫn của phiếu', () => {
    expect(absoluteErpLink('/modules/hrm/approvals?request=abc', 'https://erp.svndts.com')).toBe('https://erp.svndts.com/modules/hrm/approvals?request=abc');
    expect(absoluteErpLink('modules/procedure#workspace/x', 'https://erp.svndts.com')).toBe('https://erp.svndts.com/modules/procedure#workspace/x');
  });

  it('bấm thì chép đúng link của phiếu và báo đã chép', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<ShareLinkButton path="/modules/hrm/approvals?request=r1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Sao chép link chia sẻ' }));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalled());
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/modules/hrm/approvals?request=r1`);
  });

  it('không chép được thì báo lỗi, không báo đã chép', async () => {
    Object.assign(navigator, { clipboard: { writeText: jest.fn().mockRejectedValue(new Error('chặn')) } });
    Object.defineProperty(document, 'execCommand', { value: jest.fn().mockReturnValue(false), configurable: true });
    await expect(copyTextToClipboard('x')).resolves.toBe(false);
    render(<ShareLinkButton path="/a" />);
    fireEvent.click(screen.getByRole('button', { name: 'Sao chép link chia sẻ' }));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled());
    expect(mockToast.success).not.toHaveBeenCalled();
  });
});
