'use client';

import { Eye } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { hrmEmployeeOptions, hrmFetch } from '../../hrm-api';
import { APPROVAL_SOURCES, splitEmployeeLabel } from '../../hrm-approval-kinds';
import { rowStatusChip } from './approval-list-model';
import { states, type Raw } from './approvals-model';
import { Input } from '../input';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../sheet';
import { EMPTY_SCOPE_FILTER, buildScopeRows, filterScopeRows, type ScopeFilter, type ScopePerson, type ScopeRow } from './view-scope-model';

/** Chỉ hai loại đơn đã áp phạm vi xem ở máy chủ: nghỉ phép và tăng ca. */
const SCOPE_SOURCES = APPROVAL_SOURCES.filter((s) => s.kind === 'LEAVE' || s.kind === 'OT');

/**
 * Đơn của người thuộc phạm vi dữ liệu được cấp (`hrm.request.view_scope`): cấp dưới, phòng ban... Chỉ đọc, không có nút
 * duyệt. Gọi danh sách KHÔNG kèm `forApproval` và `employee_id`: máy chủ lọc theo phạm vi của người gọi.
 */
export function ViewScopeRequests() {
  const [rows, setRows] = useState<ScopeRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<ScopeFilter>(EMPTY_SCOPE_FILTER);
  const [selectedKey, setSelectedKey] = useState('');

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [employees, lists] = await Promise.all([
          hrmEmployeeOptions(true).catch(() => []),
          Promise.all(
            SCOPE_SOURCES.map((source) =>
              hrmFetch<{ data: Raw[] }>(`/${source.path}`).then((res) => ({ source, items: res.data ?? [] })),
            ),
          ),
        ]);
        const people = new Map<string, ScopePerson>(
          employees.map((e) => [e.value, { name: splitEmployeeLabel(e.label).name, department: e.department ?? '' }]),
        );
        if (active) setRows(buildScopeRows(lists, people));
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : 'Không tải được đơn trong phạm vi xem.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const visible = useMemo(() => filterScopeRows(rows, filter), [rows, filter]);
  const selected = rows.find((r) => r.key === selectedKey) ?? null;
  const departments = useMemo(() => [...new Set(rows.map((r) => r.department).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'vi')), [rows]);
  const kinds = useMemo(() => [...new Map(rows.map((r) => [r.kind, r.kindLabel])).entries()], [rows]);
  const statuses = useMemo(() => [...new Set(rows.map((r) => r.status))], [rows]);
  const patch = (next: Partial<ScopeFilter>) => setFilter((f) => ({ ...f, ...next }));
  const filtering = filter !== EMPTY_SCOPE_FILTER && Object.values(filter).some(Boolean);

  return (
    <section aria-label="Đơn trong phạm vi xem" className="space-y-3">
      <div className="flex items-center gap-3">
        <span className="flex size-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
          <Eye className="size-5" aria-hidden="true" />
        </span>
        <div>
          <h1 className="text-[24px] font-extrabold leading-tight tracking-tight text-slate-900">Đơn trong phạm vi xem</h1>
          <p className="m-0 text-[13px] text-slate-500">Đơn nghỉ phép và tăng ca của người thuộc phạm vi bạn được cấp. Chỉ xem, không duyệt.</p>
        </div>
      </div>
      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-[14px] font-semibold text-red-700">
          {error}
        </div>
      ) : null}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4" data-testid="scope-filters">
        <Input
          aria-label="Tìm đơn"
          placeholder="Tìm theo tên, phòng ban, lý do"
          value={filter.search}
          onChange={(e) => patch({ search: e.target.value })}
        />
        <SearchableSelect
          value={filter.department}
          height={36}
          clearable
          placeholder="Tất cả phòng ban"
          onChange={(v) => patch({ department: v || '' })}
          options={departments.map((d) => ({ value: d, label: d }))}
        />
        <SearchableSelect
          value={filter.kind}
          height={36}
          clearable
          placeholder="Tất cả loại đơn"
          onChange={(v) => patch({ kind: v || '' })}
          options={kinds.map(([value, label]) => ({ value, label }))}
        />
        <SearchableSelect
          value={filter.status}
          height={36}
          clearable
          placeholder="Tất cả trạng thái"
          onChange={(v) => patch({ status: v || '' })}
          options={statuses.map((value) => ({ value, label: states[value] ?? value }))}
        />
      </div>
      {filtering ? (
        <p className="m-0 text-[13px] text-slate-500">
          Hiển thị {visible.length} / {rows.length} đơn.{' '}
          <button type="button" className="font-semibold text-blue-600 hover:underline" onClick={() => setFilter(EMPTY_SCOPE_FILTER)}>
            Xoá bộ lọc
          </button>
        </p>
      ) : null}
      <div className="overflow-x-auto rounded-2xl border border-slate-200/80 bg-white">
        <table className="w-full min-w-[760px] border-collapse text-left text-[14px]">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-[13px] font-semibold text-slate-600">
              <th className="px-4 py-3">Nhân viên</th>
              <th className="px-4 py-3">Loại đơn</th>
              <th className="px-4 py-3">Thời gian / Thời lượng</th>
              <th className="px-4 py-3">Lý do</th>
              <th className="px-4 py-3">Trạng thái</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                  Đang tải…
                </td>
              </tr>
            ) : visible.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                  {rows.length === 0 ? 'Chưa có đơn nào trong phạm vi bạn được xem.' : 'Không có đơn nào khớp bộ lọc.'}
                </td>
              </tr>
            ) : (
              visible.map((row) => {
                const status = rowStatusChip(row);
                return (
                  <tr
                    key={row.key}
                    data-testid="scope-request-row"
                    tabIndex={0}
                    onClick={() => setSelectedKey(row.key)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedKey(row.key);
                      }
                    }}
                    className="cursor-pointer border-b border-slate-100 align-top last:border-0 hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none"
                  >
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{row.employeeName}</div>
                      {row.department ? <div className="text-[12px] text-slate-500">{row.department}</div> : null}
                    </td>
                    <td className="px-4 py-3">{row.kindLabel}</td>
                    <td className="whitespace-pre-line px-4 py-3">{row.period}</td>
                    <td className="px-4 py-3">
                      <div>{row.reason}</div>
                      {row.description && row.description !== '—' ? <div className="text-[12px] text-slate-500">{row.description}</div> : null}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex rounded-lg px-2.5 py-0.5 text-[13px] font-semibold ${status.tone}`}>{status.label}</span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <Sheet open={Boolean(selected)} onOpenChange={(open) => !open && setSelectedKey('')}>
        <SheetContent showCloseButton className="sm:max-w-md" data-testid="scope-request-drawer">
          {selected ? <ScopeRequestDetail row={selected} /> : null}
        </SheetContent>
      </Sheet>
    </section>
  );
}

function ScopeRequestDetail({ row }: { row: ScopeRow }) {
  const status = rowStatusChip(row);
  const created = row.created && Number.isFinite(Date.parse(row.created)) ? new Date(row.created).toLocaleString('vi-VN') : '';
  const fields: [string, string][] = [
    ['Nhân viên', row.employeeName],
    ['Phòng ban', row.department],
    ['Loại đơn', row.kindLabel],
    ['Thời gian / Thời lượng', row.period],
    ['Lý do', row.reason],
    ['Mô tả', row.description && row.description !== '—' ? row.description : ''],
    ['Ngày tạo', created],
  ];
  return (
    <>
      <SheetHeader>
        <SheetTitle>{row.kindLabel} · {row.employeeName}</SheetTitle>
        <SheetDescription>Chỉ xem, không có thao tác duyệt.</SheetDescription>
      </SheetHeader>
      <dl className="space-y-3 overflow-y-auto p-5 text-[14px]">
        <div>
          <dt className="text-[12px] font-semibold text-slate-500">Trạng thái</dt>
          <dd className="mt-1">
            <span className={`inline-flex rounded-lg px-2.5 py-0.5 text-[13px] font-semibold ${status.tone}`}>{status.label}</span>
          </dd>
        </div>
        {fields
          .filter(([, value]) => value)
          .map(([label, value]) => (
            <div key={label}>
              <dt className="text-[12px] font-semibold text-slate-500">{label}</dt>
              <dd className="m-0 mt-1 whitespace-pre-line break-words text-slate-900">{value}</dd>
            </div>
          ))}
      </dl>
    </>
  );
}
