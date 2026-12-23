'use client';

import { CONNECT_WORK_KIND_INFO, CONNECT_WORK_KINDS, type ConnectWorkKind, type ConnectWorkLinkView } from '@enterprise-platform/contracts-connect';
import { ChatInfoSection } from '@enterprise-platform/feature-chat';
import { useEffect, useState } from 'react';
import { workApi, type WorkApi } from './work-api';
import { WorkDialog } from './work-dialog';
import { useWorkCapabilities, useWorkLinksVersion } from './work-state';
import { WorkLinkChips } from './work-thread';
import css from './work.module.css';

/** Loại của nút "Tạo ticket từ chat" (mẫu màn 7): sự cố / bảo trì hoặc yêu cầu hỗ trợ. */
export const TICKET_KINDS: readonly ConnectWorkKind[] = ['maintenance', 'support'];

/**
 * Mục "Hồ sơ ERP" ở cột thông tin của NHÂN VIÊN (mẫu màn 7): số bản ghi tạo từ cuộc chat này theo loại, chip mở từng bản ghi, nút viền
 * "Tạo ticket từ chat" mở hộp chọn Maintenance / Support cho cả hội thoại (tin khách gần nhất làm tin gốc). Không có quyền → ẩn.
 */
export function WorkTicketSection({ conversationId, onOpenConversation, api = workApi }: { readonly conversationId: string; readonly onOpenConversation?: (id: string) => void; readonly api?: WorkApi }) {
  const caps = useWorkCapabilities(api);
  const version = useWorkLinksVersion();
  const [links, setLinks] = useState<readonly ConnectWorkLinkView[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!caps) return undefined;
    let alive = true;
    void api.conversationLinks(conversationId).then((r) => alive && setLinks(r.items)).catch(() => alive && setLinks([]));
    return () => {
      alive = false;
    };
  }, [api, caps, conversationId, version]);
  if (!caps) return null;
  const canTicket = caps.kinds.some((k) => k.allowed && TICKET_KINDS.includes(k.kind));
  if (!canTicket && links.length === 0) return null;
  const counts = CONNECT_WORK_KINDS.map((kind) => ({ kind, n: links.filter((l) => l.kind === kind).length })).filter((c) => c.n > 0);
  return (
    <ChatInfoSection title="Hồ sơ ERP">
      {counts.length ? (
        <div className={css.counts}>
          {counts.map((c) => <span key={c.kind}>{CONNECT_WORK_KIND_INFO[c.kind].icon} {c.kind === 'maintenance' || c.kind === 'support' ? 'Ticket' : CONNECT_WORK_KIND_INFO[c.kind].chip}: {c.n}</span>)}
        </div>
      ) : null}
      <WorkLinkChips
        links={links.slice(0, 6)}
        mine={false}
        onOpen={(link) => {
          if (link.ticketConversationId && link.ticketConversationId !== conversationId && onOpenConversation) onOpenConversation(link.ticketConversationId);
          else if (link.staffPath) window.open(link.staffPath, '_blank', 'noopener,noreferrer');
        }}
      />
      {canTicket ? <button type="button" className={css.ticketBtn} onClick={() => setOpen(true)}>Tạo ticket từ chat</button> : null}
      {open ? <WorkDialog api={api} caps={caps} conversationId={conversationId} only={TICKET_KINDS} onClose={() => setOpen(false)} onOpenConversation={onOpenConversation} /> : null}
    </ChatInfoSection>
  );
}
