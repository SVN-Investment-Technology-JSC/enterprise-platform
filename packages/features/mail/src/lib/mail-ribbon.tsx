'use client';

import { MAIL_CATEGORIES, type MailFolder } from '@enterprise-platform/contracts-mail';
import { Archive, Ban, CornerUpRight, Download, Flag, Folder, FolderInput, Link2, Mail, MailOpen, Pencil, Pin, Printer, RefreshCw, Reply, ReplyAll, Settings, ShieldAlert, Tag, Trash2, Wrench } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

function Btn({ label, icon, onClick, disabled, primary, danger, pressed }: { label: string; icon: ReactNode; onClick: () => void; disabled?: boolean; primary?: boolean; danger?: boolean; pressed?: boolean }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded px-2 text-[13px] disabled:cursor-default disabled:opacity-40 ${
        primary ? 'bg-blue-600 px-3 font-medium text-white hover:bg-blue-700' : danger ? 'text-red-700 hover:bg-red-50' : pressed ? 'bg-slate-200 text-slate-900' : 'text-slate-700 hover:bg-slate-200'
      }`}
    >
      {icon}
      <span className="hidden xl:inline">{label}</span>
    </button>
  );
}

const Sep = () => <span className="mx-1 hidden h-5 w-px shrink-0 bg-slate-300 sm:block" />;

function MoveMenu({ folders, disabled, onMove }: { folders: readonly MailFolder[]; disabled: boolean; onMove: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <Btn label="Di chuyển" icon={<FolderInput size={15} />} disabled={disabled} onClick={() => setOpen((value) => !value)} />
      {open ? (
        <ul role="menu" className="absolute left-0 top-9 z-30 max-h-72 w-56 overflow-y-auto rounded-md border border-slate-200 bg-white py-1 shadow-lg">
          {folders.map((folder) => (
            <li key={folder.path}>
              <button
                type="button"
                role="menuitem"
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-slate-100"
                onClick={() => {
                  setOpen(false);
                  onMove(folder.path);
                }}
              >
                <Folder size={14} className="shrink-0 text-slate-500" />
                <span className="truncate">{folder.name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function CategoryMenu({ disabled, onPick }: { disabled: boolean; onPick: (id: number) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <Btn label="Danh mục" icon={<Tag size={15} />} disabled={disabled} onClick={() => setOpen((value) => !value)} />
      {open ? (
        <ul role="menu" className="absolute left-0 top-9 z-30 w-44 rounded-md border border-slate-200 bg-white py-1 shadow-lg">
          {MAIL_CATEGORIES.map((category) => (
            <li key={category.id}>
              <button
                type="button"
                role="menuitem"
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-slate-100"
                onClick={() => {
                  setOpen(false);
                  onPick(category.id);
                }}
              >
                <span className="h-3 w-3 shrink-0 rounded-sm" style={{ background: category.color }} />
                {category.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export interface RibbonProps {
  readonly hasSelection: boolean;
  readonly hasMessage: boolean;
  readonly canMove: boolean;
  readonly folders: readonly MailFolder[];
  readonly canConfigure: boolean;
  readonly flagged: boolean;
  readonly allSeen: boolean;
  readonly onNew: () => void;
  readonly onDelete: () => void;
  readonly onArchive: () => void;
  readonly onJunk: () => void;
  readonly onMove: (path: string) => void;
  readonly onReply: () => void;
  readonly onReplyAll: () => void;
  readonly onForward: () => void;
  readonly onToggleSeen: () => void;
  readonly onToggleFlag: () => void;
  readonly pinned: boolean;
  readonly onPin: () => void;
  readonly onBlockSender: () => void;
  readonly onLinkEntity: () => void;
  readonly onCategory: (id: number) => void;
  readonly onPrint: () => void;
  readonly onDownload: () => void;
  readonly onRefresh: () => void;
  readonly onSettings: () => void;
  readonly onServerSettings: () => void;
}

/** Thanh lệnh gọn phía trên (như ribbon Outlook): thư mới, xoá, lưu trữ, thư rác, di chuyển, trả lời, chuyển tiếp, đánh dấu, in, tải .eml. */
export function MailRibbon(props: RibbonProps) {
  const { hasSelection, hasMessage, canMove } = props;
  return (
    <div role="toolbar" aria-label="Lệnh Mail" className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-slate-200 bg-white px-2 py-1">
      <Btn primary label="Thư mới" icon={<Pencil size={15} />} onClick={props.onNew} />
      <Sep />
      <Btn danger label="Xoá" icon={<Trash2 size={15} />} disabled={!hasSelection} onClick={props.onDelete} />
      <Btn label="Lưu trữ" icon={<Archive size={15} />} disabled={!hasSelection || !canMove} onClick={props.onArchive} />
      <Btn label="Báo thư rác" icon={<ShieldAlert size={15} />} disabled={!hasSelection || !canMove} onClick={props.onJunk} />
      <MoveMenu folders={props.folders} disabled={!hasSelection || !canMove} onMove={props.onMove} />
      <Sep />
      <Btn label="Trả lời" icon={<Reply size={15} />} disabled={!hasMessage} onClick={props.onReply} />
      <Btn label="Trả lời tất cả" icon={<ReplyAll size={15} />} disabled={!hasMessage} onClick={props.onReplyAll} />
      <Btn label="Chuyển tiếp" icon={<CornerUpRight size={15} />} disabled={!hasMessage} onClick={props.onForward} />
      <Sep />
      <Btn label={props.allSeen ? 'Chưa đọc' : 'Đã đọc'} icon={props.allSeen ? <Mail size={15} /> : <MailOpen size={15} />} disabled={!hasSelection} onClick={props.onToggleSeen} />
      <Btn label={props.flagged ? 'Bỏ cờ' : 'Gắn cờ'} icon={<Flag size={15} />} disabled={!hasSelection} pressed={props.flagged} onClick={props.onToggleFlag} />
      <Btn label={props.pinned ? 'Bỏ ghim' : 'Ghim'} icon={<Pin size={15} />} disabled={!hasSelection} pressed={props.pinned} onClick={props.onPin} />
      <CategoryMenu disabled={!hasSelection} onPick={props.onCategory} />
      <Btn label="Chặn người gửi" icon={<Ban size={15} />} disabled={!hasMessage} onClick={props.onBlockSender} />
      <Btn label="Gắn vào hồ sơ" icon={<Link2 size={15} />} disabled={!hasMessage} onClick={props.onLinkEntity} />
      <Sep />
      <Btn label="In" icon={<Printer size={15} />} disabled={!hasMessage} onClick={props.onPrint} />
      <Btn label="Tải .eml" icon={<Download size={15} />} disabled={!hasMessage} onClick={props.onDownload} />
      <span className="flex-1" />
      <Btn label="Làm mới" icon={<RefreshCw size={15} />} onClick={props.onRefresh} />
      <Btn label="Cài đặt Mail" icon={<Settings size={15} />} onClick={props.onSettings} />
      {props.canConfigure ? <Btn label="Cấu hình máy chủ" icon={<Wrench size={15} />} onClick={props.onServerSettings} /> : null}
    </div>
  );
}


