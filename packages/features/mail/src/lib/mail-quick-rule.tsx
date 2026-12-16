'use client';

import { MAIL_CATEGORIES, type MailFolder } from '@enterprise-platform/contracts-mail';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { useEffect, useState } from 'react';
import { mailApi } from './mail-api';
import { MailDialog, buttonClass, inputClass, primaryClass } from './mail-dialog';

export type QuickRuleKind = 'sender' | 'domain' | 'subject';

const KINDS = [
  { value: 'sender', label: 'từ người gửi' },
  { value: 'domain', label: 'từ miền (cùng tên miền)' },
  { value: 'subject', label: 'có chủ đề chứa' },
];
const NEW_FOLDER = '__new__';
const NONE = '';

/** Chủ đề bỏ tiền tố trả lời/chuyển tiếp (Re:, Fwd:, TR:...) để làm điều kiện luật. */
export function subjectCore(subject: string): string {
  return subject.replace(/^((re|fwd?|tr|fw)\s*:\s*)+/i, '').trim();
}

/** Chuỗi điều kiện gửi cho luật: người gửi và miền đều khớp theo "người gửi chứa". */
export function ruleConditionFor(kind: QuickRuleKind, value: string): { from?: string; subject?: string } {
  const text = value.trim();
  return kind === 'subject' ? { subject: text } : { from: kind === 'domain' && !text.startsWith('@') ? `@${text}` : text };
}

/** Tên luật gợi ý để người dùng nhận ra trong danh sách luật. */
export function ruleNameFor(kind: QuickRuleKind, value: string, folderName: string): string {
  const what = kind === 'subject' ? `Chủ đề "${value.trim()}"` : kind === 'domain' ? `Miền ${value.trim().replace(/^@/, '')}` : `Từ ${value.trim()}`;
  return `${what} -> ${folderName || 'luật'}`.slice(0, 100);
}

/**
 * Luật tự động một bước dạng câu: "Khi thư [từ người gửi / từ miền / có chủ đề chứa] [..] thì [chuyển vào thư mục ..] [gắn danh mục] [đã đọc] [gắn cờ]".
 * Xem trước số thư khớp ở thư mục đang xem; tuỳ chọn áp ngay cho thư hiện có. Luật chạy phía ERP: khi hệ thống quét thư mới và khi bạn đang mở Mail.
 */
export function MailQuickRuleDialog({
  accountId,
  kind: initialKind,
  value: initialValue,
  folders,
  currentFolder,
  presetFolder,
  onClose,
  onDone,
}: {
  accountId: string;
  kind: QuickRuleKind;
  value: string;
  folders: readonly MailFolder[];
  currentFolder: string;
  presetFolder?: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [kind, setKind] = useState<QuickRuleKind>(initialKind);
  const [value, setValue] = useState(initialValue);
  const [target, setTarget] = useState(presetFolder ?? NONE);
  const [newName, setNewName] = useState('');
  const [category, setCategory] = useState(NONE);
  const [markRead, setMarkRead] = useState(false);
  const [flag, setFlag] = useState(false);
  const [apply, setApply] = useState(true);
  const [matches, setMatches] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!value.trim()) return void setMatches(null);
    let cancelled = false;
    const handle = window.setTimeout(() => {
      void mailApi
        .list({ account: accountId, folder: currentFolder, q: value.trim().replace(/^@/, ''), scope: kind === 'subject' ? 'subject' : 'from', page: 1, pageSize: 1 })
        .then((result) => !cancelled && setMatches(result.total))
        .catch(() => !cancelled && setMatches(null));
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [accountId, currentFolder, kind, value]);

  const options = [
    { value: NONE, label: 'Giữ nguyên thư mục' },
    ...folders.filter((folder) => folder.role !== 'inbox' && folder.path !== currentFolder).map((folder) => ({ value: folder.path, label: folder.name })),
    { value: NEW_FOLDER, label: 'Thư mục mới...' },
  ];
  const nothing = target === NONE && !category && !markRead && !flag;

  const submit = async () => {
    if (!value.trim()) return setError('Nhập điều kiện.');
    if (nothing) return setError('Chọn ít nhất một việc cần làm.');
    if (target === NEW_FOLDER && !newName.trim()) return setError('Nhập tên thư mục mới.');
    setBusy(true);
    setError('');
    try {
      let path = target;
      let folderName = folders.find((folder) => folder.path === target)?.name ?? '';
      if (target === NEW_FOLDER) {
        const name = newName.trim();
        await mailApi.createFolder(accountId, name);
        const fresh = await mailApi.folders(accountId);
        const created = fresh.find((folder) => folder.name === name) ?? fresh.find((folder) => folder.path === name || folder.path.endsWith(`${folder.delimiter}${name}`));
        if (!created) throw new Error('Đã tạo thư mục nhưng chưa thấy trên máy chủ. Thử lại sau giây lát.');
        path = created.path;
        folderName = name;
      }
      await mailApi.saveRule(accountId, {
        name: ruleNameFor(kind, value, folderName),
        conditions: ruleConditionFor(kind, value),
        actions: { ...(path ? { moveTo: path } : {}), ...(category ? { category: Number(category) } : {}), ...(markRead ? { markRead: true } : {}), ...(flag ? { flag: true } : {}) },
      });
      if (apply) {
        const result = await mailApi.runRules(accountId, currentFolder);
        toast.success(`Đã tạo luật và áp cho thư hiện có: ${result.matched} thư khớp.`);
      } else toast.success('Đã tạo luật. Thư mới sẽ được xử lý khi hệ thống quét hoặc khi bạn mở Mail.');
      onDone();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tạo được luật.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <MailDialog title="Luật tự động" onClose={onClose} width={520}>
      <div className="space-y-3 text-[13px]">
        <div className="grid grid-cols-[auto_minmax(0,170px)_minmax(0,1fr)] items-center gap-2">
          <span className="whitespace-nowrap font-medium">Khi thư</span>
          <SearchableSelect options={KINDS} value={kind} searchInDropdown hideDropdownSearch height={34} onChange={(next) => setKind(next as QuickRuleKind)} />
          <input className={inputClass} aria-label="Điều kiện" value={value} maxLength={200} onChange={(event) => setValue(event.target.value)} />
        </div>
        <p className="text-[12px] text-slate-500" aria-live="polite">
          {matches === null ? '' : `Khớp ${matches} thư trong thư mục đang xem.`}
        </p>
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2">
          <span className="whitespace-nowrap font-medium">Thì chuyển vào</span>
          <SearchableSelect options={options} value={target} searchInDropdown height={34} onChange={setTarget} />
        </div>
        {target === NEW_FOLDER ? <input className={inputClass} aria-label="Tên thư mục mới" placeholder="Tên thư mục mới (có dấu được)" maxLength={100} autoFocus value={newName} onChange={(event) => setNewName(event.target.value)} /> : null}
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2">
          <span className="whitespace-nowrap font-medium">Gắn danh mục</span>
          <SearchableSelect options={[{ value: NONE, label: 'Không' }, ...MAIL_CATEGORIES.map((item) => ({ value: String(item.id), label: item.label }))]} value={category} searchInDropdown hideDropdownSearch height={34} onChange={setCategory} />
        </div>
        <div className="flex flex-wrap gap-4">
          <label className="flex cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={markRead} onChange={(event) => setMarkRead(event.target.checked)} /> Đánh dấu đã đọc
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={flag} onChange={(event) => setFlag(event.target.checked)} /> Gắn cờ
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={apply} onChange={(event) => setApply(event.target.checked)} /> Áp dụng cho thư hiện có
          </label>
        </div>
        {error ? <p role="alert" className="text-[12px] text-red-700">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className={buttonClass} onClick={onClose}>
            Huỷ
          </button>
          <button type="button" className={primaryClass} disabled={busy} onClick={() => void submit()}>
            Tạo luật
          </button>
        </div>
      </div>
    </MailDialog>
  );
}
