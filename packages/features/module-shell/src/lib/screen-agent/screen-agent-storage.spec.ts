import {
  clearPendingRun,
  loadPendingRun,
  PENDING_RUN_KEY,
  PENDING_RUN_TTL_MS,
  savePendingRun,
} from './screen-agent-storage';
import type { PendingScreenRun } from './screen-agent-types';

describe('screen-agent-storage', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    jest.restoreAllMocks();
  });

  function makePendingRun(overrides: Partial<PendingScreenRun> = {}): PendingScreenRun {
    const now = Date.now();
    return {
      runId: 'run-123',
      task: 'Mở danh sách nhân sự phòng Kinh doanh',
      remainingSteps: 8,
      maxSteps: 12,
      confirmMode: 'all-mutations',
      originPath: '/modules/workspace',
      historySummary: ['click_element_by_index: Mở phân hệ Nhân sự'],
      startedAt: now,
      expiresAt: now + PENDING_RUN_TTL_MS,
      ...overrides,
    };
  }

  it('lưu và đọc lại PendingScreenRun hợp lệ', () => {
    const run = makePendingRun();
    savePendingRun(run);

    expect(loadPendingRun()).toEqual(run);
  });

  it('trả về null và tự dọn sessionStorage khi phiên đã quá TTL', () => {
    const expired = makePendingRun({ expiresAt: Date.now() - 1000 });
    savePendingRun(expired);

    expect(loadPendingRun()).toBeNull();
    expect(window.sessionStorage.getItem(PENDING_RUN_KEY)).toBeNull();
  });

  it('trả về null và tự dọn khi remainingSteps <= 0', () => {
    const exhausted = makePendingRun({ remainingSteps: 0 });
    savePendingRun(exhausted);

    expect(loadPendingRun()).toBeNull();
    expect(window.sessionStorage.getItem(PENDING_RUN_KEY)).toBeNull();
  });

  it('trả về null và tự dọn khi JSON hỏng hoặc thiếu trường hợp lệ', () => {
    window.sessionStorage.setItem(PENDING_RUN_KEY, '{invalid-json');
    expect(loadPendingRun()).toBeNull();
    expect(window.sessionStorage.getItem(PENDING_RUN_KEY)).toBeNull();

    window.sessionStorage.setItem(
      PENDING_RUN_KEY,
      JSON.stringify({ runId: '', task: 'Test', remainingSteps: 5, maxSteps: 10 }),
    );
    expect(loadPendingRun()).toBeNull();
    expect(window.sessionStorage.getItem(PENDING_RUN_KEY)).toBeNull();
  });

  it('clearPendingRun xóa đúng khóa trong sessionStorage', () => {
    savePendingRun(makePendingRun());
    expect(window.sessionStorage.getItem(PENDING_RUN_KEY)).not.toBeNull();

    clearPendingRun();
    expect(window.sessionStorage.getItem(PENDING_RUN_KEY)).toBeNull();
  });

  it('không ném lỗi khi sessionStorage bị chặn (chế độ riêng tư)', () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => savePendingRun(makePendingRun())).not.toThrow();
  });
});
