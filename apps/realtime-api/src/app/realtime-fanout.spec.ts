import { forEachBounded } from './realtime-delivery';

describe('forEachBounded (gửi tín hiệu tới nhiều người nhận)', () => {
  it('làm hết mọi phần tử, không quá `limit` việc cùng lúc', async () => {
    let running = 0;
    let peak = 0;
    const done: number[] = [];
    await forEachBounded(Array.from({ length: 100 }, (_, index) => index), 8, async (item) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      done.push(item);
    });
    expect(done).toHaveLength(100);
    expect(new Set(done).size).toBe(100);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
  });

  it('danh sách rỗng không làm gì; ít phần tử hơn giới hạn vẫn đủ', async () => {
    await forEachBounded([], 25, async () => {
      throw new Error('không được gọi');
    });
    const seen: string[] = [];
    await forEachBounded(['a', 'b'], 25, async (item) => {
      seen.push(item);
    });
    expect(seen.sort()).toEqual(['a', 'b']);
  });

  it('có lỗi thì ném lỗi đầu tiên (để sự kiện được thử lại) và ngừng nhận thêm việc mới', async () => {
    const started: number[] = [];
    await expect(
      forEachBounded(Array.from({ length: 50 }, (_, index) => index), 2, async (item) => {
        started.push(item);
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (item === 3) throw new Error('hỏng ở 3');
      }),
    ).rejects.toThrow('hỏng ở 3');
    expect(started.length).toBeLessThan(50);
  });
});
