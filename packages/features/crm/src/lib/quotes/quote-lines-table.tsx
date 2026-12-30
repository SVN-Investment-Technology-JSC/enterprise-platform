'use client';

/**
 * Bảng dòng hàng ở cột trái màn báo giá (phase 3, plan 9.4 theo BG.pdf trang 4; task P3C4-04). Dựng trên `DataTable`
 * của bộ UI: sắp xếp mọi cột tại chỗ (mặc định theo số dòng), kéo mép tiêu đề để co giãn cột, chữ tự xuống dòng.
 *
 * Thao tác: nút "Thêm dòng" mở `MaterialPicker`; bấm đúp sửa dòng; chuột phải (hoặc `Shift+F10`, phím menu) mở menu
 * Thêm / Hiệu chỉnh / Chèn / Xoá; `Enter` sửa, `Delete` xoá (có hỏi), mũi tên lên xuống chọn dòng; nút Sửa, Xoá ở cuối
 * dòng. Báo giá không còn Nháp: chỉ xem. Bảng chỉ phát sự kiện; gọi API vẫn do `QuoteEditor` làm.
 */
import { PRICE_SOURCE_LABELS, isQuoteFreeLine, lineColumnAlign, quoteLineDeviceText, type QuoteLine, type QuoteLineCellValue, type QuoteLineColumn, type QuoteVersion } from '@enterprise-platform/contracts-crm';
import { Columns3, Eye, ListPlus, Lock, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { ContextMenuPopup } from '@enterprise-platform/shared-ui/context-menu';
import { CrmDialog, StatusPill } from '../components/crm-ui';
import { formatPercent } from '../pricing/pricing.model';
import salesStyles from '../sales.module.scss';
import {
  Card,
  CodeCell,
  DataTable,
  Dash,
  IconAction,
  MoneyCell,
  NUMERIC_COLUMN,
  actionsColumn,
  handleColumn,
  type DataColumn,
  type SortState,
} from '../ui';
import { LineCell } from './quote-line-cell';
import { QuoteFreeLineRow, type FreeLineInput } from './quote-free-line-row';
import { cellDisplay, cellOf } from './quote-line-extras.model';
import { COLUMNS_TOGGLE_ATTR } from './quote-line-columns-panel';
import { isLineCostMissing } from './quote.model';
import { ReorderStatus, RowHandle, useRowReorder } from './use-row-reorder';
import styles from './quote-workspace.module.scss';

const quantityText = (value: number | null) => (value === null ? '' : value.toLocaleString('vi-VN', { maximumFractionDigits: 3 }));

export const LINES_LOCKED_TEXT = 'Lưu báo giá để thêm dòng hàng';
/** Chú giải tay nắm khi bảng đang sắp theo cột khác: thứ tự đang thấy không phải thứ tự dòng. */
export const REORDER_SORT_HINT = 'Sắp theo cột # tăng dần để kéo';
/** Nhãn ở cột VAT khi dòng có thuế suất sửa tay. */
export const VAT_OVERRIDDEN_TAG = 'Sửa tay';
/** Tên bảng (khoá nhớ độ rộng cột đã kéo). */
export const QUOTE_LINES_TABLE_ID = 'crm.quote.lines';

/** Thao tác trên một dòng; bảng chỉ báo, màn cha làm. */
export type QuoteLineCommand = 'add' | 'edit' | 'insert' | 'remove' | 'view';

/** Mục của menu chuột phải theo quyền sửa (plan 9.4: không còn Nháp thì chỉ còn mục xem). */
export function lineMenuItems(editable: boolean): QuoteLineCommand[] {
  return editable ? ['add', 'edit', 'insert', 'remove'] : ['view'];
}

/** Tên đọc màn hình của một hàng (cũng là cách tìm hàng trong spec). */
export function lineRowLabel(line: Pick<QuoteLine, 'lineNo' | 'materialCode' | 'materialName'>): string {
  return `Dòng ${line.lineNo}: ${line.materialCode ? `${line.materialCode} ` : ''}${line.materialName}`;
}

/** Chữ cột "Nguồn giá": "Bảng giá BG-105", "Hợp đồng HĐ-01", "Nhập tay". */
export function priceSourceText(line: Pick<QuoteLine, 'priceSource' | 'priceReferenceCode'>): string {
  return `${PRICE_SOURCE_LABELS[line.priceSource]}${line.priceReferenceCode ? ` ${line.priceReferenceCode}` : ''}`;
}

const MENU_LABELS: Readonly<Record<QuoteLineCommand, string>> = {
  add: 'Thêm',
  edit: 'Hiệu chỉnh',
  insert: 'Chèn',
  remove: 'Xoá',
  view: 'Xem',
};

const MENU_ICONS: Readonly<Record<QuoteLineCommand, ReactNode>> = {
  add: <Plus size={14} />,
  edit: <Pencil size={14} />,
  insert: <ListPlus size={14} />,
  remove: <Trash2 size={14} />,
  view: <Eye size={14} />,
};

/** Cột chỉ hiện với người được xem giá vốn (`crm.quote.cost.read`); không có quyền thì API trả 0, không phải số thật. */
const COST_COLUMN_KEYS: ReadonlySet<string> = new Set(['cost', 'margin']);

/** Cột bảng dòng hàng (giá vốn, biên chỉ ở cột trái, không vào xem trước). */
function tableColumns(
  editable: boolean,
  costHidden: boolean,
  onEdit: (line: QuoteLine) => void,
  onView: (line: QuoteLine) => void,
  onRemove: (line: QuoteLine) => void,
  extra: readonly QuoteLineColumn[] = [],
  hidden: readonly string[] = [],
  lines: readonly QuoteLine[] = [],
  order: readonly string[] = [],
  onCell?: (line: QuoteLine, column: QuoteLineColumn, value: QuoteLineCellValue | null) => Promise<string | undefined>,
  busy = false,
  renderHandle?: (line: QuoteLine) => ReactNode,
  priceParts?: QuoteVersion['priceParts'],
): DataColumn<QuoteLine>[] {
  const columns: DataColumn<QuoteLine>[] = [
    ...(renderHandle ? [handleColumn<QuoteLine>(renderHandle)] : []),
    // Đủ chỗ cho số dòng 4 chữ số (báo giá dài tới 1.000 dòng).
    { title: '#', key: 'lineNo', dataIndex: 'lineNo', width: 64, minWidth: 52, ...NUMERIC_COLUMN },
    {
      title: 'Mặt hàng',
      key: 'material',
      width: 260,
      minWidth: 140,
      sortValue: (row) => row.materialName,
      render: (_: unknown, row) => (
        <span className={styles.lineMaterial}>
          <span className={styles.lineMaterialName}>{row.materialName}</span>
          <span className={styles.lineMaterialSub}>
            {isQuoteFreeLine(row) ? (
              <StatusPill tone="info">Dòng tự do</StatusPill>
            ) : (
              <>
                <CodeCell value={row.materialCode} />
                {row.materialKind === 'SERVICE' ? <StatusPill tone="neutral">Dịch vụ</StatusPill> : null}
              </>
            )}
          </span>
          {priceParts?.[row.id]?.code && priceParts[row.id].code !== row.materialCode && (
            <span className={styles.lineDevice}>Mã báo giá {priceParts[row.id].code}</span>
          )}
          {quoteLineDeviceText(row) ? <span className={styles.lineDevice}>{quoteLineDeviceText(row)}</span> : null}
        </span>
      ),
    },
    {
      title: 'Số lượng',
      key: 'quantity',
      dataIndex: 'quantity',
      width: 120,
      ...NUMERIC_COLUMN,
      render: (_: unknown, row) => (
        <span className={styles.num}>
          {quantityText(row.quantity)} <span className={styles.unit}>{row.unit}</span>
        </span>
      ),
    },
    {
      title: 'Tồn khả dụng',
      key: 'stock',
      dataIndex: 'availableStock',
      width: 120,
      ...NUMERIC_COLUMN,
      sortValue: (row) => (row.materialKind === 'SERVICE' ? null : row.availableStock),
      render: (_: unknown, row) =>
        row.materialKind === 'SERVICE' ? (
          <span className={salesStyles.muted}>Không quản lý</span>
        ) : row.availableStock === null ? (
          <span className={salesStyles.muted}>Không rõ</span>
        ) : (
          <span className={row.availableStock < row.quantity ? `${styles.num} ${styles.danger}` : styles.num}>{quantityText(row.availableStock)}</span>
        ),
    },
    { title: 'Đơn giá gốc', key: 'listPrice', dataIndex: 'listPrice', width: 130, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
    { title: 'Nguồn giá', key: 'priceSource', width: 160, sortValue: priceSourceText, render: (_: unknown, row) => priceSourceText(row) },
    {
      title: 'Chính sách đã áp',
      key: 'policies',
      width: 190,
      sortValue: (row) => row.appliedPolicies.map((policy) => policy.code).join(', '),
      render: (_: unknown, row) =>
        row.appliedPolicies.length ? (
          <span className={styles.tagList}>
            {row.appliedPolicies.map((policy) => (
              <span key={policy.policyId} className={styles.tag}>
                {policy.code}: {formatPercent(policy.percent)}
              </span>
            ))}
          </span>
        ) : (
          <span className={salesStyles.muted}>Không có</span>
        ),
    },
    {
      title: 'Chiết khấu',
      key: 'discount',
      dataIndex: 'discountPercent',
      width: 140,
      ...NUMERIC_COLUMN,
      render: (_: unknown, row) => (
        <span className={styles.cellPills}>
          <span className={styles.num}>{formatPercent(row.discountPercent)}</span>
          {row.cappedAt !== null ? <StatusPill tone="warning">Chạm trần</StatusPill> : null}
          {row.overridden ? <StatusPill tone="warning">Ghi đè</StatusPill> : null}
        </span>
      ),
    },
    { title: 'Đơn giá sau CK', key: 'unitPrice', dataIndex: 'unitPrice', width: 140, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
    { title: 'Thành tiền', key: 'lineAmount', dataIndex: 'lineAmount', width: 150, ...NUMERIC_COLUMN, render: (value: number) => <strong><MoneyCell value={value} /></strong> },
    {
      title: 'VAT',
      key: 'vat',
      dataIndex: 'vatAmount',
      width: 150,
      ...NUMERIC_COLUMN,
      render: (_: unknown, row) => (
        <span className={styles.cellPills}>
          <span className={styles.num}>
            <MoneyCell value={row.vatAmount} /> <span className={styles.unit}>({formatPercent(row.vatRate)})</span>
          </span>
          {row.overrideVatRate != null ? <StatusPill tone="info">{VAT_OVERRIDDEN_TAG}</StatusPill> : null}
        </span>
      ),
    },
    {
      title: 'Giá vốn ước tính',
      key: 'cost',
      dataIndex: 'estCost',
      width: 150,
      ...NUMERIC_COLUMN,
      render: (_: unknown, row) =>
        isQuoteFreeLine(row) ? (
          <span className={salesStyles.muted} title="Dòng tự do không có giá vốn, không tính vào lợi nhuận và biên của báo giá.">
            Không có
          </span>
        ) : row.estUnitCost === null && row.materialKind !== 'SERVICE' ? (
          <span className={salesStyles.muted}>Chưa có</span>
        ) : (
          <MoneyCell value={row.estCost} />
        ),
    },
    {
      title: 'Biên',
      key: 'margin',
      dataIndex: 'margin',
      width: 130,
      ...NUMERIC_COLUMN,
      render: (value: number | null, row) =>
        isLineCostMissing(row) ? (
          <span className={styles.costWarning} title="Kho chưa có giá vốn nên chưa tính được biên của dòng này.">
            Chưa có giá vốn
          </span>
        ) : value === null ? (
          <Dash />
        ) : (
          <span className={styles.num}>{formatPercent(value)}</span>
        ),
    },
    ...extra
      .filter((column) => column.visible)
      .map((column): DataColumn<QuoteLine> => {
        // Cột chữ mà mọi ô có chữ đều trông như số thì canh phải (tiêu đề và ô cùng lề); không bắt chọn kiểu.
        const align = lineColumnAlign(column.type, lines.map((line) => cellDisplay(column, cellOf(line, column))));
        return {
          title: column.label,
          key: `x:${column.id}`,
          width: align === 'right' ? 140 : 180,
          minWidth: 90,
          align,
          sortValue: (row) => cellOf(row, column) ?? null,
          render: (_: unknown, row) => (
            <LineCell
              column={column}
              align={align}
              value={cellOf(row, column)}
              editable={editable && Boolean(onCell)}
              label={`Dòng ${row.lineNo}, cột ${column.label}`}
              commit={(value) => (onCell ? onCell(row, column, value) : Promise.resolve(undefined))}
            />
          ),
        };
      }),
    actionsColumn<QuoteLine>(
      (row) =>
        editable ? (
          <>
            <IconAction label={`Sửa dòng ${row.lineNo}`} icon={<Pencil size={15} />} disabled={busy} onClick={() => onEdit(row)} />
            <IconAction label={`Xoá dòng ${row.lineNo}`} icon={<Trash2 size={15} />} danger disabled={busy} onClick={() => onRemove(row)} />
          </>
        ) : (
          <IconAction label={`Xem dòng ${row.lineNo}`} icon={<Eye size={15} />} onClick={() => onView(row)} />
        ),
      editable ? 84 : 56,
    ),
  ];
  const usable = columns.filter((column) => !(costHidden && COST_COLUMN_KEYS.has(String(column.key))) && !hidden.includes(String(column.key)));
  if (!order.length) return usable;
  // Thứ tự cột của báo giá (`std:<khoá>` hoặc id cột thêm nhanh); cột tay nắm luôn ở đầu, cột thao tác luôn ở cuối.
  const byKey = new Map(usable.map((column) => [String(column.key), column]));
  const handle = usable.filter((column) => column.key === '__handle');
  const actions = usable.filter((column) => column.key === '__actions');
  const ordered: DataColumn<QuoteLine>[] = [];
  for (const token of order) {
    const column = byKey.get(token.startsWith('std:') ? token.slice(4) : `x:${token}`);
    if (column && !ordered.includes(column)) ordered.push(column);
  }
  // Cột chưa có trong thứ tự (không nên xảy ra) giữ ở cuối, trước cột thao tác.
  for (const column of usable) if (column.key !== '__actions' && column.key !== '__handle' && !ordered.includes(column)) ordered.push(column);
  return [...handle, ...ordered, ...actions];
}

interface MenuState {
  readonly line: QuoteLine;
  readonly x: number;
  readonly y: number;
}

/** Menu chuột phải của dòng báo giá: hộp menu chung của ERP (kẹp trong khung nhìn, ↑↓ chọn, Esc hoặc bấm ra ngoài đóng). */
function LineContextMenu({
  menu,
  items,
  onPick,
  onClose,
}: {
  menu: MenuState;
  items: readonly QuoteLineCommand[];
  onPick: (command: QuoteLineCommand) => void;
  onClose: () => void;
}) {
  // Màn cha dựng lại (xem trước cập nhật) không được dựng lại menu hay kéo focus về mục đầu.
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  const anchor = useMemo(() => ({ x: menu.x, y: menu.y }), [menu.x, menu.y]);
  const sections = useMemo(
    () => [
      {
        id: 'quote-line',
        items: items.map((command) => ({
          id: command,
          label: MENU_LABELS[command],
          icon: MENU_ICONS[command],
          danger: command === 'remove',
          onSelect: () => pickRef.current(command),
        })),
      },
    ],
    [items],
  );
  return <ContextMenuPopup anchor={anchor} sections={sections} label={`Dòng ${menu.line.lineNo}`} onClose={onClose} />;
}

const ROW_SELECTOR = 'tr[data-row-key]';
const CONTROL_SELECTOR = 'button, a, input, textarea, label, [role="button"], [role="menuitem"]';

/** Hàng của bảng chứa phần tử vừa thao tác; bấm vào nút, ô nhập trong hàng thì không tính. */
function rowOf(target: EventTarget | null, wrap: HTMLElement | null, ignoreControls: boolean): HTMLElement | undefined {
  const element = target as HTMLElement | null;
  const row = element?.closest?.<HTMLElement>(ROW_SELECTOR);
  if (!row || !wrap?.contains(row)) return undefined;
  if (ignoreControls && element?.closest(CONTROL_SELECTOR) && element.closest(CONTROL_SELECTOR) !== row) return undefined;
  return row;
}

const IMPORT_EMPTY_HINT = 'Chọn từ danh mục, gõ tay, hoặc nhập từ tệp Excel.';

export function QuoteLinesTable({
  title,
  lines,
  editable,
  busy = false,
  lockedText,
  addBlockedText,
  emptyText,
  costHidden = false,
  discount,
  extra,
  importSlot,
  importAvailable = false,
  lineColumns = [],
  hiddenColumns = [],
  columnOrder = [],
  columnsPanel,
  taxByOrder = false,
  onCellChange,
  priceParts,
  onManageColumns,
  onAddFree,
  onAdd,
  onInsert,
  onEdit,
  onView,
  onRemove,
  onReorder,
  note,
  children,
}: {
  title: string;
  lines: readonly QuoteLine[];
  priceParts?: QuoteVersion['priceParts'];
  /** Báo giá còn Nháp và người xem được sửa. */
  editable: boolean;
  busy?: boolean;
  /** Báo giá chưa có bản ghi (màn lập mới): khoá bảng kèm câu này; nút thêm vẫn bấm được. */
  lockedText?: string;
  /** Chưa thêm dòng được (chưa chọn bảng giá): nút thêm và mục Thêm, Chèn khoá, hiện câu nhắc này. */
  addBlockedText?: string;
  emptyText?: string;
  /** Người xem không có quyền xem giá vốn (`version.costHidden`): ẩn cột giá vốn, biên. */
  costHidden?: boolean;
  /** Nút Chiết khấu tổng đơn; chỉ có khi sửa được. `enabled` theo chế độ chiết khấu của mẫu. */
  discount?: { readonly enabled: boolean; readonly hint?: string; readonly onOpen: () => void };
  /** Nút phụ ở đầu thẻ (ví dụ "Tính lại giá"). */
  extra?: ReactNode;
  /** Chỗ đặt nút nhập từ tệp, ngay cạnh nút "Thêm dòng". */
  importSlot?: ReactNode;
  /** Đang nhập được từ tệp Excel: bảng trống gợi ý thêm cách này. */
  importAvailable?: boolean;
  /** Cột thêm nhanh của báo giá (chỉ cột đang hiện được vẽ). */
  lineColumns?: readonly QuoteLineColumn[];
  /** Khoá cột có sẵn bị tắt ở báo giá này (`QUOTE_LINE_STANDARD_COLUMNS`). */
  hiddenColumns?: readonly string[];
  /** Thứ tự hiển thị của mọi cột (`QuoteFormData.lineColumnOrder`); rỗng thì thứ tự mặc định. */
  columnOrder?: readonly string[];
  /** Hộp "Cột" đang mở (do màn cha dựng); `onManageColumns` bật tắt hộp. */
  columnsPanel?: ReactNode;
  /** Mẫu tính thuế theo tổng đơn: khung dòng tự do không nhập thuế suất. */
  taxByOrder?: boolean;
  /** Lưu một ô của cột thêm nhanh; trả câu lỗi, rỗng là đã lưu. Không truyền thì ô chỉ xem. */
  onCellChange?: (line: QuoteLine, column: QuoteLineColumn, value: QuoteLineCellValue | null) => Promise<string | undefined>;
  /** Mở hộp quản lý cột thêm nhanh (nút "Cột"); không truyền thì không có nút. */
  onManageColumns?: () => void;
  /** Thêm dòng tự do; trả câu lỗi, rỗng là đã thêm. Không truyền thì không có nút "Dòng tự do". */
  onAddFree?: (line: FreeLineInput) => Promise<string | undefined>;
  /** Mở chọn mặt hàng, thêm cuối; `search` là chữ tìm sẵn (menu, nút thêm gửi chuỗi rỗng). */
  onAdd: (search: string) => void;
  /** Mở chọn mặt hàng, chèn ngay trên dòng này (`beforeLineNo`). */
  onInsert: (line: QuoteLine) => void;
  onEdit: (line: QuoteLine) => void;
  /** Mở dòng chỉ đọc (báo giá không còn Nháp). */
  onView: (line: QuoteLine) => void;
  /** Đã hỏi xác nhận xong; màn cha gọi API bỏ dòng. */
  onRemove: (line: QuoteLine) => Promise<unknown> | void;
  /** Đổi thứ tự dòng (id mọi dòng theo thứ tự mới); không truyền, chỉ xem hoặc dưới 2 dòng thì không có tay nắm. */
  onReorder?: (lineIds: string[]) => void;
  /** Dòng ghi chú ngay dưới tiêu đề, trên bảng (ví dụ cách tính chiết khấu, thuế của mẫu). */
  note?: ReactNode;
  /** Phần dưới bảng (tổng tiền). */
  children?: ReactNode;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const [menu, setMenu] = useState<MenuState>();
  const [removing, setRemoving] = useState<QuoteLine>();
  const [removeBusy, setRemoveBusy] = useState(false);
  const [sort, setSort] = useState<SortState | undefined>({ key: 'lineNo', direction: 'asc' });
  const [freeOpen, setFreeOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canAdd = editable || Boolean(lockedText);
  const addBlocked = Boolean(addBlockedText);
  const menuItems = lineMenuItems(editable).filter((command) => !addBlocked || (command !== 'add' && command !== 'insert'));
  const byId = useMemo(() => new Map(lines.map((line) => [line.id, line])), [lines]);

  // Chỉ kéo được khi bảng đang hiện đúng thứ tự dòng ("#" tăng dần, hoặc không sắp xếp).
  const canReorder = editable && Boolean(onReorder) && lines.length > 1;
  const inLineOrder = !sort || (sort.key === 'lineNo' && sort.direction === 'asc');
  const reorder = useRowReorder({
    keys: lines.map((line) => line.id),
    disabled: !canReorder || !inLineOrder || busy,
    onReorder: (ids) => onReorder?.(ids),
  });
  const renderHandle = (line: QuoteLine) => (
    <RowHandle label={`Đổi vị trí dòng ${line.lineNo}`} hint={inLineOrder ? undefined : REORDER_SORT_HINT} binding={reorder.handleProps(line.id)} />
  );

  const rows = () => Array.from(wrapRef.current?.querySelectorAll<HTMLElement>(ROW_SELECTOR) ?? []);
  const focusRow = (id: string) => rows().find((row) => row.dataset.rowKey === id)?.focus();

  // `DataTable` chưa nhận thuộc tính riêng cho từng hàng: gắn tên đọc màn hình và trạng thái chọn sau mỗi lần dựng.
  useLayoutEffect(() => {
    for (const row of rows()) {
      const line = row.dataset.rowKey ? byId.get(row.dataset.rowKey) : undefined;
      if (!line) continue;
      row.setAttribute('aria-label', lineRowLabel(line));
      row.setAttribute('aria-selected', String(line.id === selectedId));
    }
  });

  const closeMenu = () => {
    const line = menu?.line;
    setMenu(undefined);
    if (line) focusRow(line.id);
  };
  const add = () => {
    if (!canAdd || busy || addBlocked) return;
    onAdd('');
  };
  const open = (line: QuoteLine) => (editable ? onEdit(line) : onView(line));
  const run = (command: QuoteLineCommand, line: QuoteLine) => {
    setMenu(undefined);
    if (command === 'add') onAdd('');
    else if (command === 'insert') onInsert(line);
    else if (command === 'edit') onEdit(line);
    else if (command === 'view') onView(line);
    else setRemoving(line);
  };
  const openMenuAt = (line: QuoteLine, x: number, y: number) => {
    setSelectedId(line.id);
    setMenu({ line, x, y });
  };
  const lineAt = (row: HTMLElement | undefined) => (row?.dataset.rowKey ? byId.get(row.dataset.rowKey) : undefined);

  const onDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    const line = lineAt(rowOf(event.target, wrapRef.current, true));
    if (line) open(line);
  };
  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    // Ô nhập trong dòng giữ menu của trình duyệt (dán, sao chép).
    if ((event.target as HTMLElement).closest('input, textarea')) return;
    const line = lineAt(rowOf(event.target, wrapRef.current, false));
    if (!line) return;
    event.preventDefault();
    openMenuAt(line, event.clientX, event.clientY);
  };
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const row = event.target as HTMLElement;
    if (row.matches?.(ROW_SELECTOR) && row.dataset.rowKey) setSelectedId(row.dataset.rowKey);
  };
  // Phím chỉ tính khi con trỏ đang ở chính hàng (không phải ô nhập, nút trong hàng).
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const row = event.target as HTMLElement;
    if (!row.matches?.(ROW_SELECTOR)) return;
    const line = lineAt(row);
    if (!line) return;
    if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      openMenuAt(line, rect.left + 24, rect.top + rect.height);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      open(line);
    } else if (event.key === 'Delete' && editable && !busy) {
      event.preventDefault();
      setRemoving(line);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      // Theo thứ tự đang hiện (đã sắp xếp), không theo thứ tự dữ liệu.
      const shown = rows();
      const next = shown[shown.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next?.dataset.rowKey) {
        setSelectedId(next.dataset.rowKey);
        next.focus();
      }
    }
  };

  /** Huỷ hộp xoá: trả focus về hàng để phím (Shift+F10, Delete, mũi tên) dùng tiếp được. */
  const cancelRemove = () => {
    const id = removing?.id;
    setRemoving(undefined);
    if (id) window.setTimeout(() => focusRow(id), 0);
  };

  async function confirmRemove() {
    if (!removing) return;
    setRemoveBusy(true);
    try {
      await onRemove(removing);
      setRemoving(undefined);
    } finally {
      setRemoveBusy(false);
    }
  }

  const headActions = (
    <>
      {extra}
      {discount && editable ? (
        <button
          type="button"
          className={salesStyles.buttonGhost}
          disabled={busy || !discount.enabled}
          title={discount.enabled ? undefined : discount.hint}
          aria-describedby={discount.enabled ? undefined : 'quote-discount-hint'}
          onClick={discount.onOpen}
        >
          Sửa % chiết khấu
        </button>
      ) : null}
      {editable && onManageColumns ? (
        <button
          type="button"
          className={salesStyles.buttonGhost}
          disabled={busy}
          title="Bật tắt cột có sẵn, thêm cột riêng của báo giá này rồi nhập giá trị từng dòng"
          {...{ [COLUMNS_TOGGLE_ATTR]: '' }}
          onClick={onManageColumns}
        >
          {lineColumns.length ? <Columns3 size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}{' '}
          {lineColumns.length ? `Cột (${lineColumns.length})` : 'Cột'}
        </button>
      ) : null}
      {editable && onAddFree ? (
        <button
          type="button"
          className={salesStyles.buttonGhost}
          disabled={busy || addBlocked}
          title={addBlockedText ?? 'Thêm dòng không có trong danh mục Kho: gõ tên, đơn vị, số lượng, đơn giá'}
          aria-expanded={freeOpen}
          onClick={() => setFreeOpen(true)}
        >
          <Plus size={14} aria-hidden="true" /> Dòng tự do
        </button>
      ) : null}
      {importSlot}
      {canAdd ? (
        <button
          type="button"
          className={salesStyles.buttonPrimary}
          aria-label="Thêm dòng hàng"
          title={addBlockedText ?? 'Thêm dòng hàng'}
          aria-describedby={addBlocked ? 'quote-lines-blocked' : undefined}
          disabled={busy || addBlocked}
          onClick={add}
        >
          <Plus size={15} aria-hidden="true" /> Thêm dòng
        </button>
      ) : null}
    </>
  );

  return (
    <Card
      aria-label="Dòng báo giá"
      title={title}
      subtitle={lockedText ? undefined : `${lines.length} dòng`}
      extra={headActions}
      className={styles.linesCard}
    >
      {note}
      {addBlockedText ? (
        <p id="quote-lines-blocked" className={styles.locked} role="note">
          {addBlockedText}
        </p>
      ) : null}
      {discount && editable && !discount.enabled && discount.hint ? (
        <p id="quote-discount-hint" className={styles.hint}>
          {discount.hint}
        </p>
      ) : null}
      {editable ? columnsPanel : null}
      {freeOpen && editable && onAddFree && !addBlocked ? (
        <QuoteFreeLineRow busy={busy} taxByOrder={taxByOrder} onAdd={onAddFree} onClose={() => setFreeOpen(false)} />
      ) : null}
      {lockedText ? (
        <p className={styles.locked} role="note">
          <Lock size={14} aria-hidden="true" /> {lockedText}
        </p>
      ) : (
        <div
          ref={wrapRef}
          className={styles.linesTable}
          role="presentation"
          onDoubleClick={onDoubleClick}
          onContextMenu={onContextMenu}
          onFocus={onFocus}
          onKeyDown={onKeyDown}
        >
          <DataTable<QuoteLine>
            tableId={QUOTE_LINES_TABLE_ID}
            aria-label="Bảng dòng hàng"
            rowKey="id"
            columns={tableColumns(editable, costHidden, onEdit, onView, setRemoving, lineColumns, hiddenColumns, lines, columnOrder, onCellChange, busy, canReorder ? renderHandle : undefined, priceParts)}
            rows={lines}
            clientSort
            sort={sort}
            onSortChange={setSort}
            activeRowKey={selectedId}
            onRowClick={(row) => setSelectedId(row.id)}
            rowProps={canReorder ? (row) => reorder.rowProps(row.id) : undefined}
            rowClassName={canReorder ? (row) => reorder.rowClass(row.id) : undefined}
            noun="dòng"
            empty={{ title: emptyText ?? 'Không có dòng nào.', description: editable && !addBlocked ? (importAvailable ? IMPORT_EMPTY_HINT : 'Bấm "Thêm dòng" để chọn mặt hàng từ danh mục, hoặc "Dòng tự do" để gõ trực tiếp.') : undefined }}
          />
          {canReorder ? <ReorderStatus reorder={reorder} /> : null}
        </div>
      )}
      {children}
      {menu ? <LineContextMenu menu={menu} items={menuItems} onPick={(command) => run(command, menu.line)} onClose={closeMenu} /> : null}
      {removing ? (
        <CrmDialog
          open
          danger
          title={`Xoá dòng ${removing.lineNo}?`}
          subtitle={lineRowLabel(removing).replace(/^Dòng \d+: /, '')}
          submitLabel="Xoá"
          submitting={removeBusy}
          onClose={cancelRemove}
          onSubmit={() => void confirmRemove()}
        >
          <p className={salesStyles.muted}>Dòng bị xoá khỏi phiên bản này; số thứ tự các dòng sau được đánh lại.</p>
        </CrmDialog>
      ) : null}
    </Card>
  );
}
