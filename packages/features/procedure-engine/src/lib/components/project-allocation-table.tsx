'use client';

import {
  PROJECT_ALLOCATION_OVERRIDE_FIELDS,
  projectAllocationIssues,
  projectAllocationTotal,
  type ProcedureProjectAllocation,
  type ProcedureProjectAllocationInput,
  type ProjectAllocationIssue,
} from '@enterprise-platform/contracts-procedure-engine';
import { DataGrid, SearchableSelect, VnNumberInput, formatCurrencyVn, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type RefObject } from 'react';
import { HelpTip } from './help-tip';
import styles from './project-allocation-table.module.scss';

/** Một dòng đang soạn trên form: số tiền giữ dạng chuẩn (`1500000`) cho ô nhập kiểu Việt Nam. */
export interface AllocationDraftRow {
  /** Khoá dòng đã lưu (vắng ở dòng mới). */
  readonly key?: string;
  /** Khoá tạm cho React (ổn định khi thêm/xoá dòng). */
  readonly uid: string;
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName?: string;
  readonly amount: string;
  readonly content?: string;
  readonly counterpartyName?: string;
  readonly counterpartyAccountNo?: string;
  readonly counterpartyBank?: string;
}

export interface AllocationProjectOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

/** Khung đang hẹp hơn `limit` px (bảng chuyển sang bố cục gộp cột cho điện thoại). */
export function useNarrow(ref: RefObject<HTMLElement | null>, limit = 520): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => setNarrow((entries[0]?.contentRect.width ?? limit) < limit));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, limit]);
  return narrow;
}

let uidCounter = 0;
const newUid = () => {
  uidCounter += 1;
  return `row-${uidCounter}`;
};

export const emptyAllocationRow = (): AllocationDraftRow => ({ uid: newUid(), projectId: '', projectCode: '', amount: '' });

/** Dòng soạn từ bảng phân bổ đã lưu của hồ sơ. */
export function allocationDraftRows(allocations: readonly ProcedureProjectAllocation[] | undefined): AllocationDraftRow[] {
  return (allocations ?? []).map((row) => ({
    key: row.key,
    uid: newUid(),
    projectId: row.projectId,
    projectCode: row.projectCode,
    ...(row.projectName ? { projectName: row.projectName } : {}),
    amount: Number.isFinite(row.amount) ? String(row.amount) : '',
    ...(row.content ? { content: row.content } : {}),
    ...(row.counterpartyName ? { counterpartyName: row.counterpartyName } : {}),
    ...(row.counterpartyAccountNo ? { counterpartyAccountNo: row.counterpartyAccountNo } : {}),
    ...(row.counterpartyBank ? { counterpartyBank: row.counterpartyBank } : {}),
  }));
}

/**
 * Dòng gửi lên server. "Áp dụng cho toàn bộ phiếu" đang bật thì bỏ mọi giá trị riêng (mọi phiếu dùng người nhận/nội dung chung
 * của hồ sơ). Dòng trống hoàn toàn (chưa chọn dự án, chưa nhập tiền) bị bỏ qua.
 */
export function allocationInputs(rows: readonly AllocationDraftRow[], applyToAll: boolean): ProcedureProjectAllocationInput[] {
  return rows
    .filter((row) => row.projectId || row.amount)
    .map((row) => {
      const input: ProcedureProjectAllocationInput = {
        ...(row.key ? { key: row.key } : {}),
        projectId: row.projectId,
        projectCode: row.projectCode,
        ...(row.projectName ? { projectName: row.projectName } : {}),
        amount: row.amount === '' ? 0 : Number(row.amount),
      };
      if (!applyToAll) {
        for (const field of ['content', 'counterpartyName', 'counterpartyAccountNo', 'counterpartyBank'] as const) {
          const value = row[field]?.trim();
          if (value) input[field] = value;
        }
      }
      return input;
    });
}

/** Có dòng nào đang mang giá trị riêng (để form tự bỏ tick "Áp dụng cho toàn bộ phiếu" khi mở hồ sơ đã lưu). */
export function rowsHaveOverrides(rows: readonly AllocationDraftRow[]): boolean {
  return rows.some((row) => PROJECT_ALLOCATION_OVERRIDE_FIELDS.some((field) => field !== 'voucherDate' && Boolean(row[field as keyof AllocationDraftRow])));
}

/** Kiểm bảng đang soạn bằng đúng luật của server. */
export function allocationDraftIssues(rows: readonly AllocationDraftRow[], applyToAll: boolean, maxProjects?: number): ProjectAllocationIssue[] {
  return projectAllocationIssues(allocationInputs(rows, applyToAll), { maxProjects });
}

/**
 * Đọc khối dán từ Excel/Sheets: mỗi dòng "mã dự án <Tab> số tiền [<Tab> nội dung]". Số tiền nhận cả "1.500.000" và "1500000".
 * Trả các dòng khớp dự án và các mã không tìm thấy.
 */
export function parseAllocationPaste(
  text: string,
  projects: readonly AllocationProjectOption[],
): { rows: AllocationDraftRow[]; unknown: string[] } {
  const rows: AllocationDraftRow[] = [];
  const unknown: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split('\t').map((cell) => cell.trim());
    const [first = '', second = '', third = ''] = cells;
    if (!first) continue;
    const needle = first.toLowerCase();
    const project =
      projects.find((item) => item.code.toLowerCase() === needle) ??
      projects.find((item) => `${item.code} - ${item.name}`.toLowerCase() === needle || item.name.toLowerCase() === needle);
    if (!project) {
      unknown.push(first);
      continue;
    }
    const digits = second.replace(/[^\d,-]/g, '').replace(/,.*$/, '');
    rows.push({
      uid: newUid(),
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      amount: digits && Number(digits) > 0 ? String(Number(digits)) : '',
      ...(third ? { content: third } : {}),
    });
  }
  return { rows, unknown };
}

export interface ProjectAllocationTableProps {
  readonly rows: readonly AllocationDraftRow[];
  readonly onChange: (rows: AllocationDraftRow[]) => void;
  readonly applyToAll: boolean;
  readonly onApplyToAllChange: (value: boolean) => void;
  /** Dự án chọn được; vắng là đang tải. */
  readonly projects?: readonly AllocationProjectOption[];
  /** Giới hạn số dự án của mẫu; vắng = không giới hạn. */
  readonly maxProjects?: number;
  /** Dòng đầu là dự án chính (gắn công việc chính): không xoá, không đổi dự án. */
  readonly lockPrimary?: boolean;
  /** Khoá dòng đã có phiếu ghi sổ: không xoá, không sửa số tiền. */
  readonly postedKeys?: ReadonlySet<string>;
  /** Đã bấm lưu/gửi: hiện lỗi theo dòng. */
  readonly showIssues?: boolean;
  readonly disabled?: boolean;
  /** Ngân sách còn lại của dự án (âm/vượt chỉ cảnh báo, không chặn); vắng/null = không biết. */
  readonly loadBudgetRoom?: (projectId: string) => Promise<number | null>;
}

type GridRow = AllocationDraftRow & { readonly index: number };

/**
 * Bảng phân bổ số tiền theo dự án (hồ sơ nhiều dự án): mỗi dòng một dự án, một số tiền; bước Tài chính sinh mỗi dòng một phiếu.
 * Không giới hạn số dòng: bảng cuộn trong khung, tìm dự án bằng ô tìm, Enter ở ô số tiền thêm dòng mới, dán nhiều dòng từ Excel
 * (mã dự án, số tiền, nội dung). Người nhận/nội dung mặc định dùng chung ("Áp dụng cho toàn bộ phiếu"); bỏ tick để nhập riêng.
 */
export function ProjectAllocationTable({
  rows,
  onChange,
  applyToAll,
  onApplyToAllChange,
  projects,
  maxProjects,
  lockPrimary = false,
  postedKeys,
  showIssues = false,
  disabled = false,
  loadBudgetRoom,
}: ProjectAllocationTableProps) {
  const [pasteNote, setPasteNote] = useState<string>();
  const [budget, setBudget] = useState<Record<string, number | null>>({});
  const requested = useRef(new Set<string>());
  const wrapRef = useRef<HTMLDivElement>(null);
  // Màn hẹp (điện thoại): gộp dự án và số tiền vào một cột để không phải cuộn ngang.
  const compact = useNarrow(wrapRef);

  const issues = useMemo(() => allocationDraftIssues(rows, applyToAll, maxProjects), [rows, applyToAll, maxProjects]);
  const rowIssues = useMemo(() => {
    const byRow = new Map<number, string[]>();
    for (const issue of issues) if (issue.row !== undefined) byRow.set(issue.row, [...(byRow.get(issue.row) ?? []), issue.message]);
    return byRow;
  }, [issues]);
  const total = projectAllocationTotal(allocationInputs(rows, applyToAll));

  // Ngân sách còn lại của từng dự án đã chọn: hỏi một lần mỗi dự án, lỗi/không có quyền xem thì bỏ qua (chỉ để cảnh báo).
  useEffect(() => {
    if (!loadBudgetRoom) return;
    for (const row of rows) {
      if (!row.projectId || requested.current.has(row.projectId)) continue;
      requested.current.add(row.projectId);
      void loadBudgetRoom(row.projectId)
        .then((room) => setBudget((current) => ({ ...current, [row.projectId]: room })))
        .catch(() => undefined);
    }
  }, [rows, loadBudgetRoom]);

  const update = (uid: string, patch: Partial<AllocationDraftRow>) => onChange(rows.map((row) => (row.uid === uid ? { ...row, ...patch } : row)));
  const remove = (uid: string) => onChange(rows.filter((row) => row.uid !== uid));
  const addRow = () => {
    onChange([...rows, emptyAllocationRow()]);
    // Dòng mới nằm cuối khung cuộn: cuộn xuống để thấy ngay.
    requestAnimationFrame(() => wrapRef.current?.querySelector('[data-allocation-last]')?.scrollIntoView({ block: 'nearest' }));
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData.getData('text/plain');
    if (!projects || (!text.includes('\t') && !text.includes('\n'))) return;
    event.preventDefault();
    const parsed = parseAllocationPaste(text, projects);
    const taken = new Set(rows.map((row) => row.projectId).filter(Boolean));
    const fresh = parsed.rows.filter((row) => !taken.has(row.projectId) && (taken.add(row.projectId), true));
    // Dòng trống đang mở ở cuối bảng được thay bằng các dòng vừa dán.
    const kept = rows.filter((row) => row.projectId || row.amount || row.key);
    onChange([...kept, ...fresh]);
    const notes = [`Đã thêm ${fresh.length} dòng từ nội dung dán.`];
    if (parsed.unknown.length) notes.push(`Không tìm thấy dự án: ${parsed.unknown.slice(0, 8).join(', ')}${parsed.unknown.length > 8 ? '…' : ''}.`);
    if (parsed.rows.length > fresh.length) notes.push('Bỏ qua dự án đã có trong bảng.');
    setPasteNote(notes.join(' '));
  };

  const projectOptions = (current: string) => {
    const chosen = new Set(rows.map((row) => row.projectId).filter((id) => id && id !== current));
    return (projects ?? [])
      .filter((project) => !chosen.has(project.id))
      .map((project) => ({ value: project.id, label: `${project.code} - ${project.name}` }));
  };

  const gridRows: GridRow[] = rows.map((row, index) => ({ ...row, index }));
  const textColumn = (key: 'content' | 'counterpartyName' | 'counterpartyAccountNo' | 'counterpartyBank', title: string, width: number): DataGridColumn<GridRow> => ({
    key,
    title,
    width,
    sortValue: (row) => row[key] ?? '',
    render: (row) => (
      <input
        type="text"
        className={styles.input}
        aria-label={`${title} dòng ${row.index + 1}`}
        value={row[key] ?? ''}
        placeholder={title}
        disabled={disabled}
        onChange={(event) => update(row.uid, { [key]: event.target.value })}
      />
    ),
  });

  const renderProject = (row: GridRow) => {
        // Dòng đã lưu giữ nguyên dự án (server không cho đổi dự án của dòng cũ: xoá dòng rồi thêm dòng mới).
        const fixed = disabled || Boolean(row.key);
        return (
          <div className={styles.projectCell}>
            {fixed && row.projectId ? (
              <span className={styles.projectFixed}>
                {row.projectCode}
                {row.projectName ? ` - ${row.projectName}` : ''}
              </span>
            ) : (
              <SearchableSelect
                options={projectOptions(row.projectId)}
                value={row.projectId}
                placeholder={projects === undefined ? 'Đang tải…' : 'Chọn dự án'}
                emptyText="Không còn dự án"
                clearable={false}
                disabled={disabled}
                onChange={(value) => {
                  const project = projects?.find((item) => item.id === value);
                  if (project) update(row.uid, { projectId: project.id, projectCode: project.code, projectName: project.name });
                }}
              />
            )}
            {row.index === 0 ? <span className={styles.primaryTag}>Dự án chính</span> : null}
          </div>
        );
      };
  const renderAmount = (row: GridRow) => {
        const posted = Boolean(row.key && postedKeys?.has(row.key));
        const room = row.projectId ? budget[row.projectId] : undefined;
        const over = typeof room === 'number' && Number(row.amount || 0) > room;
        return (
          <div className={styles.amountCell} {...(row.index === rows.length - 1 ? { 'data-allocation-last': '' } : {})}>
            <VnNumberInput
              className={styles.input}
              aria-label={`Số tiền dòng ${row.index + 1}`}
              value={row.amount}
              maxDecimals={0}
              disabled={disabled || posted}
              placeholder="0"
              onChange={(value) => update(row.uid, { amount: value })}
              onKeyDown={(event) => {
                // Nhập liên tiếp: Enter ở dòng cuối thêm dòng mới.
                if (event.key === 'Enter') {
                  event.preventDefault();
                  if (row.index === rows.length - 1) addRow();
                }
              }}
            />
            {posted ? <span className={styles.note}>Đã ghi sổ</span> : null}
            {over ? (
              <span className={styles.warning} role="status">
                Vượt ngân sách (còn {formatCurrencyVn(Math.max(room as number, 0))} đ)
              </span>
            ) : null}
            {showIssues && rowIssues.get(row.index)?.length ? (
              <span className={styles.error} role="alert">
                {rowIssues.get(row.index)?.join(' ')}
              </span>
            ) : null}
          </div>
        );
      };

  const columns: DataGridColumn<GridRow>[] = [
    ...(compact
      ? []
      : [{ key: 'index', title: '#', width: 44, sortValue: (row: GridRow) => row.index, render: (row: GridRow) => <span className={styles.index}>{row.index + 1}</span> }]),
    ...(compact
      ? [
          {
            key: 'project',
            title: 'Dự án / số tiền',
            width: 226,
            sortValue: (row: GridRow) => row.projectCode,
            render: (row: GridRow) => (
              <div className={styles.projectCell}>
                {renderProject(row)}
                {renderAmount(row)}
              </div>
            ),
          },
        ]
      : [
          {
            key: 'project',
            title: 'Dự án',
            width: 260,
            sortValue: (row: GridRow) => row.projectCode,
            render: renderProject,
          },
          {
            key: 'amount',
            title: 'Số tiền (đ)',
            width: 170,
            align: 'right' as const,
            sortValue: (row: GridRow) => (row.amount === '' ? null : Number(row.amount)),
            render: renderAmount,
          },
        ]),
    ...(applyToAll
      ? []
      : [
          textColumn('content', 'Nội dung', 200),
          textColumn('counterpartyName', 'Người nhận', 180),
          textColumn('counterpartyAccountNo', 'Số tài khoản', 150),
          textColumn('counterpartyBank', 'Ngân hàng', 150),
        ]),
    {
      key: 'actions',
      title: '',
      width: compact ? 38 : 48,
      render: (row) => {
        const locked = disabled || (lockPrimary && row.index === 0 && Boolean(row.key)) || Boolean(row.key && postedKeys?.has(row.key));
        return (
          <button
            type="button"
            className={styles.iconButton}
            aria-label={`Xoá dòng ${row.index + 1}`}
            title={locked ? 'Dòng này không xoá được' : 'Xoá dòng'}
            disabled={locked || rows.length <= 1}
            onClick={() => remove(row.uid)}
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
        );
      },
    },
  ];

  const generalIssues = issues.filter((issue) => issue.row === undefined);
  return (
    <div className={styles.block} onPaste={onPaste} ref={wrapRef}>
      <div className={styles.header}>
        <strong className={styles.title}>Phân bổ theo dự án</strong>
        <HelpTip text="Mỗi dự án một phiếu ở bước Tài chính, cùng một luồng duyệt. Số tiền đơn tự bằng tổng. Dòng đầu là dự án chính." />
        <span className={styles.summary}>
          {rows.filter((row) => row.projectId).length} dự án{maxProjects ? ` / tối đa ${maxProjects}` : ''}
        </span>
      </div>
      <label className={styles.checkbox}>
        <input type="checkbox" checked={applyToAll} disabled={disabled} onChange={(event) => onApplyToAllChange(event.target.checked)} />
        <span>Áp dụng cho toàn bộ phiếu</span>
        <HelpTip text="Người nhận, số tài khoản, ngân hàng, nội dung dùng chung cho mọi phiếu. Bỏ tick để nhập riêng từng dự án." />
      </label>
      <DataGrid columns={columns} rows={gridRows} rowKey={(row) => row.uid} maxHeight={360} empty="Chưa có dự án nào" />
      <div className={styles.footer}>
        <button type="button" className={styles.addButton} onClick={addRow} disabled={disabled}>
          <Plus size={14} aria-hidden="true" /> Thêm dự án
        </button>
        <HelpTip text="Enter ở ô số tiền để thêm dòng. Dán nhiều dòng từ Excel: mã dự án, số tiền, nội dung." />
        <strong className={styles.total}>Tổng: {formatCurrencyVn(total)} đ</strong>
      </div>
      {pasteNote ? <p className={styles.hint}>{pasteNote}</p> : null}
      {showIssues && generalIssues.length ? (
        <p className={styles.error} role="alert">
          {generalIssues.map((issue) => issue.message).join(' ')}
        </p>
      ) : null}
    </div>
  );
}
