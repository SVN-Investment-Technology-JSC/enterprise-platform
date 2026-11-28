import type { OpportunityStageHistoryEntry, OpportunityStagePlanItem, PipelineStage, StageRef, StageRequirementCheck } from '@enterprise-platform/contracts-crm';
import { amountOrNull, boardTotals, buildStageSteps, historyEntry, isCloseDateOverdue, shortDate, splitRequirementChecks } from './opportunity-view.model';

const ref = (code: string, semantic: StageRef['semantic'] = 'OPEN'): StageRef => ({ id: `s-${code}`, code, name: `GĐ ${code}`, semantic });

const item = (code: string, status: OpportunityStagePlanItem['status'], patch: Partial<OpportunityStagePlanItem> = {}): OpportunityStagePlanItem => ({
  stage: ref(code, patch.stage?.semantic ?? 'OPEN'),
  sortOrder: 0,
  status,
  skippable: false,
  assigneeUserId: null,
  assigneeWarning: null,
  assignedBy: null,
  assignedAt: null,
  dueDate: null,
  skippedReason: null,
  skippedBy: null,
  skippedAt: null,
  ...patch,
});

const stage = (code: string, sortOrder: number, semantic: StageRef['semantic'] = 'OPEN', active = true): PipelineStage => ({
  id: `s-${code}`,
  pipelineId: 'p1',
  code,
  name: `GĐ ${code}`,
  semantic,
  sortOrder,
  defaultProbability: 10,
  active,
  skippable: false,
  assigneeRule: 'NONE',
  assigneeParam: null,
  nextStageIds: [],
  requirements: [],
});

const nameOf = (id: string | null) => (id === 'u1' ? 'An' : 'Bình');

describe('buildStageSteps', () => {
  it('từ kế hoạch: người đảm nhận, hạn, bỏ qua; bước cuối là giai đoạn Thắng chưa tới', () => {
    const steps = buildStageSteps({
      items: [
        item('A', 'DONE', { assigneeUserId: 'u1' }),
        item('B', 'SKIPPED'),
        item('C', 'ACTIVE', { assigneeUserId: 'u2', dueDate: '2026-11-05' }),
        item('D', 'PENDING'),
        item('WON', 'PENDING', { stage: ref('WON', 'WON') }),
        item('LOST', 'PENDING', { stage: ref('LOST', 'LOST') }),
      ],
      pipelineStages: undefined,
      current: ref('C'),
      nameOf,
    });
    expect(steps.map((step) => [step.label, step.state, step.sub])).toEqual([
      ['GĐ A', 'done', 'An'],
      ['GĐ B', 'skipped', 'Đã bỏ qua'],
      ['GĐ C', 'current', 'Bình · hạn 05/11'],
      ['GĐ D', 'pending', 'Chưa giao'],
      ['GĐ WON', 'pending', undefined],
    ]);
  });

  it('dự án đã Thua: bước cuối đỏ là giai đoạn Thua, không còn bước đang làm', () => {
    const steps = buildStageSteps({ items: [item('A', 'DONE'), item('B', 'PENDING')], pipelineStages: undefined, current: ref('LOST', 'LOST'), nameOf });
    expect(steps.map((step) => step.state)).toEqual(['done', 'pending', 'rejected']);
    expect(steps.at(-1)?.sub).toBe('Đã thua');
  });

  it('chưa có kế hoạch: dựng từ giai đoạn đang bật của luồng theo thứ tự', () => {
    const steps = buildStageSteps({
      items: [],
      pipelineStages: [stage('B', 2), stage('A', 1), stage('X', 3, 'OPEN', false), stage('C', 4), stage('WON', 9, 'WON')],
      current: ref('B'),
      nameOf,
    });
    expect(steps.map((step) => [step.label, step.state])).toEqual([
      ['GĐ A', 'done'],
      ['GĐ B', 'current'],
      ['GĐ C', 'pending'],
      ['GĐ WON', 'pending'],
    ]);
  });

  it('không có luồng lẫn kế hoạch: chỉ giai đoạn hiện tại', () => {
    expect(buildStageSteps({ items: undefined, pipelineStages: undefined, current: ref('A'), nameOf })).toEqual([{ id: 's-A', label: 'GĐ A', state: 'current' }]);
    expect(buildStageSteps({ items: undefined, pipelineStages: undefined, current: ref('WON', 'WON'), nameOf }).map((step) => step.state)).toEqual(['done']);
  });
});

describe('splitRequirementChecks', () => {
  const check = (kind: StageRequirementCheck['kind'], required: boolean, met: boolean | null): StageRequirementCheck => ({ kind, ref: kind, required, met, message: kind });

  it('lý do không chặn nút mà thành ô nhập bắt buộc; điều kiện chưa kiểm được (null) không chặn', () => {
    const split = splitRequirementChecks('OPEN', [check('REASON', true, false), check('FIELD', true, false), check('DOCUMENT_TYPE', true, null), check('QUOTE_APPROVED', false, false), check('FIELD', true, true)]);
    expect(split.blocking.map((item) => item.kind)).toEqual(['FIELD']);
    expect(split.hints.map((item) => item.kind)).toEqual(['QUOTE_APPROVED']);
    expect(split.needsReason).toBe(true);
  });

  it('giai đoạn Thua luôn cần lý do; không có điều kiện thì không chặn', () => {
    expect(splitRequirementChecks('LOST', [])).toEqual({ blocking: [], hints: [], needsReason: true });
    expect(splitRequirementChecks('OPEN', []).needsReason).toBe(false);
    expect(splitRequirementChecks(undefined, [check('REASON', false, false)]).needsReason).toBe(false);
  });
});

describe('các hàm nhỏ', () => {
  const now = new Date(2026, 10, 10);
  it('isCloseDateOverdue chỉ với dự án còn mở', () => {
    expect(isCloseDateOverdue({ expectedCloseDate: '2026-11-09', stageInfo: ref('A') }, now)).toBe(true);
    expect(isCloseDateOverdue({ expectedCloseDate: '2026-11-10', stageInfo: ref('A') }, now)).toBe(false);
    expect(isCloseDateOverdue({ expectedCloseDate: '2026-11-09', stageInfo: ref('WON', 'WON') }, now)).toBe(false);
    expect(isCloseDateOverdue({ expectedCloseDate: null, stageInfo: ref('A') }, now)).toBe(false);
  });

  it('boardTotals cộng số của từng cột', () => {
    expect(boardTotals(undefined)).toEqual({ count: 0, value: 0 });
    expect(boardTotals({ columns: [{ total: 3, totalValue: 100 }, { total: 2, totalValue: 50 }] as never })).toEqual({ count: 5, value: 150 });
  });

  it('shortDate, amountOrNull', () => {
    expect(shortDate('2026-01-31')).toBe('31/01');
    expect(shortDate(null)).toBe('');
    expect(amountOrNull('')).toBeNull();
    expect(amountOrNull(' ')).toBeNull();
    expect(amountOrNull('1500000')).toBe(1500000);
  });
});

describe('historyEntry', () => {
  const base: OpportunityStageHistoryEntry = {
    id: 'h1',
    fromStage: 'A',
    toStage: 'LOST',
    fromStageId: 's-A',
    toStageId: 's-LOST',
    fromStageName: 'Khảo sát',
    toStageName: 'Thua',
    actorId: 'u1',
    reason: 'Giá cao',
    at: '2026-11-02T03:00:00Z',
    kind: 'CHANGE',
  };
  const stages = [stage('A', 1), stage('LOST', 9, 'LOST')];
  const at = (iso: string) => `lúc ${iso}`;

  it('chuyển sang Thua: chấm đỏ, kèm lý do, người và thời điểm', () => {
    expect(historyEntry(base, stages, nameOf, at)).toEqual({
      id: 'h1',
      title: 'Khảo sát → Thua',
      meta: 'lúc 2026-11-02T03:00:00Z · An',
      note: 'Lý do: Giá cao',
      tone: 'rejected',
    });
  });

  it('tạo mới, bỏ qua; người không rõ thì chỉ còn thời điểm', () => {
    const created = historyEntry({ ...base, fromStage: null, toStage: 'A', toStageId: 's-A', toStageName: 'Khảo sát', reason: null, actorId: null }, stages, () => '', at);
    expect(created).toMatchObject({ title: 'Tạo ở Khảo sát', meta: 'lúc 2026-11-02T03:00:00Z', tone: 'done' });
    expect(created.note).toBeUndefined();
    expect(historyEntry({ ...base, kind: 'SKIP', fromStage: null, toStage: 'B', toStageId: null, toStageName: 'Báo giá' }, stages, nameOf, at)).toMatchObject({
      title: 'Bỏ qua giai đoạn Báo giá',
      tone: 'warning',
    });
  });
});
