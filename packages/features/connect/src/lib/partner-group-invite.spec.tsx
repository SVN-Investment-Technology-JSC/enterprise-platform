/** @jest-environment jsdom */
import type { ConnectConversationView, PartnerGroupInviteOptions } from '@enterprise-platform/contracts-connect';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { pushCustomerApiBridge } from './connect-api';
import { GroupW3Sections } from './group-w3-sections';
import { PartnerColleagueInviteSheet } from './partner-group-invite';

const GROUP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const LAN = 'aaaaaaaa-0000-4000-8000-000000000001';
const MINH = 'aaaaaaaa-0000-4000-8000-000000000002';
const HOA = 'aaaaaaaa-0000-4000-8000-000000000003';

const OPTIONS: PartnerGroupInviteOptions = {
  canInvite: true,
  requireApproval: true,
  groupTitle: 'Dự án kho',
  tenantName: 'Công ty B',
  companyName: 'SAVINA',
  colleagues: [
    { userId: LAN, displayName: 'Lê Lan', jobTitle: 'Kế toán', unitName: 'Tài chính', status: 'available' },
    { userId: MINH, displayName: 'Trần Minh', jobTitle: null, unitName: null, status: 'member' },
    { userId: HOA, displayName: 'Ngô Hoa', jobTitle: null, unitName: 'Kỹ thuật', status: 'invited' },
  ],
};

function mockFetch(route: (url: string, method: string, body: unknown) => unknown) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ url, method, body });
    const payload = route(url, method, body);
    const response = { ok: true, status: 200, json: async () => payload, clone: () => response } as unknown as Response;
    return response;
  }) as unknown as typeof fetch;
  return calls;
}

describe('Mời đồng nghiệp ERP vào nhóm của doanh nghiệp mình đang là khách', () => {
  it('danh bạ công ty mình: tìm không dấu, người trong nhóm không chọn được, gửi lời mời và báo cần duyệt', async () => {
    const calls = mockFetch((url, method) => {
      if (url.includes('/group-invite-options')) return OPTIONS;
      if (url.endsWith('/group-invite') && method === 'POST') return { invited: 2, skipped: 0, requireApproval: true, expiresAt: '2027-01-07T00:00:00.000Z' };
      return {};
    });
    render(<PartnerColleagueInviteSheet tenantCode="cty-b" conversationId={GROUP} onClose={jest.fn()} />);
    expect(await screen.findByText('SAVINA → Dự án kho')).toBeTruthy();
    expect(calls[0].url).toBe(`/api/platform/v1/connect/partner/group-invite-options?tenantCode=cty-b&conversationId=${GROUP}`);
    expect(screen.getByText('Trong nhóm')).toBeTruthy();
    expect(screen.getByText('Đã mời')).toBeTruthy();
    expect((screen.getByLabelText('Chọn Trần Minh') as HTMLInputElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Tìm đồng nghiệp'), { target: { value: 'le lan' } });
    expect(screen.queryByText('Ngô Hoa')).toBeNull();
    fireEvent.click(screen.getByLabelText('Chọn Lê Lan'));
    fireEvent.change(screen.getByLabelText('Tìm đồng nghiệp'), { target: { value: '' } });
    fireEvent.click(screen.getByLabelText('Chọn Ngô Hoa'));
    fireEvent.click(screen.getByRole('button', { name: 'Mời (2)' }));
    expect(await screen.findByText('Đã gửi lời mời 2 người. Trưởng/phó nhóm sẽ duyệt.')).toBeTruthy();
    const post = calls.find((c) => c.method === 'POST');
    expect(post).toMatchObject({ url: '/api/platform/v1/connect/partner/group-invite', body: { tenantCode: 'cty-b', conversationId: GROUP, userIds: [LAN, HOA] } });
  });

  it('thông tin nhóm phía khách: chỉ hiện "Mời đồng nghiệp" khi đang ở cầu nối và được mời', async () => {
    mockFetch((url) => (url.includes('/meta') || url.includes('group-meta') ? { hideHistoryForNew: false, archiveOnOrderClose: false, archivedAt: null, linkedOrder: null, founder: null, membersInvite: true, canInvite: true, canManage: false } : []));
    const conversation = { id: GROUP, kind: 'group', title: 'Dự án kho', myRole: 'member', dissolvedAt: null, groupSettings: {} } as unknown as ConnectConversationView;
    const plain = render(<GroupW3Sections side="customer" conversation={conversation} meId="me" meName="Hồ Thọ" />);
    expect(await screen.findByText('Mời vào nhóm (QR / link)')).toBeTruthy();
    expect(screen.queryByText('Mời đồng nghiệp')).toBeNull();
    plain.unmount();

    const close = pushCustomerApiBridge('cty-b');
    try {
      render(<GroupW3Sections side="customer" conversation={conversation} meId="me" meName="Hồ Thọ" />);
      await waitFor(() => expect(screen.getByText('Mời đồng nghiệp')).toBeTruthy());
    } finally {
      close();
    }
  });
});
