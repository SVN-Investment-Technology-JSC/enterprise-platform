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
