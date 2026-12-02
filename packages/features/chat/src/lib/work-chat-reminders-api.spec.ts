import { authFetch } from '@enterprise-platform/shared-ui';
import { workReminderAdapter } from './work-chat-reminders-api';

jest.mock('@enterprise-platform/shared-ui', () => ({ authFetch: jest.fn() }));

const fetchMock = authFetch as jest.MockedFunction<typeof authFetch>;
const ok = (body: unknown, status = 200) => ({ ok: true, status, json: async () => body }) as unknown as Response;

describe('workReminderAdapter (nhắc hẹn của trao đổi công việc/dự án)', () => {
  beforeEach(() => fetchMock.mockReset());

  it('đọc, tạo, sửa, xoá qua API Workspace; cho gửi cho mọi người trong dự án', async () => {
    const adapter = workReminderAdapter('w-1');
    expect(adapter).toMatchObject({ id: 'work:work_item:w-1', allowAll: true, allLabel: 'Mọi người trong dự án' });

    fetchMock.mockResolvedValueOnce(ok({ reminders: [{ id: 'r1' }] }));
    await expect(adapter.list()).resolves.toEqual([{ id: 'r1' }]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/workspace/v1/chat-reminders/work_item/w-1');

    fetchMock.mockResolvedValueOnce(ok({ id: 'r2' }, 201));
    await adapter.create({ title: 'Gửi báo giá', remindAt: '2026-12-05T01:00:00.000Z', audience: 'ALL' });
    const create = fetchMock.mock.calls[1];
    expect(create?.[0]).toBe('/api/workspace/v1/chat-reminders/work_item/w-1');
    expect(create?.[1]).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(create?.[1]?.body))).toMatchObject({ title: 'Gửi báo giá', audience: 'ALL' });

    fetchMock.mockResolvedValueOnce(ok({ id: 'r2' }));
    await adapter.update('r2', { done: true });
    expect(fetchMock.mock.calls[2]?.[0]).toBe('/api/workspace/v1/chat-reminders/r2');
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({ method: 'PATCH' });

    fetchMock.mockResolvedValueOnce(ok(undefined, 204));
    await adapter.remove('r2');
    expect(fetchMock.mock.calls[3]?.[1]).toMatchObject({ method: 'DELETE' });
  });

  it('trao đổi chung của dự án dùng loại "project"; id được mã hoá trong URL', async () => {
    const adapter = workReminderAdapter('p/1', 'project');
    expect(adapter.id).toBe('work:project:p/1');
    fetchMock.mockResolvedValueOnce(ok({ reminders: [] }));
    await adapter.list();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/workspace/v1/chat-reminders/project/p%2F1');
  });

  it('báo lỗi tiếng Việt của máy chủ (vd. bảng chưa sẵn sàng)', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ message: 'Dữ liệu Workspace của tenant đang được khởi tạo.' }) } as unknown as Response);
    await expect(workReminderAdapter('w-1').create({ title: 'x', remindAt: '2026-12-05T01:00:00.000Z' })).rejects.toThrow('đang được khởi tạo');
  });
});
