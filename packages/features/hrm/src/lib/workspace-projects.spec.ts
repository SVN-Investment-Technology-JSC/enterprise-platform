import { loadLinkableProjects, PROJECT_STATUS_LABEL } from './workspace-projects';

const project = (id: string, status: string) => ({ id, code: id.toUpperCase(), name: `Dự án ${id}`, status });

describe('loadLinkableProjects (ô dự án của form đơn từ)', () => {
  const fetchMock = jest.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('chỉ dự án mình tham gia và đang thực hiện; hoàn thành, huỷ, tạm dừng, lập kế hoạch và người chỉ xem thì không', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        items: [
          ...['planning', 'active', 'on_hold', 'completed', 'cancelled'].map((status) => ({
            ...project(status, status),
            myRole: 'member',
          })),
          { ...project('viewer', 'active'), myRole: 'viewer', myPermissions: [] },
        ],
        total: 6,
      }),
    });
    expect((await loadLinkableProjects()).map((item) => item.status)).toEqual(['active']);
  });

  it('mỗi lần gọi đều hỏi lại Workspace (form mở lại thấy trạng thái mới)', async () => {
    const reply = (status: string) => ({
      ok: true,
      json: async () => ({ items: [{ ...project('a', status), myRole: 'member' }], total: 1 }),
    });
    fetchMock.mockResolvedValueOnce(reply('active')).mockResolvedValueOnce(reply('completed'));
    expect((await loadLinkableProjects())[0]?.status).toBe('active');
    // Dự án vừa hoàn thành bên Workspace thì lần mở form sau không còn trong ô chọn.
    expect(await loadLinkableProjects()).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: 'no-store' });
  });

  it('nhãn trạng thái hiện cạnh dự án', () => {
    expect(PROJECT_STATUS_LABEL['active']).toBe('Đang thực hiện');
    expect(PROJECT_STATUS_LABEL['on_hold']).toBe('Tạm dừng');
  });
});
