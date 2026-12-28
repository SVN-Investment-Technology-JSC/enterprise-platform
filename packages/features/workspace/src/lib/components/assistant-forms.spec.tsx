/** @jest-environment jsdom */
import type { AssistantActionContext } from '@enterprise-platform/feature-module-shell';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as api from '../workspace-api';
import { WorkspaceAssistantForms } from './assistant-forms';

// Form thật gọi nhiều API phụ (nhãn, gợi ý tên việc, phương tiện…): mặc định mọi API trả danh sách rỗng.
jest.mock('../workspace-api', () => {
  const calls: Record<string, jest.Mock> = {};
  return new Proxy(calls, {
    get: (_target, name: string) =>
      name === '__esModule' ? true : (calls[name] ??= jest.fn().mockResolvedValue({ items: [], people: [] })),
  });
});
type Open = (draft: Record<string, unknown>, context: AssistantActionContext) => void;
const mockActions = new Map<string, Open>();
jest.mock('@enterprise-platform/feature-module-shell', () => ({
  useAssistantAction: (key: string, open: Open) => mockActions.set(key, open),
  useAssistantEmbed: () => true,
}));

const mocked = api as jest.Mocked<typeof api>;
const report = jest.fn();

async function openMany() {
  render(<WorkspaceAssistantForms currentUserId="toi" />);
  await act(async () =>
    mockActions.get('workspace.work-item.create-many')?.(
      {
        projectId: 'p1',
        items: [{ title: 'Việc A', assignee: 'Minh' }, { title: 'Việc B' }, { title: 'Việc C' }],
      },
      { requestId: 'r1', report },
    ),
  );
  const button = await screen.findByRole('button', { name: 'Tạo 3 công việc' });
  expect((screen.getByRole('button', { name: 'Thu gọn tất cả' }) as HTMLButtonElement).disabled).toBe(true);
  return button;
}

beforeEach(() => {
  jest.clearAllMocks();
  mocked.listAllProjects.mockResolvedValue([{ id: 'p1', code: 'DA-1', name: 'Dự án' }] as never);
  mocked.listMembers.mockResolvedValue({ items: [{ userId: 'minh', role: 'member' }] } as never);
  mocked.loadDirectory.mockResolvedValue({
    people: [{ userId: 'minh', displayName: 'Lê Minh', unitNames: [], orgNodeIds: [] }],
    degraded: false,
  });
  mocked.createWorkItem.mockImplementation(
    async (body) => ({ id: body.title, code: 'CV', title: body.title, projectId: body.projectId }) as never,
  );
});
afterEach(cleanup);

describe('Trợ lý tạo nhiều công việc', () => {
  it('tạo hết các việc rồi mới báo card một lần', async () => {
    fireEvent.click(await openMany());
    await waitFor(() => expect(report).toHaveBeenCalled());
    expect(mocked.createWorkItem.mock.calls.map(([body]) => [body.title, body.assigneeUserId])).toEqual([
      ['Việc A', 'minh'],
      ['Việc B', undefined],
      ['Việc C', undefined],
    ]);
    expect(report.mock.calls).toEqual([
      ['saved', { label: 'Đã tạo 3 công việc', href: '/modules/workspace?project=p1#projects' }],
    ]);
  });

  it('lỗi giữa chừng thì giữ các việc còn lại, đóng form mới báo số việc đã tạo', async () => {
    const button = await openMany();
    mocked.createWorkItem
      .mockResolvedValueOnce({ id: 'a', code: 'CV-1', title: 'Việc A', projectId: 'p1' } as never)
      .mockRejectedValueOnce(new Error('Mất mạng'));
    fireEvent.click(button);
    await screen.findByText(/Đã tạo 1\/3 công việc/);
    expect(screen.getByRole('button', { name: 'Tạo 2 công việc' })).toBeTruthy();
    expect(report).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(report.mock.calls).toEqual([
      ['saved', { id: 'a', label: 'CV-1 · Việc A', href: '/modules/workspace?project=p1#projects/work-item/a' }],
    ]);
  });
});

describe('Trợ lý tạo dự án từ hợp đồng', () => {
  const CRM_ID = '11111111-2222-4333-8444-555555555555';

  it('UI-26: mở card với hợp đồng Kinh doanh, tạo xong báo `saved` kèm link dự án', async () => {
    mocked.loadCrmContractBrief.mockResolvedValue({ id: CRM_ID, code: 'HD-9', title: 'Tủ', customerName: 'B', status: 'ACTIVE' });
    mocked.listCrmContractFiles.mockResolvedValue([]);
    mocked.proposeProjectFromContract.mockResolvedValue({
      project: { name: 'Dự án tủ', crmCustomerId: 'cc1', customerName: 'B' },
      contract: { code: 'HD-9' },
      items: [{ key: 'i1', title: 'Giao hàng', itemType: 'phase', children: [] }],
      warnings: [],
      source: { kind: 'crm', crmContractId: CRM_ID },
    });
    mocked.createProjectFromProposal.mockResolvedValue({
      id: 'p9', code: 'DA-9', name: 'Dự án tủ', tasks: { created: 1, failed: 0 }, contract: { status: 'linked' },
    } as never);
    render(<WorkspaceAssistantForms currentUserId="toi" />);
    await act(async () => mockActions.get('workspace.project.create-from-contract')?.({ crmContractId: CRM_ID }, { requestId: 'r9', report }));
    expect(await screen.findByText('HD-9 · Tủ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đọc hợp đồng' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo dự án' }));
    await waitFor(() =>
      expect(report).toHaveBeenCalledWith('saved', { id: 'p9', label: 'DA-9 · Dự án tủ', href: '/modules/workspace?project=p9#projects' }),
    );
    expect(mocked.proposeProjectFromContract).toHaveBeenCalledWith({ crmContractId: CRM_ID }, expect.any(AbortSignal));
  });

  it('UI-27: mã hợp đồng không hợp lệ thì mở bước chọn tệp; tắt tính năng thì báo `unavailable`', async () => {
    const { unmount } = render(<WorkspaceAssistantForms currentUserId="toi" />);
    await act(async () => mockActions.get('workspace.project.create-from-contract')?.({ crmContractId: 'HD-9' }, { requestId: 'r1', report }));
    expect(await screen.findByRole('button', { name: /Kéo tệp hợp đồng vào đây/ })).toBeTruthy();
    expect(mocked.loadCrmContractBrief).not.toHaveBeenCalled();
    unmount();
    render(<WorkspaceAssistantForms currentUserId="toi" fromContractUnavailableMessage="Tính năng chưa được bật." />);
    await act(async () => mockActions.get('workspace.project.create-from-contract')?.({}, { requestId: 'r2', report }));
    expect(report).toHaveBeenCalledWith('unavailable', { message: 'Tính năng chưa được bật.' });
  });
});

