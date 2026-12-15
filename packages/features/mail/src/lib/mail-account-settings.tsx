'use client';

import { MAIL_ACCOUNT_COLORS, type MailAccountInfo, type MailStatus } from '@enterprise-platform/contracts-mail';
import { Popconfirm, SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { KeyRound, Plus, Star, Unplug } from 'lucide-react';
import { useState } from 'react';
import { mailApi } from './mail-api';
import { MailConnect } from './mail-connect';
import { Field, MailDialog, buttonClass, inputClass, primaryClass } from './mail-dialog';
import { MailEditor } from './mail-editor';
import type { MailPrefs, ReadingPane } from './mail-prefs';

const PANES = [
  { value: 'right', label: 'Khung đọc bên phải' },
  { value: 'bottom', label: 'Khung đọc bên dưới' },
  { value: 'off', label: 'Không dùng khung đọc' },
];

function AccountEditor({ account, status, onChanged }: { account: MailAccountInfo; status: MailStatus; onChanged: () => void }) {
  const [displayName, setDisplayName] = useState(account.displayName);
  const [color, setColor] = useState(account.color);
  const [signature, setSignature] = useState(account.signature);
  const [notify, setNotify] = useState(account.notify);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState(false);

  const save = async (extra: { isDefault?: boolean } = {}) => {
    setBusy(true);
    try {
      await mailApi.saveProfile(account.id, { displayName, color, signature, notify, ...extra });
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
      <div>
        <span className="mb-1 block text-[12px] font-medium text-slate-600">Chữ ký (tự thêm vào thư mới và thư trả lời)</span>
        <div className="flex h-40 flex-col">
          <MailEditor value={signature} onChange={setSignature} minHeight={80} label="Chữ ký" />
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

/** Cài đặt cá nhân: từng hộp thư (chữ ký, màu, mặc định, thông báo, mật khẩu, ngắt) và cài đặt giao diện chung của người dùng. */
export function MailAccountSettingsDialog({
  status,
  prefs,
  onPrefs,
  onClose,
  onChanged,
  onAdd,
}: {
  status: MailStatus;
  prefs: MailPrefs;
  onPrefs: (next: MailPrefs) => void;
  onClose: () => void;
  onChanged: () => void;
  onAdd: () => void;
}) {
  const [selected, setSelected] = useState(status.accounts[0]?.id ?? '');
  const account = status.accounts.find((item) => item.id === selected) ?? status.accounts[0];
  const options = status.accounts.map((item) => ({ value: item.id, label: item.email }));
  const canAdd = status.accounts.length < status.limits.maxAccounts;

  return (
    <MailDialog title="Cài đặt Mail" onClose={onClose} width={620}>
      <div className="space-y-4">
        <section className="space-y-2">
          <h3 className="text-[13px] font-semibold text-slate-800">Giao diện của tôi</h3>
          <SearchableSelect options={PANES} value={prefs.readingPane} searchInDropdown hideDropdownSearch height={36} onChange={(value) => onPrefs({ ...prefs, readingPane: value as ReadingPane })} />
          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <input type="checkbox" checked={prefs.groupByDate} onChange={(event) => onPrefs({ ...prefs, groupByDate: event.target.checked })} /> Nhóm thư theo ngày
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <input type="checkbox" checked={prefs.conversations} onChange={(event) => onPrefs({ ...prefs, conversations: event.target.checked })} /> Gom thư cùng chủ đề thành hội thoại
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <input type="checkbox" checked={prefs.compact} onChange={(event) => onPrefs({ ...prefs, compact: event.target.checked })} /> Danh sách gọn
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <input type="checkbox" checked={prefs.sound} onChange={(event) => onPrefs({ ...prefs, sound: event.target.checked })} /> Phát âm khi có thư mới
          </label>
        </section>
        <section className="space-y-3 border-t border-slate-200 pt-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold text-slate-800">Hộp thư</h3>
            <button type="button" className={buttonClass} disabled={!canAdd} title={canAdd ? '' : `Tối đa ${status.limits.maxAccounts} hộp thư`} onClick={onAdd}>
              <Plus size={14} /> Thêm hộp thư
            </button>
          </div>
          {status.accounts.length > 1 ? <SearchableSelect options={options} value={account?.id} searchInDropdown hideDropdownSearch height={36} onChange={setSelected} /> : null}
          {account ? <AccountEditor key={account.id} account={account} status={status} onChanged={onChanged} /> : null}
        </section>
      </div>
    </MailDialog>
  );
}
