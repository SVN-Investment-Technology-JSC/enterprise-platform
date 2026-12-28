import type { AssistantScreenStatus } from '@enterprise-platform/contracts-assistant';
import { ErpScreenAgent, fetchScreenAgentConfig } from './screen-agent-controller';
import { HUD_HIT_THROUGH_ATTRIBUTE } from './hud-hit-test';
import { NO_ACTION_MESSAGE } from './screen-agent-result';
import { loadPendingRun, PENDING_RUN_KEY, PENDING_RUN_TTL_MS } from './screen-agent-storage';
import type { PendingScreenRun, ScreenAgentServerConfig, ScreenHudState } from './screen-agent-types';

type MockTool = {
  execute: (input: Record<string, unknown>, ctx: { signal: AbortSignal }) => Promise<string>;
};

type CapturedAgentConfig = {
  pageController: MockPageController;
  baseURL: string;
  apiKey?: string;
  model: string;
  customFetch: typeof globalThis.fetch;
  maxSteps: number;
  disableNamedToolChoice?: boolean;
  experimentalScriptExecutionTool?: boolean;
  instructions?: { system?: string };
  customTools?: Record<string, MockTool>;
  onBeforeStep?: (agent: MockPageAgentCore, stepCount: number) => Promise<void> | void;
};

const mockAgentInstances: MockPageAgentCore[] = [];
const mockControllerInstances: MockPageController[] = [];
let mockExecuteHandler: (agent: MockPageAgentCore, task: string) => Promise<{ success: boolean; data: string; history: unknown[] }>;

class MockPageController extends EventTarget {
  config: Record<string, unknown>;
  selectorMap = new Map<number, { ref: HTMLElement }>();
  clickElement = jest.fn(async (index: number) => ({ success: true, message: `Clicked ${index}` }));
  inputText = jest.fn(async (index: number, text: string) => ({ success: true, message: `Input ${text} at ${index}` }));
  selectOption = jest.fn(async (index: number, text: string) => ({ success: true, message: `Selected ${text} at ${index}` }));
  hideMask = jest.fn(async () => undefined);
  dispose = jest.fn();

  constructor(config: Record<string, unknown> = {}) {
    super();
    this.config = config;
    mockControllerInstances.push(this);
  }
}

class MockPageAgentCore extends EventTarget {
  config: CapturedAgentConfig;
  pageController: MockPageController;
  history: unknown[] = [];
  status: 'idle' | 'running' | 'completed' | 'error' | 'stopped' = 'idle';
  onAskUser?: (question: string, opts?: { signal: AbortSignal }) => Promise<string>;
  abortController = new AbortController();
  dispose = jest.fn();
  stop = jest.fn(async () => {
    this.status = 'stopped';
    this.abortController.abort();
  });

  constructor(config: CapturedAgentConfig) {
    super();
    this.config = config;
    this.pageController = config.pageController;
    mockAgentInstances.push(this);
  }

  async execute(task: string) {
    this.status = 'running';
    try {
      const result = await mockExecuteHandler(this, task);
      if (this.status === 'running') {
        this.status = result.success ? 'completed' : 'error';
      }
      return result;
    } catch (error) {
      const isAbort = error instanceof Error && error.name === 'AbortError';
      this.status = isAbort ? 'stopped' : 'error';
      return {
        success: false,
        data: isAbort ? 'Task aborted' : String(error),
        history: this.history,
      };
    }
  }
}

jest.mock('@page-agent/core', () => ({
  PageAgentCore: MockPageAgentCore,
  tool: <T,>(definition: T) => definition,
}));

jest.mock('@page-agent/page-controller', () => ({
  PageController: MockPageController,
}));

const mockAuthFetch = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => {
  const actual = jest.requireActual('@enterprise-platform/shared-ui');
  return {
    ...actual,
    authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  };
});

function createServerConfig(overrides: Partial<ScreenAgentServerConfig> = {}): ScreenAgentServerConfig {
  return {
    enabled: true,
    max_steps: 10,
    confirm_mode: 'all-mutations',
    disable_named_tool_choice: true,
    model: 'qwen-test',
    ...overrides,
  };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

/** Một thao tác thật trong lịch sử: không có thao tác nào thì phiên bị nhắc chạy thêm một lượt. */
const SCROLL_STEP = { type: 'step', action: { name: 'scroll', input: {}, output: '' }, reflection: {} };

describe('ErpScreenAgent', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockAgentInstances.length = 0;
    mockControllerInstances.length = 0;
    mockAuthFetch.mockReset();
    mockAuthFetch.mockResolvedValue(makeJsonResponse({ ok: true }));
    window.sessionStorage.clear();
    document.body.innerHTML = '';
    window.history.pushState({}, '', '/modules/hrm/employees');
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      writable: true,
      value: 'ep_csrf=csrf-initial',
    });
    mockExecuteHandler = async () => ({ success: true, data: 'Hoàn tất tác vụ', history: [] });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('fetchScreenAgentConfig trả về mặc định tắt khi máy chủ trả 404 hoặc lỗi mạng', async () => {
    mockAuthFetch.mockResolvedValueOnce(makeJsonResponse({}, 404));
    expect(await fetchScreenAgentConfig()).toEqual({
      enabled: false,
      max_steps: 12,
      confirm_mode: 'all-mutations',
      disable_named_tool_choice: false,
    });

    mockAuthFetch.mockRejectedValueOnce(new Error('Network down'));
    expect(await fetchScreenAgentConfig()).toEqual({
      enabled: false,
      max_steps: 12,
      confirm_mode: 'all-mutations',
      disable_named_tool_choice: false,
    });
  });

  it('từ chối chạy trên đường dẫn /platform và không khởi tạo PageAgentCore', async () => {
    window.history.pushState({}, '', '/platform/tenants');
    const statuses: AssistantScreenStatus[] = [];
    const agent = new ErpScreenAgent({
      config: createServerConfig(),
      onStatus: (s) => statuses.push(s),
    });

    const result = await agent.run('run-platform', 'Tắt phân hệ');
    expect(result.status).toBe('error');
    expect(result.message).toContain('/platform');
    expect(mockAgentInstances).toHaveLength(0);
    expect(statuses[0]?.status).toBe('error');
  });

  it('luôn tắt experimentalScriptExecutionTool, truyền cấu hình đúng và lưu/dọn PendingScreenRun theo từng bước', async () => {
    let savedDuringStep: PendingScreenRun | null = null;
    mockExecuteHandler = async (core) => {
      await core.config.onBeforeStep?.(core, 2);
      savedDuringStep = loadPendingRun();
      core.history.push(SCROLL_STEP);
      return { success: true, data: 'Đã lọc xong', history: [] };
    };

    const agent = new ErpScreenAgent({
      config: createServerConfig({ max_steps: 10, disable_named_tool_choice: true, model: 'qwen-erp' }),
    });

    const result = await agent.run('run-steps', 'Lọc danh sách nhân viên');
    expect(result.status).toBe('completed');
    expect(result.message).toBe('Đã lọc xong');

    const core = mockAgentInstances[0];
    expect(core?.config.experimentalScriptExecutionTool).toBe(false);
    expect(core?.config.disableNamedToolChoice).toBe(true);
    expect(core?.config.model).toBe('qwen-erp');
    expect(core?.config.baseURL).toBe('/api/assistant/v1/screen-agent');
    expect(core?.config.maxSteps).toBe(10);

    // Tại bước stepCount=2, remainingSteps = 10 - 2 = 8 đã được lưu vào sessionStorage
    expect(savedDuringStep).not.toBeNull();
    expect(savedDuringStep).toMatchObject({
      runId: 'run-steps',
      task: 'Lọc danh sách nhân viên',
      remainingSteps: 8,
      maxSteps: 10,
      confirmMode: 'all-mutations',
      originPath: '/modules/hrm/employees',
    });

    // Khi hoàn thành trên cùng trang, sessionStorage phải được dọn sạch
    expect(window.sessionStorage.getItem(PENDING_RUN_KEY)).toBeNull();
  });

  /** Đầu phiên còn tải danh sách trang, nên trả lời theo địa chỉ chứ không theo thứ tự gọi. */
  const answerRisk = (reply: () => Response) =>
    mockAuthFetch.mockImplementation(async (url: string) => (url.endsWith('/risk') ? reply() : makeJsonResponse({ ok: true })));
  const riskCalls = () => mockAuthFetch.mock.calls.filter(([url]) => String(url).endsWith('/risk'));

  it.each([
    ['<button type="button">Lập báo giá</button>', 'safe', false],
    ['<button type="submit">Lập báo giá</button>', 'safe', true],
    ['<button>Tạo báo giá</button>', 'safe', false],
    ['<button role="tab">Đơn chờ duyệt</button>', 'safe', false],
    ['<a href="#payments">Mở danh sách thanh toán</a>', 'safe', false],
    ['<button type="submit">Tìm kiếm</button>', 'safe', false],
    ['<button>Chia sẻ công khai</button>', 'confirm', true],
    ['<button>Tạo báo giá</button>', 'fallback', true],
    ['<button>Tạo báo giá</button>', 'unknown', true],
    ['<button>Trình duyệt</button>', 'safe', true],
    ['<button>Lưu phiếu</button>', 'safe', true],
    ['<button>Chuyển tiền</button>', 'safe', true],
    ['<button>Xóa chứng từ</button>', 'safe', true],
    ['<button data-confirm="commit">Tạo</button>', 'safe', true],
    ['<button data-danger="true">Tạo</button>', 'safe', true],
  ] as const)('xét %s khi Jev trả %s', async (html, decision, mustConfirm) => {
    window.history.pushState({}, '', '/modules/crm');
    document.body.innerHTML = html;
    const confirm = jest.fn(async () => false);
    const agent = new ErpScreenAgent({ config: createServerConfig({ jev_risk: true }), onConfirmRequest: confirm });
    answerRisk(() => makeJsonResponse({ decision }));
    mockExecuteHandler = async (core) => {
      core.pageController.selectorMap.set(1, { ref: document.body.firstElementChild as HTMLElement });
      await core.config.customTools?.['click_element_by_index']?.execute({ index: 1 }, { signal: core.abortController.signal });
      return { success: true, data: 'Xong', history: [] };
    };
    const result = await agent.run('r-jev', 'Xem báo giá');
    if (/role="tab"|<a /.test(html)) {
      expect(riskCalls()).toEqual([]); // thẻ và liên kết chỉ mở chỗ khác, khỏi hỏi Jev
    } else {
      expect(riskCalls()[0][0]).toBe('/api/assistant/v1/screen-agent/runs/r-jev/risk');
      expect(JSON.parse(riskCalls()[0][1].body)).toMatchObject({ action: 'click', page: '/modules/crm', step: 1 });
    }
    expect(confirm).toHaveBeenCalledTimes(mustConfirm ? 1 : 0);
    expect(result.status).toBe(mustConfirm ? 'stopped' : 'completed');
    expect(mockControllerInstances[0].clickElement).toHaveBeenCalledTimes(mustConfirm ? 0 : 1);
  });

  it('không bấm nếu nút đổi trong lúc đợi Jev', async () => {
    document.body.innerHTML = '<button>Tạo báo giá</button>';
    const button = document.querySelector('button') as HTMLButtonElement;
    answerRisk(() => {
      button.textContent = 'Xóa';
      return makeJsonResponse({ decision: 'safe' });
    });
    let message = '';
    mockExecuteHandler = async (core) => {
      core.pageController.selectorMap.set(1, { ref: button });
      message = await core.config.customTools?.['click_element_by_index']?.execute(
        { index: 1 }, { signal: core.abortController.signal },
      ) ?? '';
      return { success: false, data: message, history: [] };
    };
    await new ErpScreenAgent({ config: createServerConfig({ jev_risk: true }) }).run('r-1', 'Tạo báo giá');
    expect(message).toContain('Màn hình đã thay đổi');
    expect(mockControllerInstances[0].clickElement).not.toHaveBeenCalled();
  });

  it.each(['input_text', 'select_dropdown_option'])('xét %s mà không gửi giá trị ô nhập', async (toolName) => {
    document.body.innerHTML = '<form><input aria-label="Trạng thái" value="giá trị riêng" /></form>';
    answerRisk(() => makeJsonResponse({ decision: 'confirm' }));
    const confirm = jest.fn(async () => false);
    mockExecuteHandler = async (core) => {
      core.pageController.selectorMap.set(1, { ref: document.querySelector('input') as HTMLInputElement });
      await core.config.customTools?.[toolName]?.execute({ index: 1, text: 'dữ liệu mới' }, { signal: core.abortController.signal });
      return { success: true, data: 'Xong', history: [] };
    };
    const agent = new ErpScreenAgent({ config: createServerConfig({ jev_risk: true }), onConfirmRequest: confirm });
    const result = await agent.run('r-2', 'Đổi trạng thái');
    const body = riskCalls()[0][1].body;
    expect(JSON.parse(body)).toMatchObject({ label: 'Trạng thái', area: 'form', kind: 'field' });
    expect(body).not.toMatch(/giá trị riêng|dữ liệu mới/);
    expect(result.status).toBe('stopped');
    expect(mockControllerInstances[0].inputText).not.toHaveBeenCalled();
    expect(mockControllerInstances[0].selectOption).not.toHaveBeenCalled();
  });

  it('Confirm Gate chặn nút ghi dữ liệu cho đến khi người dùng đồng ý và ghi log confirm_approved', async () => {
    const saveButton = document.createElement('button');
    saveButton.textContent = 'Lưu phiếu';
    saveButton.getBoundingClientRect = () =>
      ({ top: 120, left: 200, width: 100, height: 36, right: 300, bottom: 156, x: 200, y: 120, toJSON: () => ({}) }) as DOMRect;
    document.body.appendChild(saveButton);

    const hudStates: Array<ScreenHudState | null> = [];
    const passThroughEvents: string[] = [];
    const onEnable = () => passThroughEvents.push('enable');
    const onDisable = () => passThroughEvents.push('disable');
    window.addEventListener('PageAgent::EnablePassThrough', onEnable);
    window.addEventListener('PageAgent::DisablePassThrough', onDisable);

    const agent = new ErpScreenAgent({
      config: createServerConfig({ confirm_mode: 'all-mutations' }),
      onHudChange: (state) => hudStates.push(state),
    });

    let clickPromise: Promise<string> | undefined;
    mockExecuteHandler = async (core) => {
      core.pageController.selectorMap.set(3, { ref: saveButton });
      const clickTool = core.config.customTools?.['click_element_by_index'];
      if (!clickTool) throw new Error('Expected click_element_by_index override');

      clickPromise = clickTool.execute({ index: 3 }, { signal: core.abortController.signal });
      // Chờ microtask để Confirm Gate xuất hiện nhưng chưa bấm thật
      await Promise.resolve();
      await Promise.resolve();
      expect(core.pageController.clickElement).not.toHaveBeenCalled();

      const confirmHud = [...hudStates].reverse().find((s) => s?.confirm);
      expect(confirmHud?.status).toBe('confirming');
      expect(confirmHud?.confirm?.label).toBe('Lưu phiếu');
      expect(confirmHud?.confirm?.risk).toBe('commit');
      if (!confirmHud?.confirm) throw new Error('Expected confirm dialog state');

      agent.resolveConfirm(confirmHud.confirm.id, true);
      const toolOutput = await clickPromise;
      expect(toolOutput).toBe('Clicked 3');
      expect(core.pageController.clickElement).toHaveBeenCalledWith(3);

      return { success: true, data: 'Đã lưu phiếu', history: [] };
    };

    try {
      const result = await agent.run('run-confirm-ok', 'Lưu phiếu nghỉ phép');
      expect(result.status).toBe('completed');
      expect(passThroughEvents).toContain('enable');
      expect(passThroughEvents).toContain('disable');

      const postedBodies = mockAuthFetch.mock.calls
        .filter(([url]) => String(url).includes('/runs/run-confirm-ok/events'))
        .map(([, init]) => JSON.parse((init as RequestInit).body as string) as { status: string; target_summary?: string });
      expect(postedBodies).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ status: 'confirm_approved', target_summary: 'Lưu phiếu' }),
          expect.objectContaining({ status: 'completed' }),
        ]),
      );
    } finally {
      window.removeEventListener('PageAgent::EnablePassThrough', onEnable);
      window.removeEventListener('PageAgent::DisablePassThrough', onDisable);
    }
  });

  it('Confirm Gate từ chối bấm sẽ hủy phiên, không gọi clickElement và ghi log confirm_rejected', async () => {
    const deleteButton = document.createElement('button');
    deleteButton.className = 'ant-btn ant-btn-dangerous';
    deleteButton.textContent = 'Xóa chứng từ';
    document.body.appendChild(deleteButton);

    const agent = new ErpScreenAgent({
      config: createServerConfig({ confirm_mode: 'destructive-only' }),
      onConfirmRequest: async (req) => {
        expect(req.risk).toBe('destructive');
        expect(req.label).toBe('Xóa chứng từ');
        return false;
      },
    });

    mockExecuteHandler = async (core) => {
      core.pageController.selectorMap.set(7, { ref: deleteButton });
      const clickTool = core.config.customTools?.['click_element_by_index'];
      if (!clickTool) throw new Error('Expected click_element_by_index override');
      await clickTool.execute({ index: 7 }, { signal: core.abortController.signal });
      return { success: true, data: 'Không được tới đây', history: [] };
    };

    const result = await agent.run('run-confirm-reject', 'Xóa chứng từ cũ');
    expect(result.status).toBe('stopped');
    expect(result.message).toContain('Xóa chứng từ');
    expect(mockControllerInstances[0]?.clickElement).not.toHaveBeenCalled();

    const postedBodies = mockAuthFetch.mock.calls
      .filter(([url]) => String(url).includes('/runs/run-confirm-reject/events'))
      .map(([, init]) => JSON.parse((init as RequestInit).body as string) as { status: string; target_summary?: string });
    expect(postedBodies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'confirm_rejected', target_summary: 'Xóa chứng từ' }),
        expect.objectContaining({ status: 'stopped' }),
      ]),
    );
  });

  it('chặn click lên phần tử nằm trong vùng cấm của Trợ lý', async () => {
    document.body.innerHTML = `<aside id="savina-assistant-panel"><button id="panel-btn">Đóng</button></aside>`;
    const panelBtn = document.getElementById('panel-btn') as HTMLElement;

    let toolMessage = '';
    mockExecuteHandler = async (core) => {
      core.pageController.selectorMap.set(1, { ref: panelBtn });
      const clickTool = core.config.customTools?.['click_element_by_index'];
      if (!clickTool) throw new Error('Expected click_element_by_index override');
      toolMessage = await clickTool.execute({ index: 1 }, { signal: core.abortController.signal });
      return { success: true, data: 'Xong', history: [] };
    };

    const agent = new ErpScreenAgent({ config: createServerConfig() });
    await agent.run('run-block', 'Thử bấm vùng cấm');

    expect(toolMessage).toContain('Phần tử được bảo vệ');
    expect(mockControllerInstances[0]?.clickElement).not.toHaveBeenCalled();
  });

  it('nút nằm dưới thanh trạng thái vẫn bấm được: thanh trong suốt lúc xét rủi ro', async () => {
    const button = document.createElement('button');
    button.textContent = 'Xem chi tiết';
    const hud = document.createElement('div');
    hud.id = 'savina-screen-agent-hud';
    document.body.append(button, hud);
    const original = document.elementFromPoint;
    document.elementFromPoint = () =>
      document.documentElement.hasAttribute(HUD_HIT_THROUGH_ATTRIBUTE) ? button : hud;

    mockExecuteHandler = async (agent) => {
      agent.pageController.selectorMap.set(1, { ref: button });
      const click = agent.config.customTools?.['click_element_by_index'];
      const message = await click?.execute({ index: 1 }, { signal: agent.abortController.signal });
      return { success: true, data: message ?? '', history: [] };
    };

    try {
      const agent = new ErpScreenAgent({ config: createServerConfig() });
      const result = await agent.run('run-under-hud', 'Xem chi tiết');
      expect(result.message).toBe('Clicked 1');
    } finally {
      document.elementFromPoint = original;
      button.remove();
      hud.remove();
    }
  });

  describe('Trợ lý báo xong mà chưa thao tác gì', () => {
    async function runWith(turns: ReadonlyArray<(core: MockPageAgentCore) => Promise<string>>) {
      const tasks: string[] = [];
      mockExecuteHandler = async (core, task) => {
        const turn = turns[Math.min(tasks.length, turns.length - 1)];
        tasks.push(task);
        await core.config.onBeforeStep?.(core, 0);
        return { success: true, data: (await turn?.(core)) ?? '', history: [] };
      };
      const statuses: AssistantScreenStatus[] = [];
      const agent = new ErpScreenAgent({ config: createServerConfig(), onStatus: (status) => statuses.push(status) });
      const result = await agent.run('run-no-action', 'Bấm nút Lưu');
      return { result, tasks, last: statuses[statuses.length - 1] };
    }

    it('nhắc làm lại đúng một lần; vẫn không làm thì báo chưa bấm gì, không báo xong', async () => {
      const { result, tasks, last } = await runWith([async () => 'Đã nhấn nút "Lưu" theo yêu cầu.']);
      expect(tasks).toHaveLength(2);
      expect(tasks[0]).toBe('Bấm nút Lưu');
      expect(tasks[1]).toContain('Bấm nút Lưu\n\n[Nhắc]');
      expect(mockAgentInstances[0]?.config.maxSteps).toBe(9);
      expect(result).toMatchObject({ status: 'error', message: NO_ACTION_MESSAGE, step: 2 });
      expect(last).toMatchObject({ status: 'error', message: NO_ACTION_MESSAGE });
    });

    it('lần nhắc làm thật thì báo xong như bình thường', async () => {
      document.body.innerHTML = '<button id="next">Trang sau</button>';
      const { result, tasks } = await runWith([
        async () => 'Đã bấm nút.',
        async (core) => {
          core.pageController.selectorMap.set(1, { ref: document.getElementById('next') as HTMLElement });
          await core.config.customTools?.['click_element_by_index']?.execute(
            { index: 1 },
            { signal: core.abortController.signal },
          );
          return 'Đã bấm "Trang sau".';
        },
      ]);
      expect(tasks).toHaveLength(2);
      expect(result).toMatchObject({ status: 'completed', message: 'Đã bấm "Trang sau".' });
    });

    it('chỉ hỏi thông tin thì giữ câu trả lời', async () => {
      const { result } = await runWith([async () => 'Danh sách có 3 hợp đồng.']);
      expect(result).toMatchObject({ status: 'completed', message: 'Danh sách có 3 hợp đồng.' });
    });

    it('chỉ cuộn trang cũng là đã làm, không nhắc lại', async () => {
      const { result, tasks } = await runWith([
        async (core) => {
          core.history.push(SCROLL_STEP);
          return 'Đã cuộn xuống cuối trang.';
        },
      ]);
      expect(tasks).toHaveLength(1);
      expect(result.status).toBe('completed');
    });
  });

  it('nút ngoài màn hình thì cuộn tới trước khi hỏi, để viền sáng nằm đúng nút', async () => {
    const button = document.createElement('button');
    button.textContent = 'Lưu phiếu';
    document.body.append(button);
    let top = window.innerHeight + 400;
    button.getBoundingClientRect = () => new DOMRect(100, top, 80, 30);
    button.scrollIntoView = jest.fn(() => {
      top = 200;
    });
    mockExecuteHandler = async (core) => {
      core.pageController.selectorMap.set(1, { ref: button });
      await core.config.customTools?.['click_element_by_index']?.execute(
        { index: 1 },
        { signal: core.abortController.signal },
      );
      return { success: true, data: 'Xong', history: [] };
    };

    const tops: number[] = [];
    const agent = new ErpScreenAgent({
      config: createServerConfig(),
      onHudChange: (state) => {
        if (!state?.confirm) return;
        tops.push(state.confirm.rect.top);
        const { id } = state.confirm;
        queueMicrotask(() => agent.resolveConfirm(id, true));
      },
    });
    await agent.run('run-offscreen', 'Bấm Lưu phiếu');

    expect(button.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(tops[0]).toBe(200);
    button.remove();
  });

  it('từ chối bấm (fail-closed) nếu không đọc được selectorMap để kiểm tra an toàn', async () => {
    let toolMessage = '';
    mockExecuteHandler = async (core) => {
      (core.pageController as unknown as { selectorMap?: unknown }).selectorMap = undefined;
      const clickTool = core.config.customTools?.['click_element_by_index'];
      if (!clickTool) throw new Error('Expected click_element_by_index override');
      toolMessage = await clickTool.execute({ index: 0 }, { signal: core.abortController.signal });
      return { success: true, data: 'Xong', history: [] };
    };

    const agent = new ErpScreenAgent({ config: createServerConfig() });
    await agent.run('run-fail-closed', 'Thử bấm khi thiếu selectorMap');

    expect(toolMessage).toContain('Không thể xác minh phần tử mục tiêu');
    expect(mockControllerInstances[0]?.clickElement).not.toHaveBeenCalled();
  });

  it('customFetch gửi đầy đủ header audit + CSRF và tự refresh một lần khi gặp 401', async () => {
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/auth/v1/refresh') {
        document.cookie = 'ep_csrf=csrf-rotated';
        return makeJsonResponse({ ok: true }, 200);
      }
      const headers = new Headers(init?.headers);
      if (headers.get('x-csrf-token') === 'csrf-initial') {
        return makeJsonResponse({ error: 'unauthorized' }, 401);
      }
      return makeJsonResponse({ choices: [] }, 200);
    });
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    mockExecuteHandler = async (core) => {
      await core.config.onBeforeStep?.(core, 0);
      const res = await core.config.customFetch('/api/assistant/v1/screen-agent/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer erp-session',
        },
        body: '{}',
      });
      expect(res.status).toBe(200);
      core.history.push(SCROLL_STEP);
      return { success: true, data: 'OK', history: [] };
    };

    const agent = new ErpScreenAgent({ config: createServerConfig() });
    const result = await agent.run('run-fetch', 'Tìm nhân viên An');
    expect(result.status).toBe('completed');

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const firstCallHeaders = new Headers((fetchMock.mock.calls[0]?.[1] as RequestInit).headers);
    expect(firstCallHeaders.get('authorization')).toBeNull();
    expect(firstCallHeaders.get('x-csrf-token')).toBe('csrf-initial');
    expect(firstCallHeaders.get('X-Screen-Run-Id')).toBe('run-fetch');
    expect(firstCallHeaders.get('X-Screen-Step')).toBe('1');
    expect(firstCallHeaders.get('X-Screen-Page')).toBe('/modules/hrm/employees');
    expect(firstCallHeaders.get('X-Screen-Task')).toBe(encodeURIComponent('Tìm nhân viên An'));
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).credentials).toBe('include');

    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/auth/v1/refresh');
    const retryHeaders = new Headers((fetchMock.mock.calls[2]?.[1] as RequestInit).headers);
    expect(retryHeaders.get('x-csrf-token')).toBe('csrf-rotated');
  });

  it('nối tiếp phiên xuyên trang dùng đúng remainingSteps và truyền ngữ cảnh lịch sử vào system instructions', async () => {
    const now = Date.now();
    const resume: PendingScreenRun = {
      runId: 'run-resume',
      task: 'Mở bảng chấm công tháng 6',
      remainingSteps: 4,
      maxSteps: 10,
      confirmMode: 'destructive-only',
      originPath: '/modules/workspace',
      historySummary: ['click_element_by_index: Mở phân hệ Nhân sự'],
      startedAt: now - 5000,
      expiresAt: now + PENDING_RUN_TTL_MS,
    };

    const agent = new ErpScreenAgent({ config: createServerConfig({ max_steps: 10 }) });
    const result = await agent.run(resume.runId, resume.task, resume);

    expect(result.status).toBe('completed');
    const core = mockAgentInstances[0];
    expect(core?.config.maxSteps).toBe(4);
    expect(core?.config.instructions?.system).toContain('/modules/workspace');
    expect(core?.config.instructions?.system).toContain('Mở phân hệ Nhân sự');
  });

  describe('mở thẳng phân hệ, mục khác bằng open_page', () => {
    const modules = [
      { key: 'crm', name: 'Kinh doanh', description: 'Khách hàng, báo giá', launchUrl: '/modules/crm', icon: 'CRM', entitlementStatus: 'active' },
      { key: 'inventory', name: 'Kho & Tài sản', description: 'Vật tư, tồn kho', launchUrl: '/modules/inventory', icon: 'KHO', entitlementStatus: 'active' },
    ];

    beforeEach(() => {
      window.history.pushState({}, '', '/modules/crm#customers');
      mockAuthFetch.mockImplementation(async (url: string) => {
        if (url.includes('/modules/catalog')) return makeJsonResponse({ modules });
        if (url.includes('/me')) return makeJsonResponse({ kind: 'tenant-user', roles: [], permissions: [] });
        return makeJsonResponse({ ok: true });
      });
    });

    const pageNumber = (core: MockPageAgentCore, name: string) =>
      Number(new RegExp(`\\[(\\d+)\\] ${name}(?::|$)`, 'm').exec(core.config.instructions?.system ?? '')?.[1]);

    it('gửi kèm danh sách trang, nêu phân hệ đang mở, và để các bước trước ở cuối chỉ dẫn', async () => {
      const now = Date.now();
      const resume: PendingScreenRun = {
        runId: 'run-pages', task: 'Xem tồn kho', remainingSteps: 5, maxSteps: 10, confirmMode: 'all-mutations',
        originPath: '/dashboard', historySummary: ['open_page: Mở "Kinh doanh"'], startedAt: now, expiresAt: now + PENDING_RUN_TTL_MS,
      };
      await new ErpScreenAgent({ config: createServerConfig() }).run(resume.runId, resume.task, resume);
      const system = mockAgentInstances[0]?.config.instructions?.system ?? '';
      expect(system).toContain('<erp_pages current="Kinh doanh">');
      expect(system).toContain('Kho & Tài sản: Vật tư, tồn kho');
      expect(system.endsWith('Các bước đã thực hiện trước đó: open_page: Mở "Kinh doanh".')).toBe(true);
    });

    it('mục trong cùng phân hệ thì đổi ngay tại chỗ; đang ở đó rồi hoặc số lạ thì báo lại', async () => {
      const replies: (string | undefined)[] = [];
      mockExecuteHandler = async (core) => {
        const open = async (page: number) =>
          replies.push(await core.config.customTools?.['open_page']?.execute({ page }, { signal: core.abortController.signal }));
        await open(pageNumber(core, 'Kinh doanh › Báo giá'));
        await open(pageNumber(core, 'Kinh doanh › Báo giá'));
        await open(999);
        return { success: true, data: 'Đã mở Báo giá', history: [] };
      };
      const result = await new ErpScreenAgent({ config: createServerConfig() }).run('run-hash', 'Mở báo giá');
      expect(window.location.hash).toBe('#quotes');
      expect(replies).toEqual(['Đã mở "Kinh doanh › Báo giá".', 'Đang ở "Kinh doanh › Báo giá" rồi.', 'Lỗi: Không có trang này trong danh sách.']);
      expect(result.status).toBe('completed');
    });

    it('sang phân hệ khác thì ghi lại bước vừa làm và trừ một bước trước khi rời trang', async () => {
      const navigation = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      mockExecuteHandler = async (core) => {
        await core.config.onBeforeStep?.(core, 0);
        await core.config.customTools?.['open_page']?.execute({ page: pageNumber(core, 'Kho & Tài sản') }, { signal: core.abortController.signal });
        return { success: true, data: '', history: [] };
      };
      const agent = new ErpScreenAgent({ config: createServerConfig() });
      const running = agent.run('run-leave', 'Xem tồn kho');
      await new Promise((resolve) => setTimeout(resolve, 20));
      const pending = loadPendingRun();
      expect(pending?.historySummary).toEqual(['open_page: Mở "Kho & Tài sản"']);
      expect(pending?.remainingSteps).toBe(9);
      expect(String(navigation.mock.calls[0]?.[0])).toContain('navigation');
      agent.stop();
      expect((await running).status).toBe('stopped');
    });

    it('không tải được danh mục thì chạy như cũ, không có công cụ mở trang', async () => {
      mockAuthFetch.mockRejectedValue(new Error('mất mạng'));
      await new ErpScreenAgent({ config: createServerConfig() }).run('run-no-pages', 'Mở báo giá');
      expect(mockAgentInstances[0]?.config.customTools?.['open_page']).toBeUndefined();
      expect(mockAgentInstances[0]?.config.instructions?.system).not.toContain('erp_pages');
    });
  });

  it('stop() hủy phiên đang chờ, ẩn mask và dọn sessionStorage', async () => {
    const agent = new ErpScreenAgent({ config: createServerConfig() });

    mockExecuteHandler = async (core) => {
      await core.config.onBeforeStep?.(core, 0);
      await new Promise<void>((_, reject) => {
        core.abortController.signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
      return { success: true, data: 'never', history: [] };
    };

    const runPromise = agent.run('run-stop', 'Chờ người dùng dừng');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(loadPendingRun()).not.toBeNull();

    agent.stop();
    const result = await runPromise;

    expect(result.status).toBe('stopped');
    expect(mockControllerInstances[0]?.hideMask).toHaveBeenCalled();
    expect(window.sessionStorage.getItem(PENDING_RUN_KEY)).toBeNull();
  });

  it('override select_dropdown_option và input_text dùng patch Antd Select / DatePicker, còn ask_user dừng gọn kèm câu hỏi', async () => {
    document.body.innerHTML = `
      <div class="ant-select">
        <div class="ant-select-selector" id="antd-sel">
          <input role="combobox" readonly />
        </div>
      </div>
      <div class="ant-picker">
        <input id="antd-date" />
      </div>
    `;
    const selector = document.getElementById('antd-sel') as HTMLElement;
    const dateInput = document.getElementById('antd-date') as HTMLInputElement;

    const optionClicked = jest.fn();
    selector.addEventListener('click', () => {
      const dropdown = document.createElement('div');
      dropdown.className = 'ant-select-dropdown';
      const opt = document.createElement('div');
      opt.className = 'ant-select-item-option';
      opt.textContent = 'Phòng Nhân sự';
      opt.addEventListener('click', optionClicked);
      dropdown.appendChild(opt);
      document.body.appendChild(dropdown);
    });

    let selectResult = '';
    let dateResult = '';
    mockExecuteHandler = async (core) => {
      core.pageController.selectorMap.set(10, { ref: selector });
      core.pageController.selectorMap.set(11, { ref: dateInput });

      const selectTool = core.config.customTools?.['select_dropdown_option'];
      const inputTool = core.config.customTools?.['input_text'];
      const askTool = core.config.customTools?.['ask_user'];
      if (!selectTool || !inputTool || !askTool) {
        throw new Error('Expected select/input/ask customTools');
      }

      selectResult = await selectTool.execute({ index: 10, text: 'Phòng Nhân sự' }, { signal: core.abortController.signal });
      dateResult = await inputTool.execute({ index: 11, text: '20/06/2026' }, { signal: core.abortController.signal });

      // Đảm bảo onAskUser đã được gắn để PageAgentCore không xóa ask_user
      expect(typeof core.onAskUser).toBe('function');
      await askTool.execute({ question: 'Bạn muốn chọn chi nhánh Hà Nội hay TP.HCM?' }, { signal: core.abortController.signal });
      return { success: true, data: 'unreachable', history: [] };
    };

    const agent = new ErpScreenAgent({ config: createServerConfig() });
    const result = await agent.run('run-antd-ask', 'Điền đơn công tác');

    expect(selectResult).toContain('Phòng Nhân sự');
    expect(optionClicked).toHaveBeenCalledTimes(1);
    expect(mockControllerInstances[0]?.selectOption).not.toHaveBeenCalled();

    expect(dateResult).toContain('20/06/2026');
    expect(dateInput.value).toBe('20/06/2026');
    expect(mockControllerInstances[0]?.inputText).not.toHaveBeenCalled();

    expect(result.status).toBe('stopped');
    expect(result.message).toBe('Bạn muốn chọn chi nhánh Hà Nội hay TP.HCM?');
  });
});
