import { ConcurrencyGate } from './concurrency-gate.js';

describe('ConcurrencyGate (BE-16)', () => {
  it('cho tối đa `limit` việc, hết chỗ thì từ chối ngay, trả chỗ thì nhận tiếp', () => {
    const gate = new ConcurrencyGate(2);
    expect([gate.tryAcquire(), gate.tryAcquire(), gate.tryAcquire()]).toEqual([true, true, false]);
    gate.release();
    expect(gate.tryAcquire()).toBe(true);
    expect(gate.active).toBe(2);
  });

  it('không nhận giới hạn sai; trả thừa không làm âm', () => {
    expect(() => new ConcurrencyGate(0)).toThrow();
    const gate = new ConcurrencyGate(1);
    gate.release();
    expect(gate.active).toBe(0);
  });
});
