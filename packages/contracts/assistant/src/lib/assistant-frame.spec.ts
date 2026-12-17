import { ASSISTANT_MESSAGE, isAssistantFrameMessage } from './assistant-frame.js';

describe('isAssistantFrameMessage', () => {
  it('nhận các tin nhắn đúng hình dạng', () => {
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.page, page: '/modules/hrm' })).toBe(true);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.ready })).toBe(true);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.action,
        key: 'workspace.event.create',
        requestId: 'r1',
        draft: { title: 'Họp giao ban' },
      }),
    ).toBe(true);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.result,
        key: 'workspace.event.create',
        requestId: 'r1',
        outcome: 'saved',
        id: 'e1',
        href: '/modules/workspace#calendar',
      }),
    ).toBe(true);
  });

  it('nhận tin của trang form nhúng trong card', () => {
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.formReady, requestId: 'r1' })).toBe(true);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.formSize, requestId: 'r1', height: 420 })).toBe(true);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.formReady })).toBe(false);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.formSize, requestId: 'r1', height: -1 })).toBe(false);
    expect(
      isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.formSize, requestId: 'r1', height: Number.NaN }),
    ).toBe(false);
  });

  it('bỏ qua tin nhắn lạ hoặc thiếu trường', () => {
    expect(isAssistantFrameMessage(null)).toBe(false);
    expect(isAssistantFrameMessage('savina-assistant:ready')).toBe(false);
    expect(isAssistantFrameMessage({ type: 'other:ready' })).toBe(false);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.page })).toBe(false);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.action,
        key: 'workspace.event.create',
        requestId: 'r1',
        draft: ['Họp giao ban'],
      }),
    ).toBe(false);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.result,
        key: 'workspace.event.create',
        requestId: 'r1',
        outcome: 'done',
      }),
    ).toBe(false);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.result,
        key: 'workspace.event.create',
        requestId: 'r1',
        outcome: 'saved',
        id: 42,
      }),
    ).toBe(false);
  });
});

describe('isAssistantFrameMessage cho action có trang và biến thể', () => {
  it('nhận trang tương đối, từ chối trang sang tên miền khác', () => {
    const base = { type: ASSISTANT_MESSAGE.action, key: 'hrm.custom-request.create', requestId: 'r', draft: {} };
    expect(isAssistantFrameMessage({ ...base, page: '/modules/hrm/requests', variant: 't1' })).toBe(true);
    expect(isAssistantFrameMessage({ ...base, page: '//evil.example/x' })).toBe(false);
    expect(isAssistantFrameMessage({ ...base, page: 'https://evil.example' })).toBe(false);
    expect(isAssistantFrameMessage({ ...base, variant: 3 })).toBe(false);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.refresh })).toBe(true);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.ask, text: 'Tạo việc', page: '/modules/workspace' })).toBe(true);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.ask, text: 'Tạo việc' })).toBe(false);
  });
});

describe('isAssistantFrameMessage cho tin nhắn thao tác màn hình (screen agent)', () => {
  it('nhận screenRun hợp lệ và từ chối runId/task rỗng hoặc sai kiểu', () => {
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.screenRun,
        runId: 'run-1',
        task: 'Lọc nhân sự phòng Kế toán',
      }),
    ).toBe(true);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.screenRun, runId: '', task: 'Tạo đơn' })).toBe(false);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.screenRun, runId: '   ', task: 'Tạo đơn' })).toBe(false);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.screenRun, runId: 'run-1', task: '' })).toBe(false);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.screenRun, runId: 'run-1', task: '   ' })).toBe(false);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.screenRun, runId: 123, task: 'Tạo đơn' })).toBe(false);
  });

  it('nhận screenStop có hoặc không có runId và từ chối runId rỗng/sai kiểu', () => {
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.screenStop })).toBe(true);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.screenStop, runId: 'run-1' })).toBe(true);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.screenStop, runId: '' })).toBe(false);
    expect(isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.screenStop, runId: 42 })).toBe(false);
  });

  it('nhận screenStatus hợp lệ và từ chối status lạ hoặc step/maxSteps không hợp lệ', () => {
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.screenStatus,
        runId: 'run-1',
        status: 'running',
        step: 2,
        maxSteps: 12,
        action: 'Bấm nút Lọc',
        message: 'Đang thao tác',
      }),
    ).toBe(true);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.screenStatus,
        runId: 'run-1',
        status: 'confirming',
        step: 0,
        maxSteps: 0,
      }),
    ).toBe(true);
    for (const status of ['completed', 'stopped', 'error']) {
      expect(
        isAssistantFrameMessage({
          type: ASSISTANT_MESSAGE.screenStatus,
          runId: 'run-1',
          status,
        }),
      ).toBe(true);
    }

    expect(
      isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.screenStatus, runId: '', status: 'running' }),
    ).toBe(false);
    expect(
      isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.screenStatus, runId: 'run-1', status: 'paused' }),
    ).toBe(false);
    expect(
      isAssistantFrameMessage({ type: ASSISTANT_MESSAGE.screenStatus, runId: 'run-1', status: 'running', step: -1 }),
    ).toBe(false);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.screenStatus,
        runId: 'run-1',
        status: 'running',
        step: Number.NaN,
      }),
    ).toBe(false);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.screenStatus,
        runId: 'run-1',
        status: 'running',
        maxSteps: Number.POSITIVE_INFINITY,
      }),
    ).toBe(false);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.screenStatus,
        runId: 'run-1',
        status: 'running',
        message: 99,
      }),
    ).toBe(false);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.screenStatus,
        runId: 'run-1',
        status: 'running',
        action: false,
      }),
    ).toBe(false);
  });

  it('nhận screenCapability hợp lệ và từ chối trường sai kiểu hoặc confirmMode lạ', () => {
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.screenCapability,
        enabled: true,
        maxSteps: 12,
        confirmMode: 'all-mutations',
      }),
    ).toBe(true);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.screenCapability,
        enabled: false,
        maxSteps: 0,
        confirmMode: 'destructive-only',
      }),
    ).toBe(true);

    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.screenCapability,
        enabled: 'yes',
        maxSteps: 12,
        confirmMode: 'all-mutations',
      }),
    ).toBe(false);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.screenCapability,
        enabled: true,
        maxSteps: -5,
        confirmMode: 'all-mutations',
      }),
    ).toBe(false);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.screenCapability,
        enabled: true,
        maxSteps: Number.NaN,
        confirmMode: 'all-mutations',
      }),
    ).toBe(false);
    expect(
      isAssistantFrameMessage({
        type: ASSISTANT_MESSAGE.screenCapability,
        enabled: true,
        maxSteps: 12,
        confirmMode: 'none',
      }),
    ).toBe(false);
  });
});
