'use client';
import { useState } from 'react';
import { ArrowDown, ArrowUp, Loader2, Trash2 } from 'lucide-react';
import {
  HRM_SALARY_COLUMN_KIND_LABELS,
  HRM_SALARY_COLUMN_KINDS,
  HRM_SALARY_COLUMN_SCOPE_LABELS,
  HRM_SALARY_COLUMN_SCOPES,
  HRM_SALARY_SYSTEM_SOURCE_LABELS,
  HRM_SALARY_SYSTEM_SOURCES,
  type HrmSalaryColumnConfig,
  type HrmSalaryColumnDef,
} from '@enterprise-platform/contracts-hrm';
import { VnNumberInput } from '@enterprise-platform/shared-ui';
import { salaryApi } from '../hrm-salary-api';
import { Button } from './button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';
import { Input } from './input';
import { InfoNote } from './settings-kit';
import { toast } from './toast';

const selectClass = 'h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-[13px] outline-none focus:border-blue-600';
const REF = /[A-Z][A-Z0-9_]*/g;

/** Từ khoá gợi ý từ tiêu đề: bỏ dấu, viết hoa, nối bằng gạch dưới. */
export function suggestColumnKey(title: string, taken: ReadonlySet<string>): string {
  const base =
    title
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[đĐ]/g, 'D')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 30) || 'COT';
  let key = /^[A-Z]/.test(base) ? base : `C_${base}`;
  for (let n = 2; taken.has(key); n++) key = `${key.replace(/_\d+$/, '')}_${n}`;
  return key;
}

function FormulaTester({ column, earlier }: { column: HrmSalaryColumnDef; earlier: readonly HrmSalaryColumnDef[] }) {
  const used = [...new Set((column.formula ?? '').match(REF) ?? [])].filter((k) => earlier.some((c) => c.key === k));
  const [sample, setSample] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ value: number | null; error: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const variables = Object.fromEntries(used.map((k) => [k, Number(sample[k] || 0)]));
      setResult((await salaryApi.testFormula(column.formula ?? '', variables)).data);
    } catch (e) {
      setResult({ value: null, error: e instanceof Error ? e.message : 'Không thử được công thức' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 rounded-md bg-slate-50 p-2" data-testid="formula-tester">
      <div className="flex flex-wrap items-end gap-2">
        {used.map((k) => (
          <label key={k} className="text-[11px] font-semibold text-slate-600">
            {k}
            <VnNumberInput
              aria-label={`Số mẫu ${k}`}
              value={sample[k] ?? ''}
              maxDecimals={2}
              onChange={(v) => setSample((s) => ({ ...s, [k]: v }))}
              placeholder="0"
              className="mt-0.5 block h-8 w-28 rounded border border-slate-300 px-2 text-xs"
            />
          </label>
        ))}
        <Button size="sm" variant="outline" className="h-8" disabled={busy || !column.formula?.trim()} onClick={() => void run()}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : 'Kiểm thử'}
        </Button>
      </div>
      {result ? (
        result.error ? (
          <p role="alert" className="text-[12px] text-red-700">{result.error}</p>
        ) : (
          <p className="text-[13px] font-semibold text-emerald-700">Kết quả: {result.value?.toLocaleString('vi-VN')}</p>
        )
      ) : null}
    </div>
  );
}

/** Cấu hình cột của bảng Mức lương nhân viên: tiêu đề, từ khoá, nhóm, cách tính (Tự nhập, Hệ thống, Công thức), thứ tự. */
export function SalaryColumnsDialog({
  config,
  payItems,
  onClose,
  onSaved,
}: {
  config: HrmSalaryColumnConfig;
  payItems: readonly { id: string; name: string }[];
  onClose: () => void;
  onSaved: (config: HrmSalaryColumnConfig) => void;
}) {
  const [cols, setCols] = useState<HrmSalaryColumnDef[]>(() => config.columns.map((c) => ({ ...c })));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [testing, setTesting] = useState<number | null>(null);
  const patch = (i: number, p: Partial<HrmSalaryColumnDef>) => setCols((list) => list.map((c, n) => (n === i ? { ...c, ...p } : c)));
  const move = (i: number, d: -1 | 1) =>
    setCols((list) => {
      const j = i + d;
      if (j < 0 || j >= list.length) return list;
      const next = [...list];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const usedItems = new Set(cols.map((c) => c.payItemId).filter(Boolean));
  const freeItems = payItems.filter((p) => !usedItems.has(p.id));
  const keys = () => new Set(cols.map((c) => c.key));
  const add = (def: Partial<HrmSalaryColumnDef> & { title: string }) =>
    setCols((list) => [
      ...list,
      { key: suggestColumnKey(def.title, keys()), group: 'Khác', scope: 'EMPLOYEE', kind: 'FORMULA', source: null, payItemId: null, formula: null, ...def },
    ]);

  async function save() {
    setSaving(true);
    setError('');
    try {
      const { data } = await salaryApi.saveColumns(cols);
      toast.success('Đã lưu cấu hình cột');
      onSaved(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không lưu được cấu hình cột');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[92dvh] max-w-4xl space-y-3 overflow-y-auto bg-white p-4 sm:p-5">
        <DialogHeader>
          <DialogTitle>Cấu hình cột</DialogTitle>
        </DialogHeader>
        <ol className="space-y-2" data-testid="column-list">
          {cols.map((c, i) => (
            <li key={`${i}-${c.key}`} className="space-y-2 rounded-lg border border-slate-200 p-2.5">
              <div className="grid grid-cols-2 gap-2 md:grid-cols-12">
                <label className="col-span-2 text-[11px] font-semibold text-slate-600 md:col-span-3">
                  Tiêu đề
                  <Input aria-label={`Tiêu đề cột ${i + 1}`} value={c.title} onChange={(e) => patch(i, { title: e.target.value })} className="mt-0.5 h-9 text-[13px]" />
                </label>
                <label className="col-span-1 text-[11px] font-semibold text-slate-600 md:col-span-2">
                  Từ khoá
                  <Input aria-label={`Từ khoá cột ${i + 1}`} value={c.key} onChange={(e) => patch(i, { key: e.target.value.toUpperCase() })} className="mt-0.5 h-9 font-mono text-[12px]" />
                </label>
                <label className="col-span-1 text-[11px] font-semibold text-slate-600 md:col-span-2">
                  Nhóm
                  <Input aria-label={`Nhóm cột ${i + 1}`} value={c.group} onChange={(e) => patch(i, { group: e.target.value })} className="mt-0.5 h-9 text-[13px]" />
                </label>
                <label className="col-span-1 text-[11px] font-semibold text-slate-600 md:col-span-2">
                  Cách tính
                  <select
                    aria-label={`Cách tính cột ${i + 1}`}
                    className={`${selectClass} mt-0.5`}
                    value={c.kind}
                    onChange={(e) => {
                      const kind = e.target.value as HrmSalaryColumnDef['kind'];
                      patch(i, { kind, source: kind === 'SYSTEM' ? 'BASE_SALARY' : null, payItemId: null, formula: kind === 'FORMULA' ? (c.formula ?? '') : null, scope: kind === 'SYSTEM' ? 'EMPLOYEE' : c.scope });
                    }}
                  >
                    {HRM_SALARY_COLUMN_KINDS.map((k) => (
                      <option key={k} value={k}>{HRM_SALARY_COLUMN_KIND_LABELS[k]}</option>
                    ))}
                  </select>
                </label>
                <label className="col-span-1 text-[11px] font-semibold text-slate-600 md:col-span-2">
                  Phạm vi
                  <select aria-label={`Phạm vi cột ${i + 1}`} className={`${selectClass} mt-0.5`} value={c.scope} disabled={c.kind === 'SYSTEM'} onChange={(e) => patch(i, { scope: e.target.value as HrmSalaryColumnDef['scope'] })}>
                    {HRM_SALARY_COLUMN_SCOPES.map((s) => (
                      <option key={s} value={s}>{HRM_SALARY_COLUMN_SCOPE_LABELS[s]}</option>
                    ))}
                  </select>
                </label>
                <div className="col-span-1 flex items-end justify-end gap-1 md:col-span-1">
                  <Button size="icon-sm" variant="outline" aria-label={`Đưa cột ${i + 1} lên`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                  <Button size="icon-sm" variant="outline" aria-label={`Đưa cột ${i + 1} xuống`} disabled={i === cols.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
                  <Button size="icon-sm" variant="outline" aria-label={`Xoá cột ${i + 1}`} onClick={() => setCols((l) => l.filter((_, n) => n !== i))}><Trash2 /></Button>
                </div>
              </div>
              {c.kind === 'SYSTEM' ? (
                <select aria-label={`Dữ liệu hệ thống cột ${i + 1}`} className={selectClass} value={c.source ?? 'BASE_SALARY'} onChange={(e) => patch(i, { source: e.target.value as HrmSalaryColumnDef['source'] })}>
                  {HRM_SALARY_SYSTEM_SOURCES.map((s) => (
                    <option key={s} value={s}>{HRM_SALARY_SYSTEM_SOURCE_LABELS[s]}</option>
                  ))}
                </select>
              ) : null}
              {c.kind === 'INPUT' && c.scope === 'EMPLOYEE' ? (
                <select aria-label={`Khoản của cột ${i + 1}`} className={selectClass} value={c.payItemId ?? ''} onChange={(e) => patch(i, { payItemId: e.target.value || null })}>
                  <option value="">Chọn khoản phụ cấp...</option>
                  {payItems.filter((p) => p.id === c.payItemId || !usedItems.has(p.id)).map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              ) : null}
              {c.kind === 'FORMULA' ? (
                <div className="space-y-1.5">
                  <Input aria-label={`Công thức cột ${i + 1}`} value={c.formula ?? ''} onChange={(e) => patch(i, { formula: e.target.value.toUpperCase() })} placeholder="LUONG_CO_BAN + TONG_PHU_CAP" className="h-9 font-mono text-[12px]" />
                  <button type="button" className="text-[12px] font-semibold text-blue-700 hover:underline" onClick={() => setTesting(testing === i ? null : i)}>
                    {testing === i ? 'Ẩn kiểm thử' : 'Kiểm thử công thức'}
                  </button>
                  {testing === i ? <FormulaTester column={c} earlier={cols.slice(0, i)} /> : null}
                </div>
              ) : null}
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" className="h-8" onClick={() => add({ title: 'Cột công thức', kind: 'FORMULA', formula: '' })}>
            Thêm cột công thức
          </Button>
          {freeItems.length ? (
            <select
              aria-label="Thêm cột phụ cấp"
              className={`${selectClass} !w-56`}
              value=""
              onChange={(e) => {
                const item = freeItems.find((p) => p.id === e.target.value);
                if (item) add({ title: item.name, group: 'Phụ cấp', kind: 'INPUT', payItemId: item.id });
              }}
            >
              <option value="">Thêm phụ cấp...</option>
              {freeItems.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          ) : null}
        </div>
        {error ? (
          <InfoNote tone="red" role="alert">
            {error}
          </InfoNote>
        ) : null}
        <div className="flex justify-end gap-2 border-t pt-3">
          <Button size="sm" variant="outline" className="h-9 text-[14px]" onClick={onClose} disabled={saving}>
            Huỷ
          </Button>
          <Button size="sm" className="h-9 bg-blue-600 text-[14px] font-semibold text-white hover:bg-blue-700" disabled={saving} onClick={() => void save()}>
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : 'Lưu thay đổi'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
