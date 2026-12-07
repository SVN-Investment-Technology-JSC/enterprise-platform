import { createIntervalGate } from './job-interval';

describe('createIntervalGate', () => {
  it('cho chạy ở lần đầu rồi chặn tới khi đủ khoảng cách', () => {
    let clock = 1_000_000;
    const due = createIntervalGate(30_000, () => clock);
    expect(due('t1')).toBe(true);
    clock += 1_000;
    expect(due('t1')).toBe(false);
    clock += 28_999;
    expect(due('t1')).toBe(false);
    clock += 1;
    expect(due('t1')).toBe(true);
    clock += 1_000;
    expect(due('t1')).toBe(false);
  });

  it('tính riêng từng khoá (mỗi tenant một nhịp)', () => {
    let clock = 0;
    const due = createIntervalGate(10_000, () => clock);
    expect(due('a')).toBe(true);
    expect(due('b')).toBe(true);
    clock += 5_000;
    expect(due('a')).toBe(false);
    expect(due('b')).toBe(false);
  });

  it('khoảng cách 0 hoặc âm tắt giãn nhịp', () => {
    const due = createIntervalGate(0, () => 5);
    expect(due('a')).toBe(true);
    expect(due('a')).toBe(true);
    expect(createIntervalGate(-1, () => 5)('a')).toBe(true);
  });
});
