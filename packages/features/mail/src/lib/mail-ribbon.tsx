'use client';

import { MAIL_CATEGORIES, type MailFolder } from '@enterprise-platform/contracts-mail';
import { Archive, Flag, Folder, FolderInput, Mail, MailOpen, MoreHorizontal, Pencil, Pin, RefreshCw, Settings, ShieldAlert, Tag, Trash2, Users, Wand2, Wrench, Zap } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useElementWidth } from './mail-hooks';
import { MoreMenu } from './mail-menu';
import type { QuickStep } from './mail-prefs';
import { planRibbon, type RibbonMode, type RibbonSlot } from './mail-model';
import styles from './mail.module.css';

interface Action {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly onClick: () => void;
  readonly primary?: boolean;
  readonly disabled?: boolean;
  readonly danger?: boolean;
  readonly pressed?: boolean;
  readonly accent?: boolean;
  /** Hiện nút này không (quyền, trạng thái). */
  readonly hidden?: boolean;
}

function Btn({ action, mode }: { action: Action; mode: RibbonMode }) {
  return (
    <button
      type="button"
      title={action.label}
      aria-label={action.label}
      aria-pressed={action.pressed}
      disabled={action.disabled}
      onClick={action.onClick}
      className={`flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded px-2 text-[13px] disabled:cursor-default disabled:opacity-40 ${
        action.accent ? 'bg-blue-600 px-3 font-medium text-white hover:bg-blue-700' : action.danger ? 'text-red-700 hover:bg-red-50' : action.pressed ? 'bg-slate-200 text-slate-900' : 'text-slate-700 hover:bg-slate-200'
      }`}
    >
      {action.icon}
      {mode === 'full' ? <span className="whitespace-nowrap">{action.label}</span> : null}
    </button>
  );
}

function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const handler = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open, close]);
  return ref;
}

const itemClass = 'flex w-full cursor-pointer items-center gap-2 whitespace-nowrap px-3 py-1.5 text-left text-[13px] hover:bg-slate-100 disabled:cursor-default disabled:opacity-40';

function MoveMenu({ folders, disabled, mode, onMove }: { folders: readonly MailFolder[]; disabled: boolean; mode: RibbonMode; onMove: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useOutside(open, () => setOpen(false));
  return (
    <div ref={ref} className="relative shrink-0">
      <Btn action={{ id: 'move', label: 'Di chuyển', icon: <FolderInput size={15} />, disabled, onClick: () => setOpen((value) => !value) }} mode={mode === 'full' ? 'full' : 'icon'} />
      {open ? (
        <ul role="menu" className={`${styles.scroll} absolute left-0 top-9 z-30 max-h-72 w-56 rounded-md border border-slate-200 bg-white py-1 shadow-lg`}>
          {folders.map((folder) => (
            <li key={folder.path}>
              <button
                type="button"
                role="menuitem"
                className={itemClass}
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

function CategoryMenu({ disabled, mode, onPick }: { disabled: boolean; mode: RibbonMode; onPick: (id: number) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useOutside(open, () => setOpen(false));
  return (
    <div ref={ref} className="relative shrink-0">
      <Btn action={{ id: 'category', label: 'Danh mục', icon: <Tag size={15} />, disabled, onClick: () => setOpen((value) => !value) }} mode={mode === 'full' ? 'full' : 'icon'} />
      {open ? (
        <ul role="menu" className="absolute left-0 top-9 z-30 w-44 rounded-md border border-slate-200 bg-white py-1 shadow-lg">
          {MAIL_CATEGORIES.map((category) => (
            <li key={category.id}>
              <button
                type="button"
                role="menuitem"
                className={itemClass}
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
  readonly canMove: boolean;
  readonly folders: readonly MailFolder[];
  readonly canConfigure: boolean;
  readonly flagged: boolean;
  readonly allSeen: boolean;
  readonly pinned: boolean;
  readonly onNew: () => void;
  readonly onDelete: () => void;
  readonly onArchive: () => void;
  readonly onJunk: () => void;
  readonly onMove: (path: string) => void;
  readonly onToggleSeen: () => void;
  readonly onToggleFlag: () => void;
  readonly onPin: () => void;
  readonly onCategory: (id: number) => void;
  readonly onRefresh: () => void;
  readonly onSettings: () => void;
  readonly onServerSettings: () => void;
  /** Bước nhanh của người dùng (chạy trên thư đang chọn) và lối vào quản lý. */
  readonly steps: readonly QuickStep[];
  readonly onQuickStep: (step: QuickStep) => void;
  readonly onManageSteps: () => void;
  /** Luật một bước từ thư đang chọn, quản lý luật và mở danh bạ. */
  readonly onRule: (kind: 'sender' | 'domain' | 'subject') => void;
  readonly onManageRules: () => void;
  readonly onContacts: () => void;
}

/**
 * Thanh lệnh gọn phía trên (như ribbon Outlook): thao tác chính trên thư đang chọn. Trả lời / Trả lời tất cả / Chuyển tiếp / In... nằm ở đầu thư
 * trong khung đọc, không lặp lại ở đây. Tự thu theo bề rộng thật: đủ rộng = icon + nhãn; vừa = nút chính có nhãn, nút phụ chỉ icon (có tooltip);
 * hẹp = nút phụ gom vào menu "…". Nhãn không bao giờ xuống dòng; hàng nút không bị cắt hay cuộn ngang.
 */
export function MailRibbon(props: RibbonProps) {
  const { hasSelection, canMove } = props;
  const host = useRef<HTMLDivElement>(null);
  const width = useElementWidth(host, 1400);
  const [more, setMore] = useState(false);
  const moreRef = useOutside(more, () => setMore(false));

  const actions: Action[] = [
    { id: 'new', label: 'Thư mới', icon: <Pencil size={15} />, onClick: props.onNew, primary: true, accent: true },
    { id: 'delete', label: 'Xoá', icon: <Trash2 size={15} />, onClick: props.onDelete, primary: true, danger: true, disabled: !hasSelection },
    { id: 'archive', label: 'Lưu trữ', icon: <Archive size={15} />, onClick: props.onArchive, primary: true, disabled: !hasSelection || !canMove },
    { id: 'junk', label: 'Báo thư rác', icon: <ShieldAlert size={15} />, onClick: props.onJunk, disabled: !hasSelection || !canMove },
    { id: 'seen', label: props.allSeen ? 'Chưa đọc' : 'Đã đọc', icon: props.allSeen ? <Mail size={15} /> : <MailOpen size={15} />, onClick: props.onToggleSeen, disabled: !hasSelection },
    { id: 'flag', label: props.flagged ? 'Bỏ cờ' : 'Gắn cờ', icon: <Flag size={15} />, onClick: props.onToggleFlag, disabled: !hasSelection, pressed: props.flagged },
    { id: 'pin', label: props.pinned ? 'Bỏ ghim' : 'Ghim', icon: <Pin size={15} />, onClick: props.onPin, disabled: !hasSelection, pressed: props.pinned },
    { id: 'contacts', label: 'Danh bạ', icon: <Users size={15} />, onClick: props.onContacts },
    { id: 'refresh', label: 'Làm mới', icon: <RefreshCw size={15} />, onClick: props.onRefresh },
    { id: 'settings', label: 'Cài đặt Mail', icon: <Settings size={15} />, onClick: props.onSettings },
    { id: 'server', label: 'Cấu hình máy chủ', icon: <Wrench size={15} />, onClick: props.onServerSettings, hidden: !props.canConfigure },
  ].filter((action) => !action.hidden);
  const byId = (id: string) => actions.find((action) => action.id === id);

  // Thứ tự khe theo bố cục hiển thị; "Di chuyển" và "Danh mục" là nút có menu con nên luôn ở lại (chỉ icon khi hẹp).
  const slots: RibbonSlot[] = [
    { id: 'new', label: 'Thư mới', primary: true },
    { id: 'delete', label: 'Xoá', primary: true },
    { id: 'archive', label: 'Lưu trữ', primary: true },
    { id: 'move', label: 'Di chuyển', primary: true },
    { id: 'junk', label: 'Báo thư rác', primary: false },
    { id: 'seen', label: 'Chưa đọc', primary: false },
    { id: 'flag', label: 'Gắn cờ', primary: false },
    { id: 'pin', label: 'Bỏ ghim', primary: false },
    { id: 'category', label: 'Danh mục', primary: true },
    { id: 'steps', label: 'Bước nhanh', primary: true },
    { id: 'rules', label: 'Luật', primary: true },
    { id: 'contacts', label: 'Danh bạ', primary: false },
    { id: 'refresh', label: 'Làm mới', primary: false },
    { id: 'settings', label: 'Cài đặt Mail', primary: false },
    ...(props.canConfigure ? [{ id: 'server', label: 'Cấu hình máy chủ', primary: false }] : []),
  ];
  const plan = planRibbon(width - 20, slots, 28);
  const mode = (id: string): RibbonMode => plan.modes[id] ?? 'icon';
  const menuActions = actions.filter((action) => mode(action.id) === 'menu');
  const one = (id: string): ReactNode => {
    const action = byId(id);
    return action && mode(id) !== 'menu' ? <Btn key={id} action={action} mode={mode(id)} /> : null;
  };
  const sep = <span className="mx-1 h-5 w-px shrink-0 bg-slate-300" aria-hidden />;

  return (
    <div ref={host} role="toolbar" aria-label="Lệnh Mail" className="flex shrink-0 items-center gap-0.5 overflow-visible border-b border-slate-200 bg-white px-2 py-1">
      {one('new')}
      {sep}
      {one('delete')}
      {one('archive')}
      <MoveMenu folders={props.folders} disabled={!hasSelection || !canMove} mode={mode('move')} onMove={props.onMove} />
      {one('junk')}
      {sep}
      {one('seen')}
      {one('flag')}
      {one('pin')}
      <CategoryMenu disabled={!hasSelection} mode={mode('category')} onPick={props.onCategory} />
      <MoreMenu
        label="Bước nhanh"
        icon={<Zap size={15} />}
        items={[
          ...props.steps.map((step) => ({ id: step.id, label: step.name, icon: <Zap size={13} />, disabled: !hasSelection, onClick: () => props.onQuickStep(step) })),
          { id: 'manage', label: props.steps.length ? 'Quản lý bước nhanh...' : 'Tạo bước nhanh...', onClick: props.onManageSteps, separator: props.steps.length > 0 },
        ]}
      />
      <MoreMenu
        label="Luật"
        icon={<Wand2 size={15} />}
        items={[
          { id: 'sender', label: 'Luôn chuyển thư từ người gửi này vào...', disabled: !hasSelection, onClick: () => props.onRule('sender') },
          { id: 'domain', label: 'Luôn chuyển thư từ miền này vào...', disabled: !hasSelection, onClick: () => props.onRule('domain') },
          { id: 'subject', label: 'Luôn chuyển thư có chủ đề này vào...', disabled: !hasSelection, onClick: () => props.onRule('subject') },
          { id: 'manage', label: 'Quản lý luật...', onClick: props.onManageRules, separator: true },
        ]}
      />
      <span className="min-w-0 flex-1" />
      {one('contacts')}
      {one('refresh')}
      {one('settings')}
      {one('server')}
      {plan.overflow ? (
        <div ref={moreRef} className="relative shrink-0">
          <button type="button" title="Thêm" aria-label="Thêm" aria-expanded={more} className="flex h-8 w-8 cursor-pointer items-center justify-center rounded text-slate-700 hover:bg-slate-200" onClick={() => setMore((value) => !value)}>
            <MoreHorizontal size={16} />
          </button>
          {more ? (
            <ul role="menu" className={`${styles.scroll} absolute right-0 top-9 z-30 max-h-[70dvh] w-56 rounded-md border border-slate-200 bg-white py-1 shadow-lg`}>
              {menuActions.map((action) => (
                <li key={action.id}>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={action.disabled}
                    className={itemClass}
                    onClick={() => {
                      setMore(false);
                      action.onClick();
                    }}
                  >
                    <span className="shrink-0 text-slate-500">{action.icon}</span>
                    {action.label}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
