import { QUOTE_STATUS_LABELS, type ApprovalProgress, type QuoteHistoryEntry, type QuoteVersion } from '@enterprise-platform/contracts-crm';
import { approvalFlowEntries, formatDay, historyFlowEntry, procedureStatusText, quoteProgressSteps, withFlowSteps } from './quote-approval.model';

const nameOf = (userId: string | null | undefined) => (userId === 'u1' ? 'Nguyễn Văn An' : userId === 'u2' ? 'Trần Thị Bình' : 'Người dùng khác');
const at = (value: string) => `lúc ${value}`;

type StepVersion = Parameters<typeof quoteProgressSteps>[0];
const version = (patch: Partial<QuoteVersion> = {}): StepVersion => ({
  status: 'DRAFT',
  requiresApproval: false,
  approvalReasons: [],
  submittedAt: null,
  submittedBy: null,
  approvedAt: null,
  approvedBy: null,
  rejectedAt: null,
  rejectedBy: null,
  sentAt: null,
  respondedAt: null,
  createdAt: '2026-11-01',
  ...patch,
});
const states = (steps: ReturnType<typeof quoteProgressSteps>) => steps.map((step) => step.state);

describe('quoteProgressSteps', () => {
  it('Nháp: bước đầu đang làm; báo trước cần duyệt hay không theo approvalCheck', () => {
    expect(states(quoteProgressSteps(version(), nameOf))).toEqual(['current', 'pending', 'pending', 'pending']);
    expect(quoteProgressSteps(version(), nameOf, [{ code: 'DISCOUNT', message: 'x' }])[1].sub).toBe('Cần duyệt (1 lý do)');
    expect(quoteProgressSteps(version(), nameOf, [])[1].sub).toBe('Không cần duyệt');
  });

  it('Nháp: có luồng duyệt thì "Theo quy trình"; quản trị viên chưa có luồng thì duyệt ngay dù có lý do', () => {
    const reasons = [{ code: 'DISCOUNT_OVER_LIMIT' as const, message: 'x' }];
    expect(quoteProgressSteps(version(), nameOf, [], undefined, 'flow')[1].sub).toBe('Theo quy trình');
    expect(quoteProgressSteps(version(), nameOf, reasons, undefined, 'flow')[1].sub).toBe('Theo quy trình');
    expect(quoteProgressSteps(version(), nameOf, reasons, undefined, 'admin')[1].sub).toBe('Duyệt ngay (quản trị viên)');
    expect(quoteProgressSteps(version(), nameOf, [], undefined, 'admin')[1].sub).toBe('Không cần duyệt');
  });

  it('Đã duyệt thẳng mà vẫn có lý do cần duyệt: ghi là quản trị viên trình, không nói không vượt ngưỡng', () => {
    const approvalReasons = [{ code: 'DISCOUNT_OVER_LIMIT' as const, message: 'x' }];
    const approved = quoteProgressSteps(version({ status: 'APPROVED', approvedAt: '2026-11-04', approvalReasons }), nameOf);
    expect(approved[1].sub).toBe('Quản trị viên trình, duyệt thẳng');
  });

  it('Chờ duyệt, bị từ chối: bước duyệt hiện người và ngày từ chối, các bước sau bỏ qua', () => {
    expect(states(quoteProgressSteps(version({ status: 'PENDING', submittedBy: 'u1', submittedAt: '2026-11-02' }), nameOf))).toEqual([
      'done',
      'current',
      'pending',
      'pending',
    ]);
    const rejected = quoteProgressSteps(version({ status: 'REJECTED', rejectedBy: 'u2', rejectedAt: '2026-11-03' }), nameOf);
    expect(states(rejected)).toEqual(['done', 'rejected', 'skipped', 'skipped']);
    expect(rejected[1]).toMatchObject({ label: 'Từ chối duyệt', sub: 'Trần Thị Bình · 03/11/2026' });
  });

  it('Đã duyệt: duyệt thẳng thì ghi rõ; đã gửi chờ khách; khách chấp nhận hoặc từ chối', () => {
    const approved = quoteProgressSteps(version({ status: 'APPROVED', approvedAt: '2026-11-04', approvedBy: 'u2' }), nameOf);
    expect(states(approved)).toEqual(['done', 'done', 'current', 'pending']);
    expect(approved[1].sub).toBe('Không vượt ngưỡng, duyệt thẳng');
    const needed = quoteProgressSteps(version({ status: 'APPROVED', requiresApproval: true, approvedAt: '2026-11-04', approvedBy: 'u2' }), nameOf);
    expect(needed[1].sub).toBe('Trần Thị Bình · 04/11/2026');
    expect(states(quoteProgressSteps(version({ status: 'SENT', approvedAt: '2026-11-04', sentAt: '2026-11-05' }), nameOf))).toEqual([
      'done',
      'done',
      'done',
      'current',
    ]);
    const accepted = quoteProgressSteps(version({ status: 'ACCEPTED', approvedAt: '2026-11-04', sentAt: '2026-11-05', respondedAt: '2026-11-06' }), nameOf);
    expect(accepted[3]).toMatchObject({ label: 'Khách chấp nhận', state: 'done', sub: '06/11/2026' });
    expect(quoteProgressSteps(version({ status: 'DECLINED', approvedAt: '2026-11-04', sentAt: '2026-11-05' }), nameOf)[3]).toMatchObject({
      label: 'Khách từ chối',
      state: 'rejected',
    });
  });

  it('Hết hiệu lực, bị thay thế: bước đã qua giữ theo mốc thời gian, bước còn lại bỏ qua', () => {
    const expired = quoteProgressSteps(version({ status: 'EXPIRED', approvedAt: '2026-11-04' }), nameOf);
    expect(states(expired)).toEqual(['done', 'done', 'skipped', 'skipped']);
    expect(expired[3].label).toBe(QUOTE_STATUS_LABELS.EXPIRED);
    expect(states(quoteProgressSteps(version({ status: 'SUPERSEDED', approvedAt: '2026-11-04', sentAt: '2026-11-05' }), nameOf))).toEqual([
      'done',
      'done',
      'done',
      'skipped',
    ]);
  });
});

const entry = (patch: Partial<QuoteHistoryEntry>): QuoteHistoryEntry => ({
  id: 'h1',
  at: '2026-11-02T01:00:00Z',
  action: 'submit',
  fromStatus: 'DRAFT',
  toStatus: 'PENDING',
  actorId: 'u1',
  reason: null,
  versionNo: 1,
  ...patch,
});

describe('approvalFlowEntries, historyFlowEntry', () => {
  const history = [
    entry({ id: 'h0', action: 'create', toStatus: 'DRAFT' }),
    entry({ id: 'h1' }),
    entry({ id: 'h2', action: 'reject', toStatus: 'REJECTED', actorId: 'u2', reason: 'Chiết khấu quá cao' }),
  ];

  it('chỉ lấy gửi duyệt, duyệt, từ chối; mới nhất ở trên; kèm người, thời điểm, ý kiến', () => {
    const entries = approvalFlowEntries({ history, procedure: null, version: { status: 'REJECTED', versionNo: 1 } }, nameOf, at);
    expect(entries.map((item) => item.id)).toEqual(['h2', 'h1']);
    expect(entries[0]).toMatchObject({ tone: 'rejected', note: 'Chiết khấu quá cao', meta: 'Trần Thị Bình · lúc 2026-11-02T01:00:00Z' });
    expect(entries[0].title).toBe(`Từ chối duyệt · phiên bản 1: ${QUOTE_STATUS_LABELS.REJECTED}`);
  });

  it('đang chờ duyệt thì có mục "Đang chờ duyệt" ở đầu, nói rõ duyệt qua Quy trình hay trực tiếp', () => {
    const direct = approvalFlowEntries({ history, procedure: null, version: { status: 'PENDING', versionNo: 2 } }, nameOf, at);
    expect(direct[0]).toMatchObject({ id: 'waiting', tone: 'warning', title: 'Đang chờ duyệt · phiên bản 2' });
    expect(direct[0].meta).toContain('trực tiếp');
    const link = { id: 'l1', status: 'RUNNING' as const, instanceId: 'i1', instanceCode: 'HS-01', result: null, lastError: null, attempts: 1 };
    expect(approvalFlowEntries({ history, procedure: link, version: { status: 'PENDING', versionNo: 2 } }, nameOf, at)[0].meta).toBe(
      'Duyệt qua Quy trình (hồ sơ HS-01)',
    );
  });

  it('nhật ký: thao tác không rõ tên giữ mã; không có người là Hệ thống', () => {
    expect(historyFlowEntry(entry({ action: 'custom', actorId: null, versionNo: null }), nameOf, at)).toMatchObject({
      title: 'custom',
      meta: 'Hệ thống · lúc 2026-11-02T01:00:00Z',
      tone: 'done',
    });
  });
});

describe('procedureStatusText, formatDay', () => {
  it('câu tình trạng hồ sơ Quy trình', () => {
    expect(procedureStatusText(null)).toBeUndefined();
    const base = { id: 'l1', instanceId: null, instanceCode: null, result: null, lastError: null, attempts: 1 };
    expect(procedureStatusText({ ...base, status: 'START_PENDING' })).toBe('Duyệt qua Quy trình: đang tạo hồ sơ.');
    expect(procedureStatusText({ ...base, status: 'FAILED', lastError: 'timeout' })).toBe('Duyệt qua Quy trình: chưa tạo được hồ sơ, hệ thống đang thử lại (timeout).');
    expect(procedureStatusText({ ...base, status: 'RUNNING', instanceCode: 'HS-02' })).toBe('Duyệt qua Quy trình (hồ sơ HS-02): đang chờ người duyệt trên Quy trình.');
  });

  it('ngày thuần không lệch múi giờ; rỗng là rỗng', () => {
    expect(formatDay('2026-12-01')).toBe('01/12/2026');
    expect(formatDay(null)).toBe('');
  });
});

describe('tên người đang chờ duyệt', () => {
  const pending = version({ status: 'PENDING', submittedBy: 'u1', submittedAt: '2026-11-02' });

  it('bước Duyệt và mục đang chờ trong lịch sử hiện tên; thiếu tên thì câu chung', () => {
    expect(quoteProgressSteps(pending, nameOf, undefined, 'Trần Thị Bình')[1].sub).toBe('Chờ Trần Thị Bình');
    expect(quoteProgressSteps(pending, nameOf)[1].sub).toBe('Đang chờ duyệt');
    const detail = { history: [], procedure: null, version: { status: 'PENDING' as const, versionNo: 2 } };
    expect(approvalFlowEntries(detail, nameOf, at, 'Trần Thị Bình')[0].title).toBe('Đang chờ Trần Thị Bình duyệt · phiên bản 2');
    expect(approvalFlowEntries(detail, nameOf, at)[0].title).toBe('Đang chờ duyệt · phiên bản 2');
  });
});

describe('bước Phương án kinh doanh khi bắt buộc', () => {
  const ids = (steps: ReturnType<typeof quoteProgressSteps>) => steps.map((step) => step.id);
  const step = (status: Parameters<typeof quoteProgressSteps>[5], patch: Partial<QuoteVersion> = {}) =>
    quoteProgressSteps(version(patch), nameOf, undefined, undefined, undefined, status)[1];

  it('không bắt buộc (hoặc chưa cấu hình) thì giữ bốn bước như cũ', () => {
    expect(ids(quoteProgressSteps(version(), nameOf))).toEqual(['draft', 'approval', 'send', 'response']);
  });

  it('nằm giữa Lập báo giá và Duyệt, theo trạng thái PAKD', () => {
    expect(ids(quoteProgressSteps(version(), nameOf, undefined, undefined, undefined, { status: null }))).toEqual(['draft', 'business-plan', 'approval', 'send', 'response']);
    expect(step({ status: null })).toMatchObject({ sub: 'Chưa lập', state: 'pending' });
    expect(step({ status: 'DRAFT' })).toMatchObject({ sub: 'Đang soạn', state: 'current' });
    expect(step({ status: 'PENDING' })).toMatchObject({ sub: 'Chờ duyệt', state: 'current' });
    expect(step({ status: 'APPROVED' })).toMatchObject({ sub: 'Đã duyệt', state: 'done' });
    expect(step({ status: 'REJECTED' })).toMatchObject({ sub: 'Bị từ chối', state: 'rejected' });
    expect(step({ status: null }, { status: 'SENT' })).toMatchObject({ state: 'skipped' });
    expect(step({ status: null }, { status: 'PENDING' })).toMatchObject({ state: 'skipped' });
  });

  it('phiên bản mới dùng phương án đã duyệt ở phiên bản trước thì không ghi "Chưa lập"', () => {
    expect(step({ status: null, fromVersionNo: 1 })).toMatchObject({ sub: 'Đã duyệt ở phiên bản 1', state: 'done' });
    expect(step({ status: null, fromVersionNo: 1 }, { status: 'SENT' })).toMatchObject({ sub: 'Đã duyệt ở phiên bản 1', state: 'done' });
    expect(step({ status: null, fromVersionNo: 1, outdated: true })).toMatchObject({ sub: 'Cần lập lại', state: 'pending' });
  });
});

describe('withFlowSteps: một thanh tiến trình duy nhất', () => {
  const flow = (patch: Partial<ApprovalProgress> = {}): ApprovalProgress => ({
    flowName: 'Duyệt hai cấp',
    instanceCode: 'PR-1',
    status: 'running',
    branchLabel: null,
    steps: [
      { name: 'Trưởng phòng duyệt', assignee: 'Trưởng phòng', state: 'done' },
      { name: 'Giám đốc duyệt', assignee: 'Giám đốc', state: 'current' },
    ],
    ...patch,
  });
  const pending = version({ status: 'PENDING', submittedBy: 'u1', submittedAt: '2026-11-02' });
  const merge = (v: StepVersion, progress: ApprovalProgress | null, waitingFor?: string) =>
    withFlowSteps(quoteProgressSteps(v, nameOf, undefined, waitingFor), progress, v, nameOf, waitingFor);

  it('đang duyệt: các bước của quy trình thay cho bước Duyệt, không có "Gửi duyệt" hay "Duyệt xong"', () => {
    const steps = merge(pending, flow(), 'Trần Thị Bình');
    expect(steps.map((step) => step.label)).toEqual(['Lập báo giá', 'Trưởng phòng duyệt', 'Giám đốc duyệt', 'Gửi khách', 'Khách phản hồi']);
    expect(states(steps)).toEqual(['done', 'done', 'current', 'pending', 'pending']);
    expect(steps[1].sub).toBe('Trưởng phòng');
    expect(steps[2].sub).toBe('Chờ Trần Thị Bình');
    expect(new Set(steps.map((step) => step.id)).size).toBe(steps.length);
  });

  it('đã duyệt: mọi bước xong, bước cuối giữ đủ tên người của bước và thêm ngày', () => {
    const approved = version({ status: 'APPROVED', requiresApproval: true, approvedAt: '2026-11-04', approvedBy: 'u2' });
    const progress = flow({
      status: 'completed',
      steps: [
        { name: 'Trưởng phòng duyệt', assignee: 'Lê Chi', state: 'done' },
        { name: 'Giám đốc duyệt', assignee: 'Trần Thị Bình, Nguyễn Văn An', state: 'done' },
      ],
    });
    const steps = merge(approved, progress);
    expect(states(steps)).toEqual(['done', 'done', 'done', 'current', 'pending']);
    expect(steps[2].sub).toBe('Trần Thị Bình, Nguyễn Văn An · 04/11/2026');
    const unnamed = merge(approved, flow({ steps: [{ name: 'Giám đốc duyệt', assignee: '', state: 'done' }] }));
    expect(unnamed[1].sub).toBe('Trần Thị Bình · 04/11/2026');
  });

  it('bị trả lại người lập (không còn bước nào đang chờ): giữ bước "Duyệt" đang chờ, không để cả thanh xám', () => {
    const returned = flow({
      steps: [
        { name: 'Trưởng phòng duyệt', assignee: 'Trưởng phòng', state: 'waiting' },
        { name: 'Giám đốc duyệt', assignee: 'Giám đốc', state: 'waiting' },
      ],
    });
    const steps = merge(pending, returned, 'Nguyễn Văn An');
    expect(steps).toHaveLength(4);
    expect(steps[1]).toMatchObject({ label: 'Duyệt', sub: 'Chờ Nguyễn Văn An', state: 'current' });
  });

  it('bị từ chối: đánh dấu đúng bước từ chối, ghi ai và ngày nào, bước sau bỏ qua', () => {
    const rejected = version({ status: 'REJECTED', rejectedAt: '2026-11-03', rejectedBy: 'u2' });
    const progress = flow({
      status: 'rejected',
      steps: [
        { name: 'Trưởng phòng duyệt', assignee: 'Trưởng phòng', state: 'rejected' },
        { name: 'Giám đốc duyệt', assignee: 'Giám đốc', state: 'waiting' },
      ],
    });
    const steps = merge(rejected, progress);
    expect(states(steps)).toEqual(['done', 'rejected', 'skipped', 'skipped', 'skipped']);
    expect(steps[1].sub).toBe('Từ chối · Trần Thị Bình · 03/11/2026');
  });

  it('không có sơ đồ, hồ sơ chưa có bước, bản nháp hoặc sơ đồ lệch trạng thái: giữ thanh bốn bước', () => {
    const rejected = version({ status: 'REJECTED', rejectedAt: '2026-11-03' });
    expect(merge(pending, null)).toHaveLength(4);
    expect(merge(pending, flow({ status: 'starting', steps: [] }))).toHaveLength(4);
    expect(merge(version(), flow())).toHaveLength(4);
    expect(merge(rejected, flow())).toHaveLength(4);
    expect(merge(version({ status: 'EXPIRED' }), flow())).toHaveLength(4);
  });

  it('có bước Phương án kinh doanh: vẫn đứng trước các bước duyệt của quy trình', () => {
    const overview = quoteProgressSteps(pending, nameOf, undefined, undefined, undefined, { status: null, fromVersionNo: 1 });
    const steps = withFlowSteps(overview, flow(), pending, nameOf);
    expect(steps.map((step) => step.label)).toEqual(['Lập báo giá', 'Phương án kinh doanh', 'Trưởng phòng duyệt', 'Giám đốc duyệt', 'Gửi khách', 'Khách phản hồi']);
    expect(steps[1]).toMatchObject({ sub: 'Đã duyệt ở phiên bản 1', state: 'done' });
  });
});
