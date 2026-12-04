/** @jest-environment jsdom */
import type { AssistantSummaryProps } from '@enterprise-platform/feature-module-shell';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ProgressHistoryPanel } from './progress-history-panel';

jest.mock('../workspace-api', () => ({}));
jest.mock('./use-directory', () => ({ useDirectory: () => ({ nameOf: (id: string) => id }) }));
const mockSummary = jest.fn<void, [AssistantSummaryProps]>();
jest.mock('@enterprise-platform/feature-module-shell', () => ({
  AssistantSummary: (props: AssistantSummaryProps) => {
    mockSummary(props);
    return props.notes.map((note, index) => (
      <button key={index} type="button" onClick={() => props.onOpenNote?.(index)}>
        {`căn cứ ${note.text}`}
      </button>
    ));
  },
}));

const item = { id: 't1', progressPercent: 100, status: 'review', updatedAt: '2026-12-04T00:00:00.000Z' } as const;
const request = { at: '2026-12-01T00:00:00.000Z', by: 'sep', text: 'Khảo sát 3 trạm, nộp biên bản' };
const report = (id: string, reportedOn: string, description?: string) => ({ id, reportedOn, reportedBy: 'hoa', percent: 100, description });
const open = async (reports: ReturnType<typeof report>[], asked?: typeof request) => {
  render(
    <>
      <section aria-label="Mô tả công việc" />
      <ProgressHistoryPanel item={item} subject="Khảo sát" request={asked} load={async () => ({ items: reports as never })} />
    </>,
  );
  await screen.findAllByText('100%');
  const { summary, notes } = mockSummary.mock.lastCall?.[0] as AssistantSummaryProps;
  return [summary.key, ...notes.map((note) => note.text)];
};

const scroll = jest.fn();
Element.prototype.scrollIntoView = scroll;
/** Phần tử vừa được cuộn tới. */
const scrolled = () => scroll.mock.contexts.at(-1) as Element | undefined;
afterEach(cleanup);

describe('ProgressHistoryPanel lúc duyệt', () => {
  it('đưa yêu cầu lên dòng đầu; bấm căn cứ cuộn tới đúng chỗ', async () => {
    const reports = [report('r2', '2026-12-04', 'Nộp ảnh'), report('r1', '2026-12-03', 'Đã khảo sát')];
    expect(await open(reports, request)).toEqual(['workspace.result.summary', request.text, 'Đã khảo sát', 'Nộp ảnh']);
    fireEvent.click(screen.getByText(`căn cứ ${request.text}`));
    expect(scrolled()?.getAttribute('aria-label')).toBe('Mô tả công việc');
    fireEvent.click(screen.getByText('căn cứ Đã khảo sát'));
    expect(scrolled()?.textContent).toContain('Đã khảo sát');
  });

  it('báo cáo không có chữ, hoặc không phải lúc duyệt, thì như cũ', async () => {
    expect(await open([report('r1', '2026-12-03')], request)).toEqual(['workspace.task.summary', '']);
    cleanup();
    expect(await open([report('r1', '2026-12-03', 'Đã khảo sát')])).toEqual(['workspace.task.summary', 'Đã khảo sát']);
  });
});
