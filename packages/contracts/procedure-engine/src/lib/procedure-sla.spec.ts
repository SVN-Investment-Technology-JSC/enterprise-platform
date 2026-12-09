import { evaluateInstanceSla, evaluateStepSla } from './procedure-sla.js';

const NOW = new Date('2026-12-09T08:00:00.000Z');
const DUE_FUTURE = '2026-12-10T08:00:00.000Z';
const DUE_PAST = '2026-12-08T08:00:00.000Z';

describe('evaluateStepSla', () => {
  it('bước đang chạy: tính còn / quá theo giờ hiện tại', () => {
    expect(evaluateStepSla({ slaDueAt: DUE_FUTURE }, {}, NOW)).toMatchObject({ state: 'ok', remainingMs: 24 * 3_600_000, frozen: false });
    expect(evaluateStepSla({ slaDueAt: DUE_PAST }, {}, NOW)).toMatchObject({ state: 'breached', remainingMs: -24 * 3_600_000, frozen: false });
    expect(evaluateStepSla({ slaDueAt: '2026-12-09T10:00:00.000Z' }, {}, NOW).state).toBe('warning');
  });

  it('bước đã xong (đúng hạn hay trễ): không còn tính giờ SLA, không có số giờ còn/quá', () => {
    for (const due of [DUE_FUTURE, DUE_PAST]) {
      const view = evaluateStepSla({ slaDueAt: due, completedAt: '2026-12-09T07:00:00.000Z', status: 'completed' }, {}, NOW);
      expect(view).toMatchObject({ state: 'none', frozen: true });
      expect(view.remainingMs).toBeUndefined();
    }
  });

  it('bước đã xong theo trạng thái dù thiếu completedAt; bước nhánh không chọn hay bị huỷ cũng thôi tính', () => {
    for (const status of ['completed', 'skipped', 'cancelled', 'rejected'] as const) {
      expect(evaluateStepSla({ slaDueAt: DUE_PAST, status }, {}, NOW)).toMatchObject({ state: 'none', frozen: true });
    }
  });

  it('hồ sơ đã đóng (xong, từ chối, huỷ, huỷ hiệu lực): mọi bước thôi tính giờ', () => {
    expect(evaluateStepSla({ slaDueAt: DUE_PAST }, { completedAt: '2026-12-09T07:00:00.000Z' }, NOW).state).toBe('none');
    for (const status of ['completed', 'rejected', 'cancelled', 'reversed'] as const) {
      expect(evaluateStepSla({ slaDueAt: DUE_PAST }, { status }, NOW)).toMatchObject({ state: 'none', frozen: true });
    }
    expect(evaluateStepSla({ slaDueAt: DUE_PAST }, { status: 'running' }, NOW).state).toBe('breached');
  });

  it('bước không cài SLA: none, không dừng', () => {
    expect(evaluateStepSla({}, {}, NOW)).toEqual({ state: 'none', frozen: false });
  });
});

describe('evaluateInstanceSla', () => {
  it('hồ sơ đang chạy lấy SLA của bước hiện tại; hồ sơ đã xong thì không tính', () => {
    const steps = [{ id: 's1', slaDueAt: DUE_PAST, status: 'active' }] as never;
    expect(evaluateInstanceSla({ steps, currentStepId: 's1', completedAt: undefined, status: 'running' } as never, NOW).state).toBe('breached');
    expect(evaluateInstanceSla({ steps, currentStepId: 's1', completedAt: '2026-12-09T07:00:00.000Z', status: 'completed' } as never, NOW).state).toBe('none');
  });
});
