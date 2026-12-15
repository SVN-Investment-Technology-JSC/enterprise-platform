'use client';

import { MAIL_CATEGORIES, conversationKey, type MailAccountInfo, type MailListItem } from '@enterprise-platform/contracts-mail';
import { ChevronDown, ChevronRight, CornerUpLeft, FileEdit, Flag, Paperclip, Pin } from 'lucide-react';
import { useState } from 'react';
import { DRAG_TYPE } from './mail-folder-pane';
import { groupByDate, listDate, senderLabel } from './mail-model';

export interface MailRow extends MailListItem {
  readonly accountId: string;
}

export const rowKey = (row: Pick<MailRow, 'accountId' | 'folder' | 'uid'>) => `${row.accountId}\u0001${row.folder}\u0001${row.uid}`;

export interface ListPaneProps {
  readonly rows: readonly MailRow[];
  readonly accounts: readonly MailAccountInfo[];
  readonly showAccount: boolean;
  readonly activeKey: string | null;
  readonly selected: ReadonlySet<string>;
  readonly groupByDay: boolean;
  readonly conversations: boolean;
  readonly compact: boolean;
  readonly loading: boolean;
  readonly emptyText: string;
  readonly onOpen: (row: MailRow, event: { ctrl: boolean; shift: boolean }) => void;
  readonly onToggle: (row: MailRow) => void;
  readonly onFlag: (row: MailRow) => void;
}

function Item({ row, account, showAccount, active, checked, compact, thread, onOpen, onToggle, onFlag, dragRows }: { row: MailRow; account: MailAccountInfo | undefined; showAccount: boolean; active: boolean; checked: boolean; compact: boolean; thread?: { count: number; open: boolean; toggle: () => void; child: boolean }; onOpen: ListPaneProps['onOpen']; onToggle: () => void; onFlag: () => void; dragRows: () => string }) {
  return (
    <div
      role="option"
      aria-selected={active}
      tabIndex={-1}
      draggable
      data-row-key={rowKey(row)}
      onDragStart={(event) => {
        event.dataTransfer.setData(DRAG_TYPE, dragRows());
        event.dataTransfer.effectAllowed = 'move';
      }}
      onClick={(event) => onOpen(row, { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey })}
      className={`group relative flex cursor-pointer items-start gap-2 border-b border-slate-100 ${thread?.child ? 'pl-8 pr-3' : 'px-3'} ${compact ? 'py-1.5' : 'py-2.5'} ${active ? 'bg-blue-100' : checked ? 'bg-blue-50' : 'hover:bg-slate-50'}`}
    >
      {showAccount && account ? <span className="absolute inset-y-0 left-0 w-1" style={{ background: account.color }} title={account.email} /> : null}
      <input
        type="checkbox"
        aria-label={`Chọn thư ${row.subject}`}
        checked={checked}
        onClick={(event) => event.stopPropagation()}
        onChange={onToggle}
        className={`mt-1 shrink-0 cursor-pointer ${checked ? '' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className={`min-w-0 flex-1 truncate text-[13px] ${row.seen ? 'text-slate-700' : 'font-bold text-slate-900'}`}>{senderLabel(row)}</span>
          <span className={`shrink-0 text-[11px] ${row.seen ? 'text-slate-500' : 'font-semibold text-blue-700'}`}>{listDate(row.date)}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className={`min-w-0 flex-1 truncate text-[13px] ${row.seen ? 'text-slate-600' : 'font-semibold text-blue-800'}`}>{row.subject || '(không có chủ đề)'}</span>
          {row.categories.map((id) => {
            const category = MAIL_CATEGORIES.find((item) => item.id === id);
            return category ? <span key={id} title={category.label} className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: category.color }} /> : null;
          })}
          {thread && thread.count > 1 ? (
            <button
              type="button"
              aria-label={thread.open ? 'Thu gọn hội thoại' : `Mở hội thoại (${thread.count} thư)`}
              onClick={(event) => {
                event.stopPropagation();
                thread.toggle();
              }}
              className="flex shrink-0 cursor-pointer items-center rounded bg-slate-200 px-1 text-[11px] text-slate-700"
            >
              {thread.open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              {thread.count}
            </button>
          ) : null}
          {row.pinned ? <Pin size={12} className="shrink-0 text-amber-600" aria-label="Đã ghim" /> : null}
          {row.draft ? <FileEdit size={13} className="shrink-0 text-slate-400" aria-label="Thư nháp" /> : null}
          {row.answered ? <CornerUpLeft size={13} className="shrink-0 text-slate-400" aria-label="Đã trả lời" /> : null}
          {row.hasAttachments ? <Paperclip size={13} className="shrink-0 text-slate-500" aria-label="Có đính kèm" /> : null}
          <button
            type="button"
            aria-label={row.flagged ? 'Bỏ cờ' : 'Gắn cờ'}
            aria-pressed={row.flagged}
            onClick={(event) => {
              event.stopPropagation();
              onFlag();
            }}
            className={`shrink-0 cursor-pointer ${row.flagged ? 'text-red-600' : 'text-slate-300 opacity-0 hover:text-red-500 group-hover:opacity-100'}`}
          >
            <Flag size={13} fill={row.flagged ? 'currentColor' : 'none'} />
          </button>
        </div>
        {row.preview ? <p className="mt-0.5 line-clamp-2 text-[12px] leading-4 text-slate-500">{row.preview}</p> : null}
      </div>
    </div>
  );
}

/** Danh sách thư kiểu Outlook: nhóm theo ngày, người gửi/chủ đề/ngày, đính kèm, cờ, chưa đọc đậm, chọn nhiều, kéo thả sang thư mục. */
export function MailListPane({ rows, accounts, showAccount, activeKey, selected, groupByDay, conversations, compact, loading, emptyText, onOpen, onToggle, onFlag }: ListPaneProps) {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const [openThreads, setOpenThreads] = useState<ReadonlySet<string>>(new Set());
  const dragRows = (row: MailRow) => () => {
    const keys = selected.has(rowKey(row)) ? rows.filter((item) => selected.has(rowKey(item))) : [row];
    return JSON.stringify(keys.map((item) => ({ accountId: item.accountId, folder: item.folder, uid: item.uid })));
  };
  // Hội thoại: thư cùng chủ đề (bỏ Re:/Fwd:) trong cùng hộp thư gom sau thư mới nhất của chúng.
  const threadOf = (row: MailRow) => `${row.accountId}\u0001${row.folder}\u0001${conversationKey(row.subject)}`;
  const counts = new Map<string, number>();
  if (conversations) for (const row of rows) counts.set(threadOf(row), (counts.get(threadOf(row)) ?? 0) + 1);
  const toggleThread = (key: string) =>
    setOpenThreads((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const shown = (list: readonly MailRow[]): { row: MailRow; thread?: { count: number; open: boolean; toggle: () => void; child: boolean } }[] => {
    if (!conversations) return list.map((row) => ({ row }));
    const out: { row: MailRow; thread?: { count: number; open: boolean; toggle: () => void; child: boolean } }[] = [];
    const seen = new Set<string>();
    for (const row of list) {
      const key = threadOf(row);
      const count = counts.get(key) ?? 1;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ row, thread: { count, open: openThreads.has(key), toggle: () => toggleThread(key), child: false } });
      } else if (openThreads.has(key)) out.push({ row, thread: { count: 1, open: true, toggle: () => toggleThread(key), child: true } });
    }
    return out;
  };
  const renderItem = ({ row, thread }: { row: MailRow; thread?: { count: number; open: boolean; toggle: () => void; child: boolean } }) => (
    <Item
      key={rowKey(row)}
      row={row}
      account={byId.get(row.accountId)}
      showAccount={showAccount}
      active={activeKey === rowKey(row)}
      checked={selected.has(rowKey(row))}
      compact={compact}
      {...(thread ? { thread } : {})}
      onOpen={onOpen}
      onToggle={() => onToggle(row)}
      onFlag={() => onFlag(row)}
      dragRows={dragRows(row)}
    />
  );
  if (!rows.length) return <p className="p-6 text-center text-[13px] text-slate-500">{loading ? 'Đang tải...' : emptyText}</p>;
  if (!groupByDay) return <div role="listbox" aria-label="Danh sách thư" aria-multiselectable>{shown(rows).map(renderItem)}</div>;
  return (
    <div role="listbox" aria-label="Danh sách thư" aria-multiselectable>
      {groupByDate(rows).map((group) => (
        <div key={group.label}>
          <div className="sticky top-0 z-10 bg-slate-100/95 px-3 py-1 text-[11px] font-semibold uppercase text-slate-500">{group.label}</div>
          {shown(group.items as MailRow[]).map(renderItem)}
        </div>
      ))}
    </div>
  );
}
