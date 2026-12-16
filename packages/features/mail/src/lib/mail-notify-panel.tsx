'use client';

import type { MailAccountInfo, MailNotifyMode } from '@enterprise-platform/contracts-mail';
import { BrowserNotificationClient, SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { mailApi } from './mail-api';

/** Dòng "cả phân hệ" của tuỳ chọn thông báo (cùng giá trị `NOTIFICATION_MODULE_PREFERENCE_CATEGORY` của hợp đồng realtime). */
const NOTIFICATION_MODULE_PREFERENCE_CATEGORY = '*';

const MODES = [
  { value: 'all', label: 'Mọi thư mới chưa đọc' },
  { value: 'important', label: 'Chỉ thư quan trọng (gắn cờ hoặc độ quan trọng cao)' },
];

const Hint = ({ text }: { text: string }) => (
  <span title={text} aria-label={text} className="ml-1 inline-grid h-4 w-4 cursor-help place-items-center rounded-full bg-slate-200 text-[10px] text-slate-600">
    ?
  </span>
);

/**
 * Thông báo thư mới. Công tắc tổng dùng chung với Cài đặt thông báo của ERP (phân hệ Mail, lưu phía máy chủ theo người dùng): tắt ở đâu thì
 * chuông web, điện thoại và trợ lý đều ngừng nhận, máy chủ không phát sự kiện nữa. Mỗi hộp thư có công tắc riêng và chế độ báo.
 */
export function MailNotifyPanel({ accounts, onChanged }: { accounts: readonly MailAccountInfo[]; onChanged: () => void }) {
  const client = useMemo(() => new BrowserNotificationClient(), []);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [modes, setModes] = useState<Record<string, MailNotifyMode | undefined>>({});

  useEffect(() => {
    void client
      .preferences()
      .then((list) => {
        const own = list.find((item) => item.module === 'mail' && item.category === 'mail') ?? list.find((item) => item.module === 'mail' && item.category === NOTIFICATION_MODULE_PREFERENCE_CATEGORY);
        setEnabled(own ? own.feedEnabled : true);
      })
      .catch(() => setEnabled(true));
    for (const account of accounts) {
      void mailApi
        .notifySettings(account.id)
        .then((result) => setModes((current) => ({ ...current, [account.id]: result.mode })))
        .catch(() => undefined);
    }
  }, [accounts, client]);

  const toggleAll = useCallback(
    async (on: boolean) => {
      setEnabled(on);
      try {
        await client.setPreferences([
          { module: 'mail', category: NOTIFICATION_MODULE_PREFERENCE_CATEGORY, priority: 'informational', feedEnabled: on, toastEnabled: on },
          // Dòng riêng của loại (nếu đã từng chỉnh ở Cài đặt thông báo) phải đi cùng, nếu không nó thắng dòng cả phân hệ.
          { module: 'mail', category: 'mail', priority: 'informational', feedEnabled: on, toastEnabled: on },
        ]);
      } catch (error) {
        setEnabled(!on);
        toast.error(error instanceof Error ? error.message : 'Không lưu được.');
      }
    },
    [client],
  );

  const setMode = async (account: MailAccountInfo, mode: MailNotifyMode) => {
    setModes((current) => ({ ...current, [account.id]: mode }));
    try {
      await mailApi.saveNotifySettings(account.id, mode);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không lưu được.');
    }
  };

  return (
    <section className="space-y-3" aria-label="Thông báo thư mới">
      <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium">
        <input type="checkbox" checked={enabled !== false} disabled={enabled === null} onChange={(event) => void toggleAll(event.target.checked)} /> Thông báo thư mới
        <Hint text="Áp cho chuông web, điện thoại và trợ lý máy tính; giống công tắc Mail trong Cài đặt thông báo của ERP. Chỉ báo thư vào Hộp thư đến và chưa đọc: thư đã bị luật chuyển vào Thư rác không được báo." />
      </label>
      <ul className="divide-y divide-slate-100 rounded border border-slate-200">
        {accounts.map((account) => (
          <li key={account.id} className="space-y-1.5 px-3 py-2">
            <label className="flex cursor-pointer items-center gap-2 text-[13px]">
              <input
                type="checkbox"
                checked={account.notify}
                disabled={enabled === false}
                onChange={(event) => {
                  void mailApi
                    .saveProfile(account.id, { notify: event.target.checked })
                    .then(onChanged)
                    .catch((error) => toast.error(error instanceof Error ? error.message : 'Không lưu được.'));
                }}
              />
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: account.color }} />
              <span className="min-w-0 flex-1 truncate">{account.email}</span>
            </label>
            {account.notify && enabled !== false ? (
              <SearchableSelect options={MODES} value={modes[account.id] ?? 'all'} searchInDropdown hideDropdownSearch height={32} onChange={(value) => void setMode(account, value as MailNotifyMode)} />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
