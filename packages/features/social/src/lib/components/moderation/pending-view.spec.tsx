/** @jest-environment jsdom */
import type { SocialReport } from '@enterprise-platform/contracts-social';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PendingView, pendingInitialTab } from './pending-view';

const mockLoadMe = jest.fn();
const mockListModerationReports = jest.fn();
const mockResolveModerationReport = jest.fn();

jest.mock('../../social-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
  loadMe: () => mockLoadMe(),
}));
jest.mock('../../social-posts-api', () => ({
  loadInbox: jest.fn(async () => ({ myPending: 0, myScheduled: 0, myRejected: 0, toModerate: 2, bookmarks: 0 })),
  loadMyPosts: jest.fn(async () => ({ items: [] })),
  loadModerationPosts: jest.fn(async () => ({ items: [] })),
  loadSettings: jest.fn(async () => ({ wallRequireApproval: true })),
  approvePost: jest.fn(),
  rejectPost: jest.fn(),
  updateSettings: jest.fn(),
}));
jest.mock('../groups/social-groups-api', () => ({
  createReport: jest.fn(),
  listGroupReports: jest.fn(),
  resolveGroupReport: jest.fn(),
  listModerationReports: (...args: unknown[]) => mockListModerationReports(...args),
  resolveModerationReport: (...args: unknown[]) => mockResolveModerationReport(...args),
}));
jest.mock('../post-list', () => ({ PostList: ({ emptyTitle }: { emptyTitle: string }) => <p>{emptyTitle}</p> }));

const person = (id: string, name: string) => ({ id, name });
const report = (id: string, reason: string): SocialReport =>
  ({
    id,
    targetType: 'post',
    targetId: `p-${id}`,
    target: { label: `Bài ${id}` },
    reason,
    status: 'open',
    reporter: person('u1', 'Rin'),
    createdAt: new Date().toISOString(),
  }) as unknown as SocialReport;

const moderator = { permissions: ['social.post.moderate'] };
const member = { permissions: ['social.post.write'] };

beforeEach(() => {
  jest.clearAllMocks();
  Element.prototype.scrollIntoView = jest.fn();
  mockListModerationReports.mockResolvedValue({ items: [report('r1', 'Nói tục'), report('r2', 'Quảng cáo')], openCount: 2 });
});
afterEach(cleanup);

describe('pendingInitialTab', () => {
  it('thẻ của đường dẫn khi được phép, nếu không thì thẻ mặc định theo quyền', () => {
    expect(pendingInitialTab('reports', true)).toBe('reports');
    expect(pendingInitialTab('moderation', true)).toBe('review');
    expect(pendingInitialTab('rejected', false)).toBe('rejected');
    expect(pendingInitialTab('mine', true)).toBe('pending');
    expect(pendingInitialTab(undefined, true)).toBe('review');
    expect(pendingInitialTab(undefined, false)).toBe('pending');
    // Người không có quyền kiểm duyệt mở liên kết báo cáo: về bài của mình, không thấy hàng đợi báo cáo.
    expect(pendingInitialTab('reports', false)).toBe('pending');
    expect(pendingInitialTab('moderation', false)).toBe('pending');
  });
});

describe('PendingView: công tắc cài đặt (MX-01, MX-02)', () => {
  it('chỉ người có social.settings.manage thấy công tắc duyệt bài; chỉ quản trị tenant thấy công tắc quyền xem, đăng bài', async () => {
    mockLoadMe.mockResolvedValue({ permissions: ['social.post.moderate'] });
    const first = render(<PendingView tab="moderation" />);
    await screen.findByRole('tab', { name: /Cần duyệt/ });
    expect(screen.queryByRole('switch')).toBeNull();
    first.unmount();

    mockLoadMe.mockResolvedValue({ permissions: ['social.post.moderate', 'social.settings.manage'] });
    const second = render(<PendingView tab="moderation" />);
    await screen.findByRole('switch', { name: 'Bài trên Tường công ty cần duyệt' });
    expect(screen.queryByRole('switch', { name: /Chỉ người được cấp quyền/ })).toBeNull();
    second.unmount();

    mockLoadMe.mockResolvedValue({ permissions: ['social.post.moderate', 'social.manage'], canConfigureAccess: true });
    render(<PendingView tab="moderation" />);
    await screen.findByRole('switch', { name: 'Chỉ người được cấp quyền mới xem và đăng bài' });
    expect(screen.getByRole('switch', { name: 'Bài trên Tường công ty cần duyệt' })).toBeTruthy();
  });
});

describe('PendingView: thẻ Báo cáo vi phạm', () => {
  it('liên kết ?tab=reports&report=<id> mở thẻ Báo cáo vi phạm, tô và cuộn tới đúng báo cáo', async () => {
    mockLoadMe.mockResolvedValue(moderator);
    render(<PendingView tab="reports" reportId="r2" />);
    const tab = await screen.findByRole('tab', { name: 'Báo cáo vi phạm' });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    await screen.findByText('Quảng cáo');
    expect(mockListModerationReports).toHaveBeenCalledWith({ status: 'open' });
    const focused = document.querySelector('li[aria-current="true"]') as HTMLElement;
    expect(within(focused).getByText('Quảng cáo')).toBeTruthy();
    expect(document.querySelectorAll('li[aria-current="true"]')).toHaveLength(1);
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
  });

  it('xử lý báo cáo gọi API của kiểm duyệt viên và bỏ báo cáo khỏi danh sách', async () => {
    mockLoadMe.mockResolvedValue(moderator);
    mockResolveModerationReport.mockResolvedValue({ ...report('r1', 'Nói tục'), status: 'resolved' });
    render(<PendingView tab="reports" />);
    const row = (await screen.findByText('Nói tục')).closest('li') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: /Đã xử lý/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Đánh dấu đã xử lý' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đã xử lý' }));
    await waitFor(() => expect(mockResolveModerationReport).toHaveBeenCalledWith('r1', { status: 'resolved', note: undefined }));
    await waitFor(() => expect(screen.queryByText('Nói tục')).toBeNull());
  });

  it('báo cáo không còn trong danh sách: báo một dòng; người không kiểm duyệt không thấy thẻ báo cáo', async () => {
    mockLoadMe.mockResolvedValue(moderator);
    const { unmount } = render(<PendingView tab="reports" reportId="r-da-xu-ly" />);
    expect(await screen.findByText(/Báo cáo trong thông báo không có ở danh sách này/)).toBeTruthy();
    unmount();
    mockListModerationReports.mockClear();

    mockLoadMe.mockResolvedValue(member);
    render(<PendingView tab="reports" reportId="r1" />);
    const mine = await screen.findByRole('tab', { name: 'Bài của tôi đang chờ' });
    expect(mine.getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('tab', { name: 'Báo cáo vi phạm' })).toBeNull();
    expect(mockListModerationReports).not.toHaveBeenCalled();
  });
});
