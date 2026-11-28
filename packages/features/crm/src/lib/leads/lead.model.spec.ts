import { canConvertLead, convertLeadBody, leadEmptyTitle, leadSteps } from './lead.model';

describe('leadSteps', () => {
  const states = (status: Parameters<typeof leadSteps>[0]['status']) => leadSteps({ status }).map((step) => step.state);

  it('lead mới đang ở bước đầu', () => {
    expect(states('NEW')).toEqual(['current', 'pending', 'pending']);
  });
  it('đang chăm sóc là bước hai', () => {
    expect(states('WORKING')).toEqual(['done', 'current', 'pending']);
  });
  it('đã chuyển đổi xong cả ba bước, kèm ngày dưới bước cuối', () => {
    const steps = leadSteps({ status: 'CONVERTED' }, '12/11/2026');
    expect(steps.map((step) => step.state)).toEqual(['done', 'done', 'done']);
    expect(steps[2]).toMatchObject({ label: 'Chuyển thành khách hàng', sub: '12/11/2026' });
  });
  it('bị loại thì bước cuối đỏ, ghi Không tiềm năng', () => {
    const steps = leadSteps({ status: 'DISQUALIFIED' });
    expect(steps[2]).toMatchObject({ label: 'Không tiềm năng', state: 'rejected' });
  });
});

describe('canConvertLead', () => {
  it('chỉ lead mới hoặc đang chăm sóc chuyển đổi được', () => {
    expect(canConvertLead({ status: 'NEW' })).toBe(true);
    expect(canConvertLead({ status: 'WORKING' })).toBe(true);
    expect(canConvertLead({ status: 'DISQUALIFIED' })).toBe(false);
    expect(canConvertLead({ status: 'CONVERTED' })).toBe(false);
  });
});

describe('convertLeadBody', () => {
  it('giá trị từ ô số thành số, tên và ngày trống thành null', () => {
    expect(convertLeadBody({ opportunityName: '  ', expectedValue: '1500000', expectedCloseDate: '' })).toEqual({
      opportunityName: null,
      expectedValue: 1500000,
      expectedCloseDate: null,
    });
    expect(convertLeadBody({ opportunityName: ' Dự án A ', expectedValue: '', expectedCloseDate: '2026-12-31' })).toEqual({
      opportunityName: 'Dự án A',
      expectedValue: null,
      expectedCloseDate: '2026-12-31',
    });
  });
});

describe('leadEmptyTitle', () => {
  it('nói đúng lý do bảng trống', () => {
    expect(leadEmptyTitle('', false)).toBe('Chưa có lead nào');
    expect(leadEmptyTitle('NEW', true)).toBe('Không có lead phù hợp bộ lọc');
    expect(leadEmptyTitle('CONVERTED', true)).toBe('Chưa có lead nào được chuyển đổi');
    expect(leadEmptyTitle('DISQUALIFIED', true)).toBe('Không có lead nào bị loại');
  });
});
