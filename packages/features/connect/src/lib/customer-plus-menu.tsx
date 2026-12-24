'use client';

import type { ConnectConversationView } from '@enterprise-platform/contracts-connect';
import { UserPlus, Users } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { InviteColleaguesSheet } from './invite-colleagues';
import { NewCustomerGroupSheet, type OrderPickerSlot } from './new-customer-group';
import w3 from './w3.module.css';

export interface CustomerPlusMenuItem {
  readonly key: 'create-group' | 'invite-colleagues';
  readonly label: string;
  readonly icon: ReactNode;
  readonly onSelect: () => void;
}

/**
 * Hai mục của menu "＋" phía khách (mẫu màn 3): "Tạo nhóm" (màn 6) và "Mời đồng nghiệp" (màn 5). Phần W1 gắn `items` vào menu ＋ của mình và đặt `dialogs` một lần trong cây;
 * từ "Nhóm mới" bấm "＋ Mời thêm qua QR / link" mở màn mời. `renderOrderPicker`: ô chọn đơn của phần W4.
 */
export function useCustomerPlusMenu(options: { readonly meName: string; readonly onGroupCreated?: (conversation: ConnectConversationView) => void; readonly renderOrderPicker?: OrderPickerSlot }) {
  const [open, setOpen] = useState<'group' | 'invite' | null>(null);
  const [inviteOver, setInviteOver] = useState(false);
  const openCreateGroup = useCallback(() => setOpen('group'), []);
  const openInviteColleagues = useCallback(() => setOpen('invite'), []);
  const items: CustomerPlusMenuItem[] = [
    { key: 'create-group', label: 'Tạo nhóm', icon: <Users aria-hidden="true" />, onSelect: openCreateGroup },
    { key: 'invite-colleagues', label: 'Mời đồng nghiệp', icon: <UserPlus aria-hidden="true" />, onSelect: openInviteColleagues },
  ];
  const dialogs = (
    <>
      {open === 'group' ? (
        <NewCustomerGroupSheet meName={options.meName} onClose={() => setOpen(null)} onCreated={(c) => options.onGroupCreated?.(c)} renderOrderPicker={options.renderOrderPicker} onInviteMore={() => setInviteOver(true)} />
      ) : null}
      {open === 'invite' || inviteOver ? <InviteColleaguesSheet onClose={() => { setInviteOver(false); if (open === 'invite') setOpen(null); }} /> : null}
    </>
  );
  return { items, dialogs, openCreateGroup, openInviteColleagues };
}

/** Nút cho từng mục (khi W1 muốn vẽ sẵn): mỗi mục một `<button role="menuitem">`. */
export function CustomerPlusMenuItems({ items, className, onPicked }: { readonly items: readonly CustomerPlusMenuItem[]; readonly className?: string; readonly onPicked?: () => void }) {
  return (
    <>
      {items.map((item) => (
        <button key={item.key} type="button" role="menuitem" className={className ?? w3.menuItem} onClick={() => { onPicked?.(); item.onSelect(); }}>
          {item.icon} {item.label}
        </button>
      ))}
    </>
  );
}
