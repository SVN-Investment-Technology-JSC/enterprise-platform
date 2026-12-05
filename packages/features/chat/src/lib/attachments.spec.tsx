/** @jest-environment jsdom */
import type { ChatAttachmentView } from '@enterprise-platform/contracts-chat';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { chatApi } from './chat-api';
import { MessageAttachments, opensPreview } from './attachments';

jest.mock('./chat-api', () => ({ chatApi: { attachmentUrl: jest.fn() } }));
jest.mock('./chat.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

const urlOf = chatApi.attachmentUrl as jest.Mock;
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

  it('Word/Excel đời cũ (.doc, .xls): mở khung báo chưa xem được kèm nút Tải về, KHÔNG tự tải xuống (trợ lý sẽ bật hộp Lưu)', async () => {
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const XLS = file('l1', 'bang-luong.xls', 'application/vnd.ms-excel');
    render(<MessageAttachments attachments={[XLS]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở bang-luong.xls' }));
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước bang-luong.xls' });
    expect(within(dialog).getByRole('alert').textContent).toContain('tải về');
    expect(within(dialog).getAllByRole('button', { name: /Tải/ }).length).toBeGreaterThan(0);
    expect(click).not.toHaveBeenCalled();
    expect(urlOf).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it('bấm tệp nào mở khung: mọi loại trừ tệp nén; loại máy chủ báo chung chung vẫn theo đuôi tệp', () => {
    for (const [name, type] of [
      ['a.pdf', 'application/pdf'], ['a.pdf', 'application/octet-stream'], ['b.docx', ''], ['c.xlsx', 'application/octet-stream'],
      ['d.png', 'image/png'], ['e.doc', 'application/msword'], ['f.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ]) {
      expect(opensPreview({ fileName: name, contentType: type })).toBe(true);
    }
    for (const [name, type] of [['g.zip', 'application/zip'], ['h.rar', 'application/vnd.rar'], ['i.7z', 'application/x-7z-compressed'], ['khong-duoi', 'application/x-zip-compressed']]) {
      expect(opensPreview({ fileName: name, contentType: type })).toBe(false);
    }
  });
});
