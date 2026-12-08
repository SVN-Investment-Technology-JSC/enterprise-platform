import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ProjectSummary, WorkItem } from '@enterprise-platform/contracts-workspace';
import { setUserGestureCheckForTest } from '@enterprise-platform/shared-ui';
import type { ReactNode } from 'react';
import * as api from '../workspace-api';
import { DESKTOP_WORK_ITEM_PATH, DesktopWorkItemPage, workItemLoadMessage } from './desktop-work-item-page';

// Các API phụ (nhãn, vai trò, danh bạ…) do các khối bên trong hộp tự gọi: hàm nào không khai thì trả danh sách rỗng.
jest.mock('../workspace-api', () => {
  const explicit: Record<string | symbol, unknown> = {
    __esModule: true,
    getWorkItem: jest.fn(),
    loadWorkspaceStatus: jest.fn(),
    getProject: jest.fn(),
    listWorkItems: jest.fn(),
    updateWorkItem: jest.fn(),
    changeWorkItemStatus: jest.fn(),
    setRedirectOnUnauthenticated: jest.fn(),
    loadUnread: jest.fn().mockResolvedValue({ total: 0, byNode: {} }),
    loadProjectArchiveSettings: jest.fn().mockResolvedValue({ chatOnArchived: 'block' }),
    loadDirectory: jest.fn().mockResolvedValue({ people: [], degraded: false }),
    listProjectExternalReferences: jest.fn().mockResolvedValue({ items: [], degraded: false }),
    listMembers: jest.fn().mockResolvedValue({ items: [] }),
    loadCurrentUserId: jest.fn().mockResolvedValue('u-1'),
    updateProject: jest.fn(),
  };
  return new Proxy(explicit, {
    get(target, key) {
      if (!(key in target)) target[key] = jest.fn().mockResolvedValue({ items: [], canEdit: false, degraded: false });
      return target[key];
    },
  });
});


jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  NotificationProvider: ({ children, toasts, realtimeClient }: { children: ReactNode; toasts?: boolean; realtimeClient?: string }) => (
    <div data-testid="realtime" data-toasts={String(toasts)} data-client={realtimeClient ?? ''}>
      {children}
    </div>
  ),
  SessionKeepAlive: () => null,
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() },
}));

// Các form và khối nặng không thuộc phạm vi các ca này (đã có test riêng); giữ nguyên điểm nối với hộp chi tiết.
jest.mock('./work-item-form', () => ({
  WorkItemForm: ({ open, item }: { open: boolean; item?: { code: string } }) => (open ? <div role="form" aria-label={item ? `Sửa ${item.code}` : 'Thêm công việc'} /> : null),
}));
jest.mock('./document-panel', () => ({ DocumentPanel: () => <p>Danh sách tài liệu</p>, UploadDialog: () => null }));
jest.mock('./checklist-panel', () => ({ ChecklistPanel: () => <p>Checklist của công việc</p> }));
jest.mock('./inline-cells', () => ({
  ...jest.requireActual('./inline-cells'),
  DateChip: ({ label, value, onChange }: { label: string; value?: string; onChange: (value: string) => void }) => (
    <input aria-label={label} value={value ?? ''} onChange={(event) => onChange(event.target.value)} />
  ),
}));
jest.mock('./tab-overview', () => ({
  TabOverview: ({ selected, renderChat, chatUnread }: { selected?: { code: string }; renderChat?: () => unknown; chatUnread?: number }) => (
    <div>
      <p>Chi tiết và lịch sử tiến độ của {selected?.code}</p>
      <p>Tab Trao đổi · chưa đọc {chatUnread ?? 0}</p>
      {renderChat ? (renderChat() as never) : null}
    </div>
  ),
}));
jest.mock('./chat-drawer', () => ({ ChatDrawer: ({ entityId }: { entityId: string }) => <p>Khung trao đổi của {entityId}</p> }));

const mocked = api as jest.Mocked<typeof api>;
const ID = '6e62ba50-1fee-405e-8e12-6eaee0603849';
const CHILD = '7f73cb61-2fff-415f-9f23-7fbff1714950';

const PROJECT = {
  id: 'p-1',
  code: 'DA-001',
  name: 'Dự án Alpha',
  status: 'active',
  ownerUserId: 'u-1',
  createdBy: 'u-1',
  progressPercent: 40,
  progressMethod: 'avg_tasks',
  metadata: {},
  createdAt: '2026-10-23T02:17:00.000Z',
  updatedAt: '2026-10-23T02:17:00.000Z',
  totalItems: 0,
  closedItems: 0,
  overdueItems: 0,
  myRole: 'owner',
  myPermissions: ['project.update_all', 'project.update_status', 'project.manage_members', 'work_item.cancel'],
} as unknown as ProjectSummary;

const item = (patch: Partial<WorkItem> = {}): WorkItem =>
  ({
    id: ID,
    projectId: 'p-1',
    code: 'CV002',
    title: 'Khảo sát hiện trường',
    itemType: 'task',
    executionType: 'manual',
    status: 'in_progress',
    priority: 'normal',
    progressPercent: 0,
    sortOrder: 1,
    depth: 0,
    createdBy: 'u-1',
    createdAt: '2026-10-23T02:17:00.000Z',
    updatedAt: '2026-10-24T02:17:00.000Z',
    assigneeUserId: 'u-1',
    ...patch,
  }) as unknown as WorkItem;

const reply = (status: number, body?: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

function installHost() {
  const posted: Array<Record<string, unknown>> = [];
  (window as unknown as { chrome?: unknown }).chrome = {
    webview: { postMessage: (message: Record<string, unknown>) => posted.push(message), addEventListener: () => undefined, removeEventListener: () => undefined },
  };
  return { posted, ofType: (type: string) => posted.filter((message) => message['type'] === type) };
}

describe('trang chi tiết công việc của trợ lý /modules/workspace/desktop/cong-viec/<id>', () => {
  const originalFetch = globalThis.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    delete (window as unknown as { chrome?: unknown }).chrome;
    jest.clearAllMocks();
    fetchMock = jest.fn(async () => reply(200, { kind: 'tenant-user', userId: 'u-1' }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    mocked.getWorkItem.mockResolvedValue(item());
    mocked.loadWorkspaceStatus.mockResolvedValue({ tenantId: 't', schemaExists: true, tablesReady: true, capabilities: { isTenantAdmin: false, canManage: true, canWriteTasks: true, canWriteDocuments: true, canDeleteDocuments: false } });
    mocked.getProject.mockResolvedValue(PROJECT);
    mocked.listWorkItems.mockResolvedValue({ items: [item(), item({ id: CHILD, code: 'CV002.1', title: 'Việc con', parentId: ID, depth: 1 })] } as never);
    mocked.updateWorkItem.mockResolvedValue(item());
    mocked.listMembers.mockResolvedValue({ items: [] } as never);
    setUserGestureCheckForTest(() => true);
  });
  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    setUserGestureCheckForTest();
  });

  it('tự tìm dự án từ id công việc rồi hiện đúng hộp "Chi tiết công việc" ngay tại chỗ (không hộp nổi), kèm tab Trao đổi, trạng thái, hạn và lịch sử', async () => {
    render(<DesktopWorkItemPage workItemId={ID} search="?embed=1" />);
    const box = await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' });
    expect(mocked.getWorkItem).toHaveBeenCalledWith(ID);
    expect(mocked.getProject).toHaveBeenCalledWith('p-1');
    expect(mocked.listWorkItems).toHaveBeenCalledWith('p-1');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Chi tiết công việc · CV002')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Đóng' })).toBeNull();
    expect(box.closest('main')).not.toBeNull();
    expect(screen.getByRole('toolbar', { name: 'Sửa nhanh công việc' })).toBeTruthy();
    expect(screen.getByText('Chi tiết và lịch sử tiến độ của CV002')).toBeTruthy();
    expect(screen.getByText('Lịch sử hoạt động')).toBeTruthy();
    // Trao đổi mở sẵn, dùng đúng công việc này.
    expect(await screen.findByText(`Khung trao đổi của ${ID}`)).toBeTruthy();
    // Không toast thông báo, không nhãn realtime của trợ lý khi mở bằng trình duyệt.
    expect(screen.getByTestId('realtime').dataset['toasts']).toBe('false');
    expect(screen.getByTestId('realtime').dataset['client']).toBe('');
    expect(api.setRedirectOnUnauthenticated).not.toHaveBeenCalledWith(false);
  });

  it('có đủ quyền sửa như web: đổi hạn gọi updateWorkItem; nút Sửa/Thêm việc con mở form', async () => {
    render(<DesktopWorkItemPage workItemId={ID} search="" />);
    await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' });
    fireEvent.change(await screen.findByLabelText(/Hạn/), { target: { value: '2026-12-31' } });
    await waitFor(() => expect(mocked.updateWorkItem).toHaveBeenCalledWith(ID, { plannedEnd: '2026-12-31' }));
    // Việc con hiện trong hộp; bấm thì chuyển hộp sang việc con (như khung xem nhanh).
    fireEvent.click(await screen.findByText('Việc con'));
    expect(await screen.findByRole('region', { name: 'CV002.1 · Việc con' })).toBeTruthy();
  });

  it('trợ lý: gửi ready một lần khi đã mở xong, realtime mang nhãn desktop-chat, tắt chuyển hướng 401, mở dự án trên web bằng open-external', async () => {
    const host = installHost();
    const { unmount } = render(<DesktopWorkItemPage workItemId={ID} search="?embed=1" />);
    await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' });
    await waitFor(() => expect(host.ofType('ready')).toHaveLength(1));
    expect(screen.getByTestId('realtime').dataset['client']).toBe('desktop-chat');
    expect(api.setRedirectOnUnauthenticated).toHaveBeenCalledWith(false);
    // "Mở trong trang dự án" và liên kết tới dự án đưa cho app mở bằng trình duyệt, không điều hướng khung.
    fireEvent.click(screen.getByRole('button', { name: /Mở trong trang dự án/ }));
    expect(host.ofType('open-external').at(-1)).toEqual({
      type: 'open-external',
      url: `/modules/workspace?project=p-1#projects/work-item/${ID}`,
    });
    // Nút X trên dải xanh: nhờ app thu khung chi tiết.
    fireEvent.click(screen.getByRole('button', { name: 'Đóng khung chi tiết' }));
    expect(host.ofType('back')).toEqual([{ type: 'back' }]);
    unmount();
    expect(api.setRedirectOnUnauthenticated).toHaveBeenLastCalledWith(true);
  });

  it('mở bằng trình duyệt thường: không gửi gì cho app và không tắt chuyển hướng 401 mặc định', async () => {
    const host = installHost();
    delete (window as unknown as { chrome?: unknown }).chrome;
    render(<DesktopWorkItemPage workItemId={ID} search="" />);
    await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' });
    expect(host.posted).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Đóng khung chi tiết' })).toBeNull();
  });

  it.each([
    [404, 'Không tìm thấy công việc này. Có thể đã bị xoá.'],
    [403, 'Bạn không có quyền xem công việc này.'],
  ])('máy chủ trả %i: câu tiếng Việt gọn, nút Thử lại, vẫn gửi ready cho app (không trắng trang, không kẹt màn chờ)', async (statusCode, text) => {
    const host = installHost();
    mocked.getWorkItem.mockRejectedValue({ statusCode, message: 'lỗi máy chủ' });
    render(<DesktopWorkItemPage workItemId={ID} search="?embed=1" />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Không mở được công việc');
    expect(alert.textContent).toContain(text);
    expect(screen.getByRole('button', { name: /Thử lại/ })).toBeTruthy();
    expect(host.ofType('ready')).toHaveLength(1);
    expect(host.ofType('session-expired')).toHaveLength(0);
    mocked.getWorkItem.mockResolvedValue(item());
    fireEvent.click(screen.getByRole('button', { name: /Thử lại/ }));
    expect(await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' })).toBeTruthy();
  });

  it('lỗi khác: dùng câu của máy chủ hoặc câu chung; dự án không tải được: báo lỗi và Thử lại', async () => {
    mocked.getWorkItem.mockRejectedValue({ message: 'Máy chủ bận.' });
    const first = render(<DesktopWorkItemPage workItemId={ID} search="" />);
    expect((await screen.findByRole('alert')).textContent).toContain('Máy chủ bận.');
    first.unmount();
    mocked.getWorkItem.mockResolvedValue(item());
    mocked.getProject.mockRejectedValue({ message: 'Không tải được dữ liệu dự án.' });
    render(<DesktopWorkItemPage workItemId={ID} search="" />);
    expect((await screen.findByRole('alert')).textContent).toContain('Không tải được dữ liệu dự án.');
    expect(screen.getByRole('button', { name: /Thử lại/ })).toBeTruthy();
  });

  it('workItemLoadMessage: 404/403/câu máy chủ/không có thông tin', () => {
    expect(workItemLoadMessage({ statusCode: 404 })).toBe('Không tìm thấy công việc này. Có thể đã bị xoá.');
    expect(workItemLoadMessage({ status: 403 })).toBe('Bạn không có quyền xem công việc này.');
    expect(workItemLoadMessage({ message: 'Hồ sơ đang khoá.' })).toBe('Hồ sơ đang khoá.');
    expect(workItemLoadMessage(undefined)).toBe('Không mở được công việc này.');
    expect(workItemLoadMessage(new Error('unauthenticated'))).toBe('Không mở được công việc này.');
  });

  it('?expired=1: báo session-expired một lần, không gọi API', async () => {
    const host = installHost();
    render(<DesktopWorkItemPage workItemId={ID} search="?expired=1&embed=1" />);
    expect((await screen.findByRole('alert')).textContent).toContain('Phiên đăng nhập đã hết hạn');
    expect(screen.getByRole('alert').textContent).toContain('Đang đăng nhập lại…');
    expect(host.ofType('session-expired')).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocked.getWorkItem).not.toHaveBeenCalled();
  });

  it('chưa đăng nhập (401): trợ lý gửi session-expired; trình duyệt có nút đăng nhập lại giữ đường dẫn', async () => {
    fetchMock.mockResolvedValue(reply(401));
    const host = installHost();
    const first = render(<DesktopWorkItemPage workItemId={ID} search="?embed=1" />);
    await waitFor(() => expect(host.ofType('session-expired')).toHaveLength(1));
    first.unmount();
    delete (window as unknown as { chrome?: unknown }).chrome;
    render(<DesktopWorkItemPage workItemId={ID} search="?embed=1" />);
    const link = await screen.findByRole('link', { name: 'Đăng nhập lại' });
    expect(link.getAttribute('href')).toBe(`/login?next=${encodeURIComponent(`${DESKTOP_WORK_ITEM_PATH}/${ID}?embed=1`)}`);
    expect(mocked.getWorkItem).not.toHaveBeenCalled();
  });

  it('phiên hết giữa chừng (API ném unauthenticated, hoặc sự kiện của authFetch): báo session-expired, không đưa cửa sổ về trang đăng nhập', async () => {
    const host = installHost();
    mocked.getWorkItem.mockRejectedValue(new Error('unauthenticated'));
    const first = render(<DesktopWorkItemPage workItemId={ID} search="?embed=1" />);
    await waitFor(() => expect(host.ofType('session-expired')).toHaveLength(1));
    first.unmount();
    mocked.getWorkItem.mockResolvedValue(item());
    const second = installHost();
    render(<DesktopWorkItemPage workItemId={ID} search="?embed=1" />);
    await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' });
    act(() => {
      window.dispatchEvent(new Event('ep-auth:session-expired'));
      window.dispatchEvent(new Event('ep-auth:session-expired'));
    });
    expect(second.ofType('session-expired')).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('Phiên đăng nhập đã hết hạn');
  });

  it('không phải người dùng doanh nghiệp: báo rõ, không dựng hộp', async () => {
    fetchMock.mockResolvedValue(reply(200, { kind: 'platform-admin', userId: 'p1' }));
    render(<DesktopWorkItemPage workItemId={ID} search="" />);
    expect((await screen.findByRole('alert')).textContent).toContain('người dùng doanh nghiệp');
    expect(mocked.getWorkItem).not.toHaveBeenCalled();
  });

  it('công việc bị xoá sau khi tải lại dự án: báo "Công việc này không còn", không lỗi trắng', async () => {
    mocked.listWorkItems.mockResolvedValueOnce({ items: [] } as never);
    render(<DesktopWorkItemPage workItemId={ID} search="" />);
    expect(await screen.findByText('Công việc này không còn')).toBeTruthy();
  });

  it('có quyền ghi: có nút Thêm việc con và bấm mở form thêm; thiếu quyền ghi (người xem) thì không có nút (quyền theo dự án như web)', async () => {
    const first = render(<DesktopWorkItemPage workItemId={ID} search="" />);
    await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' });
    fireEvent.click(await screen.findByRole('button', { name: /Thêm việc con/ }));
    expect(await screen.findByRole('form', { name: 'Thêm công việc' })).toBeTruthy();
    first.unmount();

    mocked.getProject.mockResolvedValue({ ...PROJECT, myRole: 'viewer', myPermissions: [] } as unknown as ProjectSummary);
    render(<DesktopWorkItemPage workItemId={ID} search="" />);
    await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' });
    await screen.findByText('Việc con');
    expect(screen.queryByRole('button', { name: /Thêm việc con/ })).toBeNull();
  });

  describe('đường dẫn → tổng thể dự án trong CÙNG cửa sổ', () => {
    const overview = () => screen.findByRole('complementary', { name: 'Xem nhanh dự án Dự án Alpha' });

    it('bấm tên dự án trên đường dẫn: hiện tổng thể dự án ngay trong cửa sổ, không mở trình duyệt, không hộp nổi', async () => {
      const host = installHost();
      render(<DesktopWorkItemPage workItemId={ID} search="?embed=1" />);
      await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' });
      fireEvent.click(within(screen.getByRole('navigation', { name: 'Đường dẫn node' })).getByRole('button', { name: 'DA-001' }));
      const panel = await overview();
      expect(panel.textContent).toContain('Dự án Alpha');
      expect(screen.queryByRole('region', { name: 'CV002 · Khảo sát hiện trường' })).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(host.ofType('open-external')).toHaveLength(0);
      // Dạng trang: không tay nắm kéo, không nút Đóng khung xem nhanh; có nút quay lại công việc vừa xem.
      expect(screen.queryByRole('separator')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Đóng khung xem nhanh' })).toBeNull();
      expect(screen.getByRole('button', { name: /Quay lại CV002/ })).toBeTruthy();
    });

    it('nút "Tổng thể dự án" ở thanh công cụ cũng sang tổng thể; "Quay lại CV002" và Esc về đúng công việc', async () => {
      render(<DesktopWorkItemPage workItemId={ID} search="" />);
      await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' });
      fireEvent.click(screen.getByRole('button', { name: /Tổng thể dự án/ }));
      await overview();
      fireEvent.click(screen.getByRole('button', { name: /Quay lại CV002/ }));
      expect(await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /Tổng thể dự án/ }));
      await overview();
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' })).toBeTruthy();
    });

    it('từ tổng thể dự án bấm một công việc: vào chi tiết đúng công việc đó (cùng cửa sổ, không hộp nổi chồng)', async () => {
      render(<DesktopWorkItemPage workItemId={ID} search="" />);
      await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' });
      fireEvent.click(screen.getByRole('button', { name: /Tổng thể dự án/ }));
      const panel = await overview();
      fireEvent.click(await within(panel).findByText('Việc con'));
      expect(await screen.findByRole('region', { name: 'CV002.1 · Việc con' })).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByRole('complementary', { name: 'Xem nhanh dự án Dự án Alpha' })).toBeNull();
    });

    it('công việc con: đường dẫn Dự án › việc cha › việc con; bấm việc cha quay lại việc cha, bấm dự án sang tổng thể', async () => {
      render(<DesktopWorkItemPage workItemId={CHILD} search="" />);
      mocked.getWorkItem.mockResolvedValue(item({ id: CHILD, code: 'CV002.1', title: 'Việc con', parentId: ID, depth: 1 }));
      await screen.findByRole('region', { name: 'CV002.1 · Việc con' });
      const crumbs = within(screen.getByRole('navigation', { name: 'Đường dẫn node' }));
      expect(crumbs.getByRole('button', { name: 'DA-001' })).toBeTruthy();
      fireEvent.click(crumbs.getByRole('button', { name: 'CV002 · Khảo sát hiện trường' }));
      expect(await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' })).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'CV002.1 · Việc con' })).toBeNull();
      fireEvent.click(within(screen.getByRole('navigation', { name: 'Đường dẫn node' })).getByRole('button', { name: 'DA-001' }));
      await overview();
    });

    it('ready chỉ gửi MỘT lần dù đi lại giữa chi tiết và tổng thể; nút X trên dải xanh vẫn đóng cửa sổ (back)', async () => {
      const host = installHost();
      render(<DesktopWorkItemPage workItemId={ID} search="?embed=1" />);
      await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' });
      await waitFor(() => expect(host.ofType('ready')).toHaveLength(1));
      fireEvent.click(screen.getByRole('button', { name: /Tổng thể dự án/ }));
      await overview();
      fireEvent.click(screen.getByRole('button', { name: /Quay lại CV002/ }));
      await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' });
      expect(host.ofType('ready')).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Đóng khung chi tiết' }));
      expect(host.ofType('back')).toEqual([{ type: 'back' }]);
    });

    it('"Xem chi tiết dự án" ở tổng thể vẫn là lối ra web đầy đủ (open-external)', async () => {
      const host = installHost();
      render(<DesktopWorkItemPage workItemId={ID} search="?embed=1" />);
      await screen.findByRole('region', { name: 'CV002 · Khảo sát hiện trường' });
      fireEvent.click(screen.getByRole('button', { name: /Tổng thể dự án/ }));
      await overview();
      fireEvent.click(screen.getByRole('button', { name: /Xem chi tiết dự án/ }));
      expect(host.ofType('open-external').at(-1)).toEqual({ type: 'open-external', url: '/modules/workspace?project=p-1#projects/project/p-1' });
    });
  });
});
