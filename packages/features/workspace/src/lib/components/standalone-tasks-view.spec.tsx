/** @jest-environment jsdom */
import type { StandaloneTask, StandaloneTaskRole } from '@enterprise-platform/contracts-workspace';
import { cleanup, render, screen } from '@testing-library/react';
import * as api from '../workspace-api';
import { StandaloneTasksView } from './standalone-tasks-view';

jest.mock('../workspace-api', () => {
  const calls: Record<string, jest.Mock> = {};
  return new Proxy(calls, {
    get: (_target, name: string) =>
      name === '__esModule' ? true : (calls[name] ??= jest.fn().mockResolvedValue({ items: [], people: [] })),
  });
});

const mocked = api as jest.Mocked<typeof api>;
const task = {
  id: 't1',
  code: 'GV001',
  title: 'Khảo sát trạm',
  description: 'Khảo sát 3 trạm',
  status: 'review',
  priority: 'normal',
  rootId: 't1',
  depth: 0,
  childCount: 0,
  openChildCount: 0,
  executionType: 'manual',
  assigneeUserId: 'hoa',
  participantUserIds: [],
  followerUserIds: [],
  progressPercent: 100,
  dueDate: '2026-12-02',
  createdBy: 'sep',
  createdAt: '2026-12-01T03:00:00.000Z',
  updatedAt: '2026-12-04T03:00:00.000Z',
  statusChangedAt: new Date(2026, 11, 4, 9).toISOString(),
} as unknown as StandaloneTask;

const headings = async (myRole: StandaloneTaskRole) => {
  mocked.getStandaloneTask.mockResolvedValue({
    task,
    myRole,
    allowedStatuses: [],
    history: [],
    ancestors: [],
    children: [],
    adjustments: [],
  } as never);
  render(<StandaloneTasksView focusTaskId="t1" onFocusChange={jest.fn()} createRequest={0} onCreateHandled={jest.fn()} />);
  await screen.findByText('Lịch sử tiến độ');
  return screen
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent)
    .filter((text) => ['Lịch sử tiến độ', 'Thông tin', 'Mô tả'].includes(text ?? ''));
};

afterEach(cleanup);

describe('chi tiết Công việc khác đang chờ duyệt', () => {
  it('người giao thấy kết quả trước phần thông tin, kèm sớm hay trễ', async () => {
    expect(await headings('assigner')).toEqual(['Lịch sử tiến độ', 'Thông tin', 'Mô tả']);
    expect(screen.getByText(/đã gửi kết quả, trễ 2 ngày\./)).toBeTruthy();
  });

  it('người thực hiện và người theo dõi thấy như cũ', async () => {
    for (const role of ['assignee', 'follower'] as const) {
      expect(await headings(role)).toEqual(['Thông tin', 'Mô tả', 'Lịch sử tiến độ']);
      expect(screen.queryByText(/đã gửi kết quả/)).toBeNull();
      cleanup();
    }
  });
});

describe('ngăn "Trong nhánh" (phạm vi xem theo nhánh)', () => {
  it('chỉ hiện khi máy chủ báo có phạm vi', async () => {
    mocked.listStandaloneTasks.mockResolvedValue({ items: [] } as never);
    render(<StandaloneTasksView onFocusChange={jest.fn()} createRequest={0} onCreateHandled={jest.fn()} />);
    await screen.findByText('Giao cho tôi');
    await screen.findByText('Chưa ai giao công việc khác cho bạn.');
    expect(screen.queryByText('Trong nhánh')).toBeNull();
    cleanup();

    mocked.listStandaloneTasks.mockResolvedValue({ items: [], branchAvailable: true } as never);
    render(<StandaloneTasksView onFocusChange={jest.fn()} createRequest={0} onCreateHandled={jest.fn()} />);
    expect(await screen.findByText('Trong nhánh')).toBeTruthy();
  });
});
