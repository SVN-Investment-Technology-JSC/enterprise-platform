'use client';

import { mailDisplayName, mailFrameDocument, type MailAccountInfo, type MailAddress, type MailMessageDetail } from '@enterprise-platform/contracts-mail';
import { downloadFromUrl } from '@enterprise-platform/shared-ui';
import { ArrowLeft, Ban, CalendarCheck, CornerUpRight, Download, Eye, ImageOff, Link2, Paperclip, Printer, Reply, ReplyAll, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { mailApi } from './mail-api';
import { MoreMenu } from './mail-menu';
import styles from './mail.module.css';
import { fullDate, highlightHtml, isPreviewable, sizeLabel } from './mail-model';

function People({ label, list, onMenu }: { label: string; list: readonly MailAddress[]; onMenu: (address: string, x: number, y: number) => void }) {
  if (!list.length) return null;
  return (
    <p className="truncate text-[12px] text-slate-600">
      <span className="text-slate-400">{label} </span>
      {list.map((item, index) => (
        <span
          key={`${item.address}-${index}`}
          title={`${item.name} <${item.address}>`.trim()}
          onContextMenu={(event) => {
            event.preventDefault();
            onMenu(item.address, event.clientX, event.clientY);
          }}
        >
          {index > 0 ? ', ' : ''}
          {mailDisplayName(item)}
        </span>
      ))}
    </p>
  );
}

/** Khung đọc thư: tiêu đề, người gửi/nhận, tệp đính kèm, nội dung HTML đã làm sạch trong iframe sandbox (không script) kèm CSP. */
export interface ReaderProps {
  readonly message: MailMessageDetail | undefined;
  readonly account: MailAccountInfo | undefined;
  readonly loading: boolean;
  readonly error: string;
  readonly showImages: boolean;
  readonly onShowImages: () => void;
  readonly onPreview: (file: MailMessageDetail['attachments'][number]) => void;
  readonly onInviteReply: (partstat: 'ACCEPTED' | 'DECLINED' | 'TENTATIVE') => Promise<void>;
  readonly onAddToCalendar: () => Promise<void>;
  /** Chuột phải trên người gửi/nhận: mở menu địa chỉ. */
  readonly onPersonMenu: (address: string, x: number, y: number) => void;
  readonly onReply: () => void;
  readonly onReplyAll: () => void;
  readonly onForward: () => void;
  readonly onBlockSender: () => void;
  readonly onLinkEntity: () => void;
  readonly onPrint: () => void;
  readonly onDownload: () => void;
  /** Có thì hiện nút quay lại danh sách ở đầu thư (chế độ một cột). */
  readonly onBack?: (() => void) | undefined;
}

export function MailReader({ message, account, loading, error, showImages, onShowImages, onPreview, onInviteReply, onAddToCalendar, onPersonMenu, onReply, onReplyAll, onForward, onBlockSender, onLinkEntity, onPrint, onDownload, onBack }: ReaderProps) {
  const [find, setFind] = useState('');
  const [showFind, setShowFind] = useState(false);
  const [busy, setBusy] = useState(false);
  const highlighted = useMemo(() => {
    if (!message) return { html: '', count: 0 };
    const body = message.html || `<pre>${message.text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`;
    return showFind ? highlightHtml(body, find) : { html: body, count: 0 };
  }, [message, find, showFind]);
  const documentHtml = useMemo(() => (message ? mailFrameDocument(highlighted.html, showImages) : ''), [message, highlighted.html, showImages]);
  const respond = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  const back = onBack ? (
    <button type="button" aria-label="Về danh sách thư" title="Về danh sách thư" className="flex h-9 w-full shrink-0 cursor-pointer items-center gap-1.5 border-b border-slate-200 px-3 text-[13px] text-blue-700" onClick={onBack}>
      <ArrowLeft size={15} /> Danh sách thư
    </button>
  ) : null;
  if (error) return (<div className="flex h-full flex-col">{back}<p role="alert" className="m-4 rounded border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</p></div>);
  if (!message) return (<div className="flex h-full flex-col">{back}<div className="grid min-h-0 flex-1 place-items-center p-6 text-[13px] text-slate-500">{loading ? 'Đang tải thư...' : 'Chọn một thư để đọc'}</div></div>);
  const files = message.attachments.filter((item) => !item.inline);
  const accountId = account?.id ?? '';
  return (
    <article className="flex h-full min-h-0 flex-col" aria-label={message.subject || 'Thư'}>
      {back}
      <header className={`${styles.scroll} max-h-[55%] shrink-0 space-y-1 border-b border-slate-200 px-3 py-2`}>
        <div className="flex items-start gap-1">
          <h2 className="min-w-0 flex-1 break-words text-[15px] font-semibold leading-snug text-slate-900 [overflow-wrap:anywhere]">{message.subject || '(không có chủ đề)'}</h2>
          <div className="flex shrink-0 items-center gap-0.5" role="toolbar" aria-label="Thao tác với thư">
            <button type="button" title="Trả lời" aria-label="Trả lời" className="grid h-7 w-7 cursor-pointer place-items-center rounded text-slate-600 hover:bg-slate-200" onClick={onReply}>
              <Reply size={16} />
            </button>
            <button type="button" title="Trả lời tất cả" aria-label="Trả lời tất cả" className="grid h-7 w-7 cursor-pointer place-items-center rounded text-slate-600 hover:bg-slate-200" onClick={onReplyAll}>
              <ReplyAll size={16} />
            </button>
            <button type="button" title="Chuyển tiếp" aria-label="Chuyển tiếp" className="grid h-7 w-7 cursor-pointer place-items-center rounded text-slate-600 hover:bg-slate-200" onClick={onForward}>
              <CornerUpRight size={16} />
            </button>
            <MoreMenu
              items={[
                { id: 'find', label: showFind ? 'Ẩn tìm trong thư' : 'Tìm trong thư', icon: <Search size={14} />, onClick: () => setShowFind((value) => !value) },
                { id: 'print', label: 'In', icon: <Printer size={14} />, onClick: onPrint },
                { id: 'eml', label: 'Tải .eml', icon: <Download size={14} />, onClick: onDownload },
                { id: 'link', label: 'Gắn vào hồ sơ', icon: <Link2 size={14} />, onClick: onLinkEntity, separator: true },
                { id: 'block', label: 'Chặn người gửi', icon: <Ban size={14} />, onClick: onBlockSender, danger: true },
              ]}
            />
          </div>
        </div>
        <div className="flex items-start gap-2">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[13px] font-semibold text-white" style={{ background: account?.color ?? '#475569' }} aria-hidden>
            {(mailDisplayName(message.from) || '?').slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <p
                className="min-w-0 flex-1 truncate text-[13px] font-semibold text-slate-900"
                title={message.from?.address}
                onContextMenu={(event) => {
                  if (!message.from) return;
                  event.preventDefault();
                  onPersonMenu(message.from.address, event.clientX, event.clientY);
                }}
              >
                {mailDisplayName(message.from)} <span className="font-normal text-slate-500">&lt;{message.from?.address}&gt;</span>
              </p>
              <time className="shrink-0 text-[12px] text-slate-500">{fullDate(message.date)}</time>
            </div>
            <People label="Đến" list={message.to} onMenu={onPersonMenu} />
            <People label="Cc" list={message.cc} onMenu={onPersonMenu} />
          </div>
        </div>
        {showFind ? (
          <div className="flex items-center gap-2 text-[12px]">
            <input autoFocus aria-label="Từ cần tìm trong thư" value={find} onChange={(event) => setFind(event.target.value)} placeholder="Tìm trong thư..." className="h-7 w-full max-w-56 rounded border border-slate-300 px-2 outline-none focus:border-blue-500" />
            <span className="text-slate-500">{find.trim().length >= 2 ? `${highlighted.count} chỗ khớp` : ''}</span>
          </div>
        ) : null}
        {message.invite ? (
          <div className="rounded border border-blue-200 bg-blue-50 p-2.5 text-[13px]" aria-label="Lời mời họp">
            <p className="flex items-center gap-1.5 font-semibold text-blue-900">
              <CalendarCheck size={15} /> {message.invite.method === 'CANCEL' ? 'Huỷ cuộc họp' : 'Lời mời họp'}: {message.invite.summary}
            </p>
            <p className="text-slate-700">
              {message.invite.start ? fullDate(message.invite.start) : ''}
              {message.invite.end ? ` → ${fullDate(message.invite.end)}` : ''}
              {message.invite.location ? ` · ${message.invite.location}` : ''}
            </p>
            {message.invite.method === 'REQUEST' ? (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <button type="button" disabled={busy} className="h-7 cursor-pointer rounded bg-blue-600 px-2.5 text-[12px] text-white disabled:opacity-50" onClick={() => void respond(() => onInviteReply('ACCEPTED'))}>
                  Chấp nhận
                </button>
                <button type="button" disabled={busy} className="h-7 cursor-pointer rounded border border-slate-300 bg-white px-2.5 text-[12px] disabled:opacity-50" onClick={() => void respond(() => onInviteReply('TENTATIVE'))}>
                  Tạm chấp nhận
                </button>
                <button type="button" disabled={busy} className="h-7 cursor-pointer rounded border border-slate-300 bg-white px-2.5 text-[12px] text-red-700 disabled:opacity-50" onClick={() => void respond(() => onInviteReply('DECLINED'))}>
                  Từ chối
                </button>
              </div>
            ) : null}
            <button type="button" disabled={busy || !message.invite.start} className="mt-1.5 h-7 cursor-pointer rounded border border-blue-300 bg-white px-2.5 text-[12px] text-blue-800 disabled:opacity-50" onClick={() => void respond(onAddToCalendar)}>
              Thêm vào Lịch biểu
            </button>
          </div>
        ) : null}
        {files.length ? (
          <ul className="flex flex-wrap gap-1.5 pt-1" aria-label="Tệp đính kèm">
            {files.map((file) => (
              <li key={file.part}>
                <span className="inline-flex max-w-full items-center overflow-hidden rounded border border-slate-300 bg-slate-50 text-[12px] text-slate-800">
                  {isPreviewable(file.contentType, file.filename) ? (
                    <button type="button" title="Xem trước" className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 px-2 py-1 hover:bg-slate-100" onClick={() => onPreview(file)}>
                      <Paperclip size={12} className="shrink-0 text-slate-500" />
                      <span className="truncate">{file.filename}</span>
                      <span className="shrink-0 text-slate-500">{sizeLabel(file.size)}</span>
                      <Eye size={12} className="shrink-0 text-slate-500" />
                    </button>
                  ) : (
                    <span className="inline-flex min-w-0 items-center gap-1.5 px-2 py-1">
                      <Paperclip size={12} className="shrink-0 text-slate-500" />
                      <span className="truncate">{file.filename}</span>
                      <span className="shrink-0 text-slate-500">{sizeLabel(file.size)}</span>
                    </span>
                  )}
                  <button type="button" title="Tải xuống" aria-label={`Tải ${file.filename}`} className="cursor-pointer border-l border-slate-300 px-1.5 py-1 hover:bg-slate-100" onClick={() => downloadFromUrl(mailApi.attachmentUrl(accountId, message.folder, message.uid, file.part), file.filename)}>
                    <Download size={12} />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {message.blockedImages > 0 && !showImages ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded bg-amber-50 px-2.5 py-1 text-[12px] text-amber-800">
            <ImageOff size={14} className="shrink-0" /> <span className="min-w-0">Đã chặn {message.blockedImages} ảnh bên ngoài để tránh theo dõi.</span>
            <button type="button" className="cursor-pointer font-semibold text-blue-700 hover:underline" onClick={onShowImages}>
              Hiện ảnh
            </button>
          </div>
        ) : null}
        {message.truncated ? <p className="text-[12px] text-amber-700">Thư rất dài: chỉ hiện phần đầu.</p> : null}
      </header>
      <iframe
        title="Nội dung thư"
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={documentHtml}
        className="min-h-0 w-full flex-1 border-0 bg-white"
      />
    </article>
  );
}
