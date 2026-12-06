/**
 * @jest-environment jsdom
 */
import { act, render, renderHook, waitFor } from '@testing-library/react';
import type { AssistantSummaryProps } from './assistant-summary';
import { useUnreadSummary } from './assistant-chat';

let mockEnabled = false;
const mockSummary = jest.fn<null, [AssistantSummaryProps]>(() => null);
jest.mock('./assistant-launcher', () => ({ loadAssistantEnabled: () => Promise.resolve(mockEnabled) }));
jest.mock('./assistant-summary', () => ({ AssistantSummary: (props: AssistantSummaryProps) => mockSummary(props) }));

beforeEach(() => mockSummary.mockClear());

it('công ty chưa bật Trợ lý: chat không có tóm tắt', async () => {
  mockEnabled = false;
  const { result } = renderHook(() => useUnreadSummary());
  await act(async () => undefined);
  expect(result.current).toBeUndefined();
});

it('đã bật Trợ lý: tóm tắt theo khoá chat.unread.summary, chỉ hiện khi đã có kết quả', async () => {
  mockEnabled = true;
  const { result } = renderHook(() => useUnreadSummary());
  await waitFor(() => expect(result.current).toBeDefined());
  const notes = [{ at: '2026-12-01T01:00:00.000Z', by: 'Người dùng', text: 'Tin số 1' }];
  const onOpenNote = jest.fn();
  render(<div>{result.current?.({ subject: 'Phòng Kế toán', notes, onOpenNote })}</div>);
  expect(mockSummary).toHaveBeenCalledWith({
    summary: { key: 'chat.unread.summary', title: 'Tóm tắt tin chưa đọc', minChars: 800 },
    subject: 'Phòng Kế toán',
    notes,
    onOpenNote,
    onlyWhenReady: true,
  });
});
