import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Workbook } from 'exceljs';
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from 'util';
import * as api from '../workspace-api';
import { DocumentPreview, isPreviewable, type PreviewTarget } from './document-preview';

jest.mock('../workspace-api', () => ({
  getDownloadTicket: jest.fn(),
}));

const mocked = api as jest.Mocked<typeof api>;

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const TARGET: PreviewTarget = { documentId: 'doc-1', title: 'Bao_gia_trien_khai_HOWO_SVN_v2.5_5xe_bon.xlsx' };

// jsdom không có sẵn TextDecoder/TextEncoder; trình duyệt thật thì có.
if (typeof globalThis.TextDecoder === 'undefined') {
  Object.assign(globalThis, { TextDecoder: NodeTextDecoder, TextEncoder: NodeTextEncoder });
}

function ticket(contentType: string, fileName: string) {
  mocked.getDownloadTicket.mockResolvedValue({
    downloadUrl: 'https://s3.test/signed',
    expiresInSeconds: 300,
    fileName,
    contentType,
  });
}

/** fetch giả trả đúng các byte này; không có `body` nên đi đường arrayBuffer. */
function serve(bytes: Uint8Array) {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  globalThis.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: null,
    arrayBuffer: async () => buffer,
  }) as unknown as typeof fetch;
}

async function xlsxBytes(build: (workbook: Workbook) => void): Promise<Uint8Array> {
  const workbook = new Workbook();
  build(workbook);
  return new Uint8Array((await workbook.xlsx.writeBuffer()) as ArrayBuffer);
}

function renderPreview(target: PreviewTarget = TARGET) {
  const onClose = jest.fn();
  const onDownload = jest.fn();
  render(<DocumentPreview target={target} onClose={onClose} onDownload={onDownload} />);
  return { onClose, onDownload };
}

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe('isPreviewable', () => {
  it('nhận các loại mới, phân biệt CSV/.xls nhãn ms-excel theo đuôi tệp', () => {
    expect(isPreviewable(XLSX, 'a.xlsx')).toBe(true);
    expect(isPreviewable('text/csv', 'a.csv')).toBe(true);
    expect(isPreviewable('text/plain', 'nhat-ky.log')).toBe(true);
    expect(isPreviewable('video/mp4', 'a.mp4')).toBe(true);
    expect(isPreviewable('application/vnd.ms-excel', 'xuat-tu-windows.csv')).toBe(true);
    expect(isPreviewable('application/octet-stream', 'a.xlsx')).toBe(false);
    expect(isPreviewable('application/zip', 'goi.zip')).toBe(false);
  });

  it('Word/Excel/PowerPoint đời cũ xem được qua bản PDF máy chủ chuyển, theo đuôi tệp', () => {
    expect(isPreviewable('application/vnd.ms-excel', 'cu.xls')).toBe(true);
    expect(isPreviewable('application/msword', 'cu.doc')).toBe(true);
    expect(isPreviewable('application/vnd.ms-powerpoint', 'cu.ppt')).toBe(true);
    expect(isPreviewable('application/vnd.openxmlformats-officedocument.presentationml.presentation', 'a.PPTX')).toBe(true);
    for (const name of ['a.odt', 'a.ods', 'a.odp', 'a.rtf']) expect(isPreviewable('application/octet-stream', name)).toBe(true);
  });
});

describe('DocumentPreview', () => {
  it('Excel: dựng bảng, giữ ô gộp, định dạng số; chuyển sheet bằng tab ở dưới', async () => {
    ticket(XLSX, TARGET.title);
    serve(
      await xlsxBytes((workbook) => {
        const quote = workbook.addWorksheet('Báo giá');
        quote.getCell('A1').value = 'BÁO GIÁ TRIỂN KHAI';
        quote.mergeCells('A1:C1');
        quote.getRow(2).values = ['Xe bồn', 5, 1250000];
        quote.getCell('C2').numFmt = '#,##0';
        workbook.addWorksheet('Chi tiết').getCell('A1').value = 'Trang chi tiết';
      }),
    );
    renderPreview();

    const table = await screen.findByRole('table', { name: 'Báo giá' });
    const title = screen.getByText('BÁO GIÁ TRIỂN KHAI');
    expect(title.getAttribute('colspan')).toBe('3');
    const amount = screen.getByText('1.250.000');
    expect(amount.style.textAlign).toBe('right');
    expect(table.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(mocked.getDownloadTicket).toHaveBeenCalledWith('doc-1', undefined, 'preview');

    fireEvent.click(screen.getByRole('tab', { name: 'Chi tiết' }));
    expect(await screen.findByRole('table', { name: 'Chi tiết' })).toBeTruthy();
    expect(screen.getByText('Trang chi tiết')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Chi tiết' }).getAttribute('aria-selected')).toBe('true');
  });

  it('Excel quá nhiều cột: chỉ hiện 50 cột đầu và ghi chú tải xuống', async () => {
    ticket(XLSX, 'rong.xlsx');
    serve(
      await xlsxBytes((workbook) => {
        const sheet = workbook.addWorksheet('Rộng');
        sheet.getRow(1).values = Array.from({ length: 60 }, (_, index) => `c${index + 1}`);
      }),
    );
    renderPreview();

    const table = await screen.findByRole('table', { name: 'Rộng' });
    expect(table.querySelectorAll('thead th')).toHaveLength(51);
    expect(screen.getByRole('note').textContent).toContain('Chỉ hiển thị 1 dòng × 50 cột đầu (sheet có 1 dòng × 60 cột)');
    expect(screen.getByRole('note').textContent).toContain('tải xuống để xem đầy đủ');
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('Excel quá nhiều dòng: chỉ hiện 2.000 dòng đầu', async () => {
    ticket(XLSX, 'dai.xlsx');
    serve(
      await xlsxBytes((workbook) => {
        const sheet = workbook.addWorksheet('Dài');
        for (let r = 1; r <= 2005; r += 1) sheet.getCell(r, 1).value = r;
      }),
    );
    renderPreview();

    const table = await screen.findByRole('table', { name: 'Dài' });
    expect(table.querySelectorAll('tbody tr')).toHaveLength(2000);
    expect(screen.getByRole('note').textContent).toContain('2.000 dòng × 1 cột đầu (sheet có 2.005 dòng');
  });

  it('tệp vượt trần cỡ xem trước thì báo tải xuống, không xin URL', async () => {
    renderPreview({ ...TARGET, contentType: XLSX, fileName: 'lon.xlsx', sizeBytes: 16 * 1024 * 1024 });
    expect((await screen.findByRole('alert')).textContent).toContain('lớn hơn 15 MB');
    expect(mocked.getDownloadTicket).not.toHaveBeenCalled();
  });

  it('.doc: xin bản PDF (mode=pdf), hiện "Đang chuẩn bị bản xem trước…" rồi nhúng PDF; không tải bytes về trình duyệt', async () => {
    let resolve: (value: Awaited<ReturnType<typeof api.getDownloadTicket>>) => void = () => undefined;
    mocked.getDownloadTicket.mockImplementation(() => new Promise((done) => (resolve = done)));
    const fetchSpy = jest.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    renderPreview({ ...TARGET, versionId: 'v3', title: 'Báo cáo', fileName: 'Báo cáo.doc', contentType: 'application/msword', sizeBytes: 5 * 1024 * 1024 });
    expect(screen.getByRole('status').textContent).toBe('Đang chuẩn bị bản xem trước…');
    expect(mocked.getDownloadTicket).toHaveBeenCalledWith('doc-1', 'v3', 'pdf');
    resolve({ downloadUrl: 'https://s3.test/pdf', expiresInSeconds: 300, fileName: 'Báo cáo.pdf', contentType: 'application/pdf' });
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('src')).toBe('https://s3.test/pdf'));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Office đời cũ lớn hơn 20 MB: báo ngay, không xin bản PDF; máy chủ chưa bật thì hiện đúng lời báo', async () => {
    renderPreview({ ...TARGET, fileName: 'nang.xls', contentType: 'application/vnd.ms-excel', sizeBytes: 21 * 1024 * 1024 });
    expect((await screen.findByRole('alert')).textContent).toContain('lớn hơn 20 MB');
    expect(mocked.getDownloadTicket).not.toHaveBeenCalled();
    cleanup();

    mocked.getDownloadTicket.mockRejectedValue(new Error('Máy chủ chưa bật xem trước tệp Office. Hãy tải tệp về để mở.'));
    const { onDownload } = renderPreview({ ...TARGET, fileName: 'cu.ppt', contentType: 'application/vnd.ms-powerpoint' });
    expect((await screen.findByRole('alert')).textContent).toContain('chưa bật xem trước');
    fireEvent.click(screen.getByRole('button', { name: /Tải xuống/ }));
    expect(onDownload).toHaveBeenCalledWith('doc-1', undefined);
  });

  it('tệp nhãn Excel nhưng là .xls nhị phân thì báo tải xuống', async () => {
    ticket(XLSX, 'cu.xlsx');
    serve(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]));
    renderPreview();
    expect((await screen.findByRole('alert')).textContent).toContain('.xls');
  });

  it('CSV thành bảng', async () => {
    ticket('text/csv', 'ds.csv');
    serve(new TextEncoder().encode('Tên,Số\nXe 1,"1.000"\n'));
    renderPreview();
    expect(await screen.findByRole('table', { name: 'ds.csv' })).toBeTruthy();
    expect(screen.getByText('Xe 1')).toBeTruthy();
    expect(screen.getByText('1.000').style.textAlign).toBe('right');
  });

  it('văn bản thuần: chữ mono; JSON được dàn lại', async () => {
    ticket('application/json', 'cau-hinh.json');
    serve(new TextEncoder().encode('{"a":1,"b":[2,3]}'));
    renderPreview();
    await waitFor(() => expect(document.querySelector('pre')?.textContent).toBe('{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}'));
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('văn bản dài: chỉ hiện 1 MB đầu và báo cắt', async () => {
    ticket('text/plain', 'nhat-ky.log');
    serve(new TextEncoder().encode('dòng nhật ký\n'.repeat(100_000)));
    renderPreview();
    expect((await screen.findByRole('note')).textContent).toContain('Chỉ hiển thị 1 MB đầu');
    const shown = document.querySelector('pre')?.textContent ?? '';
    expect(new TextEncoder().encode(shown).byteLength).toBeLessThanOrEqual(1024 * 1024);
    expect(shown.startsWith('dòng nhật ký')).toBe(true);
  });

  it('video và âm thanh: trình phát của trình duyệt với URL ký sẵn', async () => {
    ticket('video/mp4', 'hien-truong.mp4');
    renderPreview();
    await waitFor(() => expect(document.querySelector('video')?.getAttribute('src')).toBe('https://s3.test/signed'));
    expect(document.querySelector('video')?.hasAttribute('controls')).toBe(true);
    cleanup();

    ticket('audio/mpeg', 'ghi-am.mp3');
    renderPreview();
    await waitFor(() => expect(document.querySelector('audio')?.getAttribute('src')).toBe('https://s3.test/signed'));
  });

  it('PowerPoint vẫn chỉ báo tải xuống; Esc đóng, nút Tải xuống giữ nguyên', async () => {
    ticket('application/vnd.openxmlformats-officedocument.presentationml.presentation', 'a.pptx');
    const { onClose, onDownload } = renderPreview();
    expect((await screen.findByRole('alert')).textContent).toContain('tải xuống để mở');
    fireEvent.click(screen.getByRole('button', { name: /Tải xuống/ }));
    expect(onDownload).toHaveBeenCalledWith('doc-1', undefined);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});
