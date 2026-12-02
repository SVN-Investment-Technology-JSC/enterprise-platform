'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { HrmCompOffBalanceRow } from '@enterprise-platform/contracts-hrm';
import { compOffApi } from '../../hrm-comp-off-api';
import { hrmEmployeeOptions, type EmployeeOption } from '../../hrm-api';
import { formatCompDate, formatCompNumber } from '../../comp-off-model';
import { downloadXlsx } from '../../hrm-xlsx';
import { normalizeSearchText } from '../../hrm-employee-view';
import { useHrmPermissions } from '../../hrm-permissions';
import { Button } from '../button';
import { Input } from '../input';
import { toast } from '../toast';
import { CompOffAdjustDialog } from './comp-off-adjust-dialog';
import { CompOffImportDialog } from './comp-off-import-dialog';
import { CompOffLedgerSheet } from './comp-off-ledger-sheet';
import { EmptyRow, errorText, Notice, TableShell, td, tdRight, th, thRight } from './comp-off-kit';

/** Số dư quỹ nghỉ bù theo nhân viên; mở sổ giao dịch, điều chỉnh tay và chạy hết hạn lô (theo quyền). */
export function CompOffBalancesPanel() {
  const { can } = useHrmPermissions();
  const canAdjust = can('hrm.comp_off.adjust');
  const [rows, setRows] = useState<HrmCompOffBalanceRow[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [ledger, setLedger] = useState<{ id: string; label: string } | null>(null);
  const [adjusting, setAdjusting] = useState<{ employeeId?: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [expiring, setExpiring] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      setRows(await compOffApi.balances());
    } catch (e) {
      setError(errorText(e, 'Không tải được số dư quỹ nghỉ bù'));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!canAdjust) return;
    hrmEmployeeOptions().then(setEmployees).catch(() => setEmployees([]));
  }, [canAdjust]);

  const shown = useMemo(() => {
    const q = normalizeSearchText(query);
    return (rows ?? []).filter((r) => !q || normalizeSearchText(`${r.employeeCode ?? ''} ${r.employeeName ?? ''}`).includes(q));
  }, [rows, query]);

  // Cả quỹ dùng chung một ngày hạn: hiện một lần trên đầu bảng thay vì lặp ở từng dòng. Nhiều ngày khác nhau thì không hiện.
  const sharedExpiry = useMemo(() => {
    const dates = new Set((rows ?? []).flatMap((r) => (r.nextExpiry ? [r.nextExpiry.on] : [])));
    return dates.size === 1 ? [...dates][0] : null;
  }, [rows]);

  async function expire() {
    setExpiring(true);
    try {
      const result = await compOffApi.expire();
      toast.success(result.expired ? `Đã hết hạn ${result.expired} lô quỹ nghỉ bù.` : 'Không có lô nào quá hạn.');
      await load();
    } catch (e) {
      toast.error(errorText(e, 'Không chạy được hết hạn lô'));
    } finally {
      setExpiring(false);
    }
  }

  function exportExcel() {
    if (!shown.length) return;
    downloadXlsx(
      'Quy_Nghi_Bu.xlsx',
      [
        ['Mã nhân viên', 'Họ tên', 'Còn tồn', 'Đã nhận', 'Đã dùng', 'Đã điều chỉnh', 'Giữ chỗ'],
        ...shown.map((r) => [
          r.employeeCode ?? '',
          r.employeeName ?? r.employeeId,
          r.available,
          r.accrued,
          r.used,
          r.adjusted,
          r.reserved,
        ]),
      ],
      'QuyNghiBu',
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Tìm theo mã hoặc tên nhân viên"
          className="max-w-72"
          placeholder="Tìm theo mã hoặc tên nhân viên"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={exportExcel} disabled={shown.length === 0}>
            Xuất Excel
          </Button>
          {canAdjust ? (
            <>
              <Button variant="outline" onClick={() => setImporting(true)}>
                Import Excel
              </Button>
              <Button variant="outline" onClick={() => void expire()} disabled={expiring}>
                {expiring ? 'Đang chạy…' : 'Chạy hết hạn lô'}
              </Button>
              <Button onClick={() => setAdjusting({})}>Điều chỉnh quỹ</Button>
            </>
          ) : null}
        </div>
      </div>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {sharedExpiry ? (
        <p className="text-sm text-slate-600">
          Hạn dùng chung của quỹ nghỉ bù: <b className="text-slate-900">{formatCompDate(sharedExpiry)}</b>
        </p>
      ) : null}
      <TableShell label="Số dư quỹ nghỉ bù">
        <thead className="bg-slate-50">
          <tr>
            <th className={th}>Nhân viên</th>
            <th className={thRight}>Còn tồn</th>
            <th className={thRight}>Đã nhận</th>
            <th className={thRight}>Đã dùng</th>
            <th className={thRight}>Đã điều chỉnh</th>
            <th className={thRight}>Giữ chỗ</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows === null && !error ? <EmptyRow colSpan={6}>Đang tải…</EmptyRow> : null}
          {rows !== null && shown.length === 0 ? <EmptyRow colSpan={6}>Chưa có nhân viên nào phát sinh quỹ nghỉ bù.</EmptyRow> : null}
          {shown.map((r) => {
            const label = `${r.employeeCode ?? ''} ${r.employeeName ?? ''}`.trim() || r.employeeId;
            return (
              <tr
                key={r.employeeId}
                tabIndex={0}
                aria-label={`Xem sổ quỹ nghỉ bù của ${label}`}
                title="Bấm để xem sổ giao dịch"
                className="cursor-pointer hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none"
                onClick={() => setLedger({ id: r.employeeId, label })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setLedger({ id: r.employeeId, label });
                  }
                }}
              >
                <td className={td}>
                  <div className="font-semibold text-slate-900">{r.employeeName ?? r.employeeId}</div>
                </td>
                <td className={`${tdRight} font-bold text-[#021E73]`}>{formatCompNumber(r.available)}</td>
                <td className={tdRight}>{formatCompNumber(r.accrued)}</td>
                <td className={tdRight}>{formatCompNumber(r.used)}</td>
                <td className={tdRight}>{formatCompNumber(r.adjusted)}</td>
                <td className={tdRight}>{formatCompNumber(r.reserved)}</td>
              </tr>
            );
          })}
        </tbody>
      </TableShell>
      {ledger ? <CompOffLedgerSheet employee={ledger} onClose={() => setLedger(null)} onChanged={() => void load()} /> : null}
      {adjusting ? (
        <CompOffAdjustDialog
          employees={employees}
          employeeId={adjusting.employeeId}
          onClose={() => setAdjusting(null)}
          onDone={() => void load()}
        />
      ) : null}
      {importing ? (
        <CompOffImportDialog
          onClose={() => setImporting(false)}
          onDone={() => void load()}
        />
      ) : null}
    </div>
  );
}
