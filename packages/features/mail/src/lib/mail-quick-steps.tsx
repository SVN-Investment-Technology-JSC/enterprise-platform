'use client';

import { MAIL_CATEGORIES, type MailFolder } from '@enterprise-platform/contracts-mail';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Plus, Trash2, Zap } from 'lucide-react';
import { useState } from 'react';
import { buttonClass, inputClass, primaryClass } from './mail-dialog';
import { MAX_QUICK_STEPS, type MailPrefs, type QuickAction, type QuickStep } from './mail-prefs';

const KINDS = [
  { value: 'move', label: 'Chuyển vào thư mục' },
  { value: 'archive', label: 'Lưu trữ' },
  { value: 'delete', label: 'Xoá (vào Thùng rác)' },
  { value: 'category', label: 'Gắn danh mục' },
  { value: 'flag', label: 'Gắn cờ' },
  { value: 'seen', label: 'Đánh dấu đã đọc' },
  { value: 'forward', label: 'Chuyển tiếp cho (mở sẵn thư)' },
];

const blank = (kind: string, folders: readonly MailFolder[]): QuickAction => {
  switch (kind) {
    case 'move':
      return { kind: 'move', path: folders[0]?.path ?? 'INBOX' };
    case 'category':
      return { kind: 'category', id: 1 };
    case 'forward':
      return { kind: 'forward', to: '' };
    case 'archive':
    case 'delete':
    case 'flag':
    case 'seen':
      return { kind };
    default:
      return { kind: 'flag' };
  }
};

/**
 * Bước nhanh: chuỗi thao tác chạy một lần bấm trên các thư đang chọn. Lưu theo trình duyệt (không đồng bộ giữa máy), tối đa 8 bước nhanh,
 * mỗi bước tối đa 6 thao tác. Chuyển/lưu trữ/xoá luôn chạy sau cùng; chuyển tiếp chỉ mở sẵn thư để bạn bấm Gửi.
 */
export function QuickStepsPanel({ prefs, onPrefs, folders }: { prefs: MailPrefs; onPrefs: (next: MailPrefs) => void; folders: readonly MailFolder[] }) {
  const [draft, setDraft] = useState<QuickStep | null>(null);
  const save = () => {
    if (!draft || !draft.name.trim() || !draft.actions.length) return;
    const clean: QuickStep = { ...draft, name: draft.name.trim() };
    const exists = prefs.quickSteps.some((step) => step.id === clean.id);
    onPrefs({ ...prefs, quickSteps: exists ? prefs.quickSteps.map((step) => (step.id === clean.id ? clean : step)) : [...prefs.quickSteps, clean] });
    setDraft(null);
  };
  const folderOptions = folders.map((folder) => ({ value: folder.path, label: folder.name }));
  const setAction = (index: number, action: QuickAction) => draft && setDraft({ ...draft, actions: draft.actions.map((item, i) => (i === index ? action : item)) });

  return (
    <section className="space-y-2" aria-label="Bước nhanh">
      {draft ? (
        <div className="space-y-2 rounded border border-slate-200 p-3">
          <input className={inputClass} aria-label="Tên bước nhanh" placeholder="Tên bước nhanh" maxLength={40} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          {draft.actions.map((action, index) => (
            <div key={index} className="flex items-center gap-1.5">
              <div className="w-48 shrink-0">
                <SearchableSelect options={KINDS} value={action.kind} searchInDropdown hideDropdownSearch height={32} onChange={(value) => setAction(index, blank(value, folders))} />
              </div>
              <div className="min-w-0 flex-1">
                {action.kind === 'move' ? <SearchableSelect options={folderOptions} value={action.path} searchInDropdown height={32} onChange={(value) => setAction(index, { kind: 'move', path: value })} /> : null}
                {action.kind === 'category' ? (
                  <SearchableSelect options={MAIL_CATEGORIES.map((category) => ({ value: String(category.id), label: category.label }))} value={String(action.id)} searchInDropdown hideDropdownSearch height={32} onChange={(value) => setAction(index, { kind: 'category', id: Number(value) })} />
                ) : null}
                {action.kind === 'forward' ? <input className={`${inputClass} h-8`} aria-label="Người nhận chuyển tiếp" placeholder="email@congty.vn" value={action.to} onChange={(event) => setAction(index, { kind: 'forward', to: event.target.value })} /> : null}
              </div>
              <button type="button" aria-label="Bỏ thao tác" title="Bỏ thao tác" className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded text-slate-500 hover:bg-slate-100 hover:text-red-600" onClick={() => setDraft({ ...draft, actions: draft.actions.filter((_, i) => i !== index) })}>
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <button type="button" className={`${buttonClass} h-8`} disabled={draft.actions.length >= 6} onClick={() => setDraft({ ...draft, actions: [...draft.actions, blank('flag', folders)] })}>
              <Plus size={13} /> Thêm thao tác
            </button>
            <span className="flex-1" />
            <button type="button" className={`${buttonClass} h-8`} onClick={() => setDraft(null)}>
              Huỷ
            </button>
            <button type="button" className={`${primaryClass} h-8`} disabled={!draft.name.trim() || !draft.actions.length} onClick={save}>
              Lưu
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className={`${buttonClass} h-8`} disabled={prefs.quickSteps.length >= MAX_QUICK_STEPS} onClick={() => setDraft({ id: `qs${Date.now().toString(36)}`, name: '', actions: [blank('flag', folders)] })}>
          <Plus size={13} /> Bước nhanh mới
        </button>
      )}
      <ul className="divide-y divide-slate-100 rounded border border-slate-200">
        {prefs.quickSteps.map((step) => (
          <li key={step.id} className="flex items-center gap-2 px-3 py-2 text-[13px]">
            <Zap size={14} className="shrink-0 text-amber-600" />
            <span className="min-w-0 flex-1 truncate font-medium">{step.name}</span>
            <span className="hidden min-w-0 truncate text-[12px] text-slate-500 sm:inline">{step.actions.map((action) => KINDS.find((kind) => kind.value === action.kind)?.label).join(' + ')}</span>
            <button type="button" className="cursor-pointer text-[12px] text-blue-700 hover:underline" onClick={() => setDraft({ ...step, actions: [...step.actions] })}>
              Sửa
            </button>
            <button type="button" aria-label={`Xoá ${step.name}`} className="cursor-pointer text-slate-500 hover:text-red-600" onClick={() => onPrefs({ ...prefs, quickSteps: prefs.quickSteps.filter((item) => item.id !== step.id) })}>
              <Trash2 size={13} />
            </button>
          </li>
        ))}
        {prefs.quickSteps.length === 0 ? <li className="px-3 py-3 text-[12px] text-slate-500">Chưa có bước nhanh. Ví dụ: Gắn danh mục + gắn cờ, hoặc Chuyển vào thư mục + đánh dấu đã đọc.</li> : null}
      </ul>
    </section>
  );
}
