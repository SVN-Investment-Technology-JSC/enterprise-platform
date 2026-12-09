import { loadAllProjects } from './projects-api';

const page = (items: { id: string; code: string; name: string; status: string }[], total: number) =>
  ({ ok: true, json: async () => ({ items, total }) }) as unknown as Response;

describe('loadAllProjects (ô dự án của lịch điều xe)', () => {
  it('chỉ dự án đang thực hiện; hoàn thành, huỷ, tạm dừng, lập kế hoạch không hiện; xếp theo mã', async () => {
    const fetcher = jest.fn(async () =>
      page(
        [
          { id: 'b', code: 'DA-2', name: 'B', status: 'active' },
          { id: 'c', code: 'DA-3', name: 'C', status: 'completed' },
          { id: 'd', code: 'DA-4', name: 'D', status: 'cancelled' },
          { id: 'e', code: 'DA-5', name: 'E', status: 'on_hold' },
          { id: 'f', code: 'DA-6', name: 'F', status: 'planning' },
          { id: 'a', code: 'DA-1', name: 'A', status: 'active' },
        ],
        6,
      ),
    ) as unknown as typeof fetch;
    expect((await loadAllProjects(fetcher)).map((project) => project.id)).toEqual(['a', 'b']);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('lật hết các trang dù trang chỉ có dự án đã đóng; lỗi thì rỗng', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(page([{ id: 'x', code: 'DA-1', name: 'X', status: 'completed' }], 2))
      .mockResolvedValueOnce(page([{ id: 'y', code: 'DA-2', name: 'Y', status: 'active' }], 2)) as unknown as typeof fetch;
    expect((await loadAllProjects(fetcher)).map((project) => project.id)).toEqual(['y']);
    expect(await loadAllProjects((async () => ({ ok: false }) as Response) as unknown as typeof fetch)).toEqual([]);
  });
});
