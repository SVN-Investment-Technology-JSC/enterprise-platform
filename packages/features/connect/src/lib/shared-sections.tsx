'use client';

import type { ChatAttachmentView, ChatSharedItem } from '@enterprise-platform/contracts-chat';
import { ChatInfoList, ChatInfoMediaCell, ChatInfoMediaGrid, ChatInfoMore, ChatInfoNotice, ChatInfoRow, ChatInfoSection, ImageLightbox, useChatFilePreview } from '@enterprise-platform/feature-chat';
import { FileText, Link2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { downloadConnectFile } from './attachment';
import type { ConnectBackend } from './connect-api';
import { Dialog } from './ui-parts';
import ui from './ui.module.css';

type Kind = 'media' | 'file' | 'link';
type OpenFile = (attachment: ChatAttachmentView, siblings: readonly ChatAttachmentView[]) => void;

const KINDS: readonly Kind[] = ['media', 'file', 'link'];
const TITLES: Record<Kind, string> = { media: 'Ảnh/Video', file: 'Tệp', link: 'Liên kết' };
const EMPTY: Record<Kind, string> = { media: 'Chưa có ảnh/video', file: 'Chưa có tệp', link: 'Chưa có liên kết' };
/** Số mục hiện sẵn ở cột thông tin; "Xem tất cả" mở Kho lưu trữ. */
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

/** Mục đã gửi theo loại (trang theo `before`), dùng chung cho mục ở cột thông tin và tab của Kho lưu trữ. */
function useSharedList(backend: ConnectBackend, conversationId: string, kind: Kind) {
  const [items, setItems] = useState<ChatSharedItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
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
    void load();
  }, [load]);
  return { items, next, loading, error, loadMore: () => (next ? load(next) : Promise.resolve()) };
}

/** Bấm tệp: xem trước ngay trong trang (như chat nội bộ), URL xin tươi qua đường tệp của Connect. */
function useConnectFilePreview(backend: ConnectBackend) {
  const source = useMemo(
    () => ({
      resolveUrl: async (file: { id: string }) => (await backend.attachmentUrl(file.id)).url,
      download: (file: { id: string; fileName: string }) => downloadConnectFile(backend, file.id, file.fileName),
    }),
    [backend],
  );
  return useChatFilePreview(undefined, source);
}

function SharedItems({ backend, kind, items, onOpenFile }: { backend: ConnectBackend; kind: Kind; items: readonly ChatSharedItem[]; onOpenFile: OpenFile }) {
  if (kind === 'media') {
    return (
      <ChatInfoMediaGrid>
        {items.map((item) => (
          <MediaCell key={item.key} backend={backend} item={item} />
        ))}
      </ChatInfoMediaGrid>
    );
  }
  const files = items.flatMap((item) => (item.attachment ? [item.attachment] : []));
  return (
    <ChatInfoList>
      {items.map((item) => {
        if (kind === 'link') return item.url ? <ChatInfoRow key={item.key} icon={<Link2 />} title={item.url} meta={timeLabel(item.createdAt)} href={isWebLink(item.url) ? item.url : undefined} /> : null;
        const attachment = item.attachment;
        if (!attachment) return null;
        return <ChatInfoRow key={item.key} icon={<FileText />} title={attachment.fileName} meta={`${sizeLabel(attachment.sizeBytes)} · ${timeLabel(item.createdAt)}`} onClick={() => onOpenFile(attachment, files)} />;
      })}
    </ChatInfoList>
  );
}

function SharedKind({ backend, conversationId, kind, onViewAll, onOpenFile }: { backend: ConnectBackend; conversationId: string; kind: Kind; onViewAll: () => void; onOpenFile: OpenFile }) {
  const list = useSharedList(backend, conversationId, kind);
  const visible = list.items.slice(0, PREVIEW[kind]);
  return (
    <ChatInfoSection title={TITLES[kind]} action={visible.length > 0 ? <ChatInfoMore onClick={onViewAll}>Xem tất cả</ChatInfoMore> : null}>
      {list.error && visible.length === 0 ? (
        <ChatInfoNotice alert>{list.error}</ChatInfoNotice>
      ) : list.loading && visible.length === 0 ? (
        <ChatInfoNotice>Đang tải…</ChatInfoNotice>
      ) : visible.length === 0 ? (
        <ChatInfoNotice>{EMPTY[kind]}</ChatInfoNotice>
      ) : (
        <SharedItems backend={backend} kind={kind} items={visible} onOpenFile={onOpenFile} />
      )}
    </ChatInfoSection>
  );
}

function LibraryTab({ backend, conversationId, kind, onOpenFile }: { backend: ConnectBackend; conversationId: string; kind: Kind; onOpenFile: OpenFile }) {
  const list = useSharedList(backend, conversationId, kind);
  return (
    <div role="tabpanel" id={`connect-library-${kind}`} aria-labelledby={`connect-library-tab-${kind}`} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8, minWidth: 0 }}>
      {list.loading && list.items.length === 0 ? <ChatInfoNotice>Đang tải…</ChatInfoNotice> : null}
      {!list.loading && !list.error && list.items.length === 0 ? <ChatInfoNotice>{EMPTY[kind]}</ChatInfoNotice> : null}
      {list.items.length > 0 ? <SharedItems backend={backend} kind={kind} items={list.items} onOpenFile={onOpenFile} /> : null}
      {list.error ? <ChatInfoNotice alert>{list.error}</ChatInfoNotice> : null}
      {list.next && !list.error ? (
        <button type="button" className={`${ui.btn} ${ui.sm}`} style={{ justifySelf: 'center' }} disabled={list.loading} onClick={() => void list.loadMore()}>
          {list.loading ? 'Đang tải…' : 'Tải thêm'}
        </button>
      ) : null}
    </div>
  );
}

/** "Kho lưu trữ" (như chat nội bộ): tab Ảnh/Video | Tệp | Liên kết, tải thêm theo trang. */
export function SharedLibraryDialog({ backend, conversationId, initialKind = 'media', onClose }: { backend: ConnectBackend; conversationId: string; initialKind?: Kind; onClose: () => void }) {
  const [kind, setKind] = useState<Kind>(initialKind);
  const preview = useConnectFilePreview(backend);
  return (
    <Dialog label="Kho lưu trữ" onClose={onClose} wide>
      <div role="tablist" aria-label="Loại nội dung" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {KINDS.map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            id={`connect-library-tab-${value}`}
            aria-selected={kind === value}
            aria-controls={`connect-library-${value}`}
            className={`${ui.btn} ${ui.sm} ${kind === value ? ui.primary : ''}`}
            onClick={() => setKind(value)}
          >
            {TITLES[value]}
          </button>
        ))}
      </div>
      <LibraryTab key={kind} backend={backend} conversationId={conversationId} kind={kind} onOpenFile={preview.open} />
      {preview.preview}
    </Dialog>
  );
}

/** Ảnh/Video, Tệp, Liên kết đã gửi trong hội thoại: ba mục thu gọn như cột thông tin của chat nội bộ; "Xem tất cả" mở Kho lưu trữ. */
export function SharedSections({ backend, conversationId }: { backend: ConnectBackend; conversationId: string }) {
  const [library, setLibrary] = useState<Kind | null>(null);
  const preview = useConnectFilePreview(backend);
  return (
    <>
      {KINDS.map((kind) => (
        <SharedKind key={kind} backend={backend} conversationId={conversationId} kind={kind} onViewAll={() => setLibrary(kind)} onOpenFile={preview.open} />
      ))}
      {preview.preview}
      {library ? <SharedLibraryDialog backend={backend} conversationId={conversationId} initialKind={library} onClose={() => setLibrary(null)} /> : null}
    </>
  );
}
