'use client';

import type { ConnectConversationView, CustomerGroupOptions } from '@enterprise-platform/contracts-connect';
import { useEffect, useState, type ReactNode } from 'react';
import { customerW3Api } from './w3-api';
import { errorText, W3Avatar, W3Check, W3Sheet } from './w3-parts';
import w3 from './w3.module.css';

/** Chỗ cắm ô chọn đơn hàng (phần W4 `CustomerOrderPicker`): nhận đơn đang chọn, báo đơn mới (id + mã hiển thị). */
export type OrderPickerSlot = (props: { readonly value: string | null; readonly onChange: (orderId: string | null, code?: string | null) => void }) => ReactNode;

/**
 * Màn 6 "Nhóm mới" của KHÁCH: tên nhóm, "Gắn với (tuỳ chọn): Đơn ▾" (ô chọn đơn do phần W4 cắm vào qua `renderOrderPicker`), thành viên phía doanh nghiệp (nhân viên đang trao đổi
 * cùng) và phía công ty khách (đồng nghiệp), "＋ Mời thêm qua QR / link", tuỳ chọn "ẩn lịch sử cũ với người mới" và "lưu trữ khi đóng đơn". Máy chủ kiểm lại mọi lựa chọn.
 */
export function NewCustomerGroupSheet({ meName, onClose, onCreated, renderOrderPicker, onInviteMore }: {
  readonly meName: string;
  readonly onClose: () => void;
  readonly onCreated: (conversation: ConnectConversationView) => void;
  readonly renderOrderPicker?: OrderPickerSlot;
  readonly onInviteMore?: () => void;
}) {
  const [options, setOptions] = useState<CustomerGroupOptions>();
  const [title, setTitle] = useState('');
  const [staff, setStaff] = useState<Set<string>>(new Set());
  const [colleagues, setColleagues] = useState<Set<string>>(new Set());
  const [order, setOrder] = useState<{ id: string; code: string | null } | null>(null);
  const [hideHistory, setHideHistory] = useState(false);
  const [archive, setArchive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let live = true;
    customerW3Api
      .groupOptions()
      .then((value) => {
        if (!live) return;
        setOptions(value);
        // Như mẫu: nhân viên đang trao đổi cùng được chọn sẵn.
        setStaff(new Set(value.staff.map((s) => s.id)));
      })
      .catch((cause: unknown) => live && setError(errorText(cause, 'Không mở được màn tạo nhóm.')));
    return () => {
      live = false;
    };
  }, []);

  const flip = (set: Set<string>, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };
  const total = 1 + staff.size + colleagues.size;
  const tooMany = options ? total > options.maxMembers : false;
  const submit = async () => {
    if (busy || !title.trim() || !options?.allowed || tooMany) return;
    setBusy(true);
    setError(undefined);
    try {
      const created = await customerW3Api.createGroup({
        title: title.trim(), staffIds: [...staff], colleagueIds: [...colleagues], crmOrderId: order?.id ?? null, hideHistoryForNew: hideHistory, archiveOnOrderClose: Boolean(order) && archive,
      });
      onCreated(created);
      onClose();
    } catch (cause) {
      setError(errorText(cause, 'Không tạo được nhóm.'));
      setBusy(false);
    }
  };

  return (
    <W3Sheet
      side="customer"
      label="Nhóm mới"
      title="Nhóm mới"
      onClose={onClose}
      action={<button type="button" disabled={busy || !title.trim() || !options?.allowed || tooMany} onClick={() => void submit()}>{busy ? 'Đang tạo…' : 'Tạo'}</button>}
    >
      {!options && !error ? <p className={w3.mut}>Đang tải…</p> : null}
      {options && !options.allowed ? <p className={w3.notice} role="status">{options.reason}</p> : null}
      {options?.allowed ? (
        <>
          <input className={w3.input} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Tên nhóm: VD. Dự án kho Bình Dương" aria-label="Tên nhóm" autoFocus />
          <div className={w3.mut} style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            Gắn với (tuỳ chọn):{' '}
            {renderOrderPicker ? renderOrderPicker({ value: order?.id ?? null, onChange: (id, code) => setOrder(id ? { id, code: code ?? null } : null) }) : <b>{order?.code ? `Đơn ${order.code}` : 'Đơn'} ▾</b>}
          </div>
          <b>Thành viên phía {options.tenantName}</b>
          {options.staff.length === 0 ? <span className={w3.mut}>Chưa có nhân viên nào trao đổi với bạn.</span> : null}
          {options.staff.map((s) => (
            <div key={s.id} className={w3.row}>
              <W3Check checked={staff.has(s.id)} onChange={(on) => setStaff((current) => flip(current, s.id, on))} label={`Chọn ${s.displayName}`} />
              <W3Avatar seed={s.id} name={s.displayName} />
              <span className={w3.rowMain}>{s.displayName}</span>
            </div>
          ))}
          <b>Phía {options.companyName ?? 'công ty bạn'}</b>
          <div className={w3.row}>
            <W3Check checked label="Bạn" />
            <W3Avatar seed="me" name={meName} />
            <span className={w3.rowMain}>{meName} (bạn)</span>
          </div>
          {options.colleagues.map((c) => (
            <div key={c.id} className={w3.row}>
              <W3Check checked={colleagues.has(c.id)} onChange={(on) => setColleagues((current) => flip(current, c.id, on))} label={`Chọn ${c.displayName}`} />
              <W3Avatar seed={c.id} name={c.displayName} />
              <span className={w3.rowMain}>{c.displayName}</span>
            </div>
          ))}
          {options.canInvite && onInviteMore ? (
            <button type="button" className={w3.row} style={{ background: 'none', border: 0, borderBottom: 0, cursor: 'pointer', font: 'inherit', color: 'inherit', textAlign: 'left' }} onClick={onInviteMore}>
              <span className={w3.chk} aria-hidden="true" />
              <span className={w3.av} aria-hidden="true">＋</span>
              <span className={w3.rowMain}>Mời thêm qua QR / link</span>
            </button>
          ) : null}
          <p className={w3.mut} style={{ margin: 0 }}>Nhóm có thể: ẩn lịch sử cũ với người mới · lưu trữ khi đóng đơn</p>
          <div className={w3.options}>
            <W3Check checked={hideHistory} onChange={setHideHistory}>Ẩn lịch sử cũ với người mới</W3Check>
            <W3Check checked={Boolean(order) && archive} disabled={!order} onChange={setArchive}>Lưu trữ khi đóng đơn{!order ? <span className={w3.mut}> (cần gắn đơn)</span> : null}</W3Check>
          </div>
          {tooMany ? <p className={w3.err} role="alert">Nhóm tối đa {options.maxMembers} thành viên.</p> : null}
        </>
      ) : null}
      {error ? <p className={w3.err} role="alert">{error}</p> : null}
    </W3Sheet>
  );
}
