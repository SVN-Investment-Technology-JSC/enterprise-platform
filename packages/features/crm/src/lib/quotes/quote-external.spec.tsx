/**
 * @jest-environment jsdom
 */
import type { QuoteExternalLink } from '@enterprise-platform/contracts-crm';
import { cleanup, render, screen } from '@testing-library/react';
import { CRM_NO_CAPABILITIES } from '@enterprise-platform/contracts-crm';
import { TestinghubErrorCallout, TestinghubPill, lockedByTestinghub, testinghubPillText } from './quote-external';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

const link = (patch: Partial<QuoteExternalLink> = {}): QuoteExternalLink => ({
  system: 'testinghub',
  externalId: '120',
  origin: 'ERP',
  externalStatus: 'draft',
  syncedAt: '2026-12-21T08:00:00.000Z',
  error: null,
  errorAt: null,
  ...patch,
});

afterEach(cleanup);

describe('liên kết Testinghub của báo giá', () => {
  it('nhãn ghi số phiếu và trạng thái phiếu bên Testinghub', () => {
    expect(testinghubPillText(link())).toBe('Testinghub #120 · Nháp');
    expect(testinghubPillText(link({ externalStatus: 'confirmed' }))).toBe('Testinghub #120 · Đã chốt');
    expect(testinghubPillText(link({ externalStatus: 'deleted' }))).toBe('Testinghub #120 · Đã xoá');
    expect(testinghubPillText(link({ externalStatus: null }))).toBe('Testinghub #120');
    expect(testinghubPillText(link({ origin: 'EXTERNAL', externalStatus: 'confirmed' }))).toBe('Từ Testinghub #120 · Đã chốt');
  });

  it('báo giá từ Testinghub: tắt quyền sửa, trình, duyệt, xoá; giữ quyền lập hợp đồng, đơn', () => {
    const admin = lockedByTestinghub({ ...CRM_NO_CAPABILITIES, isTenantAdmin: true });
    expect(admin).toMatchObject({ isTenantAdmin: false, canWriteQuote: false, canApproveQuote: false, canDeleteQuote: false, canWriteOrder: true });
    const seller = lockedByTestinghub({ ...CRM_NO_CAPABILITIES, canWriteQuote: true, canWriteOrder: false });
    expect(seller).toMatchObject({ canWriteQuote: false, canWriteOrder: false });
  });

  it('chưa có phiếu mà có lỗi: nhãn "Chưa sang Testinghub" và khung lỗi ghi lý do', () => {
    const failed = link({ externalId: null, externalStatus: null, error: 'Mã dịch vụ chưa có trong bảng mã giá Testinghub: MC-01' });
    render(
      <>
        <TestinghubPill link={failed} />
        <TestinghubErrorCallout link={failed} />
      </>,
    );
    expect(screen.getByText('Chưa sang Testinghub')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('MC-01');
  });

  it('đã có phiếu mà lần gửi sau bị từ chối: giữ nhãn phiếu, khung lỗi nói chưa cập nhật được', () => {
    const failed = link({ error: 'Testinghub từ chối phiếu: scope_name.' });
    render(
      <>
        <TestinghubPill link={failed} />
        <TestinghubErrorCallout link={failed} />
      </>,
    );
    expect(screen.getByText('Testinghub #120 · Nháp')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Chưa cập nhật được phiếu khối lượng Testinghub');
  });

  it('có phiếu, không lỗi thì không hiện khung lỗi; không liên kết thì không hiện gì', () => {
    const { container } = render(
      <>
        <TestinghubErrorCallout link={link()} />
        <TestinghubPill link={null} />
      </>,
    );
    expect(container.textContent).toBe('');
  });
});
