import { MAIL_CATEGORIES, type MailFolder } from '@enterprise-platform/contracts-mail';
import { Archive, Ban, FolderPlus, Palette, Star, UserPlus, Check, CheckCheck, Copy, CornerUpRight, Download, ExternalLink, Eraser, FilePlus2, Flag, FolderInput, Folder as FolderIcon, Info, Link2, ListChecks, Mail, MailOpen, Pencil, Pin, Printer, RefreshCw, Reply, ReplyAll, Settings, ShieldAlert, ShieldCheck, Tag, Trash2, Unplug, Wand2, Zap } from 'lucide-react';
import type { MenuItem } from './mail-menu';
import type { QuickStep } from './mail-prefs';

/** Dòng thư tối thiểu mà menu cần (khớp MailRow). */
export interface MenuRow {
  readonly accountId: string;
  readonly folder: string;
  readonly uid: number;
  readonly seen: boolean;
  readonly flagged: boolean;
  readonly pinned: boolean;
  readonly categories: readonly number[];
}

export interface MessageMenuHandlers {
  readonly reply: (all: boolean) => void;
  readonly forward: () => void;
  readonly seen: (on: boolean) => void;
  readonly flag: (on: boolean) => void;
  readonly pin: () => void;
  readonly category: (id: number) => void;
  readonly move: (path: string) => void;
  readonly archive: () => void;
  readonly remove: () => void;
  readonly junk: (isJunk: boolean) => void;
  readonly block: () => void;
  /** Luật một bước: luôn chuyển thư từ người gửi / miền / chủ đề này vào thư mục. */
  readonly rule: (kind: 'sender' | 'domain' | 'subject') => void;
  readonly newFolderMove: () => void;
  readonly addContact: () => void;
  readonly link: () => void;
  readonly print: () => void;
  readonly download: () => void;
  readonly openWindow: () => void;
  readonly quickStep: (step: QuickStep) => void;
}

/**
 * Menu chuột phải của thư trong danh sách. Áp cho CẢ các thư đang chọn; việc cần đúng một thư (trả lời, chuyển tiếp, luật, in...) chỉ hiện khi chọn một thư.
 * `currentRole` là vai trò thư mục đang xem: ở Thư rác thì mục thư rác thành "Không phải thư rác".
 */
export function messageMenu(rows: readonly MenuRow[], folders: readonly MailFolder[], currentRole: string, steps: readonly QuickStep[], h: MessageMenuHandlers): MenuItem[] {
  const one = rows.length === 1;
  const allSeen = rows.every((row) => row.seen);
  const allFlag = rows.every((row) => row.flagged);
  const allPinned = rows.every((row) => row.pinned);
  const current = rows[0]?.folder;
  const inJunk = currentRole === 'junk';
  const targets = folders.filter((folder) => folder.path !== current);
  return [
    { id: 'reply', label: 'Trả lời', icon: <Reply size={14} />, shortcut: 'Ctrl+R', onClick: () => h.reply(false), hidden: !one },
    { id: 'replyAll', label: 'Trả lời tất cả', icon: <ReplyAll size={14} />, shortcut: 'Ctrl+Shift+R', onClick: () => h.reply(true), hidden: !one },
    { id: 'forward', label: 'Chuyển tiếp', icon: <CornerUpRight size={14} />, shortcut: 'Ctrl+F', onClick: h.forward, hidden: !one },
    { id: 'seen', label: allSeen ? 'Đánh dấu chưa đọc' : 'Đánh dấu đã đọc', icon: allSeen ? <Mail size={14} /> : <MailOpen size={14} />, shortcut: allSeen ? 'U' : 'Q', onClick: () => h.seen(!allSeen), separator: one },
    { id: 'flag', label: allFlag ? 'Bỏ cờ' : 'Gắn cờ', icon: <Flag size={14} />, shortcut: 'Ins', onClick: () => h.flag(!allFlag) },
    { id: 'pin', label: allPinned ? 'Bỏ ghim' : 'Ghim lên đầu', icon: <Pin size={14} />, onClick: h.pin },
    {
      id: 'category',
      label: 'Danh mục',
      icon: <Tag size={14} />,
      onClick: () => undefined,
      children: MAIL_CATEGORIES.map((category) => ({ id: `cat-${category.id}`, label: category.label, swatch: category.color, checked: rows.every((row) => row.categories.includes(category.id)), onClick: () => h.category(category.id) })),
    },
    {
      id: 'move',
      label: 'Di chuyển',
      icon: <FolderInput size={14} />,
      onClick: () => undefined,
      disabled: false,
      children: [...targets.map((folder) => ({ id: `mv-${folder.path}`, label: folder.name, icon: <FolderIcon size={13} />, onClick: () => h.move(folder.path) })), { id: 'mv-new', label: 'Thư mục mới...', icon: <FolderPlus size={13} />, onClick: h.newFolderMove, separator: targets.length > 0 }],
    },
    { id: 'archive', label: 'Lưu trữ', icon: <Archive size={14} />, shortcut: 'E', onClick: h.archive, separator: true },
    { id: 'delete', label: 'Xoá', icon: <Trash2 size={14} />, shortcut: 'Del', onClick: h.remove, danger: true },
    { id: 'junk', label: inJunk ? 'Không phải thư rác' : 'Báo thư rác', icon: inJunk ? <ShieldCheck size={14} /> : <ShieldAlert size={14} />, onClick: () => h.junk(!inJunk) },
    { id: 'block', label: 'Chặn người gửi', icon: <Ban size={14} />, onClick: h.block, hidden: !one },
    {
      id: 'rule',
      label: 'Tạo luật từ thư này',
      icon: <Wand2 size={14} />,
      onClick: () => undefined,
      hidden: !one,
      separator: true,
      children: [
        { id: 'rule-sender', label: 'Luôn chuyển thư từ người gửi này vào...', onClick: () => h.rule('sender') },
        { id: 'rule-domain', label: 'Luôn chuyển thư từ miền này vào...', onClick: () => h.rule('domain') },
        { id: 'rule-subject', label: 'Luôn chuyển thư có chủ đề này vào...', onClick: () => h.rule('subject') },
      ],
    },
    { id: 'contact', label: 'Thêm người gửi vào danh bạ', icon: <UserPlus size={14} />, onClick: h.addContact, hidden: !one },
    { id: 'link', label: 'Gắn vào khách hàng / công việc', icon: <Link2 size={14} />, onClick: h.link, hidden: !one },
    {
      id: 'steps',
      label: 'Bước nhanh',
      icon: <Zap size={14} />,
      onClick: () => undefined,
      hidden: steps.length === 0,
      children: steps.map((step) => ({ id: `qs-${step.id}`, label: step.name, onClick: () => h.quickStep(step) })),
    },
    { id: 'print', label: 'In', icon: <Printer size={14} />, onClick: h.print, hidden: !one, separator: true },
    { id: 'eml', label: 'Tải .eml', icon: <Download size={14} />, onClick: h.download, hidden: !one },
    { id: 'window', label: 'Mở trong cửa sổ mới', icon: <ExternalLink size={14} />, onClick: h.openWindow, hidden: !one },
  ];
}

export interface FolderMenuHandlers {
  readonly markAllRead: () => void;
  readonly create: () => void;
  readonly rename: () => void;
  readonly remove: () => void;
  readonly empty: () => void;
  readonly properties: () => void;
  readonly refresh: () => void;
  readonly favorite: (on: boolean) => void;
  readonly color: (hex: string) => void;
}

/** Màu thư mục chọn được (rỗng = bỏ màu). */
export const FOLDER_COLORS: readonly { hex: string; label: string }[] = [
  { hex: '#dc2626', label: 'Đỏ' },
  { hex: '#ea580c', label: 'Cam' },
  { hex: '#ca8a04', label: 'Vàng' },
  { hex: '#16a34a', label: 'Xanh lá' },
  { hex: '#2563eb', label: 'Xanh dương' },
  { hex: '#7c3aed', label: 'Tím' },
];

/** Menu chuột phải của một thư mục trong cây: chỉ thư mục tự tạo mới đổi tên/xoá được; Làm trống chỉ ở Thùng rác và Thư rác. */
export function folderMenu(folder: MailFolder, h: FolderMenuHandlers, meta: { favorite: boolean; color: string } = { favorite: false, color: '' }): MenuItem[] {
  const custom = folder.role === 'other';
  const emptiable = folder.role === 'trash' || folder.role === 'junk';
  return [
    { id: 'favorite', label: meta.favorite ? 'Bỏ khỏi Yêu thích' : 'Thêm vào Yêu thích', icon: <Star size={14} />, onClick: () => h.favorite(!meta.favorite) },
    {
      id: 'color',
      label: 'Màu thư mục',
      icon: <Palette size={14} />,
      onClick: () => undefined,
      children: [...FOLDER_COLORS.map((item) => ({ id: `color-${item.hex}`, label: item.label, swatch: item.hex, checked: meta.color === item.hex, onClick: () => h.color(item.hex) })), { id: 'color-none', label: 'Không màu', onClick: () => h.color(''), separator: true }],
    },
    { id: 'markAll', label: 'Đánh dấu tất cả đã đọc', icon: <CheckCheck size={14} />, onClick: h.markAllRead, disabled: folder.unseen === 0, separator: true },
    { id: 'refresh', label: 'Làm mới', icon: <RefreshCw size={14} />, onClick: h.refresh },
    { id: 'create', label: 'Thư mục mới', icon: <FilePlus2 size={14} />, onClick: h.create, hidden: !custom && folder.role !== 'inbox', separator: true },
    { id: 'rename', label: 'Đổi tên', icon: <Pencil size={14} />, onClick: h.rename, hidden: !custom },
    { id: 'delete', label: 'Xoá thư mục', icon: <Trash2 size={14} />, onClick: h.remove, hidden: !custom, danger: true },
    { id: 'empty', label: folder.role === 'trash' ? 'Làm trống Thùng rác' : 'Làm trống Thư rác', icon: <Eraser size={14} />, onClick: h.empty, hidden: !emptiable, disabled: folder.total === 0, danger: true, separator: true },
    { id: 'props', label: 'Thuộc tính', icon: <Info size={14} />, onClick: h.properties, separator: true },
  ];
}

export interface AccountMenuHandlers {
  readonly refresh: () => void;
  readonly toggle: () => void;
  readonly settings: () => void;
  readonly disconnect: () => void;
}

/** Menu chuột phải trên tên hộp thư. */
export function accountMenu(expanded: boolean, h: AccountMenuHandlers): MenuItem[] {
  return [
    { id: 'refresh', label: 'Làm mới', icon: <RefreshCw size={14} />, onClick: h.refresh },
    { id: 'toggle', label: expanded ? 'Thu gọn' : 'Mở rộng', onClick: h.toggle },
    { id: 'settings', label: 'Cài đặt hộp thư', icon: <Settings size={14} />, onClick: h.settings, separator: true },
    { id: 'disconnect', label: 'Ngắt kết nối hộp thư', icon: <Unplug size={14} />, onClick: h.disconnect, danger: true },
  ];
}

export interface PersonMenuHandlers {
  readonly copy: () => void;
  readonly compose: () => void;
  readonly block: () => void;
  readonly addContact: () => void;
}

/** Menu chuột phải trên người gửi/người nhận trong khung đọc. */
export function personMenu(h: PersonMenuHandlers): MenuItem[] {
  return [
    { id: 'copy', label: 'Sao chép địa chỉ', icon: <Copy size={14} />, onClick: h.copy },
    { id: 'compose', label: 'Soạn thư mới cho người này', icon: <Mail size={14} />, onClick: h.compose },
    { id: 'contact', label: 'Thêm vào danh bạ', icon: <UserPlus size={14} />, onClick: h.addContact },
    { id: 'block', label: 'Chặn người này', icon: <Ban size={14} />, onClick: h.block, danger: true, separator: true },
  ];
}

export interface ListMenuHandlers {
  readonly refresh: () => void;
  readonly selectAll: () => void;
  readonly toggleGroup: () => void;
  readonly togglePreview: () => void;
  readonly filters: () => void;
}

/** Menu chuột phải trên khoảng trống của danh sách thư. */
export function listMenu(groupByDate: boolean, preview: boolean, h: ListMenuHandlers): MenuItem[] {
  return [
    { id: 'refresh', label: 'Làm mới', icon: <RefreshCw size={14} />, onClick: h.refresh },
    { id: 'all', label: 'Chọn tất cả thư trong trang', icon: <ListChecks size={14} />, shortcut: 'Ctrl+A', onClick: h.selectAll },
    { id: 'group', label: 'Nhóm theo ngày', icon: groupByDate ? <Check size={14} /> : undefined, onClick: h.toggleGroup, separator: true },
    { id: 'preview', label: 'Hiện xem trước nội dung', icon: preview ? <Check size={14} /> : undefined, onClick: h.togglePreview },
    { id: 'filters', label: 'Bộ lọc nâng cao', onClick: h.filters },
  ];
}

export const SHORTCUTS: readonly { keys: string; label: string }[] = [
  { keys: 'Ctrl+N hoặc N', label: 'Thư mới' },
  { keys: 'Ctrl+R hoặc R', label: 'Trả lời' },
  { keys: 'Ctrl+Shift+R hoặc Shift+R', label: 'Trả lời tất cả' },
  { keys: 'Ctrl+F', label: 'Chuyển tiếp' },
  { keys: 'Delete / Backspace', label: 'Xoá' },
  { keys: 'E', label: 'Lưu trữ' },
  { keys: 'Q', label: 'Đánh dấu đã đọc' },
  { keys: 'U', label: 'Đánh dấu chưa đọc' },
  { keys: 'Insert hoặc F hoặc S', label: 'Gắn cờ / bỏ cờ' },
  { keys: 'Mũi tên lên / xuống (hoặc K / J)', label: 'Thư trước / sau' },
  { keys: 'Ctrl+A', label: 'Chọn tất cả thư trong trang' },
  { keys: '/', label: 'Tìm thư' },
  { keys: 'Esc', label: 'Đóng thư (màn hẹp) / đóng menu' },
  { keys: '?', label: 'Bảng phím tắt này' },
];
