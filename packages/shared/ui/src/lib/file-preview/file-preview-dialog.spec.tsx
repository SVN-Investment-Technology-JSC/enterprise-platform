import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Workbook } from 'exceljs';
import { useState } from 'react';
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from 'util';
import { renderAsync } from 'docx-preview';
import { FilePreviewDialog, useFilePreview, type PreviewFile } from './file-preview-dialog';

jest.mock('docx-preview', () => ({ renderAsync: jest.fn().mockResolvedValue(undefined) }));

const ticketFor = jest.fn<Promise<{ downloadUrl: string; expiresInSeconds: number; fileName: string; contentType: string }>, [string, string]>();
const docx = renderAsync as jest.MockedFunction<typeof renderAsync>;

// jsdom không có sẵn TextDecoder/TextEncoder; trình duyệt thật thì có.
if (typeof globalThis.TextDecoder === 'undefined') {
  Object.assign(globalThis, { TextDecoder: NodeTextDecoder, TextEncoder: NodeTextEncoder });
}

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MB = 1024 * 1024;

function file(patch: Partial<PreviewFile> & { id: string; fileName: string; contentType: string }): PreviewFile {
  return { instanceId: 'inst-1', downloadUrl: `https://kho.test/download/${patch.id}`, ...patch };
}

/** Server trả phiếu đúng theo tệp đang hỏi. */
function serveTickets() {
  ticketFor.mockImplementation(async (_instanceId, attachmentId) => ({
    downloadUrl: `https://kho.test/preview/${attachmentId}`,
    expiresInSeconds: 300,
    fileName: lastFiles.find((item) => item.id === attachmentId)?.fileName ?? 'x',
    contentType: lastFiles.find((item) => item.id === attachmentId)?.contentType ?? 'application/octet-stream',
  }));
}

let lastFiles: readonly PreviewFile[] = [];

/** fetch giả trả đúng các byte này (không có `body` nên đi đường arrayBuffer). */
function serveBytes(bytes: Uint8Array, headers: Record<string, string> = {}) {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    body: null,
    arrayBuffer: async () => buffer,
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

async function xlsxBytes(build: (workbook: Workbook) => void): Promise<Uint8Array> {
  const workbook = new Workbook();
  build(workbook);
  return new Uint8Array((await workbook.xlsx.writeBuffer()) as ArrayBuffer);
}

/** Dựng khung điều khiển được, như `useFilePreview` nhưng lộ ra onClose/onIndexChange để kiểm. */
function open(files: readonly PreviewFile[], startIndex = 0) {
  lastFiles = files;
  const onClose = jest.fn();
  function Harness() {
    const [index, setIndex] = useState(startIndex);
    return <FilePreviewDialog files={files} index={index} onIndexChange={setIndex} onClose={onClose} resolveTicket={(target) => ticketFor(String(target['instanceId']), target.id)} />;
  }
  render(<Harness />);
  return { onClose };
}

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
  document.body.style.overflow = '';
});

describe('FilePreviewDialog', () => {
  it('PDF: nhúng bằng iframe qua URL xem trước tươi, có tiêu đề, nút Tải về giữ như cũ, không có liên kết sang tab mới', async () => {
    serveTickets();
    const pdf = file({ id: 'a-1', fileName: 'Hoa-don-MBA-HP4.pdf', contentType: 'application/pdf', sizeBytes: 2 * MB });
    open([pdf]);

    const dialog = screen.getByRole('dialog', { name: 'Xem trước Hoa-don-MBA-HP4.pdf' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const frame = await waitFor(() => {
      const found = dialog.querySelector('iframe');
      expect(found).toBeTruthy();
      return found as HTMLIFrameElement;
    });
    expect(frame.getAttribute('src')).toBe('https://kho.test/preview/a-1');
    expect(ticketFor).toHaveBeenCalledWith('inst-1', 'a-1');

    const download = within(dialog).getByRole('link', { name: 'Tải về' });
    expect(download.getAttribute('href')).toBe('https://kho.test/download/a-1');
    expect(download.getAttribute('download')).toBe('Hoa-don-MBA-HP4.pdf');
    expect(dialog.querySelector('a[target="_blank"]')).toBeNull();
    expect(within(dialog).getByText('2 MB')).toBeTruthy();
  });

  it('ảnh, video, âm thanh: hiện bằng thẻ gốc của trình duyệt', async () => {
    serveTickets();
    const files = [
      file({ id: 'i-1', fileName: 'hien-truong.png', contentType: 'image/png' }),
      file({ id: 'v-1', fileName: 'clip.mp4', contentType: 'video/mp4' }),
      file({ id: 'm-1', fileName: 'ghi-am.mp3', contentType: 'audio/mpeg' }),
    ];
    open(files);
    expect((await screen.findByAltText('hien-truong.png')).getAttribute('src')).toBe('https://kho.test/preview/i-1');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    const video = await waitFor(() => {
      const found = document.querySelector('video');
      expect(found).toBeTruthy();
      return found as HTMLVideoElement;
    });
    expect(video.getAttribute('src')).toBe('https://kho.test/preview/v-1');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(document.querySelector('audio')?.getAttribute('src')).toBe('https://kho.test/preview/m-1'));
  });

  it('ảnh hỏng thì báo lỗi và gợi ý tải về', async () => {
    serveTickets();
    open([file({ id: 'i-1', fileName: 'hong.png', contentType: 'image/png' })]);
    fireEvent.error(await screen.findByAltText('hong.png'));
    expect((await screen.findByRole('alert')).textContent).toContain('tải về');
  });

  it('Excel: dựng bảng, giữ ô gộp, định dạng số; chuyển sheet bằng tab ở dưới', async () => {
    serveTickets();
    serveBytes(
      await xlsxBytes((workbook) => {
        const quote = workbook.addWorksheet('Báo giá');
        quote.getCell('A1').value = 'ĐỀ NGHỊ THANH TOÁN';
        quote.mergeCells('A1:C1');
        quote.getRow(2).values = ['Phân tích mẫu dầu', 4, 1250000];
        quote.getCell('C2').numFmt = '#,##0';
        workbook.addWorksheet('Chi tiết').getCell('A1').value = 'Trang chi tiết';
      }),
    );
    open([file({ id: 'x-1', fileName: 'Thanh toán.xlsx', contentType: XLSX, sizeBytes: 9000 })]);

    const table = await screen.findByRole('table', { name: 'Báo giá' });
    expect(screen.getByText('ĐỀ NGHỊ THANH TOÁN').getAttribute('colspan')).toBe('3');
    expect(screen.getByText('1.250.000').style.textAlign).toBe('right');
    expect(table.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(globalThis.fetch).toHaveBeenCalledWith('https://kho.test/preview/x-1', expect.anything());

    fireEvent.click(screen.getByRole('tab', { name: 'Chi tiết' }));
    expect(await screen.findByRole('table', { name: 'Chi tiết' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Chi tiết' }).getAttribute('aria-selected')).toBe('true');
  });

  it('CSV: thành bảng, nhận dấu chấm phẩy và tiếng Việt', async () => {
    serveTickets();
    serveBytes(new TextEncoder().encode('Vật tư;Số lượng\nDầu MBA;12\n'));
    open([file({ id: 'c-1', fileName: 'bang-ke.csv', contentType: 'text/csv' })]);
    expect(await screen.findByText('Dầu MBA')).toBeTruthy();
    expect(screen.getByText('Số lượng')).toBeTruthy();
  });

  it('văn bản thuần: hiện chữ; tệp dài chỉ hiện phần đầu kèm ghi chú', async () => {
    serveTickets();
    serveBytes(new TextEncoder().encode('Dòng một\nDòng hai'));
    open([file({ id: 't-1', fileName: 'ghi-chu.txt', contentType: 'text/plain' })]);
    expect((await screen.findByText(/Dòng một/)).tagName).toBe('PRE');
  });

  it('văn bản quá dài: chỉ hiện 1 MB đầu kèm ghi chú tải về', async () => {
    serveTickets();
    serveBytes(new TextEncoder().encode('a'.repeat(1.5 * MB)));
    open([file({ id: 't-2', fileName: 'nhat-ky.log', contentType: 'text/plain' })]);
    expect((await screen.findByRole('note')).textContent).toContain('1 MB đầu');
    expect(document.querySelector('pre')?.textContent).toHaveLength(MB);
  });

  it('Word: tải tệp về trình duyệt rồi dựng bằng docx-preview', async () => {
    serveTickets();
    const fetchMock = serveBytes(new Uint8Array([0x50, 0x4b, 3, 4]));
    open([file({ id: 'd-1', fileName: 'hop-dong.docx', contentType: DOCX, sizeBytes: 3000 })]);
    await waitFor(() => expect(docx).toHaveBeenCalledTimes(1));
    expect(docx.mock.calls[0][0]).toBeInstanceOf(Blob);
    expect(fetchMock).toHaveBeenCalledWith('https://kho.test/preview/d-1', expect.anything());
  });

  it('Excel đời cũ (.xls): báo rõ, có nút tải về, không xin URL, không chuyển trang', () => {
    serveTickets();
    const fetchMock = serveBytes(new Uint8Array());
    open([file({ id: 'o-1', fileName: 'cu.xls', contentType: 'application/vnd.ms-excel' })]);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('.xls');
    expect(screen.getByRole('link', { name: 'Tải tệp về' }).getAttribute('href')).toBe('https://kho.test/download/o-1');
    expect(ticketFor).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('tệp lạ (zip, không rõ loại): báo không xem trước được', () => {
    serveTickets();
    open([file({ id: 'z-1', fileName: 'goi.zip', contentType: 'application/zip' })]);
    expect(screen.getByRole('alert').textContent).toContain('.zip');
    expect(ticketFor).not.toHaveBeenCalled();
  });

  it('tệp quá lớn so với trần dựng trong trình duyệt: báo và gợi ý tải về, không tải tệp', () => {
    serveTickets();
    const fetchMock = serveBytes(new Uint8Array());
    open([file({ id: 'b-1', fileName: 'rat-lon.xlsx', contentType: XLSX, sizeBytes: 40 * MB })]);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('15 MB');
    expect(alert.textContent).toContain('tải về');
    expect(ticketFor).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('dung lượng khai thấp nhưng tệp thật quá lớn (content-length): vẫn chặn trước khi đọc', async () => {
    serveTickets();
    serveBytes(new Uint8Array(4), { 'content-length': String(20 * MB) });
    open([file({ id: 'b-2', fileName: 'khai-sai.xlsx', contentType: XLSX, sizeBytes: 100 })]);
    expect((await screen.findByRole('alert')).textContent).toContain('15 MB');
  });

  it('.xlsx hỏng (không phải zip) báo lỗi chứ không treo', async () => {
    serveTickets();
    serveBytes(new TextEncoder().encode('khong phai zip'));
    open([file({ id: 'x-2', fileName: 'hong.xlsx', contentType: XLSX })]);
    expect((await screen.findByRole('alert')).textContent).toContain('.xlsx');
  });

  it('có trạng thái đang mở, rồi lỗi từ server hiện đúng lời báo', async () => {
    let reject: (error: Error) => void = () => undefined;
    ticketFor.mockImplementation(() => new Promise((_resolve, fail) => (reject = fail)));
    open([file({ id: 'e-1', fileName: 'a.pdf', contentType: 'application/pdf', downloadUrl: undefined })]);
    expect(screen.getByRole('status').textContent).toBe('Đang mở…');
    await act(async () => reject(new Error('Bạn không có mặt trong hồ sơ này.')));
    expect((await screen.findByRole('alert')).textContent).toBe('Bạn không có mặt trong hồ sơ này.');
    expect(screen.queryByRole('link', { name: 'Tải về' })).toBeNull();
  });

  describe('chuyển tệp, đóng khung, bàn phím', () => {
    const files = [
      file({ id: 'n-1', fileName: 'mot.pdf', contentType: 'application/pdf' }),
      file({ id: 'n-2', fileName: 'hai.png', contentType: 'image/png' }),
      file({ id: 'n-3', fileName: 'ba.txt', contentType: 'text/plain' }),
    ];

    it('mũi tên phải/trái chuyển tệp trong cùng danh sách, đứng yên ở đầu và cuối', async () => {
      serveTickets();
      serveBytes(new TextEncoder().encode('ba'));
      open(files);
      expect(screen.getByText('1 / 3')).toBeTruthy();
      expect((screen.getByRole('button', { name: 'Tệp trước' }) as HTMLButtonElement).disabled).toBe(true);

      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      expect(screen.getByText('1 / 3')).toBeTruthy();

      fireEvent.keyDown(window, { key: 'ArrowRight' });
      expect(screen.getByText('2 / 3')).toBeTruthy();
      expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Xem trước hai.png');
      expect(await screen.findByAltText('hai.png')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Tệp sau' }));
      expect(screen.getByText('3 / 3')).toBeTruthy();
      expect((screen.getByRole('button', { name: 'Tệp sau' }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      expect(screen.getByText('3 / 3')).toBeTruthy();
      expect((await screen.findByText('ba')).tagName).toBe('PRE');

      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      expect(screen.getByText('2 / 3')).toBeTruthy();
    });

    it('phím mũi tên trong video/ô nhập dành cho chính nó, không chuyển tệp', async () => {
      serveTickets();
      open([file({ id: 'v-1', fileName: 'clip.mp4', contentType: 'video/mp4' }), files[0]]);
      const video = await waitFor(() => {
        const found = document.querySelector('video');
        expect(found).toBeTruthy();
        return found as HTMLVideoElement;
      });
      fireEvent.keyDown(video, { key: 'ArrowRight' });
      expect(screen.getByText('1 / 2')).toBeTruthy();
    });

    it('một tệp thì không hiện bộ đếm và nút chuyển', () => {
      serveTickets();
      open([files[0]]);
      expect(screen.queryByRole('button', { name: 'Tệp sau' })).toBeNull();
    });

    it('Esc, nút X và bấm ra ngoài đều đóng; bấm trong khung thì không', () => {
      serveTickets();
      const { onClose } = open([files[0]]);
      fireEvent.mouseDown(screen.getByRole('dialog'));
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.mouseDown(screen.getByRole('dialog').parentElement as HTMLElement);
      expect(onClose).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole('button', { name: 'Đóng xem trước' }));
      expect(onClose).toHaveBeenCalledTimes(2);

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(3);
    });

    it('Esc không lan sang cửa sổ cha nghe Esc (drawer/popup đang mở phía sau)', () => {
      serveTickets();
      const parentListener = jest.fn();
      window.addEventListener('keydown', parentListener);
      open([files[0]]);
      fireEvent.keyDown(window, { key: 'Escape' });
      window.removeEventListener('keydown', parentListener);
      expect(parentListener).not.toHaveBeenCalled();
    });

    it('khoá cuộn trang khi mở, trả lại khi đóng; tiêu điểm vào khung', () => {
      serveTickets();
      const trigger = document.createElement('button');
      document.body.appendChild(trigger);
      trigger.focus();
      document.body.style.overflow = 'auto';
      lastFiles = [files[0]];
      const { unmount } = render(<FilePreviewDialog files={[files[0]]} index={0} onIndexChange={jest.fn()} onClose={jest.fn()} resolveTicket={(target) => ticketFor(String(target['instanceId']), target.id)} />);
      expect(document.body.style.overflow).toBe('hidden');
      expect(document.activeElement).toBe(screen.getByRole('dialog'));
      unmount();
      expect(document.body.style.overflow).toBe('auto');
      expect(document.activeElement).toBe(trigger);
      trigger.remove();
    });
  });
});

describe('FilePreviewDialog: nút Tải về tự xin URL (onDownload)', () => {
  it('tệp chưa có downloadUrl nhưng có onDownload: vẫn có nút Tải về và bấm thì gọi đúng tệp', async () => {
    serveTickets();
    const pdf = file({ id: 'd-1', fileName: 'bao-cao.pdf', contentType: 'application/pdf', downloadUrl: undefined });
    lastFiles = [pdf];
    const onDownload = jest.fn();
    render(
      <FilePreviewDialog
        files={[pdf]}
        index={0}
        onIndexChange={jest.fn()}
        onClose={jest.fn()}
        resolveTicket={(target) => ticketFor(String(target['instanceId']), target.id)}
        onDownload={onDownload}
      />,
    );
    const button = within(screen.getByRole('dialog')).getByRole('button', { name: 'Tải về' });
    fireEvent.click(button);
    expect(onDownload).toHaveBeenCalledWith(expect.objectContaining({ id: 'd-1', fileName: 'bao-cao.pdf' }));
  });
});

describe('FilePreviewDialog: thu phóng và toàn màn hình', () => {
  const textFile = () => file({ id: 'z-1', fileName: 'ghi-chu.txt', contentType: 'text/plain' });

  it('văn bản/bảng tính có nhóm Thu phóng: phóng to, thu nhỏ, về 100%, phím + - 0; PDF thì không có', async () => {
    serveTickets();
    serveBytes(new TextEncoder().encode('xin chào'));
    open([textFile()]);
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByText('xin chào');
    const group = await within(dialog).findByRole('group', { name: 'Thu phóng' });
    expect(within(group).getByRole('button', { name: 'Về 100%' }).textContent).toBe('100%');
    fireEvent.click(within(group).getByRole('button', { name: 'Phóng to' }));
    expect(within(group).getByRole('button', { name: 'Về 100%' }).textContent).toBe('110%');
    fireEvent.click(within(group).getByRole('button', { name: 'Thu nhỏ' }));
    fireEvent.click(within(group).getByRole('button', { name: 'Thu nhỏ' }));
    expect(within(group).getByRole('button', { name: 'Về 100%' }).textContent).toBe('90%');
    expect((dialog.querySelector('pre')?.parentElement as HTMLElement).style.zoom).toBe('0.9');
    fireEvent.keyDown(window, { key: '0' });
    expect(within(group).getByRole('button', { name: 'Về 100%' }).textContent).toBe('100%');
    fireEvent.keyDown(window, { key: '+' });
    expect(within(group).getByRole('button', { name: 'Về 100%' }).textContent).toBe('110%');
  });

  it('PDF dùng thanh công cụ của trình xem PDF nên không có nhóm Thu phóng', async () => {
    serveTickets();
    open([file({ id: 'z-2', fileName: 'a.pdf', contentType: 'application/pdf' })]);
    await waitFor(() => expect(document.querySelector('iframe')).toBeTruthy());
    expect(screen.queryByRole('group', { name: 'Thu phóng' })).toBeNull();
  });

  it('nút Toàn màn hình mở rộng khung phủ kín rồi thu lại', async () => {
    serveTickets();
    serveBytes(new TextEncoder().encode('xin chào'));
    open([textFile()]);
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).not.toContain('panelMax');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Toàn màn hình' }));
    expect(dialog.className).toContain('panelMax');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thu nhỏ khung' }));
    expect(dialog.className).not.toContain('panelMax');
  });
});

describe('PDF/ảnh/video xem bằng URL blob đúng loại (không để iframe nạp thẳng URL kho rồi thành tải xuống)', () => {
  const created: Blob[] = [];
  const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  let revoke: jest.Mock;

  beforeEach(() => {
    created.length = 0;
    revoke = jest.fn();
    URL.createObjectURL = jest.fn((blob: Blob) => {
      created.push(blob);
      return `blob:http://localhost/${created.length}`;
    }) as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = revoke as unknown as typeof URL.revokeObjectURL;
  });

  afterEach(() => {
    URL.createObjectURL = original.create;
    URL.revokeObjectURL = original.revoke;
    delete (window as unknown as { chrome?: unknown }).chrome;
  });

  async function frameSrc(): Promise<string | null> {
    return waitFor(() => {
      const found = document.querySelector('iframe');
      expect(found).toBeTruthy();
      return (found as HTMLIFrameElement).getAttribute('src');
    });
  }

  it('PDF lưu với loại application/octet-stream: tải bytes rồi xem bằng blob application/pdf; đóng thì thu hồi URL', async () => {
    serveTickets();
    const fetchMock = serveBytes(new TextEncoder().encode('%PDF-1.7 ...'));
    open([file({ id: 'p-1', fileName: 'Bao-gia.pdf', contentType: 'application/octet-stream', sizeBytes: 1200 })]);
    expect(await frameSrc()).toBe('blob:http://localhost/1');
    expect(fetchMock).toHaveBeenCalledWith('https://kho.test/preview/p-1', expect.anything());
    expect(created[0].type).toBe('application/pdf');
    cleanup();
    expect(revoke).toHaveBeenCalledWith('blob:http://localhost/1');
  });

  it('ảnh và video: blob mang loại theo đuôi tệp, không bao giờ octet-stream', async () => {
    serveTickets();
    serveBytes(new Uint8Array([1, 2, 3]));
    open([
      file({ id: 'i-9', fileName: 'anh.JPG', contentType: 'application/octet-stream' }),
      file({ id: 'v-9', fileName: 'clip.webm', contentType: '' }),
    ]);
    expect((await screen.findByAltText('anh.JPG')).getAttribute('src')).toBe('blob:http://localhost/1');
    expect(created[0].type).toBe('image/jpeg');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(document.querySelector('video')?.getAttribute('src')).toBe('blob:http://localhost/2'));
    expect(created[1].type).toBe('video/webm');
    // Chuyển tệp thì URL của tệp trước được thu hồi.
    expect(revoke).toHaveBeenCalledWith('blob:http://localhost/1');
  });

  it('tệp lớn hơn trần: dùng thẳng URL kho như trước, không tải cả tệp về bộ nhớ', async () => {
    serveTickets();
    const fetchMock = serveBytes(new Uint8Array([1]));
    open([file({ id: 'p-2', fileName: 'ban-ve.pdf', contentType: 'application/pdf', sizeBytes: 500 * MB })]);
    expect(await frameSrc()).toBe('https://kho.test/preview/p-2');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('không tải được bytes: ngoài trợ lý thì dùng thẳng URL kho như trước', async () => {
    serveTickets();
    globalThis.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch;
    open([file({ id: 'p-3', fileName: 'a.pdf', contentType: 'application/pdf' })]);
    expect(await frameSrc()).toBe('https://kho.test/preview/p-3');
  });

  it('trong trợ lý máy tính: PDF không tải được thì báo lỗi + nút Tải về (không nạp thẳng gây hộp Lưu), và ghi nhật ký của app', async () => {
    const postMessage = jest.fn();
    (window as unknown as { chrome: unknown }).chrome = { webview: { postMessage, addEventListener: jest.fn(), removeEventListener: jest.fn() } };
    serveTickets();
    globalThis.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch;
    open([file({ id: 'p-4', fileName: 'Hop-dong-mat.pdf', contentType: 'application/pdf' })]);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('tải về');
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getAllByRole('link', { name: /Tải/ }).length).toBeGreaterThan(0);
    const log = postMessage.mock.calls.map(([message]) => message).find((message) => message.type === 'log');
    expect(log).toMatchObject({ type: 'log', level: 'warn' });
    expect(log.message).toContain('.pdf');
    expect(log.message).toContain('Failed to fetch');
    // Không lộ tên tệp hay URL ký vào nhật ký.
    expect(log.message).not.toContain('Hop-dong-mat');
    expect(log.message).not.toContain('kho.test');
  });
});

describe('trình xem PDF của trình duyệt bị tắt', () => {
  afterEach(() => {
    delete (navigator as unknown as { pdfViewerEnabled?: boolean }).pdfViewerEnabled;
  });

  it('PDF: báo ngắn kèm nút Tải về, không nhúng iframe (iframe sẽ thành tải xuống ngay khi bấm), không tải bytes', async () => {
    Object.defineProperty(navigator, 'pdfViewerEnabled', { value: false, configurable: true });
    serveTickets();
    const fetchMock = serveBytes(new TextEncoder().encode('%PDF-1.7'));
    open([file({ id: 'p-off', fileName: 'Bao-gia.pdf', contentType: 'application/pdf', sizeBytes: 1200 })]);
    expect((await screen.findByRole('alert')).textContent).toContain('tắt trình xem PDF');
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getAllByRole('link', { name: /Tải/ }).length).toBeGreaterThan(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ảnh vẫn xem bình thường', async () => {
    Object.defineProperty(navigator, 'pdfViewerEnabled', { value: false, configurable: true });
    serveTickets();
    serveBytes(new Uint8Array([1, 2, 3]));
    open([file({ id: 'i-off', fileName: 'anh.png', contentType: 'image/png' })]);
    expect(await screen.findByAltText('anh.png')).toBeTruthy();
  });
});

describe('useFilePreview', () => {
  it('mở đúng tệp được chọn trong danh sách và đóng được', async () => {
    serveTickets();
    const files = [
      file({ id: 'h-1', fileName: 'mot.pdf', contentType: 'application/pdf' }),
      file({ id: 'h-2', fileName: 'hai.png', contentType: 'image/png' }),
    ];
    lastFiles = files;
    function Host() {
      const { preview, openPreview } = useFilePreview((target) => ticketFor(String(target['instanceId']), target.id));
      return (
        <>
          <button type="button" onClick={() => openPreview(files, 'h-2')}>
            Xem hai
          </button>
          {preview}
        </>
      );
    }
    render(<Host />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Xem hai' }));
    expect(screen.getByRole('dialog', { name: 'Xem trước hai.png' })).toBeTruthy();
    expect(screen.getByText('2 / 2')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('FilePreviewDialog: tệp Office đời cũ xem qua bản PDF do máy chủ chuyển (convertOffice)', () => {
  const resolvePdf = jest.fn();

  function openOffice(files: readonly PreviewFile[], options: { convertOffice?: boolean } = { convertOffice: true }, onDownload?: (file: PreviewFile) => void) {
    function Host() {
      const { preview, openPreview } = useFilePreview((target) => resolvePdf(target.id), onDownload, options);
      return (
        <>
          <button type="button" onClick={() => openPreview(files, files[0].id)}>
            Mở
          </button>
          {preview}
        </>
      );
    }
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở' }));
  }

  beforeEach(() => resolvePdf.mockReset());

  it('.doc: hiện "Đang chuẩn bị bản xem trước…", xin phiếu PDF rồi dựng như PDF thường (kể cả khi phiếu mang tên gốc)', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    resolvePdf.mockImplementation(() => new Promise((done) => (resolve = done)));
    serveBytes(new TextEncoder().encode('%PDF-1.7'));
    openOffice([file({ id: 'd-1', fileName: 'Báo cáo.doc', contentType: 'application/msword', sizeBytes: 3 * MB })]);

    expect(screen.getByRole('status').textContent).toBe('Đang chuẩn bị bản xem trước…');
    expect(resolvePdf).toHaveBeenCalledWith('d-1');
    await act(async () => resolve({ downloadUrl: 'https://kho.test/pdf/d-1', fileName: 'Báo cáo.doc', contentType: 'application/pdf' }));
    const dialog = screen.getByRole('dialog', { name: 'Xem trước Báo cáo.doc' });
    const frame = await waitFor(() => {
      const found = dialog.querySelector('iframe');
      expect(found).toBeTruthy();
      return found as HTMLIFrameElement;
    });
    expect(frame.getAttribute('src')).toBe('https://kho.test/pdf/d-1');
  });

  it('mọi đuôi chuyển được (.xls .ppt .pptx .odt .ods .odp .rtf) đều mở được, không báo "tải về"', async () => {
    for (const ext of ['xls', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf']) {
      resolvePdf.mockResolvedValue({ downloadUrl: `https://kho.test/pdf/${ext}`, fileName: `a.pdf`, contentType: 'application/pdf' });
      openOffice([file({ id: `f-${ext}`, fileName: `a.${ext}`, contentType: 'application/octet-stream' })]);
      await waitFor(() => expect(document.querySelector('iframe')).toBeTruthy());
      expect(screen.queryByRole('alert')).toBeNull();
      cleanup();
    }
  });

  it('máy chủ báo chưa bật/không chuyển được: hiện lời báo kèm nút Tải về, KHÔNG tự tải', async () => {
    const onDownload = jest.fn();
    resolvePdf.mockRejectedValue(new Error('Máy chủ chưa bật xem trước tệp Office. Hãy tải tệp về để mở.'));
    openOffice([file({ id: 'd-2', fileName: 'cu.ppt', contentType: 'application/vnd.ms-powerpoint' })], { convertOffice: true }, onDownload);
    expect((await screen.findByRole('alert')).textContent).toContain('chưa bật xem trước');
    expect(onDownload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Tải tệp về' }));
    expect(onDownload).toHaveBeenCalledTimes(1);
  });

  it('tệp lớn hơn 20 MB: báo ngay, không xin phiếu', () => {
    openOffice([file({ id: 'd-3', fileName: 'nang.xls', contentType: 'application/vnd.ms-excel', sizeBytes: 21 * MB })]);
    expect(screen.getByRole('alert').textContent).toContain('20 MB');
    expect(resolvePdf).not.toHaveBeenCalled();
  });

  it('không bật convertOffice thì .doc vẫn báo tải về như cũ; docx/xlsx không bị đổi', () => {
    openOffice([file({ id: 'd-4', fileName: 'cu.doc', contentType: 'application/msword' })], {});
    expect(screen.getByRole('alert').textContent).toContain('.doc');
    expect(resolvePdf).not.toHaveBeenCalled();
  });

  it('tệp nén vẫn không xem trước kể cả khi bật convertOffice', () => {
    openOffice([file({ id: 'd-5', fileName: 'goi.zip', contentType: 'application/zip' })]);
    expect(screen.getByRole('alert').textContent).toContain('.zip');
    expect(resolvePdf).not.toHaveBeenCalled();
  });
});
