/**
 * @jest-environment jsdom
 */
import type { AssistantBriefResponse } from '@enterprise-platform/contracts-assistant';
import { authFetch } from '@enterprise-platform/shared-ui';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AssistantBrief, type AssistantBriefRow } from './assistant-brief';

let mockEnabled = true;
jest.mock('./assistant-launcher', () => ({ loadAssistantEnabled: () => Promise.resolve(mockEnabled) }));
jest.mock('@enterprise-platform/shared-ui', () => ({ AppIcon: () => null, authFetch: jest.fn() }));
const fetchMock = authFetch as jest.MockedFunction<typeof authFetch>;

const ITEMS: AssistantBriefRow[] = [
  { id: 'a', minutes: 60, label: 'Lê Minh An' },
  { id: 'b', minutes: 90, label: 'Trần Thị Bình' },
  { id: 'c', minutes: 360, label: 'Phạm Văn Cường' },
];
const READY: AssistantBriefResponse = {
  status: 'ready',
  key: 'hrm.ot-queue.brief',
  title: 'Đơn làm thêm giờ chờ duyệt',
  generatedAt: '2026-12-04T03:00:00Z',
  groups: [{ label: 'Nghiệm thu trạm bơm', ids: ['a', 'b'] }],
  flags: [{ id: 'c', code: 'hours-mismatch', text: 'Giờ ghi trong đơn khác giờ đăng ký', stated: 60, actual: 360 }],
};

/** Các câu trả lời lần lượt của Trợ lý; câu cuối lặp lại. */
function answer(...replies: AssistantBriefResponse[]) {
  fetchMock.mockImplementation(async () => {
    const reply = replies.length > 1 ? replies.shift() : replies[0];
    return { ok: true, json: async () => reply } as Response;
  });
}

const onSelect = jest.fn();
const onOpen = jest.fn();
const view = (items: readonly AssistantBriefRow[] = ITEMS) => (
  <AssistantBrief briefKey="hrm.ot-queue.brief" items={items} minItems={2} onSelect={onSelect} onOpen={onOpen} />
);
/** Vẽ và chờ biết công ty có bật Trợ lý không. */
async function mount(items?: readonly AssistantBriefRow[]) {
  const result = render(view(items));
  await act(async () => undefined);
  return result;
}
const trigger = () => screen.getByRole('button', { name: /^Trợ lý/ });
const openPopover = () =>
  act(async () => {
    fireEvent.click(trigger());
  });
const pass = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  mockEnabled = true;
  jest.useFakeTimers();
  jest.clearAllMocks();
  answer(READY);
});
afterEach(() => jest.useRealTimers());

describe('AssistantBrief: nút', () => {
  it('ẩn khi công ty chưa bật Trợ lý', async () => {
    mockEnabled = false;
    const { container } = await mount();
    expect(container.innerHTML).toBe('');
  });

  it('ẩn khi ít đơn hơn mức tối thiểu', async () => {
    const { container } = await mount(ITEMS.slice(0, 1));
    expect(container.innerHTML).toBe('');
  });

  it('tự gom không chờ bấm, gửi đúng các đơn đang chờ và báo ngay trên nút', async () => {
    await mount();
    expect(trigger().textContent).toBe('Trợ lý');
    await pass(1500);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(trigger().textContent).toBe('Trợ lý Nghiệm thu trạm bơm 2 · Chưa xếp 1 1 cảnh báo');
    expect(screen.queryByRole('dialog')).toBeNull();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/assistant/v1/briefs/hrm.ot-queue.brief');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ ids: ['a', 'b', 'c'] });
  });
});

describe('AssistantBrief: tự chạy', () => {
  it('có đơn mới thì tự gom lại; duyệt bớt đơn thì chỉ giảm số', async () => {
    const { rerender } = await mount();
    await pass(1500);
    rerender(view(ITEMS.slice(0, 2)));
    expect(trigger().textContent).toBe('Trợ lý Nghiệm thu trạm bơm 2 ');
    await pass(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    rerender(view([...ITEMS, { id: 'd', minutes: 30, label: 'Hoàng Thu Em' }]));
    await pass(20_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('Trợ lý lỗi thì màn hình như chưa có gì', async () => {
    answer({ status: 'unavailable' });
    await mount();
    await pass(1500);
    expect(document.body.textContent).toBe('Trợ lý');
  });

  it('rời màn hình trước khi đứng yên thì không hỏi', async () => {
    const { unmount } = await mount();
    await pass(1000);
    unmount();
    await pass(60_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('AssistantBrief: kết quả', () => {
  it('đang soạn thì hỏi lại theo retryAfterMs rồi hiện nhóm, đơn chưa xếp và đơn có cảnh báo', async () => {
    answer({ status: 'pending', retryAfterMs: 4000 }, READY);
    await mount();
    await openPopover();
    expect(screen.getByRole('status').textContent).toBe('Đang gom nhóm…');
    await pass(3999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status').textContent).toBe('Đơn làm thêm giờ chờ duyệt 3 đơn · 8,5 giờ');
    expect(screen.getByRole('button', { name: 'Nghiệm thu trạm bơm 2 đơn · 2,5 giờ' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Chưa xếp 1 đơn · 6 giờ' })).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: 'Phạm Văn Cường ghi 1 giờ, đăng ký 6 giờ Giờ ghi trong đơn khác giờ đăng ký',
      }),
    ).toBeTruthy();
  });

  it('soạn quá 90 giây thì thôi hỏi lại', async () => {
    answer({ status: 'pending', retryAfterMs: 4000 });
    await mount();
    await openPopover();
    await pass(90_000);
    expect(screen.getByRole('status').textContent).toBe('Trợ lý chưa gom được nhóm');
    const calls = fetchMock.mock.calls.length;
    await pass(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(calls);
  });

  it.each([
    ['máy AI lỗi', () => answer({ status: 'unavailable' }), 'Trợ lý chưa gom được nhóm'],
    ['mã lỗi HTTP', () => fetchMock.mockResolvedValue({ ok: false } as Response), 'Trợ lý chưa gom được nhóm'],
    ['mất mạng', () => fetchMock.mockRejectedValue(new Error('offline')), 'Trợ lý chưa gom được nhóm'],
    ['không đủ đơn', () => answer({ status: 'skipped' }), 'Không đủ đơn để gom nhóm'],
  ])('%s: chỉ hiện một câu ngắn', async (_name, prepare, text) => {
    prepare();
    await mount();
    await openPopover();
    expect(screen.getByRole('dialog').textContent).toBe(text);
  });

  it('đơn vừa duyệt rời danh sách thì số giảm, không gọi lại', async () => {
    const { rerender } = await mount();
    await openPopover();
    rerender(view(ITEMS.slice(1, 2)));
    expect(screen.getByRole('status').textContent).toBe('Đơn làm thêm giờ chờ duyệt 1 đơn · 1,5 giờ');
    expect(screen.getByRole('button', { name: 'Nghiệm thu trạm bơm 1 đơn · 1,5 giờ' })).toBeTruthy();
    expect(screen.queryByText('Chưa xếp')).toBeNull();
    expect(screen.queryByText('Phạm Văn Cường')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('danh sách không tính giờ chỉ hiện số đơn', async () => {
    await mount(ITEMS.map(({ id, label }) => ({ id, label })));
    await openPopover();
    expect(screen.getByRole('status').textContent).toBe('Đơn làm thêm giờ chờ duyệt 3 đơn');
    expect(screen.getByRole('button', { name: 'Nghiệm thu trạm bơm 2 đơn' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Phạm Văn Cường Giờ ghi trong đơn khác giờ đăng ký' })).toBeTruthy();
  });
});

describe('AssistantBrief: thao tác', () => {
  it('bấm nhóm thì chọn các đơn còn chờ của nhóm, bấm cảnh báo thì mở đơn; popover đóng', async () => {
    await mount();
    await openPopover();
    fireEvent.click(screen.getByText('Nghiệm thu trạm bơm'));
    expect(onSelect).toHaveBeenCalledWith(['a', 'b']);
    expect(screen.queryByRole('dialog')).toBeNull();
    await openPopover();
    fireEvent.click(screen.getByText('Phạm Văn Cường'));
    expect(onOpen).toHaveBeenCalledWith('c');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('chọn nhóm bỏ qua đơn có cảnh báo; nhóm chỉ còn đơn có cảnh báo thì không bấm được', async () => {
    answer({ ...READY, groups: [{ label: 'Nghiệm thu trạm bơm', ids: ['a', 'c'] }] });
    const { rerender } = await mount();
    await openPopover();
    fireEvent.click(screen.getByRole('button', { name: 'Nghiệm thu trạm bơm 2 đơn · 7 giờ' }));
    expect(onSelect).toHaveBeenCalledWith(['a']);
    await openPopover();
    rerender(view(ITEMS.slice(1)));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Nghiệm thu trạm bơm 1 đơn · 6 giờ' }).disabled).toBe(true);
  });

  it('mở thì focus vào popover; Escape đóng, trả focus về nút; Trợ lý xong vẫn báo', async () => {
    answer({ status: 'pending', retryAfterMs: 4000 }, READY);
    await mount();
    await openPopover();
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger());
    await pass(4000);
    expect(trigger().textContent).toContain('Nghiệm thu trạm bơm 2');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('rời màn hình khi câu trả lời chưa về thì không hỏi lại', async () => {
    let reply: (value: Response) => void = () => undefined;
    fetchMock.mockReturnValue(new Promise((resolve) => (reply = resolve)));
    const { unmount } = await mount();
    await openPopover();
    unmount();
    reply({ ok: true, json: async () => ({ status: 'pending', retryAfterMs: 1000 }) } as Response);
    await pass(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
