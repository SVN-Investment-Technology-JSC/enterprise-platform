/** @jest-environment jsdom */
import type { ChatAttachmentView } from '@enterprise-platform/contracts-chat';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { chatApi } from './chat-api';
import { MessageAttachments, downloadChatAttachment, opensPreview } from './attachments';

jest.mock('./chat-api', () => ({ chatApi: { attachmentUrl: jest.fn(), attachmentPreview: jest.fn() } }));
jest.mock('./chat.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

const urlOf = chatApi.attachmentUrl as jest.Mock;
const previewOf = chatApi.attachmentPreview as jest.Mock;
const file = (id: string, fileName: string, contentType: string, sizeBytes = 1_500_000): ChatAttachmentView => ({ id, fileName, contentType, sizeBytes, isImage: false });

const PDF = file('p1', '2026.07.06_XT1_Số 0607.2026.CV_Hoàn thiện các thử nghiệm KT của NM Xuân Thọ1 .pdf', 'application/pdf');
const XLSX = file('x1', 'so-lieu.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
const ZIP = file('z1', 'ho-so.zip', 'application/zip');

describe('MessageAttachments: tệp đính kèm trong tin nhắn', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    urlOf.mockImplementation(async (id: string, download?: boolean) => ({
      url: `https://kho.test/${id}${download ? '?download=1' : ''}`,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    }));
  });

  it('thẻ tệp có tên dài vẫn nằm gọn trong thẻ: ô biểu tượng, tên cắt, dung lượng', () => {
    render(<MessageAttachments attachments={[PDF]} />);
    const chip = screen.getByRole('button', { name: `Mở ${PDF.fileName}` });
    expect(chip.querySelector('.fileIcon')).not.toBeNull();
    expect(chip.querySelector('.fileText .fileName')?.textContent).toBe(PDF.fileName);
    expect(chip.querySelector('.fileText .fileSize')?.textContent).toBe('1.4 MB');
  });

  it('video hiện thành ô có nút phát (không phải thẻ tệp); bấm mở khung xem trước để phát', async () => {
    const VIDEO = file('v1', 'cong-truong.mp4', 'video/mp4', 12_000_000);
    render(<MessageAttachments attachments={[VIDEO, PDF]} />);
    const tile = screen.getByRole('button', { name: `Phát video ${VIDEO.fileName}` });
    expect(tile.className).toContain('videoThumb');
    expect(screen.queryByRole('button', { name: `Mở ${VIDEO.fileName}` })).toBeNull();
    expect(screen.getByRole('button', { name: `Mở ${PDF.fileName}` })).toBeTruthy();
    fireEvent.click(tile);
    expect(await screen.findByRole('dialog', { name: `Xem trước ${VIDEO.fileName}` })).toBeTruthy();
  });

  it('bấm PDF mở khung xem trước trong trang, có nút Tải về; không mở tab mới', async () => {
    const open = jest.spyOn(window, 'open').mockReturnValue(null);
    render(<MessageAttachments attachments={[PDF, XLSX]} />);
    fireEvent.click(screen.getByRole('button', { name: `Mở ${PDF.fileName}` }));
    const dialog = await screen.findByRole('dialog', { name: `Xem trước ${PDF.fileName}` });
    await waitFor(() => expect(dialog.querySelector('iframe')?.getAttribute('src')).toBe('https://kho.test/p1'));
    expect(within(dialog).getByRole('button', { name: 'Tải về' })).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('nút Tải về trong khung xem trước xin URL buộc tải xuống rồi lưu thẳng về máy', async () => {
    const saved: string[] = [];
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(`${this.href}|${this.download}`);
    });
    render(<MessageAttachments attachments={[PDF]} />);
    fireEvent.click(screen.getByRole('button', { name: `Mở ${PDF.fileName}` }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tải về' }));
    await waitFor(() => expect(saved).toEqual([`https://kho.test/p1?download=1|${PDF.fileName}`]));
    expect(urlOf).toHaveBeenCalledWith('p1', true);
    click.mockRestore();
  });

  it('loại không xem được (zip) tải thẳng về máy, không mở khung', async () => {
    const saved: string[] = [];
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.href);
    });
    render(<MessageAttachments attachments={[ZIP]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở ho-so.zip' }));
    await waitFor(() => expect(saved).toEqual(['https://kho.test/z1?download=1']));
    expect(screen.queryByRole('dialog')).toBeNull();
    click.mockRestore();
  });

  it('Word/Excel/PowerPoint đời cũ: bấm là xin bản PDF do máy chủ chuyển rồi dựng trong khung, không tải xuống', async () => {
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    previewOf.mockImplementation(async (id: string) => ({
      url: `https://kho.test/${id}.preview.pdf`,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      contentType: 'application/pdf',
      fileName: 'Báo cáo tháng.pdf',
    }));
    const DOC = file('d1', 'Báo cáo tháng.doc', 'application/msword');
    render(<MessageAttachments attachments={[DOC]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở Báo cáo tháng.doc' }));
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Báo cáo tháng.doc' });
    await waitFor(() => expect(dialog.querySelector('iframe')?.getAttribute('src')).toBe('https://kho.test/d1.preview.pdf'));
    expect(previewOf).toHaveBeenCalledWith('d1');
    expect(urlOf).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    expect(within(dialog).queryByRole('alert')).toBeNull();
    click.mockRestore();
  });

  it('máy chủ chưa bật/không chuyển được: lời báo tiếng Việt + nút Tải về, KHÔNG tự tải xuống (trợ lý sẽ bật hộp Lưu)', async () => {
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    previewOf.mockRejectedValue(new Error('Không chuyển được tệp để xem trước, hãy tải về.'));
    const XLS = file('l1', 'bang-luong.xls', 'application/vnd.ms-excel');
    render(<MessageAttachments attachments={[XLS]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở bang-luong.xls' }));
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước bang-luong.xls' });
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Không chuyển được tệp để xem trước, hãy tải về.');
    expect(within(dialog).getAllByRole('button', { name: /Tải/ }).length).toBeGreaterThan(0);
    expect(click).not.toHaveBeenCalled();
    expect(urlOf).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it('tệp Office đời cũ lớn hơn 20 MB: báo ngay, không xin bản PDF', async () => {
    const BIG = file('b1', 'nang.ppt', 'application/vnd.ms-powerpoint', 21 * 1024 * 1024);
    render(<MessageAttachments attachments={[BIG]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở nang.ppt' }));
    expect((await screen.findByRole('alert')).textContent).toContain('20 MB');
    expect(previewOf).not.toHaveBeenCalled();
  });

  it('bấm tệp nào mở khung: mọi loại trừ tệp nén; loại máy chủ báo chung chung vẫn theo đuôi tệp', () => {
    for (const [name, type] of [
      ['a.pdf', 'application/pdf'], ['a.pdf', 'application/octet-stream'], ['b.docx', ''], ['c.xlsx', 'application/octet-stream'],
      ['d.png', 'image/png'], ['e.doc', 'application/msword'], ['f.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
      ['g.xls', 'application/vnd.ms-excel'], ['h.ppt', 'application/octet-stream'], ['i.odt', ''], ['j.rtf', 'text/rtf'],
    ]) {
      expect(opensPreview({ fileName: name, contentType: type })).toBe(true);
    }
    for (const [name, type] of [['g.zip', 'application/zip'], ['h.rar', 'application/vnd.rar'], ['i.7z', 'application/x-7z-compressed'], ['khong-duoi', 'application/x-zip-compressed']]) {
      expect(opensPreview({ fileName: name, contentType: type })).toBe(false);
    }
  });
});

describe('Màn xem ảnh / xem tệp: nút Trả lời, Chuyển tiếp có chữ hiện sẵn (như Zalo)', () => {
  const IMG: ChatAttachmentView = { id: 'i1', fileName: 'bang-tinh.png', contentType: 'image/png', sizeBytes: 1000, isImage: true };
  beforeEach(() => {
    jest.clearAllMocks();
    urlOf.mockImplementation(async (id: string) => ({ url: `https://kho.test/${id}`, expiresAt: new Date(Date.now() + 300_000).toISOString() }));
  });

  it('xem ảnh: có Trả lời, Chuyển tiếp, Tải về; bấm Trả lời thì đóng màn xem rồi gọi trả lời tin', async () => {
    const onReply = jest.fn();
    const onForward = jest.fn();
    render(<MessageAttachments attachments={[IMG]} onReply={onReply} onForward={onForward} />);
    const thumb = screen.getByRole('button', { name: 'Xem ảnh bang-tinh.png' });
    await waitFor(() => expect(thumb.querySelector('img')).not.toBeNull());
    fireEvent.click(thumb);
    const viewer = await screen.findByRole('dialog', { name: 'Xem ảnh' });
    expect(within(viewer).getByRole('button', { name: /Tải về/ })).toBeTruthy();
    fireEvent.click(within(viewer).getByRole('button', { name: /Chuyển tiếp/ }));
    expect(onForward).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Xem ảnh' })).toBeNull();
    fireEvent.click(thumb);
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Xem ảnh' })).getByRole('button', { name: /Trả lời/ }));
    expect(onReply).toHaveBeenCalledTimes(1);
  });

  it('không truyền trả lời / chuyển tiếp (ví dụ tin đang gửi) thì không có hai nút đó', async () => {
    render(<MessageAttachments attachments={[IMG]} />);
    const thumb = screen.getByRole('button', { name: 'Xem ảnh bang-tinh.png' });
    await waitFor(() => expect(thumb.querySelector('img')).not.toBeNull());
    fireEvent.click(thumb);
    const viewer = await screen.findByRole('dialog', { name: 'Xem ảnh' });
    expect(within(viewer).queryByRole('button', { name: /Trả lời/ })).toBeNull();
    expect(within(viewer).queryByRole('button', { name: /Chuyển tiếp/ })).toBeNull();
  });

  it('xem tệp: khung xem tệp có nút Trả lời và Chuyển tiếp', async () => {
    const onForward = jest.fn();
    previewOf?.mockResolvedValue?.(undefined);
    render(<MessageAttachments attachments={[PDF]} onReply={jest.fn()} onForward={onForward} />);
    fireEvent.click(screen.getByRole('button', { name: `Mở ${PDF.fileName}` }));
    const forward = await screen.findByRole('button', { name: 'Chuyển tiếp' });
    fireEvent.click(forward);
    expect(onForward).toHaveBeenCalledTimes(1);
  });

  it('ảnh và thẻ tệp mang mã tệp (để menu chuột phải biết trỏ vào tệp nào); ảnh mang tên gốc cho "Lưu ảnh"', async () => {
    const photo: ChatAttachmentView = { id: 'i1', fileName: 'cong-truong.jpg', contentType: 'image/jpeg', sizeBytes: 5, isImage: true };
    const { container } = render(<MessageAttachments attachments={[photo, PDF]} />);
    expect(container.querySelector('button[data-attachment-id="i1"]')).not.toBeNull();
    expect(container.querySelector('button[data-attachment-id="p1"]')).not.toBeNull();
    const img = await waitFor(() => {
      const found = container.querySelector('img');
      if (!found) throw new Error('chưa có ảnh');
      return found;
    });
    expect(img.getAttribute('data-file-name')).toBe('cong-truong.jpg');
  });

  it('downloadChatAttachment ("Tải xuống" của menu tin) xin URL buộc tải và lưu đúng tên gốc, cùng đường nút Tải về', async () => {
    const saved: string[] = [];
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(`${this.href}|${this.download}`);
    });
    const fresh = file('dl-1', 'bao-gia.pdf', 'application/pdf');
    await downloadChatAttachment(fresh);
    expect(urlOf).toHaveBeenCalledWith('dl-1', true);
    expect(saved).toEqual(['https://kho.test/dl-1|bao-gia.pdf']);
    urlOf.mockRejectedValueOnce(new Error('hết hạn'));
    await expect(downloadChatAttachment(file('dl-2', 'so-lieu.xlsx', 'application/octet-stream'))).rejects.toThrow('hết hạn');
    click.mockRestore();
  });
});

