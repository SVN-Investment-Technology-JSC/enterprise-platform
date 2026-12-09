'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { HrmSalaryOverviewMeta, HrmSalaryOverviewRow } from '@enterprise-platform/contracts-hrm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { salaryApi } from '../hrm-salary-api';
import { SALARY_TYPE_LABELS, formatMoneyVnd } from '../hrm-salary-format';
import { formatDateVn } from '../personnel-decision-rules';
import { PageTitle } from '../ui/page-title';
import { InfoNote } from '../ui/settings-kit';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet';
import { EmployeeSalaryRecord } from '../ui/employee-salary-record';
import { SortableTable, type SortableColumn, type TableSort } from '../ui/my-leave/sortable-table';

const PAGE_SIZE = 30;
const ALL = '';

/**
 * Tiền lương → Mức lương nhân viên: mỗi nhân viên một dòng với mức đang áp dụng hôm nay, ngày áp dụng và thay đổi sắp tới.
 * Tìm, lọc đơn vị, sắp xếp và phân trang ở máy chủ; phạm vi (toàn công ty hay nhân viên thuộc cấp) do máy chủ quyết định theo
 * quyền. Bấm một dòng để mở Hồ sơ lương nhân viên (mức lương, bảng lương và thưởng theo tháng). `?employee=<id>` mở thẳng hồ sơ.
 */
export default function SalaryOverviewScreen() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [rows, setRows] = useState<HrmSalaryOverviewRow[]>([]);
  const [meta, setMeta] = useState<HrmSalaryOverviewMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [unitId, setUnitId] = useState(ALL);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [sort, setSort] = useState<TableSort | null>(null);
  const [page, setPage] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);
  const openId = params?.get('employee') ?? '';
  const [openName, setOpenName] = useState('');

  // Gõ tìm: chờ người dùng ngừng gõ rồi mới gọi máy chủ.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchText.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchText]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    salaryApi
      .overview({
        search,
        unitId: unitId || undefined,
        includeInactive,
        sort: sort?.key,
        direction: sort?.direction,
        page,
        pageSize: PAGE_SIZE,
      })
      .then((result) => {
        if (!alive) return;
        setRows(result.data ?? []);
        setMeta(result.meta);
        setError('');
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : 'Không tải được danh sách mức lương'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [search, unitId, includeInactive, sort, page, reloadKey]);

  const openEmployee = useCallback(
    (row: { employeeId: string; fullName: string } | null) => {
      const next = new URLSearchParams(params?.toString() ?? '');
      if (row) {
        next.set('employee', row.employeeId);
        setOpenName(row.fullName);
      } else next.delete('employee');
      router.replace(`${pathname}?${next.toString()}`, { scroll: false });
    },
    [params, pathname, router],
  );

  const columns: SortableColumn<HrmSalaryOverviewRow>[] = useMemo(
    () => [
      {
        key: 'name',
        label: 'Nhân viên',
        width: 200,
        sortValue: (r) => r.fullName,
        render: (r) => <span className="font-semibold text-slate-900">{r.fullName}</span>,
      },
      {
        key: 'department',
        label: 'Đơn vị',
        width: 160,
        sortValue: (r) => r.departmentName,
        render: (r) => r.departmentName || 'Chưa phân đơn vị',
      },
      {
        key: 'position',
        label: 'Chức vụ',
        width: 160,
        sortValue: (r) => r.positionName,
        render: (r) => r.positionName || '----',
      },
      {
        key: 'salary',
        label: 'Mức lương hiện hành',
        width: 160,
        align: 'right',
        sortValue: (r) => r.current?.baseSalary,
        render: (r) =>
          r.current ? (
            <span className="font-mono font-bold text-blue-700">{formatMoneyVnd(r.current.baseSalary)}</span>
          ) : (
            <span className="text-amber-700">Chưa có</span>
          ),
      },
      {
        key: 'type',
        label: 'Loại',
        width: 130,
        sortValue: (r) => r.current?.salaryType,
        render: (r) => (r.current ? SALARY_TYPE_LABELS[r.current.salaryType] ?? r.current.salaryType : '----'),
      },
      {
        key: 'from',
        label: 'Áp dụng từ',
        width: 110,
        sortValue: (r) => r.current?.effectiveFrom,
        render: (r) => (r.current ? formatDateVn(r.current.effectiveFrom) : '----'),
      },
      {
        key: 'upcoming',
        label: 'Thay đổi sắp tới',
        width: 180,
        sortValue: (r) => r.upcoming?.effectiveFrom,
        render: (r) =>
          r.upcoming ? (
            <span className="text-amber-800">
              <span className="font-mono font-semibold">{formatMoneyVnd(r.upcoming.baseSalary)}</span> từ{' '}
              {formatDateVn(r.upcoming.effectiveFrom)}
            </span>
          ) : (
            '----'
          ),
      },
    ],
    [],
  );

  const unitOptions = [
    { value: ALL, label: 'Tất cả đơn vị' },
    ...(meta?.units ?? []).map((u) => ({ value: u.id, label: u.name })),
  ];
  const total = meta?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const first = total ? (page - 1) * PAGE_SIZE + 1 : 0;
  const last = Math.min(total, page * PAGE_SIZE);
  const openRow = rows.find((r) => r.employeeId === openId);
  const sheetName = openRow?.fullName || openName || 'Nhân viên';

  return (
    <div className="mx-auto flex max-w-[1600px] flex-col gap-3">
      <PageTitle
        withTabs
        title="Mức lương nhân viên"
        description={
          meta?.scope === 'unit'
            ? 'Nhân viên thuộc cấp của bạn theo sơ đồ tổ chức. Bấm một dòng để xem hồ sơ lương.'
            : 'Mức đang áp dụng hôm nay và thay đổi sắp tới. Bấm một dòng để mở hồ sơ lương: lịch sử, đổi lương, bảng lương và thưởng theo tháng.'
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-[220px] flex-1 basis-64">
          <span className="sr-only">Tìm nhân viên</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Tìm theo tên hoặc mã nhân viên..."
            className="h-9 w-full rounded-md border border-slate-300 bg-white pl-8 pr-3 text-sm outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
          />
        </label>
        <div className="w-full basis-56 sm:w-64">
          <SearchableSelect
            height={36}
            value={unitId}
            clearable={false}
            options={unitOptions}
            placeholder="Đơn vị"
            onChange={(v) => {
              setUnitId(v || ALL);
              setPage(1);
            }}
          />
        </div>
        <label className="inline-flex items-center gap-1.5 text-[13px] text-slate-600">
          <input
            type="checkbox"
            checked={includeInactive}
            onChange={(e) => {
              setIncludeInactive(e.target.checked);
              setPage(1);
            }}
            className="size-4 accent-blue-600"
          />
          Gồm người đã nghỉ việc
        </label>
      </div>

      {error ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}

      <div>
        <SortableTable
          label="Mức lương nhân viên"
          testId="salary-overview-table"
          columns={columns}
          rows={rows}
          rowKey={(r) => r.employeeId}
          loading={loading && rows.length === 0}
          empty={search || unitId ? 'Không có nhân viên phù hợp.' : 'Chưa có nhân viên trong phạm vi xem.'}
          sort={sort}
          onSortChange={(next) => {
            setSort(next);
            setPage(1);
          }}
          onRowClick={(r) => openEmployee(r)}
        />
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-lg border border-t-0 border-slate-200 bg-slate-50 px-3 py-2 text-[12px] text-slate-500">
          <span>
            Hiển thị {first}–{last} / {total} nhân viên
          </span>
          <span className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 hover:border-blue-600 disabled:opacity-40"
            >
              ← Trước
            </button>
            <strong className="text-slate-900">
              {page} / {pages}
            </strong>
            <button
              type="button"
              disabled={page >= pages}
              onClick={() => setPage((p) => Math.min(pages, p + 1))}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 hover:border-blue-600 disabled:opacity-40"
            >
              Sau →
            </button>
          </span>
        </div>
      </div>

      <Sheet open={Boolean(openId)} onOpenChange={(open) => (!open ? openEmployee(null) : undefined)}>
        <SheetContent showCloseButton className="flex h-full w-full flex-col overflow-hidden bg-white p-0 sm:max-w-[760px]">
          <SheetHeader className="px-5 py-4 pr-12">
            <SheetTitle>Hồ sơ lương · {sheetName}</SheetTitle>
            <SheetDescription>
              {openRow ? [openRow.positionName, openRow.departmentName].filter(Boolean).join(' · ') || 'Mức lương theo thời gian' : 'Mức lương theo thời gian'}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {openId ? (
              <EmployeeSalaryRecord
                key={openId}
                employeeId={openId}
                employeeName={sheetName}
                manage
                onChanged={() => setReloadKey((k) => k + 1)}
              />
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
