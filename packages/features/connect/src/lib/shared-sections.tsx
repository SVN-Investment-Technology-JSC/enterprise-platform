'use client';

import type { ChatSharedItem } from '@enterprise-platform/contracts-chat';
import { ChatInfoList, ChatInfoMediaCell, ChatInfoMediaGrid, ChatInfoMore, ChatInfoNotice, ChatInfoRow, ChatInfoSection, ImageLightbox } from '@enterprise-platform/feature-chat';
import { FileText, Link2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { downloadConnectFile } from './attachment';
import type { ConnectBackend } from './connect-api';

type Kind = 'media' | 'file' | 'link';

const TITLES: Record<Kind, string> = { media: 'Ảnh/Video', file: 'Tệp', link: 'Liên kết' };
const EMPTY: Record<Kind, string> = { media: 'Chưa có ảnh/video', file: 'Chưa có tệp', link: 'Chưa có liên kết' };
/** Số mục hiện sẵn; "Xem thêm" hiện thêm (nạp trang kế khi cần). */
const PREVIEW: Record<Kind, number> = { media: 6, file: 4, link: 4 };

const timeLabel = (iso: string) => new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const sizeLabel = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const isWebLink = (url: string) => /^https?:\/\//i.test(url);
const openInTab = (backend: ConnectBackend, id: string) => void backend.attachmentUrl(id).then((value) => window.open(value.url, '_blank', 'noopener,noreferrer')).catch(() => undefined);

/** Ô ảnh: xin URL ký (có hạn) khi dựng; bấm mở màn xem ảnh của chat nội bộ; video thì mở tab mới. */
function MediaCell({ backend, item }: { backend: ConnectBackend; item: ChatSharedItem }) {
  const attachment = item.attachment;
  const [url, setUrl] = useState<string>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!attachment || item.isVideo) return undefined;
    let live = true;
    backend.attachmentUrl(attachment.id).then((value) => live && setUrl(value.url)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [backend, attachment, item.isVideo]);
  if (!attachment) return null;
  return (
    <>
      <ChatInfoMediaCell
        label={`${item.isVideo ? 'Xem video' : 'Xem ảnh'} ${attachment.fileName}`}
        url={url}
        video={item.isVideo}
        onClick={() => {
          if (item.isVideo) openInTab(backend, attachment.id);
          else if (url) setOpen(true);
        }}
      />
      {open && url ? <ImageLightbox url={url} attachment={attachment} download={() => downloadConnectFile(backend, attachment.id, attachment.fileName)} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function SharedKind({ backend, conversationId, kind }: { backend: ConnectBackend; conversationId: string; kind: Kind }) {
  const [items, setItems] = useState<ChatSharedItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [shown, setShown] = useState(PREVIEW[kind]);
  const load = useCallback(
    async (before?: string) => {
      setLoading(true);
      try {
        const page = await backend.shared(conversationId, kind, before);
        setItems((current) => (before ? [...current, ...page.items] : [...page.items]));
        setNext(page.nextBefore);
        setError(undefined);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Không tải được.');
      } finally {
        setLoading(false);
      }
    },
    [backend, conversationId, kind],
  );
  useEffect(() => {
    setItems([]);
    setShown(PREVIEW[kind]);
    void load();
  }, [load, kind]);

  const visible = items.slice(0, shown);
  const more = items.length > shown || next !== null;
  const showMore = () => {
    setShown(shown + PREVIEW[kind] * 2);
    if (items.length <= shown && next) void load(next);
  };

  return (
    <ChatInfoSection title={TITLES[kind]} action={visible.length > 0 && more ? <ChatInfoMore onClick={showMore}>Xem thêm</ChatInfoMore> : null}>
      {error && visible.length === 0 ? (
        <ChatInfoNotice alert>{error}</ChatInfoNotice>
      ) : loading && visible.length === 0 ? (
        <ChatInfoNotice>Đang tải…</ChatInfoNotice>
      ) : visible.length === 0 ? (
        <ChatInfoNotice>{EMPTY[kind]}</ChatInfoNotice>
      ) : kind === 'media' ? (
        <ChatInfoMediaGrid>
          {visible.map((item) => (
            <MediaCell key={item.key} backend={backend} item={item} />
          ))}
        </ChatInfoMediaGrid>
      ) : (
        <ChatInfoList>
          {visible.map((item) => {
            if (kind === 'link') return item.url ? <ChatInfoRow key={item.key} icon={<Link2 />} title={item.url} meta={timeLabel(item.createdAt)} href={isWebLink(item.url) ? item.url : undefined} /> : null;
            const attachment = item.attachment;
            if (!attachment) return null;
            return <ChatInfoRow key={item.key} icon={<FileText />} title={attachment.fileName} meta={`${sizeLabel(attachment.sizeBytes)} · ${timeLabel(item.createdAt)}`} onClick={() => openInTab(backend, attachment.id)} />;
          })}
        </ChatInfoList>
      )}
    </ChatInfoSection>
  );
}

/** Ảnh/Video, Tệp, Liên kết đã gửi trong hội thoại: ba mục thu gọn y như cột thông tin của chat nội bộ (dùng ở cột thông tin khách của nhân viên). */
export function SharedSections({ backend, conversationId }: { backend: ConnectBackend; conversationId: string }) {
  return (
    <>
      <SharedKind backend={backend} conversationId={conversationId} kind="media" />
      <SharedKind backend={backend} conversationId={conversationId} kind="file" />
      <SharedKind backend={backend} conversationId={conversationId} kind="link" />
    </>
  );
}
