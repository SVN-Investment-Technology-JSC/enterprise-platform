'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { CalendarDays, Check, ChevronDown, ChevronUp, ChevronsUpDown, Eye, MoreHorizontal } from 'lucide-react';
import { Popconfirm } from '@enterprise-platform/shared-ui';
import { contextMenuHandler, copyItem } from '@enterprise-platform/shared-ui/context-menu';
import { Button } from '../button';
import { OnBehalfName } from '../on-behalf-name';
import { StatusIcon } from './approval-kind';
import { rowContent, rowStatusChip, rowSummary, type ApprovalSortKey, type ApprovalSortState } from './approval-list-model';
import { initialsOf, isUnpaidOt, rowKindLabel, type Row } from './approvals-model';

interface Column {
  key: string;
  label: string;
  width: number;
  min: number;
  sort?: ApprovalSortKey;
  /** Không kéo giãn (cột hộp chọn và cột thao tác). */
  fixed?: boolean;
}

const COLUMNS: readonly Column[] = [
  { key: 'select', label: 'Chọn', width: 48, min: 48, fixed: true },
  { key: 'employee', label: 'Nhân viên', width: 230, min: 150, sort: 'EMPLOYEE' },
  { key: 'kind', label: 'Loại đơn', width: 150, min: 110, sort: 'KIND' },
  { key: 'time', label: 'Thời gian / Thời lượng', width: 300, min: 180, sort: 'APPLIED' },
  { key: 'reason', label: 'Lý do', width: 240, min: 140, sort: 'REASON' },
  { key: 'status', label: 'Trạng thái', width: 190, min: 120, sort: 'STATUS' },
  { key: 'actions', label: 'Thao tác', width: 190, min: 150, fixed: true },
];

const STORAGE_KEY = 'hrm.approvals.columns';

function loadWidths(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0));
  } catch {
    return {};
  }
}

function saveWidths(widths: Record<string, number>) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(widths));
  } catch {
    /* không lưu được (chế độ riêng tư): vẫn dùng bình thường, chỉ không nhớ lần sau */
  }
}

export interface ApprovalTableProps {
  rows: readonly Row[];
  loading: boolean;
  emptyText: string;
  emptyHint?: string;
  sort: ApprovalSortState | null;
  onSort: (key: ApprovalSortKey) => void;
  /** Vùng cuộn của bảng (đo chiều cao để tính số dòng mỗi trang). */
  areaRef: RefObject<HTMLDivElement | null>;
  busy: boolean;
  selectedKeys: readonly string[];
  isSelectable: (r: Row) => boolean;
  allSelected: boolean;
  anySelectable: boolean;
  onToggleAll: (checked: boolean) => void;
  onToggle: (r: Row, checked: boolean) => void;
  /** Người dùng duyệt / từ chối được ngay trên dòng (đúng quyền như trong chi tiết). */
  canAct: (r: Row) => boolean;
  canRevise: (r: Row) => boolean;
  canReverse: (r: Row) => boolean;
  /** Rút lại lượt duyệt của tôi (đơn tôi đã duyệt phần mình, còn chờ người khác). */
  canWithdraw?: (r: Row) => boolean;
  onWithdraw?: (r: Row) => void;
  /** Tiến độ duyệt của dòng: "1/2 đã duyệt" và dòng báo "Bạn đã duyệt, đang chờ ...". */
  progressOf?: (r: Row) => { headline: string | null; note: string | null; partial?: boolean } | null;
  /** Chỉnh sửa đơn đã duyệt (không truyền thì ẩn mục menu). */
  canEditApproved?: (r: Row) => boolean;
  onEditApproved?: (r: Row) => void;
  onOpen: (r: Row) => void;
  onApprove: (r: Row) => void | Promise<void>;
  onReject: (r: Row) => void;
  onRevise: (r: Row) => void;
  onReverse: (r: Row) => void;
}

/**
 * Bảng đơn cần xử lý theo chuẩn bảng: bấm tiêu đề để sắp xếp (Nhân viên, Loại đơn, Thời gian, Lý do, Trạng thái), kéo mép
 * tiêu đề để đổi độ rộng cột (cũng bằng phím mũi tên trái phải, bấm đúp để về mặc định), ô tự xuống dòng không cắt chữ.
 * Cuối dòng: nút mắt (chi tiết), Duyệt, và menu "..." (Từ chối, Chỉnh sửa, Rút lại duyệt của tôi, Hoàn duyệt theo quyền). Không có mã nhân viên
 * và không có cột người duyệt riêng: tiến độ "1/2 đã duyệt" nằm dưới chip trạng thái, từng người duyệt xem ở chi tiết.
 */
export function ApprovalTable(props: ApprovalTableProps) {
  const [widths, setWidths] = useState<Record<string, number>>({});
  const widthsRef = useRef(widths);
  widthsRef.current = widths;
  useEffect(() => {
    const saved = loadWidths();
    widthsRef.current = saved;
    setWidths(saved);
  }, []);
  const widthOf = (c: Column) => widths[c.key] ?? c.width;
  const tableWidth = COLUMNS.reduce((sum, c) => sum + widthOf(c), 0);

  const setWidth = useCallback((c: Column, width: number, persist: boolean) => {
    const next = { ...widthsRef.current, [c.key]: Math.max(c.min, Math.round(width)) };
    widthsRef.current = next;
    setWidths(next);
    if (persist) saveWidths(next);
  }, []);
  const startResize = (event: ReactPointerEvent<HTMLElement>, c: Column) => {
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = widthOf(c);
    handle.setPointerCapture?.(event.pointerId);
    const move = (e: PointerEvent) => setWidth(c, startWidth + e.clientX - startX, false);
    const stop = (e: PointerEvent) => {
      handle.releasePointerCapture?.(e.pointerId);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
      saveWidths(widthsRef.current);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };
  const resizeByKey = (event: ReactKeyboardEvent<HTMLElement>, c: Column) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    setWidth(c, widthOf(c) + (event.key === 'ArrowRight' ? 16 : -16), true);
  };
  const resetWidth = (c: Column) => {
    const rest = Object.fromEntries(Object.entries(widthsRef.current).filter(([key]) => key !== c.key));
    widthsRef.current = rest;
    setWidths(rest);
    saveWidths(rest);
  };

  const colSpan = COLUMNS.length;
  return (
    <div ref={props.areaRef} className="min-h-0 flex-1 overflow-auto">
      <table
        className="border-collapse text-left"
        style={{ tableLayout: 'fixed', width: tableWidth, minWidth: '100%' }}
        aria-label="Danh sách đơn từ"
        aria-busy={props.loading}
      >
        <colgroup>
          {COLUMNS.map((c) => (
            <col key={c.key} style={{ width: widthOf(c) }} />
          ))}
        </colgroup>
        <thead className="sticky top-0 z-10 bg-slate-50 text-[13px] font-semibold text-slate-600">
          <tr>
            {COLUMNS.map((c) => {
              const active = c.sort && props.sort?.key === c.sort ? props.sort.direction : null;
              return (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : c.sort ? 'none' : undefined}
                  className="relative h-10 border-b border-slate-200 p-0"
                >
                  {c.key === 'select' ? (
                    <span className="flex h-10 items-center justify-center">
                      <input
                        type="checkbox"
                        className="size-[18px] cursor-pointer accent-blue-600"
                        aria-label="Chọn tất cả đơn được duyệt trong trang"
                        checked={props.allSelected}
                        disabled={props.busy || !props.anySelectable}
                        onChange={(e) => props.onToggleAll(e.target.checked)}
                      />
                    </span>
                  ) : c.sort ? (
                    <button
                      type="button"
                      aria-label={`Sắp xếp theo ${c.label}`}
                      onClick={() => props.onSort(c.sort as ApprovalSortKey)}
                      className="flex h-10 w-full cursor-pointer items-center gap-1 pl-3 pr-4 text-left hover:bg-slate-100"
                    >
                      <span className="min-w-0 break-words">{c.label}</span>
                      {active === 'asc' ? (
                        <ChevronUp className="size-3.5 shrink-0 text-blue-600" aria-hidden="true" />
                      ) : active === 'desc' ? (
                        <ChevronDown className="size-3.5 shrink-0 text-blue-600" aria-hidden="true" />
                      ) : (
                        <ChevronsUpDown className="size-3.5 shrink-0 text-slate-300" aria-hidden="true" />
                      )}
                    </button>
                  ) : (
                    <span className="sr-only">{c.label}</span>
                  )}
                  {!c.fixed ? (
                    <span
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Đổi độ rộng cột ${c.label}`}
                      tabIndex={0}
                      className="absolute right-0 top-0 z-20 flex h-full w-3 cursor-col-resize touch-none items-center justify-center outline-none hover:bg-blue-100/60 focus-visible:bg-blue-100 [&>i]:h-4 [&>i]:w-px [&>i]:bg-slate-300"
                      onPointerDown={(e) => startResize(e, c)}
                      onDoubleClick={() => resetWidth(c)}
                      onKeyDown={(e) => resizeByKey(e, c)}
                    >
                      <i />
                    </span>
                  ) : null}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {props.loading ? (
            <tr>
              <td colSpan={colSpan} className="px-4 py-3" role="status" aria-label="Đang tải danh sách đơn">
                <span className="sr-only">Đang tải danh sách đơn...</span>
                {[0, 1, 2, 3].map((i) => (
                  <span key={i} className="flex animate-pulse items-center gap-3 py-3">
                    <span className="size-9 shrink-0 rounded-full bg-slate-100" />
                    <span className="h-4 w-1/4 rounded bg-slate-100" />
                    <span className="h-4 w-1/3 rounded bg-slate-100" />
                  </span>
                ))}
              </td>
            </tr>
          ) : props.rows.length === 0 ? (
            <tr>
              <td colSpan={colSpan} className="px-4 py-16 text-center">
                <p className="text-[16px] font-semibold text-slate-800">{props.emptyText}</p>
                {props.emptyHint ? <p className="mt-1 text-[13px] text-slate-500">{props.emptyHint}</p> : null}
              </td>
            </tr>
          ) : (
            props.rows.map((r) => <TableRow key={r.key} row={r} {...props} />)
          )}
        </tbody>
      </table>
    </div>
  );
}

function TableRow({ row: r, ...props }: ApprovalTableProps & { row: Row }) {
  const summary = rowSummary(r);
  const progress = props.progressOf?.(r) ?? null;
  const status = rowStatusChip(r, progress?.partial === true);
  const content = rowContent(r);
  const selectable = props.isSelectable(r);
  const act = props.canAct(r);
  const menuItems = [
    ...(act ? [{ key: 'reject', label: 'Từ chối', run: () => props.onReject(r) }] : []),
    ...(act && props.canRevise(r) ? [{ key: 'revise', label: 'Chỉnh sửa', run: () => props.onRevise(r) }] : []),
    ...(props.canEditApproved?.(r) && props.onEditApproved
      ? [{ key: 'edit-approved', label: 'Chỉnh sửa sau duyệt', run: () => props.onEditApproved?.(r) }]
      : []),
    ...(props.canWithdraw?.(r) && props.onWithdraw ? [{ key: 'withdraw', label: 'Rút lại duyệt của tôi', run: () => props.onWithdraw?.(r) }] : []),
    ...(props.canReverse(r) ? [{ key: 'reverse', label: 'Hoàn duyệt', run: () => props.onReverse(r) }] : []),
  ];
  const onKeyDown = (e: ReactKeyboardEvent<HTMLTableRowElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      props.onOpen(r);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling;
      if (next instanceof HTMLElement) next.focus();
    }
  };

  const approveLabel = `Duyệt đơn của ${r.employeeName}`;
  // Menu chuột phải của dòng: cùng thao tác và cùng điều kiện quyền như nút trên dòng và menu "...". "Duyệt" bấm hộ đúng nút
  // Duyệt để vẫn qua hộp xác nhận như bấm tay.
  const copyName = copyItem('copy-name', 'Sao chép tên nhân viên', r.employeeName);
  const onContextMenu = contextMenuHandler((request) => ({
    id: 'approval',
    title: `Đơn của ${r.employeeName}`,
    items: [
      { id: 'open', label: 'Xem chi tiết', onSelect: () => props.onOpen(r) },
      act
        ? {
            id: 'approve',
            label: 'Duyệt',
            disabled: props.busy,
            onSelect: () =>
              Array.from(request.target.closest('tr')?.querySelectorAll('button') ?? [])
                .find((button) => button.getAttribute('aria-label') === approveLabel)
                ?.click(),
          }
        : null,
      ...menuItems.map((item) => ({ id: item.key, label: item.label, danger: item.key === 'reject', disabled: props.busy, onSelect: item.run })),
      copyName ? { ...copyName, separatorBefore: true } : null,
    ],
  }));

  return (
    <tr
      data-testid={`approval-row-${r.id}`}
      tabIndex={0}
      onClick={() => props.onOpen(r)}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      className="cursor-pointer border-b border-slate-100 align-middle outline-none transition-colors hover:bg-slate-50 focus-visible:bg-blue-50/60"
    >
      <td className="px-0 py-2.5 text-center" onClick={(e) => e.stopPropagation()}>
        {selectable ? (
          <input
            type="checkbox"
            className="size-[18px] cursor-pointer accent-blue-600"
            aria-label={`Chọn đơn của ${r.employeeName}`}
            checked={props.selectedKeys.includes(r.key)}
            disabled={props.busy}
            onChange={(e) => props.onToggle(r, e.target.checked)}
          />
        ) : null}
      </td>
      <td className="px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[12px] font-bold text-slate-600">
            {initialsOf(r.employeeName)}
          </span>
          <div className="min-w-0">
            <p className="break-words text-[14px] font-semibold leading-snug text-slate-900">
              <OnBehalfName name={r.employeeName} onBehalf={r.createdOnBehalf === true} byName={r.onBehalfByName} reason={r.onBehalfReason} />
            </p>
            {r.department ? <p className="break-words text-[12px] leading-snug text-slate-500">{r.department}</p> : null}
          </div>
        </div>
      </td>
      <td className="px-3 py-2.5">
        {/* Chỉ tên loại đơn: không biểu tượng, không chip màu (bảng đã đủ rối với trạng thái và nút thao tác). */}
        <span className="break-words text-[14px] font-medium leading-snug text-slate-800">{rowKindLabel(r)}</span>
      </td>
      <td className="px-3 py-2.5">
        {summary.text ? (
          <p className="flex items-start gap-2 text-[14px] leading-snug text-slate-900" data-testid={`approval-summary-${r.id}`}>
            <CalendarDays className="mt-0.5 size-4 shrink-0 text-slate-500" aria-hidden="true" />
            <span className="min-w-0 break-words tabular-nums">{summary.text}</span>
          </p>
        ) : (
          <span className="text-slate-400">—</span>
        )}
      </td>
      <td className="px-3 py-2.5" data-testid={`approval-content-${r.id}`}>
        {content.empty ? (
          <p className="text-[13px] italic text-slate-400">
            Không có nội dung
            {isUnpaidOt(r) ? <span className="ml-1.5 rounded bg-amber-50 px-1.5 text-[12px] font-semibold not-italic text-amber-800">Không lương</span> : null}
          </p>
        ) : (
          <>
            {content.reason || isUnpaidOt(r) ? (
              <p className="whitespace-pre-line break-words text-[14px] leading-snug text-slate-800">
                {content.reason}
                {isUnpaidOt(r) ? <span className="ml-1.5 rounded bg-amber-50 px-1.5 text-[12px] font-semibold text-amber-800">Không lương</span> : null}
              </p>
            ) : null}
            {content.description ? (
              <p className="whitespace-pre-line break-words text-[12.5px] leading-snug text-slate-500">{content.description}</p>
            ) : null}
          </>
        )}
      </td>
      <td className="px-3 py-2.5">
        <span
          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[13px] font-semibold ${status.tone}`}
          title={status.title}
        >
          <StatusIcon status={r.status} />
          <span className="break-words">{status.label}</span>
        </span>
        {progress ? (
          <div className="mt-1 space-y-0.5" data-testid={`approval-progress-${r.id}`}>
            {progress.headline ? <p className="text-[12.5px] font-semibold tabular-nums leading-snug text-slate-700">{progress.headline}</p> : null}
            {progress.note ? <p className="break-words text-[12.5px] leading-snug text-slate-500">{progress.note}</p> : null}
          </div>
        ) : null}
      </td>
      <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-end gap-1.5">
          <Button
            variant="outline"
            aria-label={`Xem chi tiết đơn của ${r.employeeName}`}
            title="Xem chi tiết"
            onClick={() => props.onOpen(r)}
            className="size-9 shrink-0 p-0 text-slate-600"
          >
            <Eye className="size-4" />
          </Button>
          {act ? (
            <Popconfirm
              title={`Duyệt đơn của ${r.employeeName}?`}
              description="Kết quả được áp dụng vào công, phép, lương tương ứng."
              okText="Duyệt"
              cancelText="Quay lại"
              okType="primary"
              disabled={props.busy}
              onConfirm={() => props.onApprove(r)}
            >
              <Button
                disabled={props.busy}
                aria-label={approveLabel}
                className="h-9 shrink-0 gap-1.5 border-0 bg-blue-50 px-3 text-[14px] font-semibold text-blue-700 hover:bg-blue-100"
              >
                <Check className="size-4" />
                Duyệt
              </Button>
            </Popconfirm>
          ) : null}
          {menuItems.length ? <RowMenu label={`Thêm thao tác cho đơn của ${r.employeeName}`} items={menuItems} disabled={props.busy} /> : null}
        </div>
      </td>
    </tr>
  );
}

/** Menu "..." của một dòng: Từ chối, Chỉnh sửa, Rút lại duyệt, Hoàn duyệt. Đặt `fixed` để không bị vùng cuộn của bảng cắt; đóng khi bấm ra ngoài, Esc hoặc cuộn. */
function RowMenu({ label, items, disabled }: { label: string; items: { key: string; label: string; run: () => void }[]; disabled: boolean }) {
  const [pos, setPos] = useState<{ top: number; right: number; up: boolean } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pos) return undefined;
    const close = () => setPos(null);
    const outside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [pos]);
  const toggle = () => {
    if (pos) return setPos(null);
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect) return;
    const up = window.innerHeight - rect.bottom < items.length * 40 + 24;
    setPos({ top: up ? rect.top - 4 : rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right), up });
  };
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={Boolean(pos)}
        disabled={disabled}
        onClick={toggle}
        className="flex size-9 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-50"
      >
        <MoreHorizontal className="size-4" />
      </button>
      {pos ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label={label}
          style={{ position: 'fixed', top: pos.top, right: pos.right, transform: pos.up ? 'translateY(-100%)' : undefined }}
          className="z-[60] min-w-[160px] rounded-lg border border-slate-200 bg-white py-1 shadow-xl"
        >
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              onClick={() => {
                setPos(null);
                item.run();
              }}
              className="block w-full px-3.5 py-2 text-left text-[14px] text-slate-800 hover:bg-slate-50"
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}
