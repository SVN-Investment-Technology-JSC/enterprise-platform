/**
 * @jest-environment jsdom
 */
import type { QuoteExternalInboundItem } from '@enterprise-platform/contracts-crm';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { TestinghubInboundBlock } from './testinghub-inbound-block';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('./quote-workspace.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

afterEach(cleanup);

const item = (patch: Partial<QuoteExternalInboundItem> = {}): QuoteExternalInboundItem => ({
  externalId: '505',
  versionNo: 1,
  status: 'ERROR',
  title: 'KL-505 · Công ty A · Thí nghiệm TBA',
  error: 'Mã dịch vụ chưa có trong danh mục Kho ERP: MOI-01.',
  attempts: 1,
  updatedAt: '2026-12-21T08:00:00.000Z',
  ...patch,
});

describe('phiếu Testinghub chưa sang báo giá', () => {
  it('liệt kê phiếu và lý do', async () => {
    const load = jest.fn().mockResolvedValue([item(), item({ externalId: '506', versionNo: 2, title: null, error: null, status: 'PENDING' })]);
    render(<TestinghubInboundBlock load={load} />);
    await waitFor(() => expect(screen.getByText('2 phiếu Testinghub chưa sang báo giá')).toBeTruthy());
    expect(screen.getByText('KL-505 · Công ty A · Thí nghiệm TBA').parentElement?.textContent).toContain('MOI-01');
    expect(screen.getByText('Phiếu #506').parentElement?.textContent).toContain('(bản 2): Đang chờ đồng bộ');
  });

  it('không có phiếu nào thì không hiện', async () => {
    const load = jest.fn().mockResolvedValue([]);
    const { container } = render(<TestinghubInboundBlock load={load} />);
    await waitFor(() => expect(load).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});
