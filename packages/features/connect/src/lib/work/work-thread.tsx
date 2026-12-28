'use client';

import type { ChatMessageView } from '@enterprise-platform/contracts-chat';
import {
  CONNECT_WORK_KIND_INFO,
  suggestWorkKind,
  type ConnectMessageView,
  type ConnectWorkCapabilities,
  type ConnectWorkKind,
  type ConnectWorkLinkView,
} from '@enterprise-platform/contracts-connect';
import type { MenuItemSpec } from '@enterprise-platform/feature-chat';
import { Zap } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ConnectCardIcon } from '../erp-card';
import { workApi, type WorkApi } from './work-api';
import { WorkDialog } from './work-dialog';
import { useWorkCapabilities, useWorkLinksVersion } from './work-state';
import css from './work.module.css';

/** Gợi ý cho một tin: chỉ tin CHỮ của KHÁCH, chưa biến thành gì, gợi ý bật, loại gợi ý được phép tạo. */
export function messageSuggestion(message: Pick<ConnectMessageView, 'kind' | 'senderType' | 'body' | 'isDeleted'>, caps: ConnectWorkCapabilities | null, linked: boolean): ConnectWorkKind | null {
  if (!caps?.enabled || !caps.settings.suggestEnabled || linked) return null;
  if (message.kind !== 'text' || message.senderType !== 'customer' || message.isDeleted) return null;
  const hit = suggestWorkKind(message.body, caps.settings.keywords);
  if (!hit) return null;
  const allowed = new Set(caps.kinds.filter((k) => k.allowed).map((k) => k.kind));
  return hit.kinds.find((kind) => allowed.has(kind)) ?? null;
}

export function WorkLinkChips({ links, mine, onOpen }: { readonly links: readonly ConnectWorkLinkView[]; readonly mine: boolean; readonly onOpen: (link: ConnectWorkLinkView) => void }) {
  if (!links.length) return null;
  return (
    <div className={css.linkRow} data-mine={mine ? 'true' : undefined}>
      {links.map((link) => (
        <button key={link.id} type="button" className={css.linkChip} data-kind={link.kind} title={link.title} onClick={() => onOpen(link)}>
          <span aria-hidden="true"><ConnectCardIcon name={link.icon} /></span>
          <b>{link.code ?? CONNECT_WORK_KIND_INFO[link.kind].chip}</b>
          <span>{[link.statusLabel, link.ownerName].filter(Boolean).join(' · ')}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * Gắn "⚡ Biến thành…" vào khung chat của NHÂN VIÊN (`StaffChatThread`): mục trong menu của tin, tô viền vàng + chip gợi ý cho tin có từ khoá,
 * chip bản ghi đã tạo dưới tin gốc (bấm: chat phiếu nếu có, không thì mở bản ghi trong ERP), và hộp thoại tạo. Không có quyền → không thêm gì.
 */
export function useThreadWork({ conversationId, refreshKey, onOpenConversation, api = workApi }: {
  readonly conversationId: string;
  /** Đổi khi trang tin tải lại (số tin) để chip cập nhật. */
  readonly refreshKey: number | string;
  readonly onOpenConversation?: (conversationId: string) => void;
  readonly api?: WorkApi;
}) {
  const caps = useWorkCapabilities(api);
  const version = useWorkLinksVersion();
  const [links, setLinks] = useState<readonly ConnectWorkLinkView[]>([]);
  const [open, setOpen] = useState<{ messageId: string; suggested: ConnectWorkKind | null } | null>(null);

  useEffect(() => {
    if (!caps?.enabled) return setLinks([]);
    let alive = true;
    void api.conversationLinks(conversationId).then((r) => alive && setLinks(r.items)).catch(() => alive && setLinks([]));
    return () => {
      alive = false;
    };
  }, [api, caps, conversationId, refreshKey, version]);

  const byMessage = useMemo(() => {
    const map = new Map<string, ConnectWorkLinkView[]>();
    for (const link of links) if (link.messageId && link.conversationId === conversationId) map.set(link.messageId, [...(map.get(link.messageId) ?? []), link]);
    return map;
  }, [links, conversationId]);

  const anyAllowed = Boolean(caps?.kinds.some((k) => k.allowed));
  const menuItems = useCallback(
    (message: ChatMessageView): MenuItemSpec[] => {
      if (!caps || !anyAllowed || message.kind !== 'text' || message.isDeleted) return [];
      const suggested = messageSuggestion(message as ConnectMessageView, caps, false);
      return [{ id: 'work', label: 'Biến thành…', onSelect: () => setOpen({ messageId: message.id, suggested }) }];
    },
    [caps, anyAllowed],
  );

  const openLink = useCallback(
    (link: ConnectWorkLinkView) => {
      if (link.ticketConversationId && link.ticketConversationId !== conversationId && onOpenConversation) onOpenConversation(link.ticketConversationId);
      else if (link.staffPath && typeof window !== 'undefined') window.open(link.staffPath, '_blank', 'noopener,noreferrer');
    },
    [conversationId, onOpenConversation],
  );

  /** Bọc một bong bóng: viền vàng + chip gợi ý (tin có từ khoá), chip bản ghi đã tạo. */
  const decorate = useCallback(
    (message: ConnectMessageView, mine: boolean, bubble: ReactNode): ReactNode => {
      if (!caps) return bubble;
      const own = byMessage.get(message.id) ?? [];
      const suggested = messageSuggestion(message, caps, own.length > 0);
      if (!suggested && own.length === 0) return bubble;
      const info = suggested ? CONNECT_WORK_KIND_INFO[suggested] : null;
      return (
        <div key={message.id} className={suggested ? css.suggested : undefined}>
          {bubble}
          {info ? (
            <div className={css.suggestRow} data-mine={mine ? 'true' : undefined}>
              <button type="button" className={css.suggestChip} title="Gợi ý theo từ khoá trong tin" aria-label={`Biến thành ${info.label}?`} onClick={() => setOpen({ messageId: message.id, suggested })}>
                <Zap size={12} aria-hidden="true" /> Biến thành <ConnectCardIcon name={info.icon} size={12} /> {info.chip}?
              </button>
            </div>
          ) : null}
          <WorkLinkChips links={own} mine={mine} onOpen={openLink} />
        </div>
      );
    },
    [caps, byMessage, openLink],
  );

  const dialog = open && caps ? (
    <WorkDialog api={api} caps={caps} conversationId={conversationId} messageId={open.messageId} suggested={open.suggested} onClose={() => setOpen(null)} onOpenConversation={onOpenConversation} />
  ) : null;

  return { caps, links, menuItems, decorate, dialog };
}
