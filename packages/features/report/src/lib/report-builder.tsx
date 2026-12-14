'use client';

import {
  REPORT_AGGREGATE_LABELS,
  REPORT_BLOCK_KIND_LABELS,
  REPORT_CATEGORIES,
  REPORT_FILTER_LABELS,
  REPORT_PERIOD_LABELS,
  type ReportAggregate,
  type ReportBlock,
  type ReportBlockKind,
  type ReportBody,
  type ReportCategory,
  type ReportFieldDescriptor,
  type ReportFilter,
  type ReportFilterOp,
  type ReportMeasure,
  type ReportPeriodPreset,
  type ReportQuery,
  type ReportSourceDescriptor,
  type SaveReportRequest,
} from '@enterprise-platform/contracts-report';
import { Popconfirm, SearchableSelect } from '@enterprise-platform/shared-ui';
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { ReportBlockView } from './report-block-view';
import { defaultQuery, newBlock, type PageFilters } from './report-model';

const input = 'h-9 w-full rounded border border-slate-300 bg-white px-2.5 text-sm focus:border-blue-600 focus:outline-none';
const small = 'h-8 rounded border border-slate-300 bg-white px-2 text-[13px] focus:border-blue-600 focus:outline-none';

function Label({ children }: { children: ReactNode }) {
  return <span className="text-[13px] font-semibold text-slate-700">{children}</span>;
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex flex-wrap rounded-md border border-slate-300 bg-white p-0.5 text-[13px]">
      {options.map(([key, label]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={value === key ? 'cursor-pointer rounded bg-blue-600 px-2.5 py-1 font-semibold text-white' : 'cursor-pointer rounded px-2.5 py-1 text-slate-600 hover:bg-slate-100'}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Chips({ items, onRemove }: { items: { key: string; label: string }[]; onRemove: (key: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item) => (
        <span key={item.key} className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-[13px] text-blue-800">
          {item.label}
          <button type="button" aria-label={`Bỏ ${item.label}`} onClick={() => onRemove(item.key)} className="cursor-pointer rounded-full p-0.5 hover:bg-blue-100">
            <X className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

const fieldOptions = (fields: readonly ReportFieldDescriptor[], exclude: readonly string[] = [], only?: (f: ReportFieldDescriptor) => boolean) =>
  fields
    .filter((f) => !exclude.includes(f.key) && (!only || only(f)))
    .map((f) => ({ value: f.key, label: f.label, disabled: f.locked, description: f.locked ? f.lockedReason : undefined }));

const OPS_BY_TYPE: Record<ReportFieldDescriptor['type'], ReportFilterOp[]> = {
  text: ['contains', 'eq', 'neq', 'empty', 'not_empty'],
  enum: ['in', 'not_in', 'empty', 'not_empty'],
  number: ['gte', 'lte', 'eq', 'neq', 'empty', 'not_empty'],
  money: ['gte', 'lte', 'eq', 'empty', 'not_empty'],
  date: ['gte', 'lte', 'eq', 'empty', 'not_empty'],
  datetime: ['gte', 'lte', 'eq', 'empty', 'not_empty'],
  bool: ['eq'],
};

function MeasureRow({
  measure,
  fields,
  onChange,
  onRemove,
}: {
  measure: ReportMeasure;
  fields: readonly ReportFieldDescriptor[];
  onChange: (m: ReportMeasure) => void;
  onRemove?: () => void;
}) {
  const numeric = (f: ReportFieldDescriptor) => f.type === 'number' || f.type === 'money';
  const ordered = (f: ReportFieldDescriptor) => numeric(f) || f.type === 'date' || f.type === 'datetime';
  const allowed = measure.agg === 'sum' || measure.agg === 'avg' ? numeric : measure.agg === 'min' || measure.agg === 'max' ? ordered : undefined;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <SearchableSelect
        className="min-w-[150px]"
        hideDropdownSearch
        options={(Object.keys(REPORT_AGGREGATE_LABELS) as ReportAggregate[]).map((a) => ({ value: a, label: REPORT_AGGREGATE_LABELS[a] }))}
        value={measure.agg}
        onChange={(agg) => onChange({ ...measure, agg: agg as ReportAggregate, field: agg === 'count' ? undefined : measure.field })}
      />
      {measure.agg !== 'count' && (
        <SearchableSelect
          className="min-w-[180px] flex-1"
          options={fieldOptions(fields, [], allowed)}
          value={measure.field ?? ''}
          placeholder="Chọn trường…"
          onChange={(field) => onChange({ ...measure, field: field || undefined })}
        />
      )}
      <input className={`${small} w-36`} placeholder="Tên hiển thị" value={measure.label ?? ''} onChange={(e) => onChange({ ...measure, label: e.target.value || undefined })} />
      {onRemove && (
        <button type="button" aria-label="Bỏ chỉ số" onClick={onRemove} className="cursor-pointer rounded p-1 text-slate-500 hover:bg-slate-100">
          <X className="size-4" />
        </button>
      )}
    </div>
  );
}

function FilterRow({
  filter,
  fields,
  onChange,
  onRemove,
}: {
  filter: ReportFilter;
  fields: readonly ReportFieldDescriptor[];
  onChange: (f: ReportFilter) => void;
  onRemove: () => void;
}) {
  const field = fields.find((f) => f.key === filter.field);
  const ops = field ? OPS_BY_TYPE[field.type] : [];
  const needsValue = !['empty', 'not_empty'].includes(filter.op);
  const list = Array.isArray(filter.value) ? (filter.value as string[]) : [];
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <SearchableSelect
        className="min-w-[170px]"
        options={fieldOptions(fields, [], (f) => f.filterable !== false)}
        value={filter.field}
        onChange={(key) => {
          const next = fields.find((f) => f.key === key);
          onChange({ field: key, op: next ? OPS_BY_TYPE[next.type][0] : 'eq', value: undefined });
        }}
      />
      {field && (
        <SearchableSelect
          className="min-w-[120px]"
          hideDropdownSearch
          options={ops.map((op) => ({ value: op, label: REPORT_FILTER_LABELS[op] }))}
          value={filter.op}
          onChange={(op) => onChange({ ...filter, op: op as ReportFilterOp, value: op === 'in' || op === 'not_in' ? [] : undefined })}
        />
      )}
      {field && needsValue && (filter.op === 'in' || filter.op === 'not_in') && field.options ? (
        <div className="flex min-w-[220px] flex-1 flex-col gap-1">
          <SearchableSelect
            options={field.options.filter((o) => !list.includes(o.value)).map((o) => ({ value: o.value, label: o.label }))}
            value=""
            placeholder="Thêm giá trị…"
            onChange={(v) => v && onChange({ ...filter, value: [...list, v] })}
          />
          <Chips
            items={list.map((v) => ({ key: v, label: field.options?.find((o) => o.value === v)?.label ?? v }))}
            onRemove={(v) => onChange({ ...filter, value: list.filter((x) => x !== v) })}
          />
        </div>
      ) : field && needsValue && field.type === 'bool' ? (
        <Segmented
          value={filter.value === false ? 'false' : 'true'}
          options={[
            ['true', 'Có'],
            ['false', 'Không'],
          ]}
          onChange={(v) => onChange({ ...filter, value: v === 'true' })}
        />
      ) : field && needsValue ? (
        <input
          className={`${small} min-w-[140px] flex-1`}
          type={field.type === 'date' || field.type === 'datetime' ? 'date' : 'text'}
          inputMode={field.type === 'number' || field.type === 'money' ? 'decimal' : undefined}
          value={typeof filter.value === 'string' || typeof filter.value === 'number' ? String(filter.value) : ''}
          onChange={(e) => onChange({ ...filter, value: e.target.value })}
        />
      ) : null}
      <button type="button" aria-label="Bỏ điều kiện" onClick={onRemove} className="cursor-pointer rounded p-1 text-slate-500 hover:bg-slate-100">
        <X className="size-4" />
      </button>
    </div>
  );
}

function BlockEditor({
  block,
  sources,
  onChange,
}: {
  block: ReportBlock;
  sources: readonly ReportSourceDescriptor[];
  onChange: (block: ReportBlock) => void;
}) {
  const source = sources.find((s) => s.key === block.source);
  const fields = source?.fields ?? [];
  const q = block.query;
  const setQuery = (patch: Partial<ReportQuery>) => onChange({ ...block, query: { ...q, ...patch } });
  const grouped = block.kind !== 'table' || Boolean(q.measures?.length);
  const label = (key: string) => fields.find((f) => f.key === key)?.label ?? key;
  const sortKeys = grouped
    ? [...(q.groupBy ?? []).map((k) => ({ value: k, label: label(k) })), ...(q.measures ?? []).map((m, i) => ({ value: `m${i}`, label: m.label || REPORT_AGGREGATE_LABELS[m.agg] }))]
    : (q.columns ?? []).map((k) => ({ value: k, label: label(k) }));

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <Label>Tên khối</Label>
          <input className={input} value={block.title} maxLength={120} onChange={(e) => onChange({ ...block, title: e.target.value })} />
        </label>
        <div className="flex flex-col gap-1">
          <Label>Nguồn dữ liệu</Label>
          <SearchableSelect
            options={sources.map((s) => ({ value: s.key, label: s.label, description: s.description }))}
            value={block.source}
            placeholder="Chọn nguồn…"
            onChange={(key) => {
              const next = sources.find((s) => s.key === key);
              onChange({ ...block, source: key, title: block.title && block.title !== source?.label ? block.title : (next?.label ?? ''), query: defaultQuery(block.kind, next) });
            }}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Label>Hiển thị</Label>
        <Segmented
          value={block.kind}
          options={(Object.keys(REPORT_BLOCK_KIND_LABELS) as ReportBlockKind[]).map((k) => [k, REPORT_BLOCK_KIND_LABELS[k]] as const)}
          onChange={(kind) => onChange({ ...block, kind, query: defaultQuery(kind, source, q) })}
        />
        {block.kind === 'table' && (
          <Segmented
            value={grouped ? 'group' : 'list'}
            options={[
              ['list', 'Danh sách'],
              ['group', 'Tổng hợp'],
            ]}
            onChange={(mode) =>
              onChange({
                ...block,
                query: mode === 'list' ? defaultQuery('table', source, { filters: q.filters }) : { groupBy: q.groupBy ?? [], measures: [{ agg: 'count' }], filters: q.filters },
              })
            }
          />
        )}
        {block.kind === 'kpi' && (
          <Segmented
            value={block.tone ?? 'default'}
            options={[
              ['default', 'Thường'],
              ['accent', 'Xanh'],
              ['good', 'Lục'],
              ['warn', 'Vàng'],
              ['bad', 'Đỏ'],
            ]}
            onChange={(tone) => onChange({ ...block, tone })}
          />
        )}
      </div>

      {source && !grouped && (
        <div className="flex flex-col gap-1">
          <Label>Cột</Label>
          <SearchableSelect options={fieldOptions(fields, q.columns ?? [])} value="" placeholder="Thêm cột…" onChange={(k) => k && setQuery({ columns: [...(q.columns ?? []), k] })} />
          <Chips items={(q.columns ?? []).map((k) => ({ key: k, label: label(k) }))} onRemove={(k) => setQuery({ columns: (q.columns ?? []).filter((x) => x !== k) })} />
        </div>
      )}

      {source && grouped && block.kind !== 'kpi' && (
        <div className="flex flex-col gap-1">
          <Label>Nhóm theo</Label>
          {(q.groupBy?.length ?? 0) < (block.kind === 'table' ? 3 : 1) && (
            <SearchableSelect options={fieldOptions(fields, q.groupBy ?? [])} value="" placeholder="Thêm trường để nhóm…" onChange={(k) => k && setQuery({ groupBy: [...(q.groupBy ?? []), k] })} />
          )}
          <Chips items={(q.groupBy ?? []).map((k) => ({ key: k, label: label(k) }))} onRemove={(k) => setQuery({ groupBy: (q.groupBy ?? []).filter((x) => x !== k) })} />
        </div>
      )}

      {source && grouped && (
        <div className="flex flex-col gap-1.5">
          <Label>{block.kind === 'table' ? 'Chỉ số tổng hợp' : 'Chỉ số'}</Label>
          {(q.measures ?? []).map((m, i) => (
            <MeasureRow
              key={i}
              measure={m}
              fields={fields}
              onChange={(next) => setQuery({ measures: (q.measures ?? []).map((x, j) => (j === i ? next : x)) })}
              onRemove={(q.measures?.length ?? 0) > 1 ? () => setQuery({ measures: (q.measures ?? []).filter((_, j) => j !== i) }) : undefined}
            />
          ))}
          {block.kind === 'table' && (q.measures?.length ?? 0) < 6 && (
            <button type="button" onClick={() => setQuery({ measures: [...(q.measures ?? []), { agg: 'count' }] })} className="w-fit cursor-pointer text-[13px] font-semibold text-blue-700 hover:underline">
              + Thêm chỉ số
            </button>
          )}
        </div>
      )}

      {source && (
        <div className="flex flex-col gap-1.5">
          <Label>Lọc</Label>
          {(q.filters ?? []).map((f, i) => (
            <FilterRow
              key={i}
              filter={f}
              fields={fields}
              onChange={(next) => setQuery({ filters: (q.filters ?? []).map((x, j) => (j === i ? next : x)) })}
              onRemove={() => setQuery({ filters: (q.filters ?? []).filter((_, j) => j !== i) })}
            />
          ))}
          <button
            type="button"
            onClick={() => {
              const first = fields.find((f) => !f.locked && f.filterable !== false);
              if (first) setQuery({ filters: [...(q.filters ?? []), { field: first.key, op: OPS_BY_TYPE[first.type][0] }] });
            }}
            className="w-fit cursor-pointer text-[13px] font-semibold text-blue-700 hover:underline"
          >
            + Thêm điều kiện
          </button>
        </div>
      )}

      {source && block.kind === 'table' && sortKeys.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Label>Sắp xếp</Label>
          <SearchableSelect
            className="min-w-[180px]"
            clearable
            options={sortKeys}
            value={q.sort?.[0]?.key ?? ''}
            placeholder="Mặc định"
            onChange={(key) => setQuery({ sort: key ? [{ key, dir: q.sort?.[0]?.dir ?? 'asc' }] : [] })}
          />
          {q.sort?.[0] && (
            <Segmented
              value={q.sort[0].dir}
              options={[
                ['asc', 'Tăng dần'],
                ['desc', 'Giảm dần'],
              ]}
              onChange={(dir) => setQuery({ sort: [{ key: q.sort?.[0]?.key ?? '', dir }] })}
            />
          )}
        </div>
      )}
      {source?.pageFilters && (
        <p className="m-0 text-xs text-slate-500">
          Khối này nhận bộ lọc chung của trang:{' '}
          {[source.pageFilters.period ? `Kỳ (${source.pageFilters.period.toLowerCase()})` : '', source.pageFilters.unit ? 'Đơn vị' : '', source.pageFilters.person ? 'Nhân viên' : '']
            .filter(Boolean)
            .join(', ') || 'không có'}
          .
        </p>
      )}
    </div>
  );
}

export interface ReportDraft extends SaveReportRequest {
  readonly body: ReportBody;
}

/** Trình tạo/sửa báo cáo: thông tin chung, danh sách khối, cấu hình khối đang chọn và xem thử ngay. */
export function ReportBuilder({
  initial,
  sources,
  page,
  saving,
  onSave,
  onCancel,
}: {
  initial: ReportDraft;
  sources: readonly ReportSourceDescriptor[];
  page: PageFilters;
  saving: boolean;
  onSave: (draft: ReportDraft) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<ReportDraft>(initial);
  const [selected, setSelected] = useState(initial.body.blocks[0]?.id ?? '');
  const blocks = draft.body.blocks;
  const current = blocks.find((b) => b.id === selected);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(initial), [draft, initial]);
  const setBody = (patch: Partial<ReportBody>) => setDraft((d) => ({ ...d, body: { ...d.body, ...patch } }));
  const setBlocks = (next: ReportBlock[]) => setBody({ blocks: next });
  const move = (id: string, delta: number) => {
    const i = blocks.findIndex((b) => b.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= blocks.length) return;
    const next = [...blocks];
    [next[i], next[j]] = [next[j], next[i]];
    setBlocks(next);
  };
  const add = (kind: ReportBlockKind) => {
    const block = newBlock(kind, current ? sources.find((s) => s.key === current.source) : sources[0]);
    setBlocks([...blocks, block]);
    setSelected(block.id);
  };
  const problem = !draft.name.trim()
    ? 'Nhập tên báo cáo.'
    : !blocks.length
      ? 'Thêm ít nhất một khối.'
      : blocks.some((b) => !b.source)
        ? 'Mọi khối phải có nguồn dữ liệu.'
        : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 rounded-lg border border-slate-200 bg-white p-4 md:grid-cols-[2fr_1fr_1fr]">
        <label className="flex flex-col gap-1">
          <Label>Tên báo cáo</Label>
          <input className={input} value={draft.name} maxLength={200} placeholder="Ví dụ: Vắng mặt miền Nam" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </label>
        <div className="flex flex-col gap-1">
          <Label>Phân hệ</Label>
          <SearchableSelect
            hideDropdownSearch
            options={REPORT_CATEGORIES.map((c) => ({ value: c.key, label: c.label }))}
            value={draft.category}
            onChange={(category) => setDraft({ ...draft, category: category as ReportCategory })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label>Kỳ mặc định</Label>
          <SearchableSelect
            hideDropdownSearch
            options={(Object.keys(REPORT_PERIOD_LABELS) as ReportPeriodPreset[]).filter((p) => p !== 'custom').map((p) => ({ value: p, label: REPORT_PERIOD_LABELS[p] }))}
            value={draft.body.period}
            onChange={(period) => setBody({ period: period as ReportPeriodPreset })}
          />
        </div>
        <label className="flex flex-col gap-1 md:col-span-3">
          <Label>Mô tả</Label>
          <input className={input} value={draft.description ?? ''} maxLength={2000} placeholder="Báo cáo dùng để làm gì" onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
        </label>
      </div>

      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <aside className="flex flex-col gap-2">
          <span className="text-[13px] font-semibold text-slate-700">Khối ({blocks.length})</span>
          {blocks.map((b, i) => (
            <div
              key={b.id}
              className={`flex items-center gap-1 rounded-md border px-2 py-1.5 text-[13px] ${b.id === selected ? 'border-blue-500 bg-blue-50' : 'border-slate-200 bg-white'}`}
            >
              <button type="button" onClick={() => setSelected(b.id)} className="min-w-0 flex-1 cursor-pointer text-left">
                <span className="block truncate font-medium text-slate-800">{b.title || '(chưa đặt tên)'}</span>
                <span className="text-xs text-slate-500">{REPORT_BLOCK_KIND_LABELS[b.kind]}</span>
              </button>
              <button type="button" aria-label="Lên" disabled={i === 0} onClick={() => move(b.id, -1)} className="cursor-pointer rounded p-0.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30">
                <ArrowUp className="size-3.5" />
              </button>
              <button type="button" aria-label="Xuống" disabled={i === blocks.length - 1} onClick={() => move(b.id, 1)} className="cursor-pointer rounded p-0.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30">
                <ArrowDown className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="Xoá khối"
                onClick={() => {
                  setBlocks(blocks.filter((x) => x.id !== b.id));
                  if (selected === b.id) setSelected(blocks.find((x) => x.id !== b.id)?.id ?? '');
                }}
                className="cursor-pointer rounded p-0.5 text-red-600 hover:bg-red-50"
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
          ))}
          <div className="grid grid-cols-2 gap-1.5">
            {(Object.keys(REPORT_BLOCK_KIND_LABELS) as ReportBlockKind[]).map((kind) => (
              <button key={kind} type="button" onClick={() => add(kind)} className="flex cursor-pointer items-center justify-center gap-1 rounded border border-dashed border-slate-300 px-2 py-1.5 text-xs text-slate-700 hover:border-blue-500 hover:text-blue-700">
                <Plus className="size-3" />
                {REPORT_BLOCK_KIND_LABELS[kind]}
              </button>
            ))}
          </div>
        </aside>

        <div className="flex min-w-0 flex-col gap-3">
          {current ? (
            <>
              <div className="rounded-lg border border-slate-200 bg-white p-4">
                <BlockEditor block={current} sources={sources} onChange={(next) => setBlocks(blocks.map((b) => (b.id === next.id ? next : b)))} />
              </div>
              <span className="text-[13px] font-semibold text-slate-700">Xem thử (theo quyền của bạn)</span>
              <ReportBlockView block={current} source={sources.find((s) => s.key === current.source)} page={page} />
            </>
          ) : (
            <p className="m-0 rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
              Chọn kiểu khối bên trái để bắt đầu: thẻ số, bảng hoặc biểu đồ.
            </p>
          )}
        </div>
      </div>

      <div className="sticky bottom-0 flex items-center justify-end gap-3 border-t border-slate-200 bg-white/95 py-3">
        {problem && <span className="mr-auto text-[13px] text-amber-700">{problem}</span>}
        {dirty ? (
          <Popconfirm title="Đóng và bỏ thay đổi?" description="Thông tin vừa nhập chưa được lưu và sẽ bị mất." okText="Đóng và bỏ" cancelText="Tiếp tục nhập" okType="danger" onConfirm={onCancel}>
            <button type="button" disabled={saving} className="h-9 cursor-pointer rounded border border-slate-300 px-4 text-sm text-slate-600 hover:bg-slate-100">
              Huỷ
            </button>
          </Popconfirm>
        ) : (
          <button type="button" disabled={saving} onClick={onCancel} className="h-9 cursor-pointer rounded border border-slate-300 px-4 text-sm text-slate-600 hover:bg-slate-100">
            Huỷ
          </button>
        )}
        <button
          type="button"
          disabled={saving || Boolean(problem)}
          onClick={() => onSave({ ...draft, name: draft.name.trim() })}
          className="h-9 cursor-pointer rounded bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:bg-blue-300"
        >
          {saving ? 'Đang lưu…' : 'Lưu báo cáo'}
        </button>
      </div>
    </div>
  );
}
