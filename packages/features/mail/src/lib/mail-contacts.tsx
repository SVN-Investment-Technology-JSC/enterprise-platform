'use client';

import type { MailContact, SaveMailContactRequest } from '@enterprise-platform/contracts-mail';
import { isMailAddress } from '@enterprise-platform/contracts-mail';
import { toast } from '@enterprise-platform/shared-ui';
import { Download, Mail, Plus, Search, Trash2, Upload, User, Users } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { mailApi } from './mail-api';
import { contactsFromCsv, contactsFromVcf, contactsToCsv, contactsToVcf } from './mail-contacts-io';
import { MailDialog, buttonClass, inputClass, primaryClass } from './mail-dialog';
import { GroupsPanel } from './mail-settings-panels';

interface Draft {
  id?: string;
  name: string;
  emails: string;
  phones: string;
  company: string;
  title: string;
  note: string;
}

const blank: Draft = { name: '', emails: '', phones: '', company: '', title: '', note: '' };
const toDraft = (contact: MailContact): Draft => ({ id: contact.id, name: contact.name, emails: contact.emails.join('\n'), phones: contact.phones.join('\n'), company: contact.company, title: contact.title, note: contact.note });
const lines = (value: string): string[] => value.split(/[\n,;]+/).map((item) => item.trim()).filter(Boolean);

function save(blob: BlobPart, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([blob], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Danh bạ cá nhân kiểu Outlook "Người": danh sách có tìm kiếm, thẻ liên hệ (nhiều email, điện thoại, công ty, chức vụ, ghi chú), nhóm/danh sách phân phối,
 * nhập/xuất CSV và vCard. Từ thẻ: Soạn thư, xem thư gần đây với người này. Danh bạ riêng từng người dùng.
 */
export function MailContactsDialog({ onClose, onCompose, onRecent }: { onClose: () => void; onCompose: (addresses: string[]) => void; onRecent: (address: string) => void }) {
  const [tab, setTab] = useState<'people' | 'groups'>('people');
  const [q, setQ] = useState('');
  const [list, setList] = useState<MailContact[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    void mailApi
      .contacts(q)
      .then(setList)
      .catch((cause) => toast.error(cause instanceof Error ? cause.message : 'Không tải được danh bạ.'));
  }, [q]);
  useEffect(() => {
    const handle = window.setTimeout(load, q ? 250 : 0);
    return () => window.clearTimeout(handle);
  }, [load, q]);

  const submit = async () => {
    if (!draft) return;
    const emails = lines(draft.emails);
    const bad = emails.find((address) => !isMailAddress(address));
    if (bad) return setError(`Địa chỉ không hợp lệ: ${bad}`);
    if (!draft.name.trim() && emails.length === 0) return setError('Nhập tên hoặc email.');
    const input: SaveMailContactRequest = { ...(draft.id ? { id: draft.id } : {}), name: draft.name.trim(), emails, phones: lines(draft.phones), company: draft.company.trim(), title: draft.title.trim(), note: draft.note };
    try {
      await mailApi.saveContact(input);
      setDraft(null);
      setError('');
      load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được.');
    }
  };

  const remove = async (contact: MailContact) => {
    if (!window.confirm(`Xoá liên hệ ${contact.name}?`)) return;
    try {
      await mailApi.deleteContact(contact.id);
      if (draft?.id === contact.id) setDraft(null);
      load();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Không xoá được.');
    }
  };

  const importFile = async (chosen: File | undefined) => {
    if (!chosen) return;
    try {
      const text = await chosen.text();
      const contacts = /\.vcf$/i.test(chosen.name) || /^BEGIN:VCARD/im.test(text) ? contactsFromVcf(text) : contactsFromCsv(text);
      if (!contacts.length) return void toast.error('Không thấy liên hệ nào trong tệp (CSV cần dòng tiêu đề: Tên, Email, Điện thoại...).');
      const result = await mailApi.importContacts(contacts);
      toast.success(`Đã nhập: ${result.created} mới, ${result.updated} cập nhật, ${result.skipped} bỏ qua.`);
      load();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Không nhập được.');
    }
  };

  return (
    <MailDialog title="Danh bạ" onClose={onClose} width={860}>
      <div className="space-y-3">
        <div role="tablist" aria-label="Danh bạ" className="flex gap-1 border-b border-slate-200 pb-2">
          {([['people', 'Người', <User key="u" size={14} />], ['groups', 'Nhóm', <Users key="g" size={14} />]] as const).map(([id, label, icon]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className={`flex h-7 cursor-pointer items-center gap-1 rounded px-2.5 text-[13px] ${tab === id ? 'bg-blue-600 font-medium text-white' : 'text-slate-700 hover:bg-slate-100'}`} onClick={() => setTab(id)}>
              {icon} {label}
            </button>
          ))}
        </div>
        {tab === 'groups' ? (
          <GroupsPanel />
        ) : (
          <div className="grid gap-3 md:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
            <div className="min-w-0 space-y-2">
              <div className="flex items-center gap-1.5">
                <div className="relative min-w-0 flex-1">
                  <Search size={14} className="pointer-events-none absolute left-2.5 top-2.5 text-slate-400" />
                  <input className={`${inputClass} h-8 pl-8`} aria-label="Tìm liên hệ" placeholder="Tìm liên hệ" value={q} onChange={(event) => setQ(event.target.value)} />
                </div>
                <button type="button" title="Liên hệ mới" aria-label="Liên hệ mới" className={`${buttonClass} h-8 w-8 !px-0`} onClick={() => setDraft({ ...blank })}>
                  <Plus size={15} />
                </button>
                <button type="button" title="Nhập từ CSV hoặc vCard (.vcf)" aria-label="Nhập danh bạ" className={`${buttonClass} h-8 w-8 !px-0`} onClick={() => file.current?.click()}>
                  <Upload size={15} />
                </button>
                <button type="button" title="Xuất CSV" aria-label="Xuất CSV" disabled={!list.length} className={`${buttonClass} h-8 w-8 !px-0`} onClick={() => save(contactsToCsv(list), 'danh-ba.csv', 'text/csv;charset=utf-8')}>
                  <Download size={15} />
                </button>
                <button type="button" title="Xuất vCard (.vcf)" aria-label="Xuất vCard" disabled={!list.length} className={`${buttonClass} h-8 !px-1.5 text-[11px]`} onClick={() => save(contactsToVcf(list), 'danh-ba.vcf', 'text/vcard;charset=utf-8')}>
                  .vcf
                </button>
                <input ref={file} type="file" accept=".csv,.vcf,text/csv,text/vcard" hidden onChange={(event) => { void importFile(event.target.files?.[0]); event.target.value = ''; }} />
              </div>
              <ul className="max-h-[48dvh] divide-y divide-slate-100 overflow-y-auto rounded border border-slate-200" aria-label="Liên hệ">
                {list.map((contact) => (
                  <li key={contact.id}>
                    <button type="button" className={`flex w-full cursor-pointer flex-col px-3 py-1.5 text-left hover:bg-slate-50 ${draft?.id === contact.id ? 'bg-blue-50' : ''}`} onClick={() => { setDraft(toDraft(contact)); setError(''); }}>
                      <span className="truncate text-[13px] font-medium text-slate-900">{contact.name}</span>
                      <span className="truncate text-[12px] text-slate-500">{[contact.emails[0], contact.company].filter(Boolean).join(' · ')}</span>
                    </button>
                  </li>
                ))}
                {list.length === 0 ? <li className="px-3 py-4 text-center text-[12px] text-slate-500">{q ? 'Không có liên hệ phù hợp.' : 'Chưa có liên hệ. Thêm tay, nhập tệp, hoặc chuột phải người gửi trong thư -> Thêm vào danh bạ.'}</li> : null}
              </ul>
            </div>
            <div className="min-w-0">
              {draft ? (
                <div className="space-y-2" aria-label="Thẻ liên hệ">
                  <div className="grid grid-cols-2 gap-2">
                    <input className={inputClass} aria-label="Tên" placeholder="Tên" maxLength={200} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
                    <input className={inputClass} aria-label="Công ty" placeholder="Công ty" maxLength={200} value={draft.company} onChange={(event) => setDraft({ ...draft, company: event.target.value })} />
                    <input className={inputClass} aria-label="Chức vụ" placeholder="Chức vụ" maxLength={200} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
                    <span />
                    <textarea className={`${inputClass} h-20 py-1.5`} aria-label="Email" placeholder="Email (mỗi dòng một địa chỉ; dòng đầu là chính)" value={draft.emails} onChange={(event) => setDraft({ ...draft, emails: event.target.value })} />
                    <textarea className={`${inputClass} h-20 py-1.5`} aria-label="Điện thoại" placeholder="Điện thoại (mỗi dòng một số)" value={draft.phones} onChange={(event) => setDraft({ ...draft, phones: event.target.value })} />
                  </div>
                  <textarea className={`${inputClass} h-16 py-1.5`} aria-label="Ghi chú" placeholder="Ghi chú" maxLength={2000} value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
                  {error ? <p role="alert" className="text-[12px] text-red-700">{error}</p> : null}
                  <div className="flex flex-wrap items-center gap-2">
                    {draft.id ? (
                      <>
                        <button type="button" className={`${buttonClass} h-8`} disabled={!lines(draft.emails).length} onClick={() => { onCompose(lines(draft.emails).slice(0, 1)); onClose(); }}>
                          <Mail size={14} /> Soạn thư
                        </button>
                        <button type="button" className={`${buttonClass} h-8`} disabled={!lines(draft.emails).length} onClick={() => { onRecent(lines(draft.emails)[0]!); onClose(); }}>
                          Thư gần đây
                        </button>
                        <button type="button" aria-label="Xoá liên hệ" title="Xoá liên hệ" className={`${buttonClass} h-8 w-8 !px-0 text-red-700`} onClick={() => { const found = list.find((item) => item.id === draft.id); if (found) void remove(found); }}>
                          <Trash2 size={14} />
                        </button>
                      </>
                    ) : null}
                    <span className="flex-1" />
                    <button type="button" className={`${buttonClass} h-8`} onClick={() => { setDraft(null); setError(''); }}>
                      Đóng thẻ
                    </button>
                    <button type="button" className={`${primaryClass} h-8`} onClick={() => void submit()}>
                      Lưu
                    </button>
                  </div>
                </div>
              ) : (
                <p className="grid h-40 place-items-center text-[13px] text-slate-500">Chọn một liên hệ hoặc bấm + để thêm.</p>
              )}
            </div>
          </div>
        )}
      </div>
    </MailDialog>
  );
}
