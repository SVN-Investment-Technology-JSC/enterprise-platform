import { askAssistantOutline, type AssistantOutlineReply } from '@enterprise-platform/feature-module-shell';
import { authFetch } from '@enterprise-platform/shared-ui';
import { proposeProjectFromContract } from './workspace-api';

jest.mock('@enterprise-platform/shared-ui', () => ({ authFetch: jest.fn() }));
jest.mock('@enterprise-platform/feature-module-shell', () => ({ askAssistantOutline: jest.fn() }));

const fetchMock = authFetch as jest.MockedFunction<typeof authFetch>;
const askMock = askAssistantOutline as jest.MockedFunction<typeof askAssistantOutline>;
const INPUT = { params: { ownCompanies: ['Công ty Mình'] }, maxItems: 25 };
const READING = { status: 'ready', key: 'workspace.project.outline', sections: {} } as unknown as AssistantOutlineReply;
const PROPOSAL = { items: [] };
const FILE = new File(['x'], 'hd.docx');
const stop = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  fetchMock.mockImplementation(async (url) => {
    const body = String(url).includes('/project-proposals/input') ? INPUT : PROPOSAL;
    return { ok: true, status: 200, json: async () => body } as Response;
  });
  askMock.mockImplementation((_key, _source, onReply) => {
    onReply(READING);
    return stop;
  });
});

describe('proposeProjectFromContract', () => {
  it('lấy điều gửi kèm, nhờ Trợ lý đọc tệp, rồi gửi kết quả cho Dự án dựng bản nháp', async () => {
    await expect(proposeProjectFromContract({ file: FILE })).resolves.toEqual(PROPOSAL);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/workspace/v1/project-proposals/input');
    expect(askMock).toHaveBeenCalledWith('workspace.project.outline', { file: FILE, input: INPUT }, expect.any(Function));
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('/api/workspace/v1/project-proposals');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ reading: READING });
  });

  it('hợp đồng Kinh doanh: tệp đính kèm đọc qua vé tải của Kinh doanh; không chọn tệp thì chỉ đọc dữ liệu', async () => {
    await proposeProjectFromContract({ crmContractId: 'c1', crmDocumentId: 'd1' });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/workspace/v1/project-proposals/input?crmContractId=c1');
    expect(askMock.mock.calls[0][1].file).toBe('/api/crm/v1/documents/d1/download');
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ reading: READING, crmContractId: 'c1' });
    await proposeProjectFromContract({ crmContractId: 'c1' });
    expect(askMock.mock.calls[1][1].file).toBeUndefined();
  });

  it.each([
    [{ status: 'skipped', reason: 'type' }, 'CONTRACT_FORMAT_UNSUPPORTED'],
    [{ status: 'skipped', reason: 'size' }, 'CONTRACT_TOO_LARGE'],
    [{ status: 'skipped', reason: 'long' }, 'CONTRACT_TOO_LONG'],
    [{ status: 'skipped', reason: 'private' }, 'CONTRACT_PRIVATE'],
    [{ status: 'skipped', reason: 'empty' }, 'CONTRACT_EMPTY'],
    [{ status: 'unavailable' }, 'ASSISTANT_UNAVAILABLE'],
  ] as const)('Trợ lý trả %j thì báo %s, không gọi Dự án dựng bản nháp', async (reply, code) => {
    askMock.mockImplementation((_key, _source, onReply) => {
      onReply(reply);
      return stop;
    });
    await expect(proposeProjectFromContract({ file: FILE })).rejects.toEqual({ code });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('huỷ chờ thì dừng hỏi Trợ lý', async () => {
    askMock.mockImplementation(() => stop);
    const controller = new AbortController();
    const pending = proposeProjectFromContract({ file: FILE }, controller.signal);
    const outcome = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await new Promise((resolve) => setTimeout(resolve));
    controller.abort();
    await outcome;
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
