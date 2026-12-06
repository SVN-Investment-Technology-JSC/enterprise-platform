/**
 * @jest-environment jsdom
 */
import type { AssistantSummaryNote, AssistantSummaryResponse } from '@enterprise-platform/contracts-assistant';
import { authFetch } from '@enterprise-platform/shared-ui';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AssistantSummary, type AssistantSummaryProps } from './assistant-summary';

let mockEnabled = true;
jest.mock('./assistant-launcher', () => ({ loadAssistantEnabled: () => Promise.resolve(mockEnabled) }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  AppIcon: () => null,
  authFetch: jest.fn(),
  formatDate: (value: string) => value.slice(0, 10).split('-').reverse().join('/'),
}));
const fetchMock = authFetch as jest.MockedFunction<typeof authFetch>;

const SUMMARY = { key: 'workspace.task.summary', title: 'Tóm tắt trao đổi', minChars: 200 };
const note = (index: number, text = `Tin số ${index}. ${'a'.repeat(100)}`): AssistantSummaryNote => ({
  at: new Date(Date.UTC(2026, 10, 2, 5, index)).toISOString(),
  by: `Người ${index}`,
  text,
});
const NOTES = [note(0), note(1), note(2)];
const READY: AssistantSummaryResponse = {
  status: 'ready',
  text: 'Đã chốt bản vẽ.\nCòn chờ vật tư.',
  open: [{ text: 'Gửi báo giá cáp', note: 1 }],
};

/** Các câu trả lời lần lượt của Trợ lý; câu cuối lặp lại. */
function answer(...replies: AssistantSummaryResponse[]) {
  fetchMock.mockImplementation(async () => {
    const reply = replies.length > 1 ? replies.shift() : replies[0];
    return { ok: true, json: async () => reply } as Response;
  });
}

const onOpenNote = jest.fn();
const view = (props: Partial<AssistantSummaryProps> = {}) => (
  <AssistantSummary summary={SUMMARY} subject="Lắp tủ điện" notes={NOTES} onOpenNote={onOpenNote} {...props} />
);
/** Vẽ và chờ biết công ty có bật Trợ lý không. */
async function mount(props?: Partial<AssistantSummaryProps>) {
  const result = render(view(props));
  await act(async () => undefined);
  return result;
}
const trigger = () => screen.getByRole('button', { name: /^Tóm tắt/ });
const toggle = () =>
  act(async () => {
    fireEvent.click(trigger());
  });
const pass = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
const sentBody = (call: number) => JSON.parse(String(fetchMock.mock.calls[call][1]?.body));

beforeEach(() => {
  mockEnabled = true;
  jest.useFakeTimers();
  jest.clearAllMocks();
  answer(READY);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('AssistantSummary: nút', () => {
  it('ẩn khi công ty chưa bật Trợ lý', async () => {
    mockEnabled = false;
    const { container } = await mount();
    expect(container.innerHTML).toBe('');
  });

  it('ẩn khi phần trao đổi ngắn hơn minChars', async () => {
    const { container } = await mount({ notes: [note(0, 'a'.repeat(199))] });
    expect(container.innerHTML).toBe('');
  });

  it('còn trao đổi cũ chưa tải: đọc ngầm cho đủ rồi mới hỏi; tải lỗi thì im lặng, không tóm tắt một phần', async () => {
    const loadOlder = jest.fn(async () => NOTES).mockRejectedValueOnce(new Error('mất mạng'));
    const { rerender } = await mount({ notes: [note(2)], loadOlder });
    await pass(1500);
    expect(document.body.textContent).toBe('Tóm tắt');
    expect(fetchMock).not.toHaveBeenCalled();
    await toggle();
    expect(loadOlder).toHaveBeenLastCalledWith(200, false);
    expect(sentBody(0)).toEqual({ subject: 'Lắp tủ điện', notes: NOTES });
    // Việc còn chờ nằm ở tin chưa tải: bấm thì tải lên màn hình rồi mới cuộn tới.
    fireEvent.click(screen.getByRole('button', { name: /^Gửi báo giá cáp/ }));
    expect(loadOlder).toHaveBeenLastCalledWith(200, true);
    expect(onOpenNote).not.toHaveBeenCalled();
    rerender(view());
    expect(onOpenNote).toHaveBeenCalledWith(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('tự tóm tắt không chờ bấm, gửi đúng phần trao đổi đang thấy và báo ngay trên màn hình', async () => {
    await mount({ notes: NOTES.map((item, id) => ({ ...item, id })) });
    expect(trigger().textContent).toBe('Tóm tắt');
    await pass(1500);
    expect(trigger().textContent).toMatch(/^Tóm tắt Đã chốt bản vẽ\.\s+Còn chờ vật tư\. Còn chờ 1$/);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/assistant/v1/summaries/workspace.task.summary');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');
    expect(sentBody(0)).toEqual({ subject: 'Lắp tủ điện', notes: NOTES });
  });
});

describe('AssistantSummary: nằm ở dòng riêng (onlyWhenReady)', () => {
  it('Trợ lý lỗi hay chưa có đường tóm tắt (404): không hiện gì', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 } as Response);
    const { container } = await mount({ onlyWhenReady: true });
    expect(container.innerHTML).toBe('');
    await pass(1500);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(container.innerHTML).toBe('');
  });

  it('có kết quả thì hiện ngay trên màn hình', async () => {
    const { container } = await mount({ onlyWhenReady: true });
    expect(container.innerHTML).toBe('');
    await pass(1500);
    expect(trigger().textContent).toMatch(/^Tóm tắt Đã chốt bản vẽ\.\s+Còn chờ vật tư\. Còn chờ 1$/);
  });
});

describe('AssistantSummary: tự chạy', () => {
  it('có trao đổi mới thì chờ ngớt rồi tự tóm tắt lại, trong lúc chờ vẫn giữ bản cũ', async () => {
    const { rerender } = await mount();
    await pass(1500);
    answer({ ...READY, text: 'Vật tư đã về.', open: [] });
    rerender(view({ notes: [...NOTES, note(3)] }));
    await pass(19_000);
    rerender(view({ notes: [...NOTES, note(3), note(4)] }));
    await pass(19_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(trigger().textContent).toContain('Đã chốt bản vẽ');
    await pass(1000);
    expect(trigger().textContent).toBe('Tóm tắt Vật tư đã về. ');
  });

  it('sang hồ sơ khác thì bỏ kết quả cũ; lướt qua thì không hỏi', async () => {
    const { rerender } = await mount();
    await pass(1500);
    rerender(view({ subject: 'Hồ sơ khác' }));
    await act(async () => undefined);
    expect(trigger().textContent).toBe('Tóm tắt');
    await pass(1000);
    rerender(view({ subject: 'Hồ sơ thứ ba' }));
    await pass(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('AssistantSummary: kết quả', () => {
  it('hiện đoạn tóm tắt, việc còn chờ kèm người và ngày của dòng trao đổi', async () => {
    await mount();
    await toggle();
    expect(screen.getByRole('dialog', { name: 'Tóm tắt trao đổi' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Đã chốt bản vẽ.\nCòn chờ vật tư.');
    fireEvent.click(screen.getByRole('button', { name: 'Gửi báo giá cáp Người 1 · 02/11/2026' }));
    expect(onOpenNote).toHaveBeenCalledWith(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('gửi 200 dòng có chữ mới nhất; vị trí trả về quy đúng về notes gốc, kể cả khi danh sách vừa đổi', async () => {
    answer({ ...READY, open: [{ text: 'Việc chờ', note: 199 }] });
    const notes = [...Array.from({ length: 250 }, (_, index) => note(index)), note(250, ''), note(251)];
    const { rerender } = await mount({ notes });
    await toggle();
    expect(sentBody(0).notes).toHaveLength(200);
    expect(sentBody(0).notes[199]).toEqual(notes[251]);
    rerender(view({ notes: notes.slice(10) }));
    fireEvent.click(screen.getByRole('button', { name: /^Việc chờ Người 251/ }));
    expect(onOpenNote).toHaveBeenCalledWith(241);
  });

  it('bỏ việc chỉ vào dòng không có', async () => {
    answer({
      ...READY,
      open: [
        { text: 'Việc lạ', note: 9 },
        { text: 'Việc lạ', note: -1 },
      ],
    });
    await mount();
    await toggle();
    expect(screen.getByRole('status').textContent).toContain('Đã chốt bản vẽ');
    expect(screen.queryByText('Việc lạ')).toBeNull();
    expect(screen.queryByText('Còn chờ')).toBeNull();
  });

  it('đang soạn thì hỏi lại cùng thân theo retryAfterMs, kể cả khi vừa có tin mới', async () => {
    answer({ status: 'pending', retryAfterMs: 4000 }, READY);
    const { rerender } = await mount();
    await toggle();
    expect(screen.getByRole('status').textContent).toBe('Đang tóm tắt…');
    rerender(view({ notes: [...NOTES, note(3)] }));
    await pass(4000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sentBody(1)).toEqual(sentBody(0));
    expect(screen.getByText('Gửi báo giá cáp')).toBeTruthy();
  });

  it('soạn quá 90 giây thì thôi hỏi lại', async () => {
    answer({ status: 'pending', retryAfterMs: 4000 });
    await mount();
    await toggle();
    await pass(90_000);
    expect(screen.getByRole('dialog').textContent).toBe('Trợ lý chưa tóm tắt được');
    const calls = fetchMock.mock.calls.length;
    await pass(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(calls);
  });

  it('mở lại: nội dung như cũ thì giữ kết quả, có tin mới hoặc lần trước lỗi thì hỏi lại', async () => {
    answer({ status: 'unavailable' }, READY);
    const { rerender } = await mount();
    await toggle();
    await toggle();
    await toggle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await toggle();
    await toggle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Gửi báo giá cáp')).toBeTruthy();
    await toggle();
    answer({ status: 'pending', retryAfterMs: 4000 });
    rerender(view({ notes: [...NOTES, note(3)] }));
    await toggle();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // Chưa có bản mới thì vẫn đọc được bản cũ.
    expect(screen.getByRole('status').textContent).toContain('Đã chốt bản vẽ');
  });
});

describe('AssistantSummary: trong hộp thoại', () => {
  it('Escape chỉ đóng popover, trả focus về nút', async () => {
    answer({ status: 'pending', retryAfterMs: 4000 });
    const closeHost = jest.fn();
    window.addEventListener('keydown', closeHost);
    await mount();
    await toggle();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(closeHost).not.toHaveBeenCalled();
    fireEvent.keyDown(trigger(), { key: 'Escape' });
    expect(closeHost).toHaveBeenCalledTimes(1);
    window.removeEventListener('keydown', closeHost);
  });

  it.each([
    ['giữa màn rộng: thẳng mép trái của nút', 1280, 300, '300px'],
    ['nút ở mép phải màn 360px: vẫn nằm trong màn', 360, 270, '24px'],
  ])('%s', async (_name, screenWidth, buttonLeft, left) => {
    jest.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(screenWidth);
    jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(328);
    await mount();
    jest.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue(new DOMRect(buttonLeft, 100, 80, 28));
    await toggle();
    expect(screen.getByRole('dialog').style).toMatchObject({ left, top: '134px' });
  });
});
