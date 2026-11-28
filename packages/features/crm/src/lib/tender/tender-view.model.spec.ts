import { localInputToIso, roundTitle, tenderSteps } from './tender-view.model';
import { toLocalInput } from './tender.model';

const profile = (status: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED', result: 'WON' | 'LOST' | null = null, roundNo = 1) => ({ result, plan: { status, roundNo } });

describe('tenderSteps', () => {
  it('đang soạn: bước duyệt là bước đang làm, kết quả chưa tới', () => {
    expect(tenderSteps(profile('DRAFT')).map((step) => [step.id, step.state, step.sub])).toEqual([
      ['profile', 'done', 'Đã lập'],
      ['plan', 'current', 'Đang soạn'],
      ['result', 'pending', 'Chưa có kết quả'],
    ]);
  });

  it('chờ duyệt vòng 2, bị từ chối, đã duyệt', () => {
    expect(tenderSteps(profile('PENDING', null, 2))[1]).toEqual({ id: 'plan', label: 'Duyệt phương án', sub: 'Chờ duyệt · vòng 2', state: 'current' });
    expect(tenderSteps(profile('REJECTED'))[1].state).toBe('rejected');
    const approved = tenderSteps(profile('APPROVED'));
    expect(approved[1].state).toBe('done');
    expect(approved[2].state).toBe('current');
  });

  it('kết quả trúng xanh, trượt đỏ', () => {
    expect(tenderSteps(profile('APPROVED', 'WON'))[2]).toMatchObject({ state: 'done', sub: 'Trúng thầu' });
    const lost = tenderSteps(profile('DRAFT', 'LOST'));
    expect(lost[2]).toMatchObject({ state: 'rejected', sub: 'Trượt thầu' });
    expect(lost[1].state).toBe('pending');
  });
});

describe('roundTitle, localInputToIso', () => {
  it('tiêu đề vòng duyệt theo quyết định và kênh duyệt', () => {
    expect(roundTitle({ roundNo: 1, decision: 'APPROVED', via: 'DIRECT' })).toEqual({ title: 'Vòng 1: Đã duyệt', tone: 'done' });
    expect(roundTitle({ roundNo: 2, decision: 'REJECTED', via: 'PROCEDURE' })).toEqual({ title: 'Vòng 2: Bị từ chối (qua Quy trình)', tone: 'rejected' });
    expect(roundTitle({ roundNo: 3, decision: null, via: 'DIRECT' }).tone).toBe('current');
  });

  it('đổi qua lại với ô giờ máy không lệch phút', () => {
    expect(localInputToIso('')).toBe('');
    expect(localInputToIso('không phải ngày')).toBe('');
    const iso = localInputToIso('2026-11-20T14:30');
    expect(toLocalInput(iso)).toBe('2026-11-20T14:30');
  });
});
