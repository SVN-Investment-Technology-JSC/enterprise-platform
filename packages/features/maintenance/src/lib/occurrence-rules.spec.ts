import type { MaintenanceOccurrence, OccurrenceChecklistItem } from '@enterprise-platform/contracts-maintenance';
import {
  EMPTY_OCCURRENCE_FILTER,
  canCompleteNow,
  canCompleteOccurrence,
  canOverrideComplete,
  canResubmit,
  canRetryDispatch,
  completionBlockReason,
  describeProcedureChips,
  describeSla,
  summarizeChecklist,
  taskStatusOf,
  isProcedureRejected,
  procedureSortValue,
  rejectionReasonOf,
  checkAttachment,
  describeCompletion,
  describeDue,
  describeNextStep,
  describeTimeline,
  filterOccurrences,
  isDueWithinSevenDays,
  isOccurrenceFilterActive,
  isOverdueOccurrence,
  matchesQuickFilter,
  procedureHref,
} from './occurrence-rules';

const NOW = new Date(2026, 10, 11, 10, 0, 0); // 11/11/2026 10:00 giờ máy

function occurrence(overrides: Partial<MaintenanceOccurrence>): MaintenanceOccurrence {
  return {
    id: 'o1',
    kind: 'preventive',
    title: 'Phiếu',
    assetCode: 'MBA-T1',
    dueAt: new Date(2026, 10, 11, 7, 0, 0).toISOString(),
    priority: 'Normal',
    status: 'planned',
    createdAt: new Date(2026, 9, 1).toISOString(),
    ...overrides,
  };
}

describe('occurrence rules', () => {
  it('hạn trong hôm nay chưa tính là quá hạn, hạn hôm qua thì có', () => {
    expect(isOverdueOccurrence(occurrence({}), NOW)).toBe(false);
    expect(isOverdueOccurrence(occurrence({ dueAt: new Date(2026, 10, 10, 23, 0, 0).toISOString() }), NOW)).toBe(true);
  });

  it('phiếu đã hoàn thành không bao giờ quá hạn; phiếu lỗi vẫn tính', () => {
    const old = new Date(2026, 8, 1).toISOString();
    expect(isOverdueOccurrence(occurrence({ dueAt: old, status: 'completed' }), NOW)).toBe(false);
    expect(isOverdueOccurrence(occurrence({ dueAt: old, status: 'failed' }), NOW)).toBe(true);
  });

  it('7 ngày tới gồm hôm nay đến hết ngày thứ 7, không gồm ngày thứ 8', () => {
    const at = (days: number) => occurrence({ dueAt: new Date(2026, 10, 11 + days, 12, 0, 0).toISOString() });
    expect(isDueWithinSevenDays(at(0), NOW)).toBe(true);
    expect(isDueWithinSevenDays(at(7), NOW)).toBe(true);
    expect(isDueWithinSevenDays(at(8), NOW)).toBe(false);
    expect(isDueWithinSevenDays(at(-1), NOW)).toBe(false);
  });

  it('"Giao cho tôi" chỉ gồm phiếu chưa đóng được giao cho đúng người xem', () => {
    const mine = occurrence({ assigneeId: 'u1' });
    expect(matchesQuickFilter(mine, 'mine', 'u1', NOW)).toBe(true);
    expect(matchesQuickFilter(mine, 'mine', 'u2', NOW)).toBe(false);
    expect(matchesQuickFilter({ ...mine, status: 'completed' }, 'mine', 'u1', NOW)).toBe(false);
    expect(matchesQuickFilter(occurrence({}), 'mine', '', NOW)).toBe(false);
  });

  it('"Tất cả" không lọc gì', () => {
    expect(matchesQuickFilter(occurrence({ status: 'completed' }), 'all', 'u1', NOW)).toBe(true);
  });

  it('mô tả hạn bằng lời: quá hạn mấy ngày, hôm nay, ngày mai, còn mấy ngày; phiếu đã đóng thì không nhắc', () => {
    const at = (days: number, extra: Partial<MaintenanceOccurrence> = {}) => occurrence({ dueAt: new Date(2026, 10, 11 + days, 12, 0, 0).toISOString(), ...extra });
    expect(describeDue(at(-3), NOW)).toEqual({ text: 'Quá hạn 3 ngày', late: true });
    expect(describeDue(at(-1), NOW)).toEqual({ text: 'Quá hạn 1 ngày', late: true });
    expect(describeDue(at(0), NOW)).toEqual({ text: 'Hôm nay', late: false });
    expect(describeDue(at(1), NOW)).toEqual({ text: 'Ngày mai', late: false });
    expect(describeDue(at(5), NOW)).toEqual({ text: 'Còn 5 ngày', late: false });
    expect(describeDue(at(-3, { status: 'completed' }), NOW)).toEqual({ text: '', late: false });
  });
  describe('vòng đời phiếu và hành động theo dòng', () => {
    it('chỉ phiếu lỗi chưa có hồ sơ Quy trình mới thử lại được (đúng điều kiện của máy chủ)', () => {
      expect(canRetryDispatch(occurrence({ status: 'failed' }))).toBe(true);
      expect(canRetryDispatch(occurrence({ status: 'failed', procedureInstanceId: 'p1' }))).toBe(false);
      expect(canRetryDispatch(occurrence({ status: 'failed', procedureInstanceCode: 'QT-1' }))).toBe(false);
      expect(canRetryDispatch(occurrence({ status: 'dispatch_pending' }))).toBe(false);
      expect(canRetryDispatch(occurrence({ status: 'completed' }))).toBe(false);
    });

    it('đóng được mọi phiếu chưa hoàn thành, kể cả phiếu lỗi tạo phiếu', () => {
      for (const status of ['planned', 'dispatch_pending', 'generated', 'in_progress', 'blocked', 'failed'] as const) {
        expect(canCompleteOccurrence(occurrence({ status }))).toBe(true);
      }
      expect(canCompleteOccurrence(occurrence({ status: 'completed' }))).toBe(false);
    });

    it('mỗi trạng thái có lời hướng dẫn việc tiếp theo; phiếu lỗi nhắc Thử lại', () => {
      expect(describeNextStep(occurrence({ status: 'failed' }))).toContain('Thử lại');
      expect(describeNextStep(occurrence({ status: 'failed', procedureInstanceId: 'p1' }))).not.toContain('Thử lại');
      expect(describeNextStep(occurrence({ status: 'dispatch_pending' }))).toContain('tự thử lại');
      expect(describeNextStep(occurrence({ status: 'completed' }))).toContain('khoá');
    });

    it('liên kết sang Quy trình kèm returnTo về đúng phiếu; chưa có hồ sơ thì không có liên kết', () => {
      expect(procedureHref(occurrence({}))).toBeUndefined();
      expect(procedureHref(occurrence({ id: 'o9', procedureInstanceId: 'inst-1' }))).toBe(
        `/modules/procedure?returnTo=${encodeURIComponent('/modules/maintenance#history/o9')}#workspace/inst-1`,
      );
    });

    it('phiếu đã đóng: đúng hạn hoặc trễ mấy ngày theo ngày hoàn thành', () => {
      const done = (days: number) =>
        occurrence({ status: 'completed', dueAt: new Date(2026, 10, 10, 8).toISOString(), completedAt: new Date(2026, 10, 10 + days, 17).toISOString() });
      expect(describeCompletion(done(0))).toEqual({ text: 'Đúng hạn', late: false });
      expect(describeCompletion(done(-1))).toEqual({ text: 'Đúng hạn', late: false });
      expect(describeCompletion(done(3))).toEqual({ text: 'Trễ 3 ngày', late: true });
      expect(describeCompletion(occurrence({}))).toEqual({ text: '', late: false });
    });

    it('diễn biến: sự cố nêu người ghi nhận, phiếu định kỳ do hệ thống sinh, có người hoàn thành thì ghi cuối', () => {
      const incident = occurrence({ kind: 'incident', createdByName: 'An', assigneeName: 'Bình', status: 'completed', completedAt: '2026-11-12T03:00:00Z', completedByName: 'Bình' });
      expect(describeTimeline(incident).map((entry) => entry.text)).toEqual(['An ghi nhận sự cố', 'Giao cho Bình', 'Bình hoàn thành phiếu']);
      expect(describeTimeline(occurrence({ status: 'failed' })).map((entry) => entry.text)).toEqual([
        'Hệ thống tự sinh phiếu theo lịch bảo trì',
        'Chưa tạo được phiếu bên Quy trình',
      ]);
    });
  });

  describe('bộ lọc phiếu phát sinh', () => {
    const LIST = [
      occurrence({ id: 'a', title: 'Bảo trì tháng', assetCode: 'MBA-T1', assetName: 'Máy biến áp T1', dueAt: new Date(2026, 10, 5, 8).toISOString(), assigneeId: 'u1', assigneeName: 'Hùng' }),
      occurrence({ id: 'b', kind: 'incident', code: 'INC-2026-0042', title: 'Nổ cầu chì', assetCode: 'MC-22', priority: 'High', status: 'failed', dueAt: new Date(2026, 10, 11, 8).toISOString() }),
      occurrence({ id: 'c', title: 'Vệ sinh', assetCode: 'MBA-T1', status: 'completed', dueAt: new Date(2026, 10, 1, 8).toISOString() }),
      occurrence({ id: 'd', title: 'Đo cách điện', assetCode: 'MC-22', status: 'generated', procedureInstanceCode: 'QT-0099', dueAt: new Date(2026, 10, 15, 8).toISOString() }),
    ];
    const ids = (filter: Partial<typeof EMPTY_OCCURRENCE_FILTER>, userId = 'u1') => filterOccurrences(LIST, { ...EMPTY_OCCURRENCE_FILTER, ...filter }, userId, NOW).map((entry) => entry.id);

    it('không lọc gì thì giữ nguyên danh sách', () => {
      expect(ids({})).toEqual(['a', 'b', 'c', 'd']);
    });

    it('lọc nhanh dùng chung định nghĩa với Tổng quan', () => {
      expect(ids({ quick: 'open' })).toEqual(['a', 'b', 'd']);
      expect(ids({ quick: 'overdue' })).toEqual(['a']);
      expect(ids({ quick: 'due7' })).toEqual(['b', 'd']);
      expect(ids({ quick: 'mine' })).toEqual(['a']);
    });

    it('lọc theo loại, trạng thái, ưu tiên, thiết bị', () => {
      expect(ids({ kind: 'incident' })).toEqual(['b']);
      expect(ids({ status: 'completed' })).toEqual(['c']);
      expect(ids({ priority: 'High' })).toEqual(['b']);
      expect(ids({ assetCode: 'MBA-T1' })).toEqual(['a', 'c']);
    });

    it('khoảng ngày theo hạn, gồm cả ngày đầu và ngày cuối', () => {
      expect(ids({ from: '2026-11-05', to: '2026-11-11' })).toEqual(['a', 'b']);
      expect(ids({ from: '2026-11-12' })).toEqual(['d']);
      expect(ids({ to: '2026-11-01' })).toEqual(['c']);
    });

    it('tìm được theo mã sự cố, mã phiếu Quy trình, tên thiết bị và người phụ trách dù mã không hiện thành cột', () => {
      expect(ids({ search: 'inc-2026-0042' })).toEqual(['b']);
      expect(ids({ search: 'qt-0099' })).toEqual(['d']);
      expect(ids({ search: 'biến áp' })).toEqual(['a']);
      expect(ids({ search: 'hùng' })).toEqual(['a']);
      expect(ids({ search: 'không có' })).toEqual([]);
    });

    it('biết khi nào có bộ lọc đang bật', () => {
      expect(isOccurrenceFilterActive(EMPTY_OCCURRENCE_FILTER)).toBe(false);
      expect(isOccurrenceFilterActive({ ...EMPTY_OCCURRENCE_FILTER, search: '  ' })).toBe(false);
      expect(isOccurrenceFilterActive({ ...EMPTY_OCCURRENCE_FILTER, kind: 'incident' })).toBe(true);
      expect(isOccurrenceFilterActive({ ...EMPTY_OCCURRENCE_FILTER, quick: 'open' })).toBe(true);
    });
  });

  it('tệp đính kèm: chặn định dạng lạ và tệp quá 25 MB, nói rõ lý do', () => {
    expect(checkAttachment({ name: 'bien-ban.pdf', size: 1000 })).toBeNull();
    expect(checkAttachment({ name: 'ANH.JPG', size: 1000 })).toBeNull();
    expect(checkAttachment({ name: 'chay.exe', size: 1000 })).toContain('định dạng không được hỗ trợ');
    expect(checkAttachment({ name: 'video.mp4', size: 26 * 1024 * 1024 })).toContain('25 MB');
  });
});

describe('phiếu gắn quy trình', () => {
  const base: MaintenanceOccurrence = {
    id: 'p1',
    kind: 'preventive',
    title: 'Bảo trì tháng',
    assetCode: 'MBA-1',
    dueAt: '2026-11-05T01:00:00.000Z',
    priority: 'Normal',
    status: 'generated',
    createdAt: '2026-11-01T00:00:00.000Z',
    procedureInstanceId: 'i1',
    procedureInstanceCode: 'PR-2026-0101',
  };
  const withProcedure = (procedure: Partial<NonNullable<MaintenanceOccurrence['procedure']>>, extra: Partial<MaintenanceOccurrence> = {}): MaintenanceOccurrence => ({
    ...base,
    ...extra,
    procedure: { attempt: 1, instanceId: 'i1', instanceCode: 'PR-2026-0101', status: 'running', updatedAt: '2026-11-02T00:00:00.000Z', ...procedure },
  });

  describe('completionBlockReason', () => {
    it('phiếu không gắn quy trình hoặc đã hoàn thành: không bị chặn, giữ luồng cũ', () => {
      expect(completionBlockReason(base)).toBeUndefined();
      expect(canCompleteNow(base)).toBe(true);
      expect(completionBlockReason(withProcedure({ status: 'running' }, { status: 'completed' }))).toBeUndefined();
      expect(canCompleteNow(withProcedure({ status: 'running' }, { status: 'completed' }))).toBe(false);
    });

    it('hồ sơ đang chạy: nêu mã hồ sơ, bước hiện tại và đầu việc', () => {
      const reason = completionBlockReason(withProcedure({ currentStepName: 'Thực hiện bảo trì', checklistDone: 1, checklistTotal: 3 }));
      expect(reason).toBe('Phiếu hoàn thành khi hồ sơ Quy trình PR-2026-0101 hoàn thành: đang ở bước “Thực hiện bảo trì”, đầu việc 1/3.');
      expect(canCompleteNow(withProcedure({ currentStepName: 'x' }))).toBe(false);
    });

    it('hồ sơ chỉ có bước duyệt: không nhắc đầu việc; thiếu tên bước vẫn có câu', () => {
      expect(completionBlockReason(withProcedure({ currentStepName: 'Quản lý xác nhận' }))).toBe('Phiếu hoàn thành khi hồ sơ Quy trình PR-2026-0101 hoàn thành: đang ở bước “Quản lý xác nhận”.');
      expect(completionBlockReason(withProcedure({}))).toBe('Phiếu hoàn thành khi hồ sơ Quy trình PR-2026-0101 hoàn thành.');
    });

    it('hồ sơ bị từ chối, huỷ, đảo ngược: lý do riêng, dẫn tới Gửi lại', () => {
      expect(completionBlockReason(withProcedure({ status: 'rejected' }))).toContain('bị từ chối');
      expect(completionBlockReason(withProcedure({ status: 'rejected' }))).toContain('gửi lại quy trình');
      expect(completionBlockReason(withProcedure({ status: 'cancelled' }))).toContain('đã bị huỷ');
      expect(completionBlockReason(withProcedure({ status: 'reversed' }))).toContain('đảo ngược');
    });

    it('hồ sơ đã hoàn thành mà phiếu chưa đóng: không chặn nữa', () => {
      expect(completionBlockReason(withProcedure({ status: 'completed' }))).toBeUndefined();
    });
  });

  it('đóng tay (quản trị) chỉ khi là quản trị và phiếu đang bị chặn', () => {
    const running = withProcedure({ currentStepName: 'x' });
    expect(canOverrideComplete(running, true)).toBe(true);
    expect(canOverrideComplete(running, false)).toBe(false);
    expect(canOverrideComplete(base, true)).toBe(false);
    expect(canOverrideComplete(withProcedure({}, { status: 'completed' }), true)).toBe(false);
  });

  it('gửi lại chỉ khi hồ sơ bị từ chối hoặc huỷ và phiếu chưa đóng', () => {
    expect(canResubmit(withProcedure({ status: 'rejected' }))).toBe(true);
    expect(canResubmit(withProcedure({ status: 'cancelled' }))).toBe(true);
    expect(canResubmit(withProcedure({ status: 'running' }))).toBe(false);
    expect(canResubmit(withProcedure({ status: 'rejected' }, { status: 'completed' }))).toBe(false);
    expect(canResubmit(base)).toBe(false);
    expect(isProcedureRejected(withProcedure({ status: 'rejected' }))).toBe(true);
  });

  it('bộ lọc nhanh "Bị từ chối" khớp đúng các phiếu cần xử lý', () => {
    expect(matchesQuickFilter(withProcedure({ status: 'rejected' }), 'rejected', 'u')).toBe(true);
    expect(matchesQuickFilter(withProcedure({ status: 'running' }), 'rejected', 'u')).toBe(false);
  });

  describe('chip tiến độ trên dòng', () => {
    it('không quy trình: không chip', () => {
      expect(describeProcedureChips(base)).toEqual([]);
    });

    it('đang chạy: Bước 2/3 · tên bước · chờ ai (xanh) kèm Đầu việc', () => {
      const chips = describeProcedureChips(withProcedure({ stepsDone: 1, stepsTotal: 3, currentStepName: 'Quản lý xác nhận', currentAssigneeLabel: 'Nguyễn An', checklistDone: 1, checklistTotal: 3 }));
      expect(chips).toEqual([
        { tone: 'blue', text: 'Bước 2/3 · Quản lý xác nhận · chờ Nguyễn An' },
        { tone: 'slate', text: 'Đầu việc 1/3' },
      ]);
    });

    it('đầu việc xong hết thì chip xanh lá; không vượt quá tổng số bước', () => {
      const chips = describeProcedureChips(withProcedure({ stepsDone: 3, stepsTotal: 3, checklistDone: 4, checklistTotal: 4, currentStepName: 'Cuối' }));
      expect(chips[0].text).toBe('Bước 3/3 · Cuối');
      expect(chips[1]).toEqual({ tone: 'green', text: 'Đầu việc 4/4' });
    });

    it('bị từ chối: chip đỏ, gửi lại lần 2 kèm chip vàng, lý do tách riêng', () => {
      const rejected = withProcedure({ status: 'rejected', attempt: 2, rejectionReason: ' Thiếu biên bản ', stepsTotal: 3, stepsDone: 2, checklistDone: 4, checklistTotal: 4 });
      expect(describeProcedureChips(rejected).map((chip) => chip.text)).toEqual(['Bị từ chối', 'Đầu việc 4/4', 'Gửi lại lần 2']);
      expect(describeProcedureChips(rejected)[0].tone).toBe('red');
      expect(rejectionReasonOf(rejected)).toBe('Thiếu biên bản');
      expect(rejectionReasonOf(withProcedure({ status: 'running', rejectionReason: 'cũ' }))).toBe('');
    });

    it('hoàn thành, huỷ, đảo ngược', () => {
      expect(describeProcedureChips(withProcedure({ status: 'completed', stepsTotal: 3 }, { status: 'completed' }))[0]).toEqual({ tone: 'green', text: 'Đủ 3/3 bước' });
      expect(describeProcedureChips(withProcedure({ status: 'cancelled' }))[0].text).toBe('Hồ sơ bị huỷ');
      expect(describeProcedureChips(withProcedure({ status: 'reversed' }))[0].text).toBe('Hồ sơ bị đảo ngược');
    });

    it('thiếu tổng số bước vẫn có chip', () => {
      expect(describeProcedureChips(withProcedure({ currentStepName: 'Bước X' }))[0].text).toBe('Đang chạy · Bước X');
    });
  });

  it('thứ tự theo tiến độ: bị từ chối trước, rồi theo tỷ lệ bước xong; không quy trình thì không có giá trị', () => {
    expect(procedureSortValue(base)).toBeUndefined();
    expect(procedureSortValue(withProcedure({ status: 'rejected' }))).toBe(-1);
    expect(procedureSortValue(withProcedure({ stepsDone: 1, stepsTotal: 4 }))).toBe(0.25);
    expect(procedureSortValue(withProcedure({}))).toBe(0);
  });

  it('SLA bằng lời: còn bao lâu hoặc quá hạn (đỏ)', () => {
    const now = new Date('2026-11-10T08:00:00.000Z');
    expect(describeSla(undefined, now)).toBeUndefined();
    expect(describeSla('không phải ngày', now)).toBeUndefined();
    expect(describeSla('2026-11-10T13:00:00.000Z', now)).toEqual({ text: 'Còn 5 giờ', late: false });
    expect(describeSla('2026-11-10T08:20:00.000Z', now)).toEqual({ text: 'Còn 20 phút', late: false });
    expect(describeSla('2026-11-10T06:00:00.000Z', now)).toEqual({ text: 'Quá hạn 2 giờ', late: true });
    expect(describeSla('2026-11-15T08:00:00.000Z', now)).toEqual({ text: 'Còn 5 ngày', late: false });
    expect(describeSla('2026-11-01T08:00:00.000Z', now)).toEqual({ text: 'Quá hạn 9 ngày', late: true });
  });

  it('câu "việc kế tiếp" theo hồ sơ Quy trình', () => {
    expect(describeNextStep(withProcedure({ currentStepName: 'Quản lý xác nhận', currentAssigneeLabel: 'Lan' }))).toContain('Hiện ở bước “Quản lý xác nhận”, chờ Lan');
    expect(describeNextStep(withProcedure({ status: 'rejected' }))).toContain('Gửi lại quy trình');
    expect(describeNextStep(withProcedure({ status: 'completed' }))).toContain('tự đóng phiếu');
    expect(describeNextStep(withProcedure({}, { status: 'completed', completionMode: 'procedure' }))).toContain('tự hoàn thành');
  });
});

describe('đầu việc con của hồ sơ', () => {
  const task = (id: string, extra: Partial<OccurrenceChecklistItem> = {}): OccurrenceChecklistItem => ({ id, title: id, done: false, ...extra });

  it('trạng thái hiệu lực: dùng status, thiếu thì suy từ done', () => {
    expect(taskStatusOf(task('a', { status: 'in_progress' }))).toBe('in_progress');
    expect(taskStatusOf(task('b', { done: true }))).toBe('completed');
    expect(taskStatusOf(task('c'))).toBe('open');
    expect(taskStatusOf(task('d', { status: 'cancelled' }))).toBe('cancelled');
  });

  it('tóm tắt: việc huỷ không tính x/y và người tham gia; người trùng tên (hoa thường) tính một', () => {
    const summary = summarizeChecklist([
      task('a', { status: 'completed', done: true, assigneeName: 'Tài' }),
      task('b', { status: 'in_progress', assigneeName: ' tài ' }),
      task('c', { status: 'open', assigneeName: 'Lan' }),
      task('d', { status: 'open' }),
      task('e', { status: 'cancelled', assigneeName: 'Hùng' }),
    ]);
    expect(summary).toEqual({ total: 4, done: 1, cancelled: 1, people: 2 });
    expect(summarizeChecklist([])).toEqual({ total: 0, done: 0, cancelled: 0, people: 0 });
  });
});
