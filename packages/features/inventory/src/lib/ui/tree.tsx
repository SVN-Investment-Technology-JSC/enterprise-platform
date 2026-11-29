'use client';

import { ChevronRight, Cog, Factory, Layers, MapPin, Package } from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { cn } from './cn';

/**
 * Cây dùng chung của module Kho (cây tài sản, cây cấu trúc thiết bị, hộp thoại Danh mục thiết bị).
 *
 * Thang chữ và màu đúng thang của các bảng: tên nút `text-sm text-slate-800` xuống dòng đủ chữ (không cắt "…"),
 * mã `font-mono text-xs text-slate-500` không nền màu, nhãn phụ dùng `Badge`. Hàng cao tối thiểu 36px, thụt lề 16px mỗi
 * cấp kèm đường dẫn mờ, nút mở/thu vùng bấm 24px, dòng đang chọn nền `blue-50` viền trái `blue-600`, rê chuột `slate-50`.
 *
 * Cây nhận danh sách PHẲNG các hàng đang hiển thị (mỗi hàng biết cấp `depth`, có con hay không, đang mở hay thu), nên
 * dùng được cho bất kỳ nguồn dữ liệu nào. Thao tác bàn phím: mũi tên lên/xuống đổi hàng đang trỏ, phải mở nhánh (hoặc
 * xuống con đầu), trái thu nhánh (hoặc lên cha), Home/End, Enter hoặc Space để chọn.
 */

/** Loại nút của cây, quyết định biểu tượng. */
export type TreeKind = 'plant' | 'area' | 'equipment' | 'material' | 'location';

const KIND_ICON = {
  plant: Factory,
  area: Layers,
  equipment: Cog,
  material: Package,
  location: MapPin,
} as const;

/** Biểu tượng theo loại nút, cùng bộ lucide ở mọi cây. */
export function TreeKindIcon({ kind, className }: { readonly kind: TreeKind; readonly className?: string }) {
  const Icon = KIND_ICON[kind];
  return <Icon className={cn('size-4 shrink-0', className)} aria-hidden="true" />;
}

/** Một cột số liệu bên phải (khi cây dùng như bảng cây: số lượng, ĐVT, tồn...). */
export interface TreeColumn {
  readonly id: string;
  readonly header: string;
  /** Bề rộng cố định (px). */
  readonly width: number;
  /** Số lượng, tiền, tỷ lệ căn phải; chữ căn trái. */
  readonly align?: 'left' | 'right';
}

const TreeColumnsContext = createContext<readonly TreeColumn[]>([]);

/** Tô sáng đoạn khớp `query` trong chữ (không phân biệt hoa thường). */
export function highlightMatch(text: string, query?: string): ReactNode {
  const needle = (query ?? '').trim();
  if (!needle) return text;
  const at = text.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-amber-200 px-0.5 text-slate-900">{text.slice(at, at + needle.length)}</mark>
      {text.slice(at + needle.length)}
    </>
  );
}

/** Khung cây: cuộn trong khung, bàn phím điều hướng. Con trực tiếp phải là các `TreeRow`. */
export function TreeView({
  children,
  className,
  columns = [],
  empty,
  'aria-label': ariaLabel,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  /** Có cột thì hiện hàng tiêu đề cột cố định ở đầu cây. */
  readonly columns?: readonly TreeColumn[];
  /** Hiện khi cây không có hàng nào. */
  readonly empty?: ReactNode;
  readonly 'aria-label': string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [inside, setInside] = useState(false);

  const items = () => Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
    // Phím bấm ở nút thao tác trong hàng thì để nút tự xử lý.
    if (!row || event.target !== row) return;
    const all = items();
    const at = all.indexOf(row);
    const move = (next: HTMLElement | undefined) => {
      if (!next) return;
      event.preventDefault();
      next.focus();
    };
    const expanded = row.getAttribute('aria-expanded');
    switch (event.key) {
      case 'ArrowDown':
        move(all[at + 1]);
        break;
      case 'ArrowUp':
        move(all[at - 1]);
        break;
      case 'Home':
        move(all[0]);
        break;
      case 'End':
        move(all[all.length - 1]);
        break;
      case 'ArrowRight':
        if (expanded === 'false') {
          event.preventDefault();
          row.querySelector<HTMLElement>('[data-tree-toggle]')?.click();
        } else if (expanded === 'true') {
          move(all[at + 1]);
        }
        break;
      case 'ArrowLeft': {
        if (expanded === 'true') {
          event.preventDefault();
          row.querySelector<HTMLElement>('[data-tree-toggle]')?.click();
          break;
        }
        const level = Number(row.getAttribute('aria-level') ?? 1);
        for (let index = at - 1; index >= 0; index -= 1) {
          if (Number(all[index].getAttribute('aria-level') ?? 1) < level) {
            move(all[index]);
            break;
          }
        }
        break;
      }
      case 'Enter':
      case ' ':
        event.preventDefault();
        row.click();
        break;
      default:
    }
  };

  return (
    <TreeColumnsContext.Provider value={columns}>
      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', className)}>
        {columns.length > 0 ? (
          <div className="flex flex-none items-center gap-1.5 border-b border-slate-200 bg-slate-50 py-2 pr-2 pl-3 text-xs font-bold text-slate-600">
            <span className="min-w-0 flex-1">Tên</span>
            {columns.map((column) => (
              <span key={column.id} className={cn('shrink-0', column.align === 'right' ? 'text-right' : 'text-left')} style={{ width: column.width }}>
                {column.header}
              </span>
            ))}
          </div>
        ) : null}
        <div
          ref={ref}
          role="tree"
          aria-label={ariaLabel}
          // Khi một hàng đã nhận tiêu điểm thì khung thôi nằm trong thứ tự Tab, để Shift+Tab đi ra được.
          tabIndex={inside ? -1 : 0}
          className={cn(
            'min-h-0 flex-1 overflow-x-hidden overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-300 [scrollbar-width:thin]',
            columns.length > 0 && '[scrollbar-gutter:stable]',
          )}
          onKeyDown={onKeyDown}
          onFocus={(event) => {
            if (event.target === event.currentTarget) {
              const all = items();
              (all.find((row) => row.getAttribute('aria-selected') === 'true') ?? all[0])?.focus();
            } else {
              setInside(true);
            }
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setInside(false);
          }}
        >
          {children}
          {empty ? <div className="px-4 py-8 text-center text-sm text-slate-500">{empty}</div> : null}
        </div>
      </div>
    </TreeColumnsContext.Provider>
  );
}

const ACTIONS_VISIBLE = 'opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100';

/** Một hàng của cây. Hàng cao tối thiểu 36px; tên dài tự xuống dòng. */
export function TreeRow({
  depth,
  label,
  code,
  kind,
  hasChildren = false,
  expanded = false,
  selected = false,
  childCount,
  badges,
  actions,
  cells,
  query,
  dragging,
  dropTarget,
  rowProps,
  toggleLabel,
  onToggle,
  onSelect,
}: {
  /** Cấp của nút, gốc là 0. */
  readonly depth: number;
  /** Tên nút. */
  readonly label: string;
  /** Mã: không hiện sẵn trong cây (gọn), chỉ hiện khi tìm khớp mã; luôn có trong tooltip của dòng. */
  readonly code?: string;
  readonly kind?: TreeKind;
  readonly hasChildren?: boolean;
  readonly expanded?: boolean;
  readonly selected?: boolean;
  /** Số nút con trực tiếp, hiện dạng nhãn nhỏ cạnh tên. */
  readonly childCount?: number;
  /** Nhãn trạng thái, cấp trọng yếu... (dùng `Badge` của kit). */
  readonly badges?: ReactNode;
  /** Nhóm nút biểu tượng nhỏ, nổi ở góc phải hàng (hiện khi rê chuột, có tiêu điểm hoặc đang chọn). */
  readonly actions?: ReactNode;
  /** Ô số liệu theo `columns` của cây. */
  readonly cells?: Readonly<Record<string, ReactNode>>;
  /** Từ khoá tìm trong cây: tô sáng đoạn khớp ở tên và mã. */
  readonly query?: string;
  readonly dragging?: boolean;
  readonly dropTarget?: boolean;
  /** Thuộc tính kéo thả (draggable, onDragStart...). */
  readonly rowProps?: HTMLAttributes<HTMLDivElement> & { draggable?: boolean };
  readonly toggleLabel?: string;
  readonly onToggle?: () => void;
  readonly onSelect?: () => void;
}) {
  const columns = useContext(TreeColumnsContext);
  const ref = useRef<HTMLDivElement>(null);
  const needle = (query ?? '').trim().toLowerCase();
  const codeMatchesQuery = Boolean(code && needle && code.toLowerCase().includes(needle) && !label.toLowerCase().includes(needle));

  // Hàng đang chọn luôn nằm trong vùng nhìn thấy của cây. Chờ một nhịp để khung đã co đúng chiều cao còn lại.
  useEffect(() => {
    if (!selected) return undefined;
    const timer = setTimeout(() => ref.current?.scrollIntoView?.({ block: 'nearest' }), 80);
    return () => clearTimeout(timer);
  }, [selected]);

  return (
    <div
      ref={ref}
      role="treeitem"
      tabIndex={-1}
      aria-level={depth + 1}
      aria-selected={selected}
      aria-expanded={hasChildren ? expanded : undefined}
      data-slot="tree-row"
      title={code ? `${label} · ${code}` : undefined}
      className={cn(
        'group/row relative flex min-h-9 cursor-pointer items-stretch border-l-2 border-transparent pr-2 text-sm text-slate-800 outline-none transition-colors hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-300',
        selected && 'border-blue-600 bg-blue-50 hover:bg-blue-50 focus-visible:bg-blue-50',
        dragging && 'opacity-50',
        dropTarget && 'bg-blue-50 ring-2 ring-inset ring-blue-600',
      )}
      onClick={onSelect}
      {...rowProps}
    >
      {/* Đường dẫn mờ: mỗi cấp tổ tiên một đoạn kẻ dọc rộng 16px. */}
      {Array.from({ length: depth }, (_, level) => (
        <span
          key={level}
          aria-hidden="true"
          data-slot="tree-indent"
          className="relative w-4 shrink-0 self-stretch before:absolute before:inset-y-0 before:left-2 before:w-px before:bg-slate-200"
          style={level === 0 ? { marginLeft: 4 } : undefined}
        />
      ))}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pl-1">
        {hasChildren ? (
          <button
            type="button"
            tabIndex={-1}
            data-tree-toggle=""
            aria-expanded={expanded}
            aria-label={toggleLabel ?? `${expanded ? 'Thu gọn' : 'Mở rộng'} ${label}`}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-800 focus-visible:ring-2 focus-visible:ring-blue-300"
            onClick={(event) => {
              event.stopPropagation();
              onToggle?.();
            }}
          >
            <ChevronRight className={cn('size-4 transition-transform duration-150', expanded && 'rotate-90')} aria-hidden="true" />
          </button>
        ) : (
          <span className="inline-block size-6 shrink-0" aria-hidden="true" />
        )}
        {kind ? <TreeKindIcon kind={kind} className={selected ? 'text-blue-600' : 'text-slate-400'} /> : null}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
          {/* Nút cha: chữ lớn hơn một chút và đậm hơn để thấy cấu trúc; nút lá chữ thường. */}
          <span className={cn('break-words', hasChildren ? 'text-base font-semibold text-slate-900' : 'text-sm text-slate-800', selected && 'font-semibold')}>
            {highlightMatch(label, query)}
          </span>
          {/* Mã không hiện trong cây cho gọn (đã có ở phần chi tiết, rê chuột vào dòng để xem). Chỉ khi đang tìm và khớp mã
              thì mới hiện kèm để người dùng thấy vì sao dòng này xuất hiện. */}
          {code && codeMatchesQuery ? <span className="break-all font-mono text-xs text-slate-500">{highlightMatch(code, query)}</span> : null}
          {childCount !== undefined && childCount > 0 ? (
            <span
              className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-slate-100 px-1.5 text-xs font-medium tabular-nums text-slate-600"
              title={`${childCount} nút con`}
              aria-label={`${childCount} nút con`}
            >
              {childCount}
            </span>
          ) : null}
          {badges}
        </span>
        {columns.map((column) => (
          <span
            key={column.id}
            className={cn('shrink-0 break-words text-sm text-slate-800', column.align === 'right' ? 'text-right tabular-nums' : 'text-left')}
            style={{ width: column.width }}
          >
            {cells?.[column.id] ?? ''}
          </span>
        ))}
      </div>
      {actions ? (
        // Nhóm nút nổi ở góc phải hàng: không chiếm chỗ của tên nên hàng không bị xô lệch khi nút hiện ra.
        <span
          className={cn(
            'absolute top-1 right-1 z-[1] flex items-center gap-0.5 rounded-md bg-white p-0.5 shadow-sm ring-1 ring-slate-200 transition-opacity',
            selected ? 'opacity-100' : ACTIONS_VISIBLE,
          )}
          onClick={(event) => event.stopPropagation()}
        >
          {actions}
        </span>
      ) : null}
    </div>
  );
}
