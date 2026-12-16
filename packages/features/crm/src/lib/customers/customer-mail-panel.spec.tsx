/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { CustomerMailPanel } from './customer-mail-panel';

const mockFetch = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({ authFetch: (...args: unknown[]) => mockFetch(...args) }));

describe('Thư liên quan của khách hàng', () => {
  it('liệt kê thư đã gắn (mở đúng thư trong Mail) và có nút soạn thư tới người liên hệ', async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ links: [{ id: 'l1', accountId: 'acc 1', folder: 'INBOX', uid: 7, subject: 'Báo giá tháng 12', fromAddress: 'kh@x.vn', fromName: 'Bình', date: '2026-12-15T03:00:00.000Z' }] }) });
    render(<CustomerMailPanel customerId="c1" emails={['kh@x.vn']} />);
    const link = await screen.findByRole('link', { name: 'Báo giá tháng 12' });
    expect(link.getAttribute('href')).toBe('/mail?account=acc%201&folder=INBOX&uid=7');
    expect(screen.getByRole('link', { name: 'Soạn thư tới kh@x.vn' }).getAttribute('href')).toBe('/mail?compose=kh%40x.vn');
    expect(mockFetch.mock.calls[0]?.[0]).toBe('/api/platform/v1/mail/links?type=customer&id=c1');
  });

  it('Mail chưa bật hoặc chưa có quyền thì chỉ báo ngắn, không vỡ hồ sơ', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });
    render(<CustomerMailPanel customerId="c1" emails={[]} />);
    expect(await screen.findByText('Mail chưa được bật cho công ty.')).toBeTruthy();
  });
});
