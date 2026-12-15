'use client';

import { MAIL_ACCOUNT_COLORS, type MailAccountInfo, type MailFolder, type MailStatus } from '@enterprise-platform/contracts-mail';
import { Popconfirm, SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { KeyRound, Plus, Star, Unplug } from 'lucide-react';
import { useEffect, useState } from 'react';
import { mailApi } from './mail-api';
import { MailConnect } from './mail-connect';
import { Field, MailDialog, buttonClass, inputClass, primaryClass } from './mail-dialog';
import { MAX_QUICK, QUICK_IDS, type MailPrefs, type ReadingPane } from './mail-prefs';
import { MailNotifyPanel } from './mail-notify-panel';
import { QuickStepsPanel } from './mail-quick-steps';
import { GroupsPanel, RulesPanel, ScheduledPanel, SignaturesPanel, TemplatesPanel, VacationPanel } from './mail-settings-panels';

const PANES = [
  { value: 'right', label: 'Khung đọc bên phải' },
  { value: 'bottom', label: 'Khung đọc bên dưới' },
  { value: 'off', label: 'Không dùng khung đọc' },
];

function AccountEditor({ account, status, onChanged }: { account: MailAccountInfo; status: MailStatus; onChanged: () => void }) {
  const [displayName, setDisplayName] = useState(account.displayName);
  const [color, setColor] = useState(account.color);
  const [notify, setNotify] = useState(account.notify);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState(false);

  const save = async (extra: { isDefault?: boolean } = {}) => {
    setBusy(true);
    try {
      await mailApi.saveProfile(account.id, { displayName, color, notify, ...extra });
      toast.success('Đã lưu.');
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không lưu được.');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    try {
      await mailApi.disconnect(account.id);
      toast.success('Đã ngắt kết nối hộp thư.');
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không ngắt được.');
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-[13px]">
        <span className="h-3 w-3 rounded-full" style={{ background: color }} />
        <b>{account.email}</b>
        {account.isDefault ? <span className="rounded bg-blue-100 px-1.5 text-[11px] text-blue-700">Mặc định</span> : null}
        {account.status === 'auth_failed' ? <span className="rounded bg-red-100 px-1.5 text-[11px] text-red-700">Sai mật khẩu</span> : null}
      </div>
      <Field label="Tên hiển thị khi gửi thư">
        <input className={inputClass} value={displayName} maxLength={200} onChange={(event) => setDisplayName(event.target.value)} />
      </Field>
      <div>
        <span className="mb-1 block text-[12px] font-medium text-slate-600">Màu nhận diện</span>
        <div className="flex gap-2">
          {MAIL_ACCOUNT_COLORS.map((item) => (
            <button
              key={item}
              type="button"
              aria-label={`Màu ${item}`}
              aria-pressed={color === item}
              onClick={() => setColor(item)}
              className={`h-6 w-6 cursor-pointer rounded-full border-2 ${color === item ? 'border-slate-900' : 'border-transparent'}`}
              style={{ background: item }}
            />
          ))}
        </div>
      </div>
      <label className="flex cursor-pointer items-center gap-2 text-[13px]">
        <input type="checkbox" checked={notify} onChange={(event) => setNotify(event.target.checked)} /> Báo thư mới của hộp thư này
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primaryClass} disabled={busy} onClick={() => void save()}>
          Lưu
        </button>
        {!account.isDefault ? (
          <button type="button" className={buttonClass} disabled={busy} onClick={() => void save({ isDefault: true })}>
            <Star size={14} /> Đặt làm mặc định
          </button>
        ) : null}
        <button type="button" className={buttonClass} onClick={() => setPassword(true)}>
          <KeyRound size={14} /> Đổi mật khẩu
        </button>
        <Popconfirm title="Ngắt kết nối hộp thư này?" description="Hệ thống xoá mật khẩu đã lưu. Thư vẫn nằm ở máy chủ mail." okText="Ngắt kết nối" onConfirm={disconnect}>
          <button type="button" className={`${buttonClass} text-red-700`}>
            <Unplug size={14} /> Ngắt kết nối
          </button>
        </Popconfirm>
      </div>
      {password ? (
        <MailDialog title={`Đổi mật khẩu ${account.email}`} onClose={() => setPassword(false)} width={460}>
          <MailConnect
            status={status}
            existing={account}
            onCancel={() => setPassword(false)}
            onDone={() => {
              setPassword(false);
              toast.success('Đã cập nhật mật khẩu hộp thư.');
              onChanged();
            }}
          />
        </MailDialog>
      ) : null}
    </div>
  );
}

type Tab = 'ui' | 'notify' | 'quick' | 'account' | 'signatures' | 'templates' | 'rules' | 'vacation' | 'groups' | 'scheduled';

const TABS: { id: Tab; label: string }[] = [
  { id: 'ui', label: 'Giao diện' },
  { id: 'notify', label: 'Thông báo' },
  { id: 'quick', label: 'Bước nhanh' },
  { id: 'account', label: 'Hộp thư' },
  { id: 'signatures', label: 'Chữ ký' },
  { id: 'templates', label: 'Mẫu thư' },
  { id: 'rules', label: 'Luật' },
  { id: 'vacation', label: 'Trả lời tự động' },
  { id: 'groups', label: 'Nhóm người nhận' },
  { id: 'scheduled', label: 'Hẹn giờ gửi' },
];

/** Cài đặt cá nhân: giao diện, từng hộp thư (màu, tên, thông báo, mật khẩu, ngắt), chữ ký, mẫu thư, luật, trả lời tự động, nhóm người nhận, thư hẹn giờ. */
export function MailAccountSettingsDialog({
  status,
  prefs,
  onPrefs,
  onClose,
  onChanged,
  onAdd,
  initialTab,
}: {
  status: MailStatus;
  prefs: MailPrefs;
  onPrefs: (next: MailPrefs) => void;
  onClose: () => void;
  onChanged: () => void;
  onAdd: () => void;
  initialTab?: Tab;
}) {
  const [tab, setTab] = useState<Tab>(initialTab ?? 'ui');
  const [selected, setSelected] = useState(status.accounts[0]?.id ?? '');
  const [folders, setFolders] = useState<MailFolder[]>([]);
  const account = status.accounts.find((item) => item.id === selected) ?? status.accounts[0];
  const options = status.accounts.map((item) => ({ value: item.id, label: item.email }));
  const canAdd = status.accounts.length < status.limits.maxAccounts;
  const perAccount = tab === 'quick' || tab === 'account' || tab === 'signatures' || tab === 'rules' || tab === 'vacation';

  useEffect(() => {
    if ((tab !== 'rules' && tab !== 'quick') || !account) return;
    void mailApi.folders(account.id).then(setFolders).catch(() => setFolders([]));
  }, [tab, account]);

  return (
    <MailDialog title="Cài đặt Mail" onClose={onClose} width={700}>
      <div className="space-y-3">
        <div role="tablist" aria-label="Mục cài đặt" className="flex flex-wrap gap-1 border-b border-slate-200 pb-2">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`h-7 cursor-pointer rounded px-2.5 text-[13px] ${tab === item.id ? 'bg-blue-600 font-medium text-white' : 'text-slate-700 hover:bg-slate-100'}`}
            >
              {item.label}
            </button>
          ))}
        </div>
        {perAccount && status.accounts.length > 1 ? <SearchableSelect options={options} value={account?.id} searchInDropdown hideDropdownSearch height={36} onChange={setSelected} /> : null}
        {tab === 'ui' ? (
          <section className="space-y-2">
            <SearchableSelect options={PANES} value={prefs.readingPane} searchInDropdown hideDropdownSearch height={36} onChange={(value) => onPrefs({ ...prefs, readingPane: value as ReadingPane })} />
            {(
              [
                ['groupByDate', 'Nhóm thư theo ngày'],
                ['conversations', 'Gom thư cùng chủ đề thành hội thoại'],
                ['preview', 'Hiện vài dòng nội dung dưới chủ đề'],
                ['focused', 'Chia Hộp thư đến thành tab Ưu tiên và Khác'],
                ['compact', 'Danh sách gọn'],
                ['sound', 'Phát âm khi có thư mới'],
                ['suggestRule', 'Gợi ý tạo luật sau khi chuyển tay thư cùng người gửi vào một thư mục'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex cursor-pointer items-center gap-2 text-[13px]">
                <input type="checkbox" checked={prefs[key]} onChange={(event) => onPrefs({ ...prefs, [key]: event.target.checked })} /> {label}
              </label>
            ))}
            <fieldset className="space-y-1 pt-1">
              <legend className="text-[12px] font-medium text-slate-600">Hành động nhanh khi rê chuột trên dòng thư (tối đa {MAX_QUICK})</legend>
              {QUICK_IDS.map((item) => {
                const on = prefs.quick.includes(item.id);
                return (
                  <label key={item.id} className="flex cursor-pointer items-center gap-2 text-[13px]">
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={!on && prefs.quick.length >= MAX_QUICK}
                      onChange={(event) => onPrefs({ ...prefs, quick: event.target.checked ? [...prefs.quick, item.id] : prefs.quick.filter((id) => id !== item.id) })}
                    />{' '}
                    {item.label}
                  </label>
                );
              })}
            </fieldset>
          </section>
        ) : null}
        {tab === 'notify' ? <MailNotifyPanel accounts={status.accounts} onChanged={onChanged} /> : null}
        {tab === 'quick' ? <QuickStepsPanel prefs={prefs} onPrefs={onPrefs} folders={folders} /> : null}
        {tab === 'account' ? (
          <section className="space-y-3">
            <div className="flex justify-end">
              <button type="button" className={buttonClass} disabled={!canAdd} title={canAdd ? '' : `Tối đa ${status.limits.maxAccounts} hộp thư`} onClick={onAdd}>
                <Plus size={14} /> Thêm hộp thư
              </button>
            </div>
            {account ? <AccountEditor key={account.id} account={account} status={status} onChanged={onChanged} /> : null}
          </section>
        ) : null}
        {tab === 'signatures' && account ? <SignaturesPanel key={account.id} account={account} /> : null}
        {tab === 'templates' ? <TemplatesPanel /> : null}
        {tab === 'rules' && account ? <RulesPanel key={account.id} account={account} folders={folders} /> : null}
        {tab === 'vacation' && account ? <VacationPanel key={account.id} account={account} /> : null}
        {tab === 'groups' ? <GroupsPanel /> : null}
        {tab === 'scheduled' ? <ScheduledPanel /> : null}
      </div>
    </MailDialog>
  );
}
