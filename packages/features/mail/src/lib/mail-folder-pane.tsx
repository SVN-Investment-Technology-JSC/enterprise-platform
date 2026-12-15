'use client';

import styles from './mail.module.css';
import type { MailAccountInfo, MailFolder, MailFolderMeta } from '@enterprise-platform/contracts-mail';
import { Archive, ChevronDown, ChevronRight, FilePlus2, FileText, Folder, Inbox, Layers, Pencil, Send, ShieldAlert, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { folderTree } from './mail-model';

export const DRAG_TYPE = 'application/x-erp-mail';

const ICONS: Record<string, ReactNode> = {
  inbox: <Inbox size={15} />,
  drafts: <FileText size={15} />,
  sent: <Send size={15} />,
  archive: <Archive size={15} />,
  junk: <ShieldAlert size={15} />,
  trash: <Trash2 size={15} />,
};

export type FolderContextTarget = { kind: 'all' } | { kind: 'account'; accountId: string } | { kind: 'folder'; accountId: string; folder: MailFolder };

export interface FolderPaneProps {
  readonly accounts: readonly MailAccountInfo[];
  readonly folders: Readonly<Record<string, readonly MailFolder[] | undefined>>;
  /** Số chưa đọc của hộp thư đến theo từng hộp thư (từ thăm dò). */
  readonly inboxUnseen: Readonly<Record<string, number | undefined>>;
  readonly view: { readonly account: string; readonly folder: string };
  readonly expanded: ReadonlySet<string>;
  readonly onToggle: (accountId: string) => void;
  readonly onSelect: (account: string, folder: string) => void;
  /** Thả thư vào thư mục: (hộp thư đích, thư mục đích, dữ liệu kéo). */
  readonly onDropMessages: (accountId: string, target: string, payload: string) => void;
  /** Quản lý thư mục tuỳ chỉnh: tạo, đổi tên, xoá. */
  readonly onFolderAction: (accountId: string, action: 'create' | 'rename' | 'delete', folder?: MailFolder) => void;
  /** Chuột phải (hoặc nhấn giữ) trên Tất cả hộp thư, một hộp thư hoặc một thư mục. */
  readonly onContext: (target: FolderContextTarget, x: number, y: number) => void;
  /** Màu và yêu thích của thư mục theo từng hộp thư (migration 0059; chưa có thì rỗng). */
  readonly meta?: Readonly<Record<string, readonly MailFolderMeta[] | undefined>>;
}

function Row({ active, depth = 0, icon, label, count, color, onClick, onDrop, onContext }: { onContext?: (x: number, y: number) => void; active: boolean; depth?: number; icon: ReactNode; label: string; count?: number; color?: string; onClick: () => void; onDrop?: (payload: string) => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      onContextMenu={(event) => {
        if (!onContext) return;
        event.preventDefault();
        onContext(event.clientX, event.clientY);
      }}
      onDragOver={(event) => {
        if (onDrop && event.dataTransfer.types.includes(DRAG_TYPE)) event.preventDefault();
      }}
      onDrop={(event) => {
        const payload = event.dataTransfer.getData(DRAG_TYPE);
        if (onDrop && payload) {
          event.preventDefault();
          onDrop(payload);
        }
      }}
      style={{ paddingLeft: 10 + depth * 14 }}
      className={`flex w-full cursor-pointer items-center gap-2 rounded-md py-1.5 pr-2 text-left text-[13px] ${active ? 'bg-blue-100 font-semibold text-slate-900' : 'text-slate-700 hover:bg-slate-100'}`}
    >
      <span className="shrink-0 text-slate-500" style={color ? { color } : undefined}>
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count ? <span className="shrink-0 text-[11px] font-semibold text-blue-700">{count}</span> : null}
    </button>
  );
}

/** Cột thư mục kiểu Outlook: Tất cả hộp thư đến, rồi từng hộp thư (thu gọn/mở rộng) với thư mục hệ thống và cây thư mục tuỳ chỉnh. */
export function MailFolderPane({ accounts, folders, inboxUnseen, view, expanded, onToggle, onSelect, onDropMessages, onFolderAction, onContext, meta = {} }: FolderPaneProps) {
  const total = accounts.reduce((sum, account) => sum + (inboxUnseen[account.id] ?? 0), 0);
  return (
    <nav aria-label="Thư mục" className={`${styles.scroll} flex h-full flex-col gap-0.5 p-2`}>
      {accounts.length > 1 ? (
        <>
          <Row active={view.account === 'all'} icon={<Layers size={15} />} label="Tất cả hộp thư đến" count={total} onClick={() => onSelect('all', 'INBOX')} onContext={(x, y) => onContext({ kind: 'all' }, x, y)} />
          <div className="my-1 border-t border-slate-200" />
        </>
      ) : null}
      {accounts.map((account) => {
        const open = expanded.has(account.id) || accounts.length === 1;
        const list = folders[account.id];
        const tree = list ? folderTree(list) : undefined;
        const metaOf = (path: string) => (meta[account.id] ?? []).find((item) => item.path === path);
        const favorites = (list ?? []).filter((folder) => metaOf(folder.path)?.favorite);
        return (
          <div key={account.id} className="mb-1">
            {accounts.length > 1 ? (
              <button
                type="button"
                onClick={() => onToggle(account.id)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onContext({ kind: 'account', accountId: account.id }, event.clientX, event.clientY);
                }}
                aria-expanded={open}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded px-1.5 py-1 text-left text-[12px] font-semibold text-slate-600 hover:bg-slate-100"
              >
                {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: account.color }} />
                <span className="min-w-0 flex-1 truncate">{account.displayName || account.email}</span>
                {!open && (inboxUnseen[account.id] ?? 0) > 0 ? <span className="text-[11px] text-blue-700">{inboxUnseen[account.id]}</span> : null}
                {account.status !== 'ok' ? <span title={account.lastError} className="h-2 w-2 shrink-0 rounded-full bg-red-500" /> : null}
              </button>
            ) : null}
            {open ? (
              tree ? (
                <>
                  {favorites.length ? (
                    <>
                      <div className="px-2 pb-0.5 pt-1 text-[11px] font-semibold uppercase text-slate-400">Yêu thích</div>
                      {favorites.map((folder) => (
                        <Row
                          key={`fav-${folder.path}`}
                          active={view.account === account.id && view.folder === folder.path}
                          icon={ICONS[folder.role] ?? <Folder size={15} />}
                          label={folder.name}
                          count={folder.role === 'drafts' || folder.role === 'sent' || folder.role === 'trash' ? undefined : folder.unseen}
                          {...(metaOf(folder.path)?.color ? { color: metaOf(folder.path)!.color } : {})}
                          onClick={() => onSelect(account.id, folder.path)}
                          onDrop={(payload) => onDropMessages(account.id, folder.path, payload)}
                          onContext={(x, y) => onContext({ kind: 'folder', accountId: account.id, folder }, x, y)}
                        />
                      ))}
                      <div className="my-1 border-t border-slate-200" />
                    </>
                  ) : null}
                  {tree.system.map((node) => (
                    <Row
                      key={node.folder.path}
                      active={view.account === account.id && view.folder === node.folder.path}
                      icon={ICONS[node.folder.role] ?? <Folder size={15} />}
                      label={node.label}
                      {...(metaOf(node.folder.path)?.color ? { color: metaOf(node.folder.path)!.color } : {})}
                      count={node.folder.role === 'drafts' || node.folder.role === 'sent' || node.folder.role === 'trash' ? undefined : node.folder.unseen}
                      onClick={() => onSelect(account.id, node.folder.path)}
                      onDrop={(payload) => onDropMessages(account.id, node.folder.path, payload)}
                      onContext={(x, y) => onContext({ kind: 'folder', accountId: account.id, folder: node.folder }, x, y)}
                    />
                  ))}
                  <div className="flex items-center justify-between px-2 pb-0.5 pt-2 text-[11px] font-semibold uppercase text-slate-400">
                    <span>Thư mục</span>
                    <button type="button" title="Thư mục mới" aria-label="Thư mục mới" className="cursor-pointer text-slate-500 hover:text-slate-900" onClick={() => onFolderAction(account.id, 'create')}>
                      <FilePlus2 size={13} />
                    </button>
                  </div>
                  {tree.custom.map((node) => (
                    <div key={node.folder.path} className="group relative">
                    <Row
                      active={view.account === account.id && view.folder === node.folder.path}
                      depth={node.depth}
                      icon={<Folder size={15} />}
                      label={node.label}
                      {...(metaOf(node.folder.path)?.color ? { color: metaOf(node.folder.path)!.color } : {})}
                      count={node.folder.unseen}
                      onClick={() => onSelect(account.id, node.folder.path)}
                      onDrop={(payload) => onDropMessages(account.id, node.folder.path, payload)}
                      onContext={(x, y) => onContext({ kind: 'folder', accountId: account.id, folder: node.folder }, x, y)}
                    />
                    <span className="absolute right-1 top-1 hidden gap-0.5 group-hover:flex">
                      <button type="button" aria-label={`Đổi tên ${node.label}`} title="Đổi tên" className="cursor-pointer rounded bg-white/90 p-1 text-slate-500 hover:text-slate-900" onClick={() => onFolderAction(account.id, 'rename', node.folder)}>
                        <Pencil size={11} />
                      </button>
                      <button type="button" aria-label={`Xoá ${node.label}`} title="Xoá thư mục" className="cursor-pointer rounded bg-white/90 p-1 text-slate-500 hover:text-red-600" onClick={() => onFolderAction(account.id, 'delete', node.folder)}>
                        <Trash2 size={11} />
                      </button>
                    </span>
                    </div>
                  ))}
                </>
              ) : (
                <p className="px-3 py-1 text-[12px] text-slate-400">Đang tải...</p>
              )
            ) : null}
          </div>
        );
      })}
    </nav>
  );
}
