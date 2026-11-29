import { describeIncidentOutcome, incidentAssets } from './incident-outcome';

const asset = (code: string, name: string) => ({ code, name, type: 'WTG' });

describe('incidentAssets', () => {
  it('offers scheduled devices and Kho devices that have no schedule yet, without duplicates', () => {
    const list = incidentAssets({
      rows: [{ asset: asset('B-2', 'Tua bin B'), cells: {}, priority: 'Normal' }],
      availableAssets: [asset('A-1', 'Máy phát A'), asset('B-2', 'Tua bin B')],
    });
    expect(list.map((item) => item.code)).toEqual(['A-1', 'B-2']);
  });
});

describe('describeIncidentOutcome', () => {
  it('says nothing when the ticket was opened or no procedure was chosen', () => {
    expect(describeIncidentOutcome({ status: 'generated' })).toBeUndefined();
    expect(describeIncidentOutcome({ status: 'in_progress' })).toBeUndefined();
  });

  it('explains a permanent rejection from Quy trình and what to do next', () => {
    const notice = describeIncidentOutcome({
      status: 'failed',
      failureReason: 'Procedure API trả về 409: Quy trình chưa được công bố.',
    });
    expect(notice?.title).toContain('Quy trình chưa tạo được phiếu');
    expect(notice?.description).toContain('chưa được công bố');
    expect(notice?.description).toContain('Thử lại');
  });

  it('tells the user the system keeps retrying a transient failure', () => {
    const notice = describeIncidentOutcome({
      status: 'dispatch_pending',
      failureReason: 'Đang thử lại (1/5): Procedure API trả về 503.',
    });
    expect(notice?.description).toContain('tạm thời không phản hồi');
    expect(notice?.description).toContain('tự thử lại');
    expect(notice?.description).not.toContain('1/5');
  });

  it('lists attachments that failed to upload', () => {
    const notice = describeIncidentOutcome({ status: 'in_progress' }, ['a.jpg', 'b.pdf']);
    expect(notice?.title).toContain('tệp đính kèm');
    expect(notice?.description).toContain('a.jpg, b.pdf');
  });
});
