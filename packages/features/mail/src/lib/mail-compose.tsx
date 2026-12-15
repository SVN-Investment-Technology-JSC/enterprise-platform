'use client';

import { isMailAddress, MAIL_MAX_ATTACHMENT_FILES, type MailAccountInfo } from '@enterprise-platform/contracts-mail';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { Maximize2, Minimize2, Paperclip, Send, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { mailApi, type ComposePayload } from './mail-api';
import { MailEditor } from './mail-editor';
import { fileSizeProblem, sizeLabel, type ComposeSeed } from './mail-model';
import { RecipientInput } from './mail-recipients';

export interface ComposeJob {
  readonly payload: ComposePayload;
  readonly files: readonly File[];
  readonly seed: ComposeSeed;
}

export interface MailComposeProps {
  readonly seed: ComposeSeed & { accountId: string };
  readonly accounts: readonly MailAccountInfo[];
  readonly maxAttachmentMb: number;
  readonly maxRecipients: number;
  readonly suggestions: readonly string[];
  /** Người dùng bấm Gửi: nơi gọi giữ lại vài giây cho phép hoàn tác rồi mới gửi thật. */
  readonly onSend: (job: ComposeJob) => void;
  readonly onClose: () => void;
  readonly onDraftSaved?: (accountId: string) => void;
}

const PRIORITIES = [
  { value: 'normal', label: 'Ưu tiên bình thường' },
  { value: 'high', label: 'Ưu tiên cao' },
  { value: 'low', label: 'Ưu tiên thấp' },
];

const AUTOSAVE_MS = 30_000;

/** Khung soạn thư nổi (một cửa sổ): Gửi từ, Đến/Cc/Bcc, chủ đề, trình soạn, đính kèm kéo thả, nháp tự lưu. */
export function MailCompose({ seed, accounts, maxAttachmentMb, maxRecipients, suggestions, onSend, onClose, onDraftSaved }: MailComposeProps) {
  const [accountId, setAccountId] = useState(seed.accountId);
  const [to, setTo] = useState<string[]>(seed.to);
  const [cc, setCc] = useState<string[]>(seed.cc);
  const [bcc, setBcc] = useState<string[]>([]);
  const [showCc, setShowCc] = useState(seed.cc.length > 0);
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState(seed.subject);
  const [html, setHtml] = useState(seed.html);
  const [files, setFiles] = useState<File[]>([]);
  const [priority, setPriority] = useState<'normal' | 'high' | 'low'>('normal');
  const [receipt, setReceipt] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [savedAt, setSavedAt] = useState<string>('');
  const draft = useRef<{ folder: string; uid: number } | null>(null);
  const dirty = useRef(false);
  const saving = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const touch = useCallback(() => {
    dirty.current = true;
  }, []);

  const payload = useCallback(
    (): ComposePayload => ({
      accountId,
      to,
      cc,
      bcc,
      subject,
      html,
      priority,
      readReceipt: receipt,
      ...(seed.replyTo ? { replyTo: seed.replyTo } : {}),
      ...(seed.forwardOf ? { forwardOf: seed.forwardOf } : {}),
      ...(draft.current ? { replaceDraft: draft.current } : {}),
    }),
    [accountId, to, cc, bcc, subject, html, priority, receipt, seed.replyTo, seed.forwardOf],
  );

  const hasContent = to.length + cc.length + bcc.length > 0 || subject.trim() !== '' || files.length > 0 || html.replace(/<[^>]*>/g, '').trim() !== '';

  const saveDraft = useCallback(
    async (quiet: boolean) => {
      if (saving.current || !dirty.current || !hasContent) return;
      saving.current = true;
      try {
        const result = await mailApi.saveDraft(payload(), files);
        dirty.current = false;
        if (result.uid !== null) draft.current = { folder: result.folder, uid: result.uid };
        setSavedAt(new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }));
        onDraftSaved?.(result.accountId);
        if (!quiet) toast.success('Đã lưu vào Thư nháp.');
      } catch (error) {
        if (!quiet) toast.error(error instanceof Error ? error.message : 'Không lưu được thư nháp.');
      } finally {
        saving.current = false;
      }
    },
    [files, hasContent, onDraftSaved, payload],
  );

  useEffect(() => {
    const timer = window.setInterval(() => void saveDraft(true), AUTOSAVE_MS);
    return () => window.clearInterval(timer);
  }, [saveDraft]);

  const addFiles = (list: File[]) => {
    const next = [...files, ...list];
    if (next.length > MAIL_MAX_ATTACHMENT_FILES) return void toast.error(`Mỗi thư tối đa ${MAIL_MAX_ATTACHMENT_FILES} tệp đính kèm.`);
    const problem = fileSizeProblem(next, maxAttachmentMb);
    if (problem) return void toast.error(problem);
    setFiles(next);
    touch();
  };

  const submit = () => {
    const everyone = [...to, ...cc, ...bcc];
    if (!everyone.length) return void toast.error('Nhập ít nhất một người nhận.');
    const bad = everyone.find((item) => !isMailAddress(item));
    if (bad) return void toast.error(`Địa chỉ không hợp lệ: ${bad}`);
    if (everyone.length > maxRecipients) return void toast.error(`Mỗi thư tối đa ${maxRecipients} người nhận.`);
    if (!subject.trim() && !window.confirm('Thư chưa có chủ đề. Vẫn gửi?')) return;
    onSend({ payload: payload(), files, seed: { ...seed, to, cc, subject, html } });
  };

  const close = async () => {
    if (dirty.current && hasContent) {
      await saveDraft(false);
    }
    onClose();
  };

  const discard = () => {
    if (hasContent && !window.confirm('Bỏ thư này?')) return;
    dirty.current = false;
    onClose();
  };

  const accountOptions = accounts.map((account) => ({ value: account.id, label: `${account.displayName} <${account.email}>` }));
  const title = subject.trim() || 'Thư mới';

  return (
    <div
      role="dialog"
      aria-label={title}
      className={`fixed z-40 flex flex-col overflow-hidden rounded-lg border border-slate-300 bg-white shadow-2xl ${
        maximized ? 'inset-3 sm:inset-6' : minimized ? 'bottom-0 right-3 h-9 w-72' : 'bottom-0 right-0 h-[min(640px,100dvh-24px)] w-full sm:right-6 sm:w-[640px]'
      }`}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        setDragging(false);
        addFiles([...event.dataTransfer.files]);
      }}
    >
      <div className="flex h-9 shrink-0 items-center gap-1 bg-slate-800 px-3 text-[13px] text-white">
        <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
        {savedAt ? <span className="hidden text-[11px] text-slate-300 sm:inline">Đã lưu {savedAt}</span> : null}
        <button type="button" aria-label={minimized ? 'Mở rộng' : 'Thu nhỏ'} className="cursor-pointer rounded p-1 hover:bg-slate-700" onClick={() => setMinimized((value) => !value)}>
          <Minimize2 size={14} />
        </button>
        <button type="button" aria-label="Toàn màn hình" className="cursor-pointer rounded p-1 hover:bg-slate-700" onClick={() => setMaximized((value) => !value)}>
          <Maximize2 size={14} />
        </button>
        <button type="button" aria-label="Đóng" className="cursor-pointer rounded p-1 hover:bg-slate-700" onClick={() => void close()}>
          <X size={14} />
        </button>
      </div>
      {minimized ? null : (
        <>
          <div className="shrink-0">
            {accounts.length > 1 ? (
              <div className="flex items-center gap-2 border-b border-slate-100 px-2 py-1">
                <span className="w-10 shrink-0 text-[12px] text-slate-500">Từ</span>
                <SearchableSelect
                  options={accountOptions}
                  value={accountId}
                  searchInDropdown
                  hideDropdownSearch
                  height={30}
                  className="flex-1"
                  onChange={(value) => {
                    setAccountId(value);
                    touch();
                  }}
                />
              </div>
            ) : null}
            <div className="flex items-start">
              <div className="flex-1">
                <RecipientInput
                  label="Đến"
                  value={to}
                  suggestions={suggestions}
                  autoFocus={to.length === 0}
                  onChange={(next) => {
                    setTo(next);
                    touch();
                  }}
                />
              </div>
              <div className="flex shrink-0 gap-2 px-2 pt-2 text-[12px] text-blue-700">
                {!showCc ? (
                  <button type="button" className="cursor-pointer hover:underline" onClick={() => setShowCc(true)}>
                    Cc
                  </button>
                ) : null}
                {!showBcc ? (
                  <button type="button" className="cursor-pointer hover:underline" onClick={() => setShowBcc(true)}>
                    Bcc
                  </button>
                ) : null}
              </div>
            </div>
            {showCc ? (
              <RecipientInput
                label="Cc"
                value={cc}
                suggestions={suggestions}
                onChange={(next) => {
                  setCc(next);
                  touch();
                }}
              />
            ) : null}
            {showBcc ? (
              <RecipientInput
                label="Bcc"
                value={bcc}
                suggestions={suggestions}
                onChange={(next) => {
                  setBcc(next);
                  touch();
                }}
              />
            ) : null}
            <div className="flex items-center gap-2 border-b border-slate-100 px-2 py-1">
              <span className="w-10 shrink-0 text-[12px] text-slate-500">Chủ đề</span>
              <input
                value={subject}
                aria-label="Chủ đề"
                maxLength={300}
                onChange={(event) => {
                  setSubject(event.target.value);
                  touch();
                }}
                className="h-7 flex-1 bg-transparent text-[13px] outline-none"
              />
            </div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col p-2">
            <MailEditor
              value={html}
              autoFocus={to.length > 0}
              onFiles={addFiles}
              onChange={(next) => {
                setHtml(next);
                touch();
              }}
            />
            {files.length ? (
              <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Tệp đính kèm">
                {files.map((file, index) => (
                  <li key={`${file.name}-${index}`} className="inline-flex max-w-56 items-center gap-1 rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-[12px]">
                    <Paperclip size={12} className="shrink-0 text-slate-500" />
                    <span className="truncate">{file.name}</span>
                    <span className="shrink-0 text-slate-500">{sizeLabel(file.size)}</span>
                    <button type="button" aria-label={`Bỏ ${file.name}`} className="cursor-pointer text-slate-500 hover:text-red-600" onClick={() => setFiles(files.filter((_, i) => i !== index))}>
                      <X size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2">
            <button
              type="button"
              onClick={submit}
              className="flex h-8 cursor-pointer items-center gap-1.5 rounded bg-blue-600 px-4 text-[13px] font-medium text-white hover:bg-blue-700"
            >
              <Send size={14} /> Gửi
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                addFiles([...(event.target.files ?? [])]);
                event.target.value = '';
              }}
            />
            <button type="button" title="Đính kèm tệp" aria-label="Đính kèm tệp" className="grid h-8 w-8 cursor-pointer place-items-center rounded hover:bg-slate-200" onClick={() => fileInput.current?.click()}>
              <Paperclip size={16} />
            </button>
            <div className="w-40">
              <SearchableSelect
                options={PRIORITIES}
                value={priority}
                searchInDropdown
                hideDropdownSearch
                height={30}
                onChange={(value) => {
                  setPriority(value as typeof priority);
                  touch();
                }}
              />
            </div>
            <label className="flex cursor-pointer items-center gap-1 text-[12px] text-slate-600" title="Người nhận được hỏi có gửi xác nhận đã đọc hay không">
              <input type="checkbox" checked={receipt} onChange={(event) => setReceipt(event.target.checked)} /> Yêu cầu xác nhận đã đọc
            </label>
            <span className="flex-1" />
            <button type="button" className="h-8 cursor-pointer rounded px-2 text-[13px] text-slate-700 hover:bg-slate-200" onClick={() => void saveDraft(false)}>
              Lưu nháp
            </button>
            <button type="button" aria-label="Bỏ thư" title="Bỏ thư" className="grid h-8 w-8 cursor-pointer place-items-center rounded text-slate-600 hover:bg-slate-200" onClick={discard}>
              <Trash2 size={16} />
            </button>
          </div>
          {dragging ? <div className="pointer-events-none absolute inset-0 grid place-items-center bg-blue-50/90 text-[14px] font-medium text-blue-700">Thả tệp để đính kèm</div> : null}
        </>
      )}
    </div>
  );
}
