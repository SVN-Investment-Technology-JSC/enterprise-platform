/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShareLinkButton, absoluteErpLink, copyTextToClipboard } from './share-link-button';
import { ShareLinkMenu } from './share-link-menu';
import styles from './share-link.module.css';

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

  it('kiểu nút không phụ thuộc Tailwind: luôn có bố cục biểu tượng cách chữ, chỉ biểu tượng thì nút vuông', () => {
    render(
      <>
        <ShareLinkButton path="/a" />
        <ShareLinkButton path="/b" label={null} title="chỉ biểu tượng" />
        <ShareLinkButton path="/c" className="nut-rieng" title="kiểu riêng" />
        <ShareLinkMenu links={[{ label: 'Link đơn', path: '/d' }, { label: 'Link hồ sơ', path: '/e' }]} />
      </>,
    );
    expect(styles.layout).toBeTruthy();
    const [withText, iconOnly, custom] = screen.getAllByRole('button', { name: 'Sao chép link chia sẻ' });
    const menuButton = screen.getByRole('button', { name: 'Chia sẻ link' });
    for (const button of [withText, iconOnly, custom, menuButton]) {
      expect(button.className).toContain(styles.layout);
      expect(button.className).not.toMatch(/\b(inline-flex|gap-1\.5|bg-white|border-slate-200)\b/);
    }
    expect(withText.className).toContain(styles.button);
    expect(iconOnly.className).toContain(styles.iconOnly);
    expect(custom.className).toContain('nut-rieng');
    expect(custom.className).not.toContain(styles.button);
  });
});
