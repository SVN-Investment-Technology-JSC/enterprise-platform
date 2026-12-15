'use client';

import { mailDisplayName, mailFrameDocument, type MailAccountInfo, type MailAddress, type MailMessageDetail } from '@enterprise-platform/contracts-mail';
import { downloadFromUrl } from '@enterprise-platform/shared-ui';
import { Download, ImageOff, Paperclip } from 'lucide-react';
import { useMemo } from 'react';
import { mailApi } from './mail-api';
import { fullDate, sizeLabel } from './mail-model';

function People({ label, list }: { label: string; list: readonly MailAddress[] }) {
  if (!list.length) return null;
  return (
    <p className="truncate text-[12px] text-slate-600" title={list.map((item) => `${item.name} <${item.address}>`).join(', ')}>
      <span className="text-slate-400">{label} </span>
      {list.map((item) => mailDisplayName(item)).join(', ')}
    </p>
  );
}

/** Khung đọc thư: tiêu đề, người gửi/nhận, tệp đính kèm, nội dung HTML đã làm sạch trong iframe sandbox (không script) kèm CSP. */
export function MailReader({ message, account, loading, error, showImages, onShowImages }: { message: MailMessageDetail | undefined; account: MailAccountInfo | undefined; loading: boolean; error: string; showImages: boolean; onShowImages: () => void }) {
  const documentHtml = useMemo(() => {
    if (!message) return '';
    const body = message.html || `<pre>${message.text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`;
    return mailFrameDocument(body, showImages);
  }, [message, showImages]);

  if (error) return <p role="alert" className="m-4 rounded border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</p>;
  if (!message) return <div className="grid h-full place-items-center p-6 text-[13px] text-slate-500">{loading ? 'Đang tải thư...' : 'Chọn một thư để đọc'}</div>;
  const files = message.attachments.filter((item) => !item.inline);
  const accountId = account?.id ?? '';
  return (
    <article className="flex h-full min-h-0 flex-col" aria-label={message.subject || 'Thư'}>
      <header className="shrink-0 space-y-1 border-b border-slate-200 px-4 py-3">
        <h2 className="text-[17px] font-semibold leading-snug text-slate-900">{message.subject || '(không có chủ đề)'}</h2>
        <div className="flex items-start gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[14px] font-semibold text-white" style={{ background: account?.color ?? '#475569' }} aria-hidden>
            {(mailDisplayName(message.from) || '?').slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold text-slate-900" title={message.from?.address}>
              {mailDisplayName(message.from)} <span className="font-normal text-slate-500">&lt;{message.from?.address}&gt;</span>
            </p>
            <People label="Đến" list={message.to} />
            <People label="Cc" list={message.cc} />
          </div>
          <time className="shrink-0 text-[12px] text-slate-500">{fullDate(message.date)}</time>
        </div>
        {files.length ? (
          <ul className="flex flex-wrap gap-1.5 pt-1" aria-label="Tệp đính kèm">
            {files.map((file) => (
              <li key={file.part}>
                <button
                  type="button"
                  title="Tải xuống"
                  onClick={() => downloadFromUrl(mailApi.attachmentUrl(accountId, message.folder, message.uid, file.part), file.filename)}
                  className="inline-flex max-w-60 cursor-pointer items-center gap-1.5 rounded border border-slate-300 bg-slate-50 px-2 py-1 text-[12px] text-slate-800 hover:bg-slate-100"
                >
                  <Paperclip size={12} className="shrink-0 text-slate-500" />
                  <span className="truncate">{file.filename}</span>
                  <span className="shrink-0 text-slate-500">{sizeLabel(file.size)}</span>
                  <Download size={12} className="shrink-0 text-slate-500" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {message.blockedImages > 0 && !showImages ? (
          <div className="flex items-center gap-2 rounded bg-amber-50 px-2.5 py-1.5 text-[12px] text-amber-800">
            <ImageOff size={14} /> Đã chặn {message.blockedImages} ảnh từ bên ngoài để tránh theo dõi.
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
