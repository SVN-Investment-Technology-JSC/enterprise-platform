'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { DataGrid, Popconfirm, type DataGridColumn } from '@enterprise-platform/shared-ui';
import { HRM_AMENDMENT_STATUS_LABELS, type HrmEmploymentContract } from '@enterprise-platform/contracts-hrm';
import { amendmentSummary, groupContracts } from '../contract-amendment-form';
import { ContractAmendmentDialog } from './contract-amendment-dialog';
import { hrmFetch } from '../hrm-api';
import { STAGED_NOTICE, type HrmStageChange } from './hrm-staged-change';
import { Button } from './button';
import { useHrmPermissions } from '../hrm-permissions';
import {
  HrmActionDialog,
  type HrmAction,
  type ActionField,
} from './hrm-action-dialog';
import { toast } from './toast';
import { Plus, FileText } from 'lucide-react';

const statusLabels: Record<string, { label: string; className: string }> = {
  DRAFT: {
    label: 'Nháp',
    className: 'bg-amber-50 text-amber-700 border-amber-200',
  },
  ACTIVE: {
    label: 'Đang hiệu lực',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  EXPIRED: {
    label: 'Hết hạn',
    className: 'bg-slate-100 text-slate-600 border-slate-200',
  },
  TERMINATED: {
    label: 'Đã chấm dứt',
    className: 'bg-rose-50 text-rose-700 border-rose-200',
  },
  CANCELLED: {
    label: 'Đã huỷ',
    className: 'bg-slate-100 text-slate-500 border-slate-200',
  },
};

const contractTypeLabels: Record<string, string> = {
  PROBATION: 'Thử việc',
  DEFINITE: 'Xác định thời hạn',
  INDEFINITE: 'Không xác định thời hạn',
  AMENDMENT: 'Phụ lục',
};

function formatVnDate(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const clean = dateStr.slice(0, 10);
  const parts = clean.split('-');
  if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
  return clean;
}

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fields(row?: HrmEmploymentContract, withSalary = true): ActionField[] {
  return [
    {
      key: 'contractCode',
      label: 'Số hợp đồng',
      value: row?.contractCode || '',
    },
    {
      key: 'contractType',
      label: 'Loại hợp đồng',
      value: row?.contractType || 'DEFINITE',
      options: [
        { value: 'PROBATION', label: 'Thử việc' },
        { value: 'DEFINITE', label: 'Xác định thời hạn (Chính thức)' },
        { value: 'INDEFINITE', label: 'Không xác định thời hạn' },
      ],
    },
    {
      key: 'signDate',
      label: 'Ngày ký HĐ',
      type: 'date',
      value: row?.signDate || todayIso(),
    },
    {
      key: 'effectiveFrom',
      label: 'Hiệu lực từ ngày',
      type: 'date',
      value: row?.effectiveFrom || todayIso(),
    },
    {
      key: 'effectiveTo',
      label: 'Hiệu lực đến ngày',
      type: 'date',
      optional: true,
      value: row?.effectiveTo || '',
    },
    // Mức lương chỉ người có `hrm.salary.manage` nhập được (máy chủ cũng bỏ qua khi thiếu quyền này).
    ...(withSalary
      ? [
          {
            key: 'baseSalary',
            label: 'Mức lương thỏa thuận (VNĐ)',
            type: 'number' as const,
            min: 0,
            optional: true,
            value: row?.baseSalary ?? '',
          },
        ]
      : []),
  ];
}

function payload(v: Record<string, string>, withSalary = true) {
  const rest = Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => withSalary || k !== 'baseSalary')
      .map(([k, value]) => [k, value.trim() || null]),
  );
  return withSalary ? { ...rest, baseSalary: v.baseSalary ? Number(v.baseSalary) : null } : rest;
}

export function HrmContractPanel({
  employeeId,
  rows,
  onChanged,
  readOnly = false,
  onStage,
  stagedCodes = [],
}: {
  employeeId: string;
  rows: HrmEmploymentContract[];
  onChanged: (rows: HrmEmploymentContract[]) => void;
  readOnly?: boolean;
  /** Có truyền: thao tác chỉ được xếp hàng, chưa gọi API cho tới khi xác nhận lưu. */
  onStage?: HrmStageChange;
  /** Số hợp đồng đã xếp hàng chờ lưu (kiểm trùng cùng với danh sách hiện có). */
  stagedCodes?: string[];
}) {
  const [action, setAction] = useState<HrmAction | null>(null);
  const { can } = useHrmPermissions();
  const canSetSalary = can('hrm.salary.manage');
  const [loading, setLoading] = useState(false);
  const [contracts, setContracts] = useState<HrmEmploymentContract[]>(rows || []);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  useEffect(() => {
    if (rows && rows.length > 0) {
      setContracts(rows);
    }
  }, [rows]);

  const refresh = useCallback(async () => {
    if (!employeeId) return;
    try {
      setLoading(true);
      const res = await hrmFetch<{ data: HrmEmploymentContract[] }>(
        `/employees/${employeeId}/contracts`,
      );
      const data = res.data || [];
      setContracts(data);
      onChangedRef.current?.(data);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const command = async (
    path: string,
    method: string,
    body: unknown,
    label = 'Cập nhật hợp đồng',
    contractCode?: string,
  ) => {
    const run = async () => {
      await hrmFetch(path, { method, body: JSON.stringify(body) });
    };
    if (onStage) {
      onStage({ label, run, contractCode });
      return;
    }
    await run();
    await refresh();
  };
  // Báo trùng ngay trong hộp thoại thay vì chờ máy chủ từ chối lúc lưu.
  const assertCodeFree = (code: string, selfId?: string) => {
    const normalized = code.trim().toLowerCase();
    if (!normalized) return;
    const clash =
      contracts.some(
        (c) => c.id !== selfId && c.contractCode.trim().toLowerCase() === normalized,
      ) || stagedCodes.some((c) => c.trim().toLowerCase() === normalized);
    if (clash)
      throw new Error(
        `Số hợp đồng "${code.trim()}" đã tồn tại. Nhập số khác để tiếp tục.`,
      );
  };
  const done = (message: string) =>
    toast.success(onStage ? STAGED_NOTICE : message);

  const createContract = (row?: HrmEmploymentContract) =>
    setAction({
      title: row ? 'Cập nhật hợp đồng' : 'Thêm hợp đồng lao động',
      columns: 2,
      fields: fields(row, canSetSalary),
      submit: async (v) => {
        assertCodeFree(v['contractCode'] ?? '', row?.id);
        await command(
          row ? `/contracts/${row.id}` : `/employees/${employeeId}/contracts`,
          row ? 'PATCH' : 'POST',
          {
            ...payload(v, canSetSalary),
            status: 'ACTIVE',
            ...(row ? { expectedUpdatedAt: row.updatedAt } : {}),
          },
          `${row ? 'Cập nhật' : 'Thêm'} hợp đồng ${v['contractCode']?.trim()}`,
          v['contractCode']?.trim(),
        );
        done(row ? 'Đã cập nhật hợp đồng' : 'Đã tạo hợp đồng lao động mới');
      },
    });

  /** Lập phụ lục (hoặc sửa phụ lục nháp): form gọn theo "Thay đổi gì". */
  const [amending, setAmending] = useState<{ parent: HrmEmploymentContract; draft?: HrmEmploymentContract } | null>(null);
  const submitAmendment = async (body: Record<string, unknown>, sign: boolean) => {
    if (!amending) return;
    const code = typeof body['contractCode'] === 'string' ? body['contractCode'] : undefined;
    if (code) assertCodeFree(code, amending.draft?.id);
    const { parent, draft } = amending;
    if (draft) {
      await command(`/contracts/${draft.id}`, 'PATCH', { ...body, expectedUpdatedAt: draft.updatedAt }, `Sửa phụ lục ${draft.contractCode}`);
      if (sign) {
        // Bản nháp vừa sửa có phiên bản mới: ký bằng phiên bản đọc lại.
        const fresh = await hrmFetch<{ data: HrmEmploymentContract[] }>(`/employees/${employeeId}/contracts`).catch(() => null);
        const latest = fresh?.data.find((c) => c.id === draft.id) ?? draft;
        await command(`/contracts/${draft.id}/activate`, 'POST', { expectedUpdatedAt: latest.updatedAt }, `Ký phụ lục ${draft.contractCode}`);
      }
    } else {
      await command(
        `/contracts/${parent.id}/amendments`,
        'POST',
        { ...body, status: sign ? 'ACTIVE' : 'DRAFT', expectedUpdatedAt: parent.updatedAt },
        `Lập phụ lục ${code ?? `cho ${parent.contractCode}`}`,
        code,
      );
    }
    done(sign ? 'Đã ký phụ lục hợp đồng' : 'Đã lưu phụ lục nháp');
  };

  const cancelAmendment = (row: HrmEmploymentContract) =>
    setAction({
      title: `Huỷ phụ lục · ${row.contractCode}`,
      confirmTitle: row.status === 'ACTIVE' ? 'Huỷ phụ lục đã ký? Lương, phụ cấp, thời hạn quay về như trước khi ký.' : 'Huỷ phụ lục nháp?',
      fields: [{ key: 'reason', label: 'Lý do huỷ' }],
      submit: async (v) => {
        await command(`/contracts/${row.id}/cancel`, 'POST', { reason: v['reason'], expectedUpdatedAt: row.updatedAt }, `Huỷ phụ lục ${row.contractCode}`);
        done('Đã huỷ phụ lục');
      },
    });

  const terminate = (row: HrmEmploymentContract) =>
    setAction({
      title: `Ghi nhận chấm dứt hợp đồng · ${row.contractCode}`,
      confirmTitle: 'Xác nhận chấm dứt hợp đồng lao động này?',
      fields: [
        { key: 'effectiveDate', label: 'Ngày chấm dứt hiệu lực', type: 'date', value: todayIso() },
        { key: 'reason', label: 'Lý do chấm dứt' },
        { key: 'evidenceReference', label: 'Số / đường dẫn quyết định chấm dứt' },
      ],
      submit: async (v) => {
        await command(`/contracts/${row.id}/terminate`, 'POST', {
          ...v,
          expectedUpdatedAt: row.updatedAt,
        });
        done('Đã ghi nhận chấm dứt hợp đồng');
      },
    });

  const groups = groupContracts(contracts);
  const statusBadge = (status: string, amendment = false) => {
    const meta = statusLabels[status] || { label: status, className: 'bg-slate-100 text-slate-600 border-slate-200' };
    const label = amendment ? (HRM_AMENDMENT_STATUS_LABELS[status] ?? meta.label) : meta.label;
    return (
      <span className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[12px] font-semibold ${meta.className}`}>
        {label}
      </span>
    );
  };
  const draftActions = (r: HrmEmploymentContract, isAmendment: boolean) => (
    <>
      <Button
        permission="hrm.contract.manage"
        size="xs"
        variant="outline"
        className="h-6 px-2 text-[13px]"
        onClick={() => (isAmendment ? setAmending({ parent: contracts.find((c) => c.id === r.parentContractId) ?? r, draft: r }) : createContract(r))}
      >
        Sửa
      </Button>
      <Popconfirm
        title={isAmendment ? 'Ký phụ lục này? Thay đổi lương, phụ cấp, thời hạn có hiệu lực từ ngày hiệu lực.' : 'Ban hành hợp đồng lao động này?'}
        okText={isAmendment ? 'Ký' : 'Ban hành'}
        onConfirm={async () => {
          try {
            await command(`/contracts/${r.id}/activate`, 'POST', { expectedUpdatedAt: r.updatedAt }, `${isAmendment ? 'Ký phụ lục' : 'Ban hành hợp đồng'} ${r.contractCode}`);
            done(isAmendment ? 'Đã ký phụ lục' : 'Đã ban hành hợp đồng thành công');
          } catch (e) {
            toast.error(e instanceof Error ? e.message : 'Không thể ban hành');
          }
        }}
      >
        <Button permission="hrm.contract.manage" size="xs" className="h-6 bg-emerald-600 px-2 text-[13px] text-white hover:bg-emerald-700">
          {isAmendment ? 'Ký' : 'Ban hành'}
        </Button>
      </Popconfirm>
      {isAmendment ? (
        <Button permission="hrm.contract.manage" size="xs" variant="outline" className="h-6 px-2 text-[13px] text-slate-500" onClick={() => cancelAmendment(r)}>
          Huỷ
        </Button>
      ) : (
        <Popconfirm
          title="Xóa bản ghi hợp đồng nháp này?"
          okText="Xóa"
          onConfirm={async () => {
            try {
              await command(`/contracts/${r.id}`, 'DELETE', { expectedUpdatedAt: r.updatedAt }, `Xóa hợp đồng nháp ${r.contractCode}`);
              done('Đã xóa hợp đồng nháp');
            } catch (e) {
              toast.error(e instanceof Error ? e.message : 'Không thể xóa');
            }
          }}
        >
          <Button permission="hrm.contract.manage" size="xs" variant="outline" className="h-6 px-2 text-[13px] text-slate-500 hover:text-rose-600">
            Xóa
          </Button>
        </Popconfirm>
      )}
    </>
  );

  /** Phụ lục lồng dưới hợp đồng gốc: dòng thời gian gọn, mỗi phụ lục một dòng "cái gì: trước → sau". */
  const amendmentTimeline = (amendments: HrmEmploymentContract[]) =>
    amendments.length ? (
      <ol className="ml-3 space-y-1.5 border-l-2 border-blue-100 pl-3" aria-label="Phụ lục">
        {amendments.map((a) => {
          const lines = amendmentSummary(a.amendmentChanges, a.note);
          return (
            <li key={a.id} className={`text-[13px] ${a.status === 'CANCELLED' ? 'text-slate-400' : 'text-slate-700'}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold">{a.contractCode}</span>
                <span>từ {formatVnDate(a.effectiveFrom)}</span>
                {statusBadge(a.status, true)}
                {a.sourceDecisionId && <span className="rounded border border-indigo-200 bg-indigo-50 px-1.5 text-[12px] text-indigo-700">Theo quyết định</span>}
                {a.fileUrl && /^(\/[^/]|https?:\/\/)/.test(a.fileUrl) && (
                  <a href={a.fileUrl} target="_blank" rel="noreferrer" className="text-blue-700 underline">
                    Chứng từ
                  </a>
                )}
                {!readOnly && a.status === 'DRAFT' && draftActions(a, true)}
                {!readOnly && a.status === 'ACTIVE' && (
                  <Button permission="hrm.contract.manage" size="xs" variant="outline" className="h-6 px-2 text-[13px] text-slate-500" onClick={() => cancelAmendment(a)}>
                    Huỷ
                  </Button>
                )}
              </div>
              {lines.length > 0 && (
                <ul className={`mt-0.5 break-words text-[12px] ${a.status === 'CANCELLED' ? 'line-through' : 'text-slate-600'}`}>
                  {lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
              {a.status === 'CANCELLED' && a.cancelReason && <p className="text-[12px]">Lý do huỷ: {a.cancelReason}</p>}
            </li>
          );
        })}
      </ol>
    ) : null;

  const columns: DataGridColumn<(typeof groups)[number]>[] = [
    {
      key: 'code',
      title: 'Số hợp đồng',
      width: 160,
      sortValue: (g) => g.contract.contractCode,
      render: (g) => (
        <div>
          <span className="block font-mono font-semibold text-slate-900">{g.contract.contractCode}</span>
          {g.amendments.length > 0 && <span className="text-[12px] text-slate-500">{g.amendments.length} phụ lục</span>}
        </div>
      ),
    },
    {
      key: 'type',
      title: 'Loại',
      width: 140,
      sortValue: (g) => contractTypeLabels[g.contract.contractType] || g.contract.contractType,
    },
    { key: 'sign', title: 'Ngày ký', width: 100, sortValue: (g) => g.contract.signDate ?? '', render: (g) => formatVnDate(g.contract.signDate) },
    {
      key: 'term',
      title: 'Hiệu lực',
      width: 190,
      sortValue: (g) => g.contract.effectiveFrom,
      render: (g) => `${formatVnDate(g.contract.effectiveFrom)} – ${g.contract.effectiveTo ? formatVnDate(g.contract.effectiveTo) : 'không thời hạn'}`,
    },
    {
      key: 'salary',
      title: 'Mức lương',
      width: 120,
      align: 'right',
      sortValue: (g) => g.contract.baseSalary ?? null,
      render: (g) => (g.contract.baseSalary != null ? Number(g.contract.baseSalary).toLocaleString('vi-VN') : '—'),
    },
    { key: 'status', title: 'Trạng thái', width: 120, sortValue: (g) => statusLabels[g.contract.status]?.label ?? g.contract.status, render: (g) => statusBadge(g.contract.status) },
    ...(!readOnly
      ? [
          {
            key: 'actions',
            title: 'Thao tác',
            width: 190,
            render: (g: (typeof groups)[number]) => {
              const r = g.contract;
              return (
                <div className="flex flex-wrap items-center gap-1">
                  {r.status === 'ACTIVE' && !r.parentContractId && (
                    <>
                      <Button
                        permission="hrm.contract.manage"
                        size="xs"
                        variant="outline"
                        className="h-6 px-2 text-[13px] text-blue-700 hover:bg-blue-50"
                        onClick={() => setAmending({ parent: r })}
                      >
                        Lập phụ lục
                      </Button>
                      <Button
                        permission="hrm.contract.manage"
                        size="xs"
                        variant="outline"
                        className="h-6 px-2 text-[13px] text-rose-700 hover:bg-rose-50"
                        onClick={() => terminate(r)}
                      >
                        Chấm dứt
                      </Button>
                    </>
                  )}
                  {r.status === 'DRAFT' && draftActions(r, Boolean(r.parentContractId))}
                </div>
              );
            },
          } satisfies DataGridColumn<(typeof groups)[number]>,
        ]
      : []),
  ];

  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-col justify-between gap-2 border-b border-slate-100 pb-3 sm:flex-row sm:items-center">
        <h3 className="flex items-center gap-1.5 text-[14px] font-bold uppercase tracking-wide text-slate-900">
          <FileText className="size-3.5 text-blue-600" />
          <span>Hợp đồng & phụ lục</span>
        </h3>
        {!readOnly && (
          <Button
            permission="hrm.employee.manage"
            size="sm"
            className="h-8 gap-1.5 bg-blue-700 text-[14px] font-semibold text-white shadow-xs hover:bg-blue-800"
            onClick={() => createContract()}
          >
            <Plus className="size-3.5" />
            <span>Thêm hợp đồng</span>
          </Button>
        )}
      </div>

      <DataGrid
        rows={groups}
        rowKey={(g) => g.contract.id}
        columns={columns}
        empty={loading ? 'Đang tải…' : 'Chưa có hợp đồng nào'}
        renderBelow={(g) => amendmentTimeline(g.amendments)}
      />

      {action && <HrmActionDialog action={action} onClose={() => setAction(null)} />}
      {amending && (
        <ContractAmendmentDialog
          parent={amending.parent}
          draft={amending.draft}
          today={todayIso()}
          onClose={() => setAmending(null)}
          onSubmit={submitAmendment}
        />
      )}
    </section>
  );
}
