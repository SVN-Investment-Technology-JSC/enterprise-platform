'use client';

import { MAIL_CATEGORIES, type MailAccountInfo, type MailContactGroup, type MailFolder, type MailRule, type MailScheduledItem, type MailSignature, type MailTemplate, type MailVacation } from '@enterprise-platform/contracts-mail';
import { Popconfirm, SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { Play, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { mailApi } from './mail-api';
import { Field, buttonClass, inputClass, primaryClass } from './mail-dialog';
import { MailEditor } from './mail-editor';
import { fullDate } from './mail-model';

const fail = (error: unknown) => toast.error(error instanceof Error ? error.message : 'Không thực hiện được.');

function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded border border-dashed border-slate-300 px-3 py-4 text-center text-[13px] text-slate-500">{children}</p>;
}

function Row({ title, hint, onEdit, onDelete, extra }: { title: string; hint?: string; onEdit?: () => void; onDelete: () => void | Promise<void>; extra?: ReactNode }) {
  return (
    <li className="flex items-center gap-2 rounded border border-slate-200 px-3 py-2">
      {extra}
      <button type="button" className="min-w-0 flex-1 cursor-pointer text-left" onClick={onEdit} disabled={!onEdit}>
        <span className="block truncate text-[13px] font-medium text-slate-800">{title}</span>
        {hint ? <span className="block truncate text-[12px] text-slate-500">{hint}</span> : null}
      </button>
      <Popconfirm title="Xoá mục này?" okText="Xoá" onConfirm={onDelete}>
        <button type="button" aria-label={`Xoá ${title}`} className="cursor-pointer rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-red-600">
          <Trash2 size={15} />
        </button>
      </Popconfirm>
    </li>
  );
}

// ------------------------------------------------------------------ chữ ký
export function SignaturesPanel({ account }: { account: MailAccountInfo }) {
  const [list, setList] = useState<MailSignature[]>([]);
  const [draft, setDraft] = useState<{ id?: string; name: string; html: string; defaultNew: boolean; defaultReply: boolean } | null>(null);
  const load = useCallback(() => void mailApi.signatures(account.id).then(setList).catch(fail), [account.id]);
  useEffect(load, [load]);
  const save = async () => {
    if (!draft) return;
    try {
      await mailApi.saveSignature(account.id, draft);
      setDraft(null);
      load();
    } catch (error) {
      fail(error);
    }
  };
  return (
    <div className="space-y-3">
      <p className="text-[12px] text-slate-500">Mỗi hộp thư có nhiều chữ ký; chọn mặc định riêng cho thư mới và cho thư trả lời/chuyển tiếp.</p>
      {list.length === 0 && !draft ? <Empty>Chưa có chữ ký.{account.signature ? ' Hộp thư đang dùng chữ ký cũ.' : ''}</Empty> : null}
      <ul className="space-y-1.5">
        {list.map((item) => (
          <Row
            key={item.id}
            title={item.name}
            hint={[item.defaultNew ? 'Mặc định thư mới' : '', item.defaultReply ? 'Mặc định trả lời' : ''].filter(Boolean).join(' · ')}
            onEdit={() => setDraft({ id: item.id, name: item.name, html: item.html, defaultNew: item.defaultNew, defaultReply: item.defaultReply })}
            onDelete={async () => {
              await mailApi.deleteSignature(item.id).catch(fail);
              load();
            }}
          />
        ))}
      </ul>
      {draft ? (
        <div className="space-y-2 rounded border border-slate-200 p-3">
          <Field label="Tên chữ ký">
            <input className={inputClass} value={draft.name} maxLength={100} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </Field>
          <div className="flex h-44 flex-col">
            <MailEditor value={draft.html} onChange={(html) => setDraft({ ...draft, html })} minHeight={80} label="Chữ ký" />
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <input type="checkbox" checked={draft.defaultNew} onChange={(event) => setDraft({ ...draft, defaultNew: event.target.checked })} /> Mặc định cho thư mới
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <input type="checkbox" checked={draft.defaultReply} onChange={(event) => setDraft({ ...draft, defaultReply: event.target.checked })} /> Mặc định cho thư trả lời và chuyển tiếp
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" className={buttonClass} onClick={() => setDraft(null)}>
              Huỷ
            </button>
            <button type="button" className={primaryClass} onClick={() => void save()} disabled={!draft.name.trim()}>
              Lưu chữ ký
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className={buttonClass} onClick={() => setDraft({ name: '', html: '', defaultNew: list.length === 0, defaultReply: list.length === 0 })}>
          <Plus size={14} /> Thêm chữ ký
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ mẫu thư
export function TemplatesPanel() {
  const [list, setList] = useState<MailTemplate[]>([]);
  const [draft, setDraft] = useState<{ id?: string; name: string; subject: string; html: string } | null>(null);
  const load = useCallback(() => void mailApi.templates().then(setList).catch(fail), []);
  useEffect(load, [load]);
  return (
    <div className="space-y-3">
      <p className="text-[12px] text-slate-500">Mẫu thư và phản hồi nhanh dùng khi soạn thư (nút "Mẫu" trong khung soạn).</p>
      {list.length === 0 && !draft ? <Empty>Chưa có mẫu thư.</Empty> : null}
      <ul className="space-y-1.5">
        {list.map((item) => (
          <Row
            key={item.id}
            title={item.name}
            hint={item.subject}
            onEdit={() => setDraft({ id: item.id, name: item.name, subject: item.subject, html: item.html })}
            onDelete={async () => {
              await mailApi.deleteTemplate(item.id).catch(fail);
              load();
            }}
          />
        ))}
      </ul>
      {draft ? (
        <div className="space-y-2 rounded border border-slate-200 p-3">
          <Field label="Tên mẫu">
            <input className={inputClass} value={draft.name} maxLength={100} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </Field>
          <Field label="Chủ đề (tuỳ chọn)">
            <input className={inputClass} value={draft.subject} maxLength={300} onChange={(event) => setDraft({ ...draft, subject: event.target.value })} />
          </Field>
          <div className="flex h-52 flex-col">
            <MailEditor value={draft.html} onChange={(html) => setDraft({ ...draft, html })} minHeight={100} label="Nội dung mẫu" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className={buttonClass} onClick={() => setDraft(null)}>
              Huỷ
            </button>
            <button
              type="button"
              className={primaryClass}
              disabled={!draft.name.trim()}
              onClick={async () => {
                try {
                  await mailApi.saveTemplate(draft);
                  setDraft(null);
                  load();
                } catch (error) {
                  fail(error);
                }
              }}
            >
              Lưu mẫu
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className={buttonClass} onClick={() => setDraft({ name: '', subject: '', html: '' })}>
          <Plus size={14} /> Thêm mẫu thư
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ luật
const NONE = '__none__';

export function RulesPanel({ account, folders }: { account: MailAccountInfo; folders: readonly MailFolder[] }) {
  const [rules, setRules] = useState<MailRule[]>([]);
  const [draft, setDraft] = useState<{ id?: string; name: string; enabled: boolean; from: string; to: string; subject: string; attachment: 'any' | 'yes' | 'no'; moveTo: string; category: string; markRead: boolean; flag: boolean; remove: boolean; stop: boolean } | null>(null);
  const [running, setRunning] = useState(false);
  const load = useCallback(() => void mailApi.rules(account.id).then(setRules).catch(fail), [account.id]);
  useEffect(load, [load]);
  const folderOptions = [
    { value: NONE, label: 'Không chuyển' },
    { value: 'junk', label: 'Thư rác' },
    { value: 'archive', label: 'Lưu trữ' },
    ...folders.filter((folder) => folder.role === 'other').map((folder) => ({ value: folder.path, label: folder.name })),
  ];
  const categoryOptions = [{ value: NONE, label: 'Không gắn' }, ...MAIL_CATEGORIES.map((category) => ({ value: String(category.id), label: category.label }))];
  const attachmentOptions = [
    { value: 'any', label: 'Không xét' },
    { value: 'yes', label: 'Có đính kèm' },
    { value: 'no', label: 'Không đính kèm' },
  ];
  const describe = (rule: MailRule) =>
    [
      rule.conditions.from ? `Từ ${rule.conditions.from}` : '',
      rule.conditions.to ? `Đến ${rule.conditions.to}` : '',
      rule.conditions.subject ? `Chủ đề có "${rule.conditions.subject}"` : '',
      rule.conditions.hasAttachment !== undefined ? (rule.conditions.hasAttachment ? 'có đính kèm' : 'không đính kèm') : '',
    ]
      .filter(Boolean)
      .join(', ') +
    ' → ' +
    [rule.actions.moveTo ? `chuyển ${rule.actions.moveTo}` : '', rule.actions.delete ? 'xoá' : '', rule.actions.category ? `danh mục ${rule.actions.category}` : '', rule.actions.markRead ? 'đã đọc' : '', rule.actions.flag ? 'gắn cờ' : ''].filter(Boolean).join(', ');
  const save = async () => {
    if (!draft) return;
    try {
      await mailApi.saveRule(account.id, {
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name.trim() || 'Luật mới',
        enabled: draft.enabled,
        conditions: { ...(draft.from.trim() ? { from: draft.from.trim() } : {}), ...(draft.to.trim() ? { to: draft.to.trim() } : {}), ...(draft.subject.trim() ? { subject: draft.subject.trim() } : {}), ...(draft.attachment !== 'any' ? { hasAttachment: draft.attachment === 'yes' } : {}) },
        actions: { ...(draft.moveTo !== NONE && !draft.remove ? { moveTo: draft.moveTo } : {}), ...(draft.category !== NONE ? { category: Number(draft.category) } : {}), ...(draft.markRead ? { markRead: true } : {}), ...(draft.flag ? { flag: true } : {}), ...(draft.remove ? { delete: true } : {}) },
        stopProcessing: draft.stop,
      });
      setDraft(null);
      load();
    } catch (error) {
      fail(error);
    }
  };
  const move = async (index: number, delta: number) => {
    const ids = rules.map((rule) => rule.id);
    const target = index + delta;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target]!, ids[index]!];
    try {
      setRules(await mailApi.reorderRules(account.id, ids));
    } catch (error) {
      fail(error);
    }
  };
  const run = async () => {
    setRunning(true);
    try {
      const result = await mailApi.runRules(account.id, 'INBOX');
      toast.success(`Đã chạy luật trên ${result.checked} thư, ${result.matched} thư khớp.`);
    } catch (error) {
      fail(error);
    } finally {
      setRunning(false);
    }
  };
  return (
    <div className="space-y-3">
      <p className="text-[12px] text-slate-500">Luật chạy phía ERP, không phải luật của máy chủ mail: áp cho thư mới khi hệ thống quét hộp thư (vài phút một lần) hoặc khi bạn đang mở Mail, và khi bạn bấm "Chạy luật trên thư hiện có". Luật ở trên xét trước.</p>
      {rules.length === 0 && !draft ? <Empty>Chưa có luật.</Empty> : null}
      <ul className="space-y-1.5">
        {rules.map((rule, index) => (
          <Row
            key={rule.id}
            title={`${rule.name}${rule.enabled ? '' : ' (tắt)'}`}
            hint={describe(rule)}
            onEdit={() =>
              setDraft({
                id: rule.id,
                name: rule.name,
                enabled: rule.enabled,
                from: rule.conditions.from ?? '',
                to: rule.conditions.to ?? '',
                subject: rule.conditions.subject ?? '',
                attachment: rule.conditions.hasAttachment === undefined ? 'any' : rule.conditions.hasAttachment ? 'yes' : 'no',
                moveTo: rule.actions.moveTo ?? NONE,
                category: rule.actions.category ? String(rule.actions.category) : NONE,
                markRead: rule.actions.markRead === true,
                flag: rule.actions.flag === true,
                remove: rule.actions.delete === true,
                stop: rule.stopProcessing,
              })
            }
            extra={
              <span className="flex shrink-0 items-center gap-1">
                <input
                  type="checkbox"
                  aria-label={`Bật luật ${rule.name}`}
                  title={rule.enabled ? 'Đang bật: bấm để tắt' : 'Đang tắt: bấm để bật'}
                  checked={rule.enabled}
                  onChange={() => void mailApi.saveRule(account.id, { id: rule.id, name: rule.name, enabled: !rule.enabled, conditions: rule.conditions, actions: rule.actions, stopProcessing: rule.stopProcessing }).then(load).catch(fail)}
                />
                <button type="button" aria-label={`Đưa luật ${rule.name} lên`} title="Lên (xét trước)" disabled={index === 0} className="cursor-pointer rounded px-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30" onClick={() => void move(index, -1)}>
                  ▲
                </button>
                <button type="button" aria-label={`Đưa luật ${rule.name} xuống`} title="Xuống (xét sau)" disabled={index === rules.length - 1} className="cursor-pointer rounded px-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30" onClick={() => void move(index, 1)}>
                  ▼
                </button>
              </span>
            }
            onDelete={async () => {
              await mailApi.deleteRule(rule.id).catch(fail);
              load();
            }}
          />
        ))}
      </ul>
      {draft ? (
        <div className="space-y-2 rounded border border-slate-200 p-3">
          <Field label="Tên luật">
            <input className={inputClass} value={draft.name} maxLength={100} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </Field>
          <p className="text-[12px] font-medium text-slate-600">Khi thư thoả mọi điều kiện sau</p>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Người gửi chứa">
              <input className={inputClass} value={draft.from} onChange={(event) => setDraft({ ...draft, from: event.target.value })} />
            </Field>
            <Field label="Người nhận chứa">
              <input className={inputClass} value={draft.to} onChange={(event) => setDraft({ ...draft, to: event.target.value })} />
            </Field>
            <Field label="Chủ đề chứa">
              <input className={inputClass} value={draft.subject} onChange={(event) => setDraft({ ...draft, subject: event.target.value })} />
            </Field>
            <Field label="Đính kèm">
              <SearchableSelect options={attachmentOptions} value={draft.attachment} searchInDropdown hideDropdownSearch height={36} onChange={(value) => setDraft({ ...draft, attachment: value as 'any' | 'yes' | 'no' })} />
            </Field>
          </div>
          <p className="text-[12px] font-medium text-slate-600">Thì</p>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Chuyển vào thư mục">
              <SearchableSelect options={folderOptions} value={draft.moveTo} searchInDropdown height={36} onChange={(value) => setDraft({ ...draft, moveTo: value })} />
            </Field>
            <Field label="Gắn danh mục">
              <SearchableSelect options={categoryOptions} value={draft.category} searchInDropdown hideDropdownSearch height={36} onChange={(value) => setDraft({ ...draft, category: value })} />
            </Field>
          </div>
          <div className="flex flex-wrap gap-4 text-[13px]">
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={draft.markRead} onChange={(event) => setDraft({ ...draft, markRead: event.target.checked })} /> Đánh dấu đã đọc
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={draft.flag} onChange={(event) => setDraft({ ...draft, flag: event.target.checked })} /> Gắn cờ
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={draft.remove} onChange={(event) => setDraft({ ...draft, remove: event.target.checked })} /> Chuyển vào Thùng rác
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={draft.stop} onChange={(event) => setDraft({ ...draft, stop: event.target.checked })} /> Dừng xét các luật sau
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={draft.enabled} onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} /> Đang bật
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className={buttonClass} onClick={() => setDraft(null)}>
              Huỷ
            </button>
            <button type="button" className={primaryClass} onClick={() => void save()}>
              Lưu luật
            </button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          <button type="button" className={buttonClass} onClick={() => setDraft({ name: '', enabled: true, from: '', to: '', subject: '', attachment: 'any', moveTo: NONE, category: NONE, markRead: false, flag: false, remove: false, stop: false })}>
            <Plus size={14} /> Thêm luật
          </button>
          <button type="button" className={buttonClass} disabled={running || rules.length === 0} onClick={() => void run()}>
            <Play size={14} /> Chạy luật trên thư hiện có
          </button>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ trả lời tự động
export function VacationPanel({ account }: { account: MailAccountInfo }) {
  const [value, setValue] = useState<MailVacation>({ enabled: false, subject: '', body: '', from: null, until: null });
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void mailApi.vacation(account.id).then((result) => {
      setValue(result);
      setLoaded(true);
    }).catch(fail);
  }, [account.id]);
  const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '');
  if (!loaded) return <p className="text-[13px] text-slate-500">Đang tải...</p>;
  return (
    <div className="space-y-3">
      <p className="rounded bg-amber-50 px-3 py-2 text-[12px] text-amber-800">
        Trả lời tự động chạy phía ERP: chỉ gửi khi hệ thống quét thư mới (vài phút một lần, và chỉ khi có thư tới sau lúc bật). Mỗi người gửi nhận tối đa một thư trả lời trong 7 ngày; thư tự động và thư danh sách bị bỏ qua.
      </p>
      <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium">
        <input type="checkbox" checked={value.enabled} onChange={(event) => setValue({ ...value, enabled: event.target.checked })} /> Bật trả lời tự động khi vắng mặt
      </label>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Từ ngày">
          <input type="date" className={inputClass} value={day(value.from)} onChange={(event) => setValue({ ...value, from: event.target.value ? `${event.target.value}T00:00:00.000+07:00` : null })} />
        </Field>
        <Field label="Đến hết ngày">
          <input type="date" className={inputClass} value={day(value.until)} onChange={(event) => setValue({ ...value, until: event.target.value ? `${event.target.value}T23:59:59.000+07:00` : null })} />
        </Field>
      </div>
      <Field label="Chủ đề (để trống: Tự động trả lời: chủ đề thư gốc)">
        <input className={inputClass} value={value.subject} maxLength={300} onChange={(event) => setValue({ ...value, subject: event.target.value })} />
      </Field>
      <Field label="Nội dung">
        <textarea className="min-h-28 w-full rounded border border-slate-300 p-2 text-[13px] outline-none focus:border-blue-500" value={value.body} maxLength={5000} onChange={(event) => setValue({ ...value, body: event.target.value })} />
      </Field>
      <div className="flex justify-end">
        <button
          type="button"
          className={primaryClass}
          onClick={async () => {
            try {
              setValue(await mailApi.saveVacation(account.id, value));
              toast.success(value.enabled ? 'Đã bật trả lời tự động.' : 'Đã lưu.');
            } catch (error) {
              fail(error);
            }
          }}
        >
          Lưu
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ nhóm người nhận
export function GroupsPanel() {
  const [list, setList] = useState<MailContactGroup[]>([]);
  const [draft, setDraft] = useState<{ id?: string; name: string; addresses: string } | null>(null);
  const load = useCallback(() => void mailApi.groups().then(setList).catch(fail), []);
  useEffect(load, [load]);
  return (
    <div className="space-y-3">
      <p className="text-[12px] text-slate-500">Nhóm người nhận cá nhân: gõ tên nhóm khi soạn thư để điền cả nhóm.</p>
      {list.length === 0 && !draft ? <Empty>Chưa có nhóm.</Empty> : null}
      <ul className="space-y-1.5">
        {list.map((group) => (
          <Row
            key={group.id}
            title={`${group.name} (${group.addresses.length})`}
            hint={group.addresses.join(', ')}
            onEdit={() => setDraft({ id: group.id, name: group.name, addresses: group.addresses.join(', ') })}
            onDelete={async () => {
              await mailApi.deleteGroup(group.id).catch(fail);
              load();
            }}
          />
        ))}
      </ul>
      {draft ? (
        <div className="space-y-2 rounded border border-slate-200 p-3">
          <Field label="Tên nhóm">
            <input className={inputClass} value={draft.name} maxLength={100} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </Field>
          <Field label="Địa chỉ (cách nhau dấu phẩy)">
            <textarea className="min-h-20 w-full rounded border border-slate-300 p-2 text-[13px] outline-none focus:border-blue-500" value={draft.addresses} onChange={(event) => setDraft({ ...draft, addresses: event.target.value })} />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" className={buttonClass} onClick={() => setDraft(null)}>
              Huỷ
            </button>
            <button
              type="button"
              className={primaryClass}
              onClick={async () => {
                try {
                  await mailApi.saveGroup({ ...(draft.id ? { id: draft.id } : {}), name: draft.name, addresses: draft.addresses.split(/[,;\n]+/).map((item) => item.trim()).filter(Boolean) });
                  setDraft(null);
                  load();
                } catch (error) {
                  fail(error);
                }
              }}
            >
              Lưu nhóm
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className={buttonClass} onClick={() => setDraft({ name: '', addresses: '' })}>
          <Plus size={14} /> Thêm nhóm
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ thư hẹn giờ
export function ScheduledPanel() {
  const [list, setList] = useState<MailScheduledItem[]>([]);
  const load = useCallback(() => void mailApi.scheduled().then(setList).catch(fail), []);
  useEffect(load, [load]);
  return (
    <div className="space-y-3">
      <p className="text-[12px] text-slate-500">Thư hẹn giờ lưu ở ERP và được gửi đúng giờ dù bạn đã đóng trình duyệt. Huỷ để không gửi.</p>
      {list.length === 0 ? <Empty>Không có thư hẹn giờ.</Empty> : null}
      <ul className="space-y-1.5">
        {list.map((item) => (
          <Row
            key={item.id}
            title={`${item.subject || '(không có chủ đề)'} → ${item.to.join(', ')}`}
            hint={`${fullDate(item.sendAt)}${item.status === 'failed' ? ` · Lỗi: ${item.lastError}` : item.status === 'sending' ? ' · Đang gửi' : ''}`}
            onDelete={async () => {
              await mailApi.cancelScheduled(item.id).catch(fail);
              load();
            }}
          />
        ))}
      </ul>
    </div>
  );
}
