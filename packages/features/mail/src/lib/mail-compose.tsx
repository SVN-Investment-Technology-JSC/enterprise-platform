'use client';

import { isMailAddress, mailFrameDocument, MAIL_MAX_ATTACHMENT_FILES, type MailAccountInfo, type MailContactSuggestion, type MailSignature, type MailTemplate } from '@enterprise-platform/contracts-mail';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { CalendarClock, Check, FileText, Flag, Maximize2, MailCheck, MoreHorizontal, Minimize2, Paperclip, PenLine, Save, Send, Trash2, Users, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { mailApi, type ComposePayload } from './mail-api';
import styles from './mail.module.css';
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
  /** Chữ ký của từng hộp thư (nhiều mẫu), mẫu thư của người dùng. */
  readonly signatures: Readonly<Record<string, readonly MailSignature[] | undefined>>;
  readonly templates: readonly MailTemplate[];
  readonly lookup: (text: string, accountId: string) => Promise<readonly MailContactSuggestion[]>;
  /** Hẹn giờ gửi: lưu ở ERP (worker gửi đúng giờ). */
  readonly onSchedule: (job: ComposeJob, at: string) => Promise<void>;
  readonly onTemplatesChanged: () => void;
  /** Người dùng bấm Gửi: nơi gọi giữ lại vài giây cho phép hoàn tác rồi mới gửi thật. */
  readonly onSend: (job: ComposeJob) => void;
  readonly onClose: () => void;
  readonly onDraftSaved?: (accountId: string) => void;
}

function FooterMenu({ label, icon, disabled, iconOnly, children }: { label: string; icon: ReactNode; disabled?: boolean; iconOnly?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button type="button" title={label} aria-label={label} disabled={disabled} className="flex h-8 cursor-pointer items-center gap-1 whitespace-nowrap rounded px-2 text-[13px] text-slate-700 hover:bg-slate-200 disabled:cursor-default disabled:opacity-40" onClick={() => setOpen((value) => !value)}>
        {icon}
        {iconOnly ? null : <span className="hidden whitespace-nowrap xl:inline">{label}</span>}
      </button>
      {open ? <div className="absolute bottom-9 left-0 z-50 max-h-72 w-60 overflow-y-auto rounded-md border border-slate-200 bg-white p-1 shadow-lg">{children(() => setOpen(false))}</div> : null}
    </div>
  );
}

const menuItem = 'block w-full cursor-pointer truncate rounded px-2 py-1.5 text-left text-[13px] text-slate-800 hover:bg-slate-100';

const PRIORITIES = [
  { value: 'normal', label: 'Ưu tiên bình thường' },
  { value: 'high', label: 'Ưu tiên cao' },
  { value: 'low', label: 'Ưu tiên thấp' },
];

const AUTOSAVE_MS = 30_000;

/** Khung soạn thư nổi (một cửa sổ): Gửi từ, Đến/Cc/Bcc, chủ đề, trình soạn, đính kèm kéo thả, nháp tự lưu. */
export function MailCompose({ seed, accounts, maxAttachmentMb, maxRecipients, suggestions, signatures, templates, lookup, onSchedule, onTemplatesChanged, onSend, onClose, onDraftSaved }: MailComposeProps) {
  const [accountId, setAccountId] = useState(seed.accountId);
  const [to, setTo] = useState<string[]>(seed.to);
  const [cc, setCc] = useState<string[]>(seed.cc);
  const [bcc, setBcc] = useState<string[]>([]);
  const [showCc, setShowCc] = useState(seed.cc.length > 0);
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState(seed.subject);
  const [html, setHtml] = useState(seed.html);
  /** Phần trích dẫn thư gốc khi trả lời: giữ riêng, thu gọn dưới khung soạn và ghép vào cuối khi gửi/lưu nháp. */
  const [quote, setQuote] = useState(seed.quote ?? '');
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [priority, setPriority] = useState<'normal' | 'high' | 'low'>('normal');
  const [receipt, setReceipt] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [meeting, setMeeting] = useState<{ on: boolean; start: string; end: string; location: string }>({ on: false, start: '', end: '', location: '' });
  const [customTime, setCustomTime] = useState('');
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
      html: quote ? html + quote : html,
      priority,
      readReceipt: receipt,
      ...(meeting.on && meeting.start && meeting.end ? { meeting: { summary: subject.trim(), start: new Date(meeting.start).toISOString(), end: new Date(meeting.end).toISOString(), location: meeting.location } } : {}),
      ...(seed.replyTo ? { replyTo: seed.replyTo } : {}),
      ...(seed.forwardOf ? { forwardOf: seed.forwardOf } : {}),
      ...(draft.current ? { replaceDraft: draft.current } : {}),
    }),
    [accountId, to, cc, bcc, subject, html, quote, priority, receipt, meeting, seed.replyTo, seed.forwardOf],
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

  const problem = (message: string): false => {
    toast.error(message);
    return false;
  };

  const validate = (): boolean => {
    const everyone = [...to, ...cc, ...bcc];
    if (!everyone.length) return problem('Nhập ít nhất một người nhận.');
    const bad = everyone.find((item) => !isMailAddress(item));
    if (bad) return problem(`Địa chỉ không hợp lệ: ${bad}`);
    if (everyone.length > maxRecipients) return problem(`Mỗi thư tối đa ${maxRecipients} người nhận.`);
    if (meeting.on && (!meeting.start || !meeting.end || new Date(meeting.end) <= new Date(meeting.start))) return problem('Giờ họp không hợp lệ: nhập giờ bắt đầu và kết thúc sau giờ bắt đầu.');
    if (!subject.trim() && !window.confirm('Thư chưa có chủ đề. Vẫn gửi?')) return false;
    return true;
  };

  const job = (): ComposeJob => ({ payload: payload(), files, seed: { ...seed, to, cc, subject, html, quote } });

  const submit = () => {
    if (validate()) onSend(job());
  };

  const schedule = async (at: Date) => {
    if (!validate()) return;
    if (at.getTime() < Date.now() + 60_000) return void toast.error('Giờ hẹn phải sau hiện tại ít nhất 1 phút.');
    try {
      await onSchedule(job(), at.toISOString());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không hẹn giờ được.');
    }
  };

  const insertSignature = (signature: MailSignature) => {
    setHtml((current) => `${current}<p></p><div>-- </div>${signature.html}`);
    touch();
  };

  const applyTemplate = (template: MailTemplate) => {
    setHtml((current) => `${template.html}${current}`);
    if (!subject.trim() && template.subject) setSubject(template.subject);
    touch();
  };

  const saveAsTemplate = async () => {
    const name = window.prompt('Tên mẫu thư', subject.trim() || 'Mẫu mới');
    if (!name?.trim()) return;
    try {
      await mailApi.saveTemplate({ name: name.trim(), subject: subject.trim(), html });
      toast.success('Đã lưu thành mẫu thư.');
      onTemplatesChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không lưu được mẫu.');
    }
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

  const accountSignatures = signatures[accountId] ?? [];
  const when = (days: number, hour: number): Date => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    date.setHours(hour, 0, 0, 0);
    return date;
  };
  const accountOptions = accounts.map((account) => ({ value: account.id, label: `${account.displayName} <${account.email}>` }));
  const title = subject.trim() || 'Thư mới';

  return (
    <div
      role="dialog"
      aria-label={title}
      className={`pointer-events-auto flex flex-col overflow-hidden rounded-lg border border-slate-300 bg-white shadow-2xl ${
        maximized
          ? `fixed inset-3 sm:inset-6 ${styles.full}`
          : minimized
            ? 'h-9 w-72 shrink-0'
            : `fixed inset-0 sm:relative sm:inset-auto sm:h-[min(640px,100dvh-24px)] sm:w-[640px] sm:min-w-[320px] sm:max-w-full sm:shrink ${styles.full}`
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
                <span className="w-14 shrink-0 whitespace-nowrap text-[12px] text-slate-500">Từ</span>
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
                  lookup={(text) => lookup(text, accountId)}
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
                lookup={(text) => lookup(text, accountId)}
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
                lookup={(text) => lookup(text, accountId)}
                onChange={(next) => {
                  setBcc(next);
                  touch();
                }}
              />
            ) : null}
            <div className="flex items-center gap-2 border-b border-slate-100 px-2 py-1">
              <span className="w-14 shrink-0 whitespace-nowrap text-[12px] text-slate-500">Chủ đề</span>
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
          {meeting.on ? (
            <div className="grid shrink-0 grid-cols-2 gap-2 border-b border-slate-100 bg-blue-50/50 px-3 py-2 text-[12px]" aria-label="Lời mời họp">
              <label className="flex items-center gap-1">Bắt đầu<input type="datetime-local" className="h-7 min-w-0 flex-1 rounded border border-slate-300 px-1" value={meeting.start} onChange={(event) => setMeeting({ ...meeting, start: event.target.value, end: meeting.end || event.target.value })} /></label>
              <label className="flex items-center gap-1">Kết thúc<input type="datetime-local" className="h-7 min-w-0 flex-1 rounded border border-slate-300 px-1" value={meeting.end} onChange={(event) => setMeeting({ ...meeting, end: event.target.value })} /></label>
              <label className="col-span-2 flex items-center gap-1">Địa điểm<input className="h-7 min-w-0 flex-1 rounded border border-slate-300 px-1" value={meeting.location} maxLength={300} onChange={(event) => setMeeting({ ...meeting, location: event.target.value })} /></label>
            </div>
          ) : null}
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
            {quote ? (
              <div className="mt-1 shrink-0">
                <div className="flex items-center gap-1">
                  <button type="button" title={quoteOpen ? 'Ẩn thư gốc' : 'Hiện thư gốc (phần trích dẫn)'} aria-label={quoteOpen ? 'Ẩn thư gốc' : 'Hiện thư gốc'} aria-expanded={quoteOpen} className="grid h-5 w-8 cursor-pointer place-items-center rounded bg-slate-200 text-slate-600 hover:bg-slate-300" onClick={() => setQuoteOpen((value) => !value)}>
                    <MoreHorizontal size={14} />
                  </button>
                  <button type="button" title="Bỏ phần trích dẫn thư gốc" aria-label="Bỏ trích dẫn" className="grid h-5 w-5 cursor-pointer place-items-center rounded text-slate-500 hover:bg-slate-200" onClick={() => { setQuote(''); touch(); }}>
                    <X size={12} />
                  </button>
                </div>
                {quoteOpen ? <iframe title="Thư gốc" sandbox="" referrerPolicy="no-referrer" srcDoc={mailFrameDocument(quote, false)} className="mt-1 h-36 w-full rounded border border-slate-200 bg-white" /> : null}
              </div>
            ) : null}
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
          <div className="flex shrink-0 flex-wrap items-center gap-1 border-t border-slate-200 bg-slate-50 px-2 py-1.5">
            <button
              type="button"
              onClick={submit}
              className="flex h-8 cursor-pointer items-center gap-1.5 rounded bg-blue-600 px-4 text-[13px] font-medium text-white hover:bg-blue-700"
            >
              <Send size={14} /> Gửi
            </button>
            <FooterMenu label="Hẹn giờ" icon={<CalendarClock size={15} />}>
              {(close) => (
                <div className="space-y-0.5">
                  {[
                    { label: 'Chiều nay 17:00', at: when(0, 17) },
                    { label: 'Sáng mai 8:00', at: when(1, 8) },
                    { label: 'Chiều mai 14:00', at: when(1, 14) },
                    { label: 'Thứ Hai tới 8:00', at: (() => { const d = when(0, 8); d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); return d; })() },
                  ].map((option) => (
                    <button key={option.label} type="button" className={menuItem} onClick={() => { close(); void schedule(option.at); }}>
                      {option.label}
                    </button>
                  ))}
                  <div className="border-t border-slate-100 p-1.5">
                    <input type="datetime-local" aria-label="Chọn giờ gửi" className="h-8 w-full rounded border border-slate-300 px-1 text-[12px]" value={customTime} onChange={(event) => setCustomTime(event.target.value)} />
                    <button type="button" disabled={!customTime} className="mt-1 h-7 w-full cursor-pointer rounded bg-blue-600 text-[12px] text-white disabled:opacity-50" onClick={() => { close(); void schedule(new Date(customTime)); }}>
                      Hẹn gửi lúc này
                    </button>
                  </div>
                </div>
              )}
            </FooterMenu>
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
            <FooterMenu label="Chữ ký" icon={<PenLine size={15} />}>
              {(close) =>
                accountSignatures.length ? (
                  accountSignatures.map((signature) => (
                    <button key={signature.id} type="button" className={menuItem} onClick={() => { insertSignature(signature); close(); }}>
                      {signature.name}
                    </button>
                  ))
                ) : (
                  <p className="px-2 py-1.5 text-[12px] text-slate-500">Hộp thư này chưa có chữ ký. Thêm ở Cài đặt Mail.</p>
                )
              }
            </FooterMenu>
            <FooterMenu label="Mẫu" icon={<FileText size={15} />}>
              {(close) => (
                <div>
                  {templates.map((template) => (
                    <button key={template.id} type="button" className={menuItem} onClick={() => { applyTemplate(template); close(); }}>
                      {template.name}
                    </button>
                  ))}
                  {templates.length === 0 ? <p className="px-2 py-1.5 text-[12px] text-slate-500">Chưa có mẫu thư.</p> : null}
                  <button type="button" className={`${menuItem} border-t border-slate-100 text-blue-700`} onClick={() => { close(); void saveAsTemplate(); }}>
                    Lưu thư này thành mẫu
                  </button>
                </div>
              )}
            </FooterMenu>
            <button type="button" aria-pressed={meeting.on} title="Mời họp (đính lời mời lịch)" className={`flex h-8 cursor-pointer items-center gap-1 rounded px-2 text-[13px] ${meeting.on ? 'bg-blue-100 text-blue-800' : 'text-slate-700 hover:bg-slate-200'}`} onClick={() => setMeeting((current) => ({ ...current, on: !current.on }))}>
              <Users size={15} />
              <span className="hidden whitespace-nowrap xl:inline">Họp</span>
            </button>
            <FooterMenu label="Mức ưu tiên" icon={<Flag size={15} className={priority === 'high' ? 'text-red-600' : priority === 'low' ? 'text-blue-600' : ''} />} iconOnly>
              {(close) => (
                <div>
                  {PRIORITIES.map((option) => (
                    <button key={option.value} type="button" className={`${menuItem} flex items-center justify-between`} onClick={() => { setPriority(option.value as typeof priority); touch(); close(); }}>
                      {option.label}
                      {priority === option.value ? <Check size={13} /> : null}
                    </button>
                  ))}
                </div>
              )}
            </FooterMenu>
            <button type="button" aria-pressed={receipt} title="Yêu cầu xác nhận đã đọc (người nhận được hỏi có gửi xác nhận hay không)" aria-label="Yêu cầu xác nhận đã đọc" className={`grid h-8 w-8 cursor-pointer place-items-center rounded ${receipt ? 'bg-blue-100 text-blue-800' : 'text-slate-700 hover:bg-slate-200'}`} onClick={() => setReceipt((value) => !value)}>
              <MailCheck size={16} />
            </button>
            <span className="min-w-0 flex-1" />
            <button type="button" title="Lưu nháp" aria-label="Lưu nháp" className="grid h-8 w-8 cursor-pointer place-items-center rounded text-slate-700 hover:bg-slate-200" onClick={() => void saveDraft(false)}>
              <Save size={16} />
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
