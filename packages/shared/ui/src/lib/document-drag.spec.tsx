import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DesktopHost } from './desktop-assistant/desktop-bridge';
import { documentDragProps, documentFromDrop, ensureDocumentDragBridge, resetDocumentDragForTest, useDocumentDrop } from './document-drag';
import { DOCUMENT_DRAG_MIME } from './document-drag-payload';

const P = '11111111-1111-4111-8111-111111111111';
const D = '22222222-2222-4222-8222-222222222222';
const PAYLOAD = `ep-doc:${P}:${D}`;

/** Bộ dữ liệu kéo thả tối giản (jsdom không có DataTransfer). */
function transfer(init: { data?: Record<string, string>; files?: File[]; types?: string[] } = {}) {
  const data = { ...(init.data ?? {}) };
  return {
    types: init.types ?? [...Object.keys(data), ...(init.files?.length ? ['Files'] : [])],
    files: init.files ?? [],
    effectAllowed: 'all',
    dropEffect: 'none',
    setData: (type: string, value: string) => {
      data[type] = value;
    },
    getData: (type: string) => data[type] ?? '',
    data,
  };
}

function fakeHost() {
  const listeners = new Set<(event: { data: unknown }) => void>();
  const host: DesktopHost & { sent: unknown[]; emit: (data: unknown) => void } = {
    sent: [],
    postMessage(message) {
      this.sent.push(message);
    },
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
    emit: (data) => listeners.forEach((listener) => listener({ data })),
  };
  return host;
}

function Zone(props: { documents?: boolean; disabled?: boolean; onFiles: (files: File[]) => void; onDocument: (document: unknown) => void }) {
  const drop = useDocumentDrop(props);
  return (
    <div data-testid="zone" {...drop.handlers}>
      {drop.over ? <span>Thả để đính kèm</span> : null}
    </div>
  );
}

beforeEach(() => resetDocumentDragForTest());
afterEach(() => {
  cleanup();
  delete (window as unknown as { chrome?: unknown }).chrome;
});

describe('nguồn kéo: documentDragProps', () => {
  it('gắn chuỗi ep-doc vào text/plain, thông tin hiển thị vào MIME riêng, và cho kéo', () => {
    const props = documentDragProps({ projectId: P, documentId: D, name: 'Hợp đồng.pdf', contentType: 'application/pdf', sizeBytes: 10 });
    expect(props.draggable).toBe(true);
    const dt = transfer();
    props.onDragStart?.({ dataTransfer: dt, currentTarget: document.createElement('div') } as never);
    expect(dt.data['text/plain']).toBe(PAYLOAD);
    expect(JSON.parse(dt.data[DOCUMENT_DRAG_MIME] ?? '{}')).toMatchObject({ name: 'Hợp đồng.pdf', sizeBytes: 10 });
    expect(dt.effectAllowed).toBe('copy');
  });

  it('không có tài liệu hợp lệ (chưa tải xong, id lỗi) thì không kéo được', () => {
    expect(documentDragProps(null)).toEqual({});
    expect(documentDragProps({ projectId: 'x', documentId: D })).toEqual({});
  });

  it('trong trợ lý: báo app khi bắt đầu kéo và khi kết thúc', () => {
    const host = fakeHost();
    (window as unknown as { chrome: unknown }).chrome = { webview: host };
    const target = document.createElement('div');
    documentDragProps({ projectId: P, documentId: D })?.onDragStart?.({ dataTransfer: transfer(), currentTarget: target } as never);
    expect(host.sent).toEqual([{ type: 'doc-drag', payload: PAYLOAD }]);
    target.dispatchEvent(new Event('dragend'));
    expect(host.sent).toEqual([
      { type: 'doc-drag', payload: PAYLOAD },
      { type: 'doc-drag', payload: null },
    ]);
  });

  it('sự kiện React mất currentTarget sau khi xử lý: dragend vẫn báo kết thúc đúng MỘT lần và gỡ trình nghe', () => {
    const host = fakeHost();
    (window as unknown as { chrome: unknown }).chrome = { webview: host };
    const target = document.createElement('div');
    const event = { dataTransfer: transfer(), currentTarget: target as HTMLElement | null };
    documentDragProps({ projectId: P, documentId: D })?.onDragStart?.(event as never);
    // React đặt lại `currentTarget = null` sau khi gọi xong trình xử lý.
    event.currentTarget = null;
    expect(() => target.dispatchEvent(new Event('dragend'))).not.toThrow();
    target.dispatchEvent(new Event('dragend'));
    expect(host.sent.filter((message) => (message as { payload: unknown }).payload === null)).toHaveLength(1);
  });
});

describe('vùng nhận: useDocumentDrop', () => {
  it('thả tệp từ Windows: gọi onFiles và tắt chỉ báo', () => {
    const onFiles = jest.fn();
    render(<Zone onFiles={onFiles} onDocument={jest.fn()} />);
    const zone = screen.getByTestId('zone');
    const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });
    const dt = transfer({ files: [file] });
    fireEvent.dragEnter(zone, { dataTransfer: dt });
    fireEvent.dragOver(zone, { dataTransfer: dt });
    expect(screen.getByText('Thả để đính kèm')).toBeTruthy();
    fireEvent.drop(zone, { dataTransfer: dt });
    expect(onFiles).toHaveBeenCalledWith([file]);
    expect(screen.queryByText('Thả để đính kèm')).toBeNull();
  });

  it('thả tài liệu (có MIME riêng): gọi onDocument kèm tên/loại đã gắn', () => {
    const onDocument = jest.fn();
    render(<Zone onFiles={jest.fn()} onDocument={onDocument} />);
    const zone = screen.getByTestId('zone');
    const dt = transfer({ data: { 'text/plain': PAYLOAD, [DOCUMENT_DRAG_MIME]: JSON.stringify({ name: 'Bản vẽ.pdf', contentType: 'application/pdf', sizeBytes: 5 }) } });
    fireEvent.dragOver(zone, { dataTransfer: dt });
    expect(screen.getByText('Thả để đính kèm')).toBeTruthy();
    fireEvent.drop(zone, { dataTransfer: dt });
    expect(onDocument).toHaveBeenCalledWith({ projectId: P, documentId: D, name: 'Bản vẽ.pdf', contentType: 'application/pdf', sizeBytes: 5 });
  });

  it('chữ thường (bôi đen rồi kéo) hoặc chuỗi lạ thì không nhận, không bật chỉ báo', () => {
    const onDocument = jest.fn();
    const onFiles = jest.fn();
    render(<Zone onFiles={onFiles} onDocument={onDocument} />);
    const zone = screen.getByTestId('zone');
    const dt = transfer({ data: { 'text/plain': 'xin chào' } });
    fireEvent.dragOver(zone, { dataTransfer: dt });
    expect(screen.queryByText('Thả để đính kèm')).toBeNull();
    fireEvent.drop(zone, { dataTransfer: dt });
    expect(onDocument).not.toHaveBeenCalled();
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('đang tắt (disabled) hoặc vùng chỉ nhận tệp (documents=false): bỏ qua tài liệu', () => {
    const onDocument = jest.fn();
    const dt = transfer({ data: { 'text/plain': PAYLOAD, [DOCUMENT_DRAG_MIME]: '{}' } });
    const { rerender } = render(<Zone disabled onFiles={jest.fn()} onDocument={onDocument} />);
    fireEvent.dragOver(screen.getByTestId('zone'), { dataTransfer: dt });
    fireEvent.drop(screen.getByTestId('zone'), { dataTransfer: dt });
    rerender(<Zone documents={false} onFiles={jest.fn()} onDocument={onDocument} />);
    fireEvent.dragOver(screen.getByTestId('zone'), { dataTransfer: dt });
    expect(screen.queryByText('Thả để đính kèm')).toBeNull();
    fireEvent.drop(screen.getByTestId('zone'), { dataTransfer: dt });
    expect(onDocument).not.toHaveBeenCalled();
  });

  it('rời vùng thì tắt chỉ báo; rời qua phần tử con không nhấp nháy (đếm vào/ra)', () => {
    render(<Zone onFiles={jest.fn()} onDocument={jest.fn()} />);
    const zone = screen.getByTestId('zone');
    const dt = transfer({ files: [new File(['x'], 'a.pdf')] });
    fireEvent.dragEnter(zone, { dataTransfer: dt });
    fireEvent.dragEnter(zone, { dataTransfer: dt });
    fireEvent.dragLeave(zone, { dataTransfer: dt });
    expect(screen.getByText('Thả để đính kèm')).toBeTruthy();
    fireEvent.dragLeave(zone, { dataTransfer: dt });
    expect(screen.queryByText('Thả để đính kèm')).toBeNull();
  });
});

describe('cầu nối trợ lý: tài liệu kéo từ trang bên kia', () => {
  it('app báo doc-drag thì vùng nhận hiện chỉ báo và nhận tài liệu dù WebView2 không đưa dữ liệu qua; hết kéo thì tắt', () => {
    const host = fakeHost();
    (window as unknown as { chrome: unknown }).chrome = { webview: host };
    const onDocument = jest.fn();
    render(<Zone onFiles={jest.fn()} onDocument={onDocument} />);
    const zone = screen.getByTestId('zone');
    // Không có dữ liệu kéo nào (WebView2 không chuyển qua), chỉ có tin của app.
    act(() => host.emit({ type: 'doc-drag', payload: PAYLOAD }));
    fireEvent.dragOver(zone, { dataTransfer: transfer({ types: [] }) });
    expect(screen.getByText('Thả để đính kèm')).toBeTruthy();
    fireEvent.drop(zone, { dataTransfer: transfer({ types: [] }) });
    expect(onDocument).toHaveBeenCalledWith({ projectId: P, documentId: D });
    // Lượt kéo kết thúc ở nơi khác (Esc): app báo null, chỉ báo tắt.
    fireEvent.dragOver(zone, { dataTransfer: transfer({ types: [] }) });
    act(() => host.emit({ type: 'doc-drag', payload: null }));
    expect(screen.queryByText('Thả để đính kèm')).toBeNull();
  });

  it('bỏ qua tin lạ: chuỗi sai, loại khác; nhận cả tin dạng chuỗi JSON', () => {
    const host = fakeHost();
    ensureDocumentDragBridge(host);
    act(() => host.emit({ type: 'doc-drag', payload: 'http://evil' }));
    expect(documentFromDrop(null)).toBeNull();
    act(() => host.emit(JSON.stringify({ type: 'doc-drag', payload: PAYLOAD })));
    expect(documentFromDrop(null)).toEqual({ projectId: P, documentId: D });
    act(() => host.emit({ type: 'visibility', visible: true }));
    expect(documentFromDrop(null)).toEqual({ projectId: P, documentId: D });
  });
});
