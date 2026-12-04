/**
 * @jest-environment jsdom
 */
import type { AssistantReport as Report } from '@enterprise-platform/contracts-assistant';
import { authFetch } from '@enterprise-platform/shared-ui';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AssistantReport } from './assistant-report';

let mockEnabled = true;
let mockNews: () => void = () => undefined;
jest.mock('./assistant-launcher', () => ({ loadAssistantEnabled: () => Promise.resolve(mockEnabled) }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  AppIcon: () => null,
  authFetch: jest.fn(),
  formatDate: (value: string) => value.split('-').reverse().join('/'),
  useRealtimeEvent: (_event: string, listener: () => void) => {
    mockNews = listener;
  },
}));
const fetchMock = authFetch as jest.MockedFunction<typeof authFetch>;

const REPORT: Report = {
  status: 'ready',
  first: { title: 'Đề nghị thanh toán', due: '2026-12-04 17:00', href: '/modules/procedure#workspace/a' },
  rows: [
    { label: 'Quá hạn', count: 2, unit: 'việc', href: '/modules/workspace#my-work' },
    { label: 'Đơn chờ duyệt', count: 28, unit: 'đơn', href: '/modules/hrm/approvals', note: 'Nghiệm thu 8 · 1 cảnh báo' },
  ],
  marks: ['a', 'b'],
};
const answer = (reply: unknown, ok = true) => fetchMock.mockResolvedValue({ ok, json: async () => reply } as Response);
const pass = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
const card = () => screen.queryByRole('complementary', { name: 'Trợ lý báo' });

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 11, 4, 9) });
  jest.clearAllMocks();
  mockEnabled = true;
  localStorage.clear();
  sessionStorage.clear();
  answer(REPORT);
});
afterEach(() => jest.useRealTimers());

it('vào trang là tự báo, không cần bấm; mỗi dòng mở đúng chỗ', async () => {
  render(<AssistantReport userId="u1" />);
  await pass(3000);
  expect(fetchMock).toHaveBeenCalledWith('/api/assistant/v1/report', { cache: 'no-store' });
  expect(screen.getByRole('link', { name: /Đề nghị thanh toán/ }).textContent).toBe('Làm trước: Đề nghị thanh toánHạn hôm nay 17:00');
  expect(screen.getByRole('link', { name: /^Đơn chờ duyệt/ }).getAttribute('href')).toBe('/modules/hrm/approvals');
  expect(screen.getByText('Nghiệm thu 8 · 1 cảnh báo')).toBeTruthy();
});

it('đóng rồi thì chỉ hiện lại khi có việc chưa từng báo', async () => {
  render(<AssistantReport userId="u1" />);
  await pass(3000);
  fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
  expect(card()).toBeNull();
  answer({ ...REPORT, marks: ['b'] });
  mockNews();
  await pass(20_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(card()).toBeNull();
  answer({ ...REPORT, marks: ['b', 'c'] });
  mockNews();
  mockNews();
  await pass(20_000);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(card()).not.toBeNull();
});

it('sang phân hệ khác: thẻ đang mở thì hiện ngay, quá 5 phút mới đọc lại; đã đóng thì 30 phút', async () => {
  const first = render(<AssistantReport userId="u1" />);
  await pass(3000);
  first.unmount();
  const second = render(<AssistantReport userId="u1" />);
  expect(card()).not.toBeNull();
  await pass(6 * 60_000);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  second.unmount();
  const third = render(<AssistantReport userId="u1" />);
  await pass(3000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
  third.unmount();
  await pass(20 * 60_000);
  render(<AssistantReport userId="u1" />);
  await pass(60_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('người khác đăng nhập thì không thấy thẻ của người trước', async () => {
  const { rerender } = render(<AssistantReport userId="u1" />);
  await pass(3000);
  rerender(<AssistantReport userId="u2" />);
  expect(card()).toBeNull();
});

it('Trợ lý còn đang gom thì hiện số trước, gom xong bổ sung', async () => {
  answer({ ...REPORT, rows: [REPORT.rows[0]], retryAfterMs: 4000 });
  render(<AssistantReport userId="u1" />);
  await pass(3000);
  expect(card()?.textContent).toContain('Quá hạn');
  answer(REPORT);
  await pass(4000);
  expect(card()?.textContent).toContain('Nghiệm thu 8');
  await pass(60_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([
  ['công ty chưa bật Trợ lý', () => void (mockEnabled = false)],
  ['không có việc nào', () => answer({ ...REPORT, rows: [], marks: [] })],
  ['Trợ lý lỗi', () => answer({ status: 'unavailable' })],
  ['mã lỗi HTTP', () => answer({}, false)],
  ['mất mạng', () => fetchMock.mockRejectedValue(new Error('offline'))],
])('%s: không hiện gì', async (_name, prepare) => {
  prepare();
  render(<AssistantReport userId="u1">Thẻ khác</AssistantReport>);
  await pass(10_000);
  expect(card()).toBeNull();
  expect(screen.getByText('Thẻ khác')).toBeTruthy();
});

it('trang mở trong khung của phân hệ khác thì không báo lại', async () => {
  const top = jest.spyOn(window, 'self', 'get').mockReturnValue({} as typeof window);
  render(<AssistantReport userId="u1" />);
  await pass(10_000);
  expect(fetchMock).not.toHaveBeenCalled();
  top.mockRestore();
});
