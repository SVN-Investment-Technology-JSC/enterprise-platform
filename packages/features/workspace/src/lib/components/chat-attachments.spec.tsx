/** @jest-environment jsdom */
import { resetDocumentDragForTest } from '@enterprise-platform/shared-ui';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChatAttachments, UNKNOWN_ATTACHMENT_NAME } from './chat-attachments';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';

function dataTransfer() {
  const data = new Map<string, string>();
  return { effectAllowed: '', setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? '', data };
}

afterEach(() => {
  cleanup();
  resetDocumentDragForTest();
  delete (window as unknown as { chrome?: unknown }).chrome;
});

describe('ChatAttachments: tệp đính kèm của trao đổi công việc', () => {
  it('tài liệu của dự án kéo được sang ô chat: gắn chuỗi ep-doc và báo trợ lý máy tính (doc-drag)', () => {
    const postMessage = jest.fn();
    (window as unknown as { chrome: unknown }).chrome = { webview: { postMessage, addEventListener: jest.fn(), removeEventListener: jest.fn() } };
    render(<ChatAttachments names={['Bien-ban.pdf']} documentIds={[DOC]} projectId={PROJECT} />);
    const chip = screen.getByText('Bien-ban.pdf').closest('p') as HTMLElement;
    expect(chip.getAttribute('draggable')).toBe('true');
    const transfer = dataTransfer();
    fireEvent.dragStart(chip, { dataTransfer: transfer });
    expect(transfer.data.get('text/plain')).toBe(`ep-doc:${PROJECT}:${DOC}`);
    expect(postMessage).toHaveBeenCalledWith({ type: 'doc-drag', payload: `ep-doc:${PROJECT}:${DOC}` });
    fireEvent.dragEnd(chip);
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'doc-drag', payload: null });
  });

  it('không có id / dự án, hoặc tài liệu không còn: chỉ là nhãn, không kéo được', () => {
    render(
      <>
        <ChatAttachments names={['a.pdf']} />
        <ChatAttachments names={['b.pdf']} documentIds={[DOC]} />
        <ChatAttachments names={[UNKNOWN_ATTACHMENT_NAME]} documentIds={[DOC]} projectId={PROJECT} />
      </>,
    );
    for (const name of ['a.pdf', 'b.pdf', UNKNOWN_ATTACHMENT_NAME]) {
      expect((screen.getByText(name).closest('p') as HTMLElement).getAttribute('draggable')).toBeNull();
    }
  });
});
