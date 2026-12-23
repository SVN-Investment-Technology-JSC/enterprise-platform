'use client';

import { CHAT_MAX_FORWARD_TARGETS } from '@enterprise-platform/contracts-chat';
import type { StaffConversation } from '@enterprise-platform/contracts-connect';
import { toast } from '@enterprise-platform/shared-ui';
import { Check } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { staffApi } from './connect-api';
import { connectDisplayName } from './display-name';
import { Avatar, Dialog } from './ui-parts';
import ui from './ui.module.css';

const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

/**
 * "Chuyển tiếp tin nhắn" của NHÂN VIÊN trong hội thoại khách: chọn tối đa 5 hội thoại Connect KHÁC mà mình thấy trong danh sách chat (khách 1-1, nhóm khách).
 * Không bao giờ có đích là chat nội bộ (máy chủ cũng chặn: mã tin Connect không tồn tại ở chat nội bộ). Bấm ra ngoài hoặc Esc là đóng.
 */
export function StaffForwardDialog({ conversationId, messageId, body, attachmentCount, onClose, onDone }: {
  readonly conversationId: string;
  readonly messageId: string;
  readonly body: string;
  readonly attachmentCount: number;
  readonly onClose: () => void;
  /** Đã chuyển xong: danh sách nên tải lại. */
  readonly onDone?: () => void;
}) {
  const [targets, setTargets] = useState<StaffConversation[]>();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    staffApi
      .chatList()
      .then((result) => live && setTargets(result.items.filter((c) => c.id !== conversationId && !c.dissolvedAt)))
      .catch((cause: unknown) => live && setError(cause instanceof Error ? cause.message : 'Không tải được danh sách hội thoại.'));
    return () => {
      live = false;
    };
  }, [conversationId]);
  const shown = useMemo(() => {
    const needle = fold(query.trim());
    return (targets ?? []).filter((c) => !needle || fold(`${connectDisplayName(c)} ${c.title ?? ''}`).includes(needle));
  }, [targets, query]);
  const toggle = (id: string) => {
    setError(undefined);
    setPicked((current) => {
      if (current.includes(id)) return current.filter((x) => x !== id);
      if (current.length >= CHAT_MAX_FORWARD_TARGETS) {
        setError(`Chỉ chuyển tiếp được tới tối đa ${CHAT_MAX_FORWARD_TARGETS} cuộc cùng lúc.`);
        return current;
      }
      return [...current, id];
    });
  };
  const submit = async () => {
    if (busy || picked.length === 0) return;
    setBusy(true);
    setError(undefined);
    try {
      await staffApi.forward(messageId, picked);
      try {
        toast.success(`Đã chuyển tiếp tới ${picked.length} cuộc trò chuyện.`);
      } catch {
        /* không có Toaster */
      }
      onDone?.();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Không chuyển tiếp được tin nhắn.');
      setBusy(false);
    }
  };
  const preview = body.replace(/\s+/g, ' ').trim();
  return (
    <Dialog label="Chuyển tiếp tin nhắn" onClose={onClose}>
      <span className={ui.dialogSub} style={{ marginTop: -6 }}>Chọn hội thoại với khách để gửi (tối đa {CHAT_MAX_FORWARD_TARGETS}). Không chuyển sang chat nội bộ.</span>
      <div style={{ display: 'grid', gap: 2, borderLeft: '3px solid var(--line)', padding: '4px 10px', fontSize: 13, overflowWrap: 'anywhere' }}>
        <span>{preview ? preview.slice(0, 200) : 'Tin nhắn có tệp đính kèm'}</span>
        {attachmentCount > 0 ? <span className={`${ui.small} ${ui.muted}`}>Kèm {attachmentCount} tệp đính kèm.</span> : null}
      </div>
      <input className={ui.input} type="search" autoFocus aria-label="Tìm nơi nhận" placeholder="Tìm khách hoặc nhóm" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div className={ui.pick} role="listbox" aria-multiselectable="true" aria-label="Nơi nhận">
        {!targets && !error ? <div className={ui.empty}>Đang tải…</div> : null}
        {shown.map((c) => {
          const on = picked.includes(c.id);
          const name = connectDisplayName(c);
          return (
            <button key={c.id} type="button" role="option" aria-selected={on} className={`${ui.pickRow} ${on ? ui.rowSel : ''}`} disabled={busy} style={{ border: 0, background: on ? undefined : 'none', textAlign: 'left' }} onClick={() => toggle(c.id)}>
              <Avatar seed={c.customer?.id ?? c.id} name={name} size={34} />
              <span style={{ display: 'grid', flex: 1 }}>
                <b style={{ fontWeight: 600 }}>{name}</b>
                <span className={`${ui.small} ${ui.muted}`}>{c.kind === 'group' ? `Nhóm khách · ${c.memberCount} thành viên` : 'Khách hàng'}</span>
              </span>
              {on ? <Check size={16} aria-hidden="true" /> : null}
            </button>
          );
        })}
        {targets && shown.length === 0 ? <div className={ui.empty}>Không tìm thấy nơi nhận phù hợp.</div> : null}
      </div>
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      <div className={ui.actions}>
        <button type="button" className={ui.btn} disabled={busy} onClick={onClose}>Huỷ</button>
        <button type="button" className={`${ui.btn} ${ui.primary}`} disabled={busy || picked.length === 0} onClick={() => void submit()}>
          {busy ? 'Đang chuyển…' : picked.length > 0 ? `Chuyển tiếp (${picked.length})` : 'Chuyển tiếp'}
        </button>
      </div>
    </Dialog>
  );
}
