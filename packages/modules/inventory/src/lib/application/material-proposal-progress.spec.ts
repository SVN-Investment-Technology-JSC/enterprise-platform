import { proposalProgress } from './material-proposal-progress.js';

const line = (id: string, materialCode: string, quantity: number) => ({ id, materialCode, quantity });
const purchase = (ordered: Record<string, number>, received: Record<string, number> = {}) => ({
  ordered: new Map(Object.entries(ordered)),
  received: new Map(Object.entries(received)),
});

describe('proposalProgress', () => {
  it('chưa gắn hồ sơ mua thì chờ mua và chưa đặt, chưa nhập gì', () => {
    const result = proposalProgress([line('a', 'VT-1', 10)], []);
    expect(result.stage).toBe('WAITING');
    expect(result.lines[0]).toMatchObject({ needed: 10, ordered: 0, received: 0, remaining: 10 });
  });

  it('đã gắn hồ sơ mua nhưng chưa nhập là đang mua', () => {
    const result = proposalProgress([line('a', 'VT-1', 10)], [purchase({ 'VT-1': 10 })]);
    expect(result.stage).toBe('PURCHASING');
    expect(result.lines[0]).toMatchObject({ ordered: 10, received: 0, remaining: 10 });
  });

  it('nhập một phần vẫn đang mua và còn thiếu phần chưa nhập', () => {
    const result = proposalProgress([line('a', 'VT-1', 10)], [purchase({ 'VT-1': 10 }, { 'VT-1': 4 })]);
    expect(result.stage).toBe('PURCHASING');
    expect(result.lines[0]).toMatchObject({ received: 4, remaining: 6 });
  });

  it('nhập đủ mọi dòng là đã nhập đủ', () => {
    const result = proposalProgress(
      [line('a', 'VT-1', 10), line('b', 'VT-2', 3)],
      [purchase({ 'VT-1': 10, 'VT-2': 3 }, { 'VT-1': 10, 'VT-2': 3 })],
    );
    expect(result.stage).toBe('RECEIVED');
  });

  it('một dòng chưa đủ thì cả đề xuất chưa đủ', () => {
    const result = proposalProgress(
      [line('a', 'VT-1', 10), line('b', 'VT-2', 3)],
      [purchase({ 'VT-1': 10, 'VT-2': 3 }, { 'VT-1': 10 })],
    );
    expect(result.stage).toBe('PURCHASING');
    expect(result.lines[1]).toMatchObject({ remaining: 3 });
  });

  it('mua dư không làm dòng báo vượt số cần', () => {
    const result = proposalProgress([line('a', 'VT-1', 10)], [purchase({ 'VT-1': 25 }, { 'VT-1': 25 })]);
    expect(result.lines[0]).toMatchObject({ needed: 10, ordered: 10, received: 10, remaining: 0 });
  });

  it('cộng nhiều hồ sơ mua và chia lần lượt cho các dòng cùng mã', () => {
    const result = proposalProgress(
      [line('a', 'VT-1', 6), line('b', 'VT-1', 6)],
      [purchase({ 'VT-1': 5 }, { 'VT-1': 5 }), purchase({ 'VT-1': 4 }, { 'VT-1': 4 })],
    );
    expect(result.lines[0]).toMatchObject({ received: 6, remaining: 0 });
    expect(result.lines[1]).toMatchObject({ received: 3, remaining: 3 });
    expect(result.stage).toBe('PURCHASING');
  });

  it('phiếu đảo làm số nhập âm thì coi như chưa nhập', () => {
    const result = proposalProgress([line('a', 'VT-1', 10)], [purchase({ 'VT-1': 10 }, { 'VT-1': -2 })]);
    expect(result.lines[0]).toMatchObject({ received: 0, remaining: 10 });
  });
});
