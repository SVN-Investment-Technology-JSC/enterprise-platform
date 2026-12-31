'use client';

import type { SaveSupplierRequest, Supplier } from '@enterprise-platform/contracts-inventory';
import { CloseGuard, toast } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createSupplier, loadSuppliers, updateSupplier } from '../inventory-api';
import { useInventoryPermissions } from '../inventory-permissions';
import { fold } from '../trade-items.model';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { DataTable, type DataColumn } from '../ui/data-table';
import { FillCard } from '../ui/fill-card';
import { FilterBar, FilterReset, FilterSearch, FilterSelect } from '../ui/filter-bar';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '../ui/sheet';
import { Textarea } from '../ui/textarea';

const STATUS_OPTIONS = [
  { value: 'active', label: 'Đang dùng' },
  { value: 'inactive', label: 'Đã ngừng' },
  { value: 'all', label: 'Tất cả' },
];

interface Draft {
  code: string;
  name: string;
  taxCode: string;
  contactName: string;
  phone: string;
  email: string;
  address: string;
  note: string;
  isActive: boolean;
}

const draftOf = (supplier?: Supplier, suggestedCode = ''): Draft => ({
  code: supplier?.code ?? suggestedCode,
  name: supplier?.name ?? '',
  taxCode: supplier?.taxCode ?? '',
  contactName: supplier?.contactName ?? '',
  phone: supplier?.phone ?? '',
  email: supplier?.email ?? '',
  address: supplier?.address ?? '',
  note: supplier?.note ?? '',
  isActive: supplier?.isActive ?? true,
});

/** Mã tự cấp kế tiếp, tính từ danh sách đã tải (server vẫn kiểm trùng khi lưu). */
export function nextSupplierCode(rows: readonly Supplier[]): string {
  let max = 0;
  for (const row of rows) {
    const match = /^NCC-(\d+)$/.exec(row.code);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `NCC-${String(max + 1).padStart(6, '0')}`;
}

function ViewField({ label, value }: { readonly label: string; readonly value?: string | null }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs font-semibold text-slate-500">{label}</dt>
      <dd className="m-0 whitespace-pre-wrap break-words text-sm text-slate-800">{value || '—'}</dd>
    </div>
  );
}

function SupplierDrawer({
  supplier,
  suggestedCode,
  canEdit,
  onClose,
  onSaved,
}: {
  readonly supplier?: Supplier;
  readonly suggestedCode: string;
  readonly canEdit: boolean;
  readonly onClose: () => void;
  readonly onSaved: () => Promise<void> | void;
}) {
  const [current, setCurrent] = useState<Supplier | undefined>(supplier);
  const [mode, setMode] = useState<'view' | 'edit'>(supplier ? 'view' : 'edit');
  const baseline = useMemo(() => draftOf(current, suggestedCode), [current, suggestedCode]);
  const [draft, setDraft] = useState<Draft>(baseline);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const editing = mode === 'edit';
  const dirty = editing && JSON.stringify(draft) !== JSON.stringify(baseline);
  const change = (patch: Partial<Draft>) => setDraft((value) => ({ ...value, ...patch }));
  const text = (value: string) => value.trim() || null;

  const startEdit = () => {
    setDraft(draftOf(current, suggestedCode));
    setError(undefined);
    setMode('edit');
  };
  const cancelEdit = () => {
    if (!current) {
      onClose();
      return;
    }
    setDraft(draftOf(current, suggestedCode));
    setError(undefined);
    setMode('view');
  };

  const submit = async () => {
    if (!draft.name.trim()) {
      setError('Nhập tên nhà cung cấp.');
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const body: SaveSupplierRequest = {
        ...(current ? {} : draft.code.trim() ? { code: draft.code.trim() } : {}),
        name: draft.name.trim(),
        taxCode: text(draft.taxCode),
        contactName: text(draft.contactName),
        phone: text(draft.phone),
        email: text(draft.email),
        address: text(draft.address),
        note: text(draft.note),
        isActive: draft.isActive,
      };
      const saved = current ? await updateSupplier(current.id, body) : await createSupplier(body);
      toast.success(current ? `Đã lưu nhà cung cấp ${saved.code}.` : `Đã thêm nhà cung cấp ${saved.code}.`);
      await onSaved();
      if (current) {
        setCurrent(saved);
        setDraft(draftOf(saved, suggestedCode));
        setMode('view');
      } else {
        onClose();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được nhà cung cấp.');
    } finally {
      setSaving(false);
    }
  };

  const title = current ? (editing ? `Sửa nhà cung cấp ${current.code}` : current.name) : 'Thêm nhà cung cấp';

  return (
    <Sheet onEscape={saving ? undefined : onClose}>
      <SheetContent className="max-w-[560px]" aria-label={current ? `Nhà cung cấp ${current.code}` : 'Thêm nhà cung cấp'}>
        <SheetHeader>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            {current ? <span className="font-mono text-xs font-bold text-slate-500">{current.code}</span> : null}
            <SheetTitle className="m-0 break-words text-lg font-bold text-slate-900">{title}</SheetTitle>
            {current && !editing ? (
              <div>
                <Badge className="whitespace-nowrap font-bold" style={current.isActive ? { background: '#f0fdf4', color: '#15803d', border: '1px solid #bbf7d0' } : { background: '#f1f5f9', color: '#64748b', border: '1px solid #e2e8f0' }}>
                  {current.isActive ? 'Đang dùng' : 'Đã ngừng'}
                </Badge>
              </div>
            ) : null}
          </div>
          <CloseGuard dirty={dirty} busy={saving} onClose={onClose}>
            <Button type="button" variant="outline" size="sm" disabled={saving}>Đóng</Button>
          </CloseGuard>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-3 bg-white">
          {editing ? (
            <>
              <div className="grid gap-3 md:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="sup-code">Mã</Label>
                  <Input id="sup-code" value={draft.code} disabled={saving || Boolean(current)} onChange={(event) => change({ code: event.target.value })} />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="sup-name">Tên nhà cung cấp</Label>
                  <Input id="sup-name" value={draft.name} disabled={saving} onChange={(event) => change({ name: event.target.value })} />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="sup-tax">Mã số thuế</Label>
                  <Input id="sup-tax" value={draft.taxCode} disabled={saving} onChange={(event) => change({ taxCode: event.target.value })} />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="sup-contact">Người liên hệ</Label>
                  <Input id="sup-contact" value={draft.contactName} disabled={saving} onChange={(event) => change({ contactName: event.target.value })} />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="sup-phone">Điện thoại</Label>
                  <Input id="sup-phone" value={draft.phone} disabled={saving} onChange={(event) => change({ phone: event.target.value })} />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="sup-email">Email</Label>
                  <Input id="sup-email" value={draft.email} disabled={saving} onChange={(event) => change({ email: event.target.value })} />
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="sup-address">Địa chỉ</Label>
                <Textarea id="sup-address" rows={2} value={draft.address} disabled={saving} onChange={(event) => change({ address: event.target.value })} />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="sup-note">Ghi chú</Label>
                <Textarea id="sup-note" rows={2} value={draft.note} disabled={saving} onChange={(event) => change({ note: event.target.value })} />
              </div>
              {current ? (
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={draft.isActive} disabled={saving} onChange={(event) => change({ isActive: event.target.checked })} />
                  Đang dùng (bỏ chọn để ngừng, không chọn được khi lập đơn mua mới)
                </label>
              ) : null}
              {error ? <p role="alert" className="m-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">{error}</p> : null}
            </>
          ) : current ? (
            <dl className="m-0 grid gap-3 md:grid-cols-2">
              <ViewField label="Mã" value={current.code} />
              <ViewField label="Tên nhà cung cấp" value={current.name} />
              <ViewField label="Mã số thuế" value={current.taxCode} />
              <ViewField label="Người liên hệ" value={current.contactName} />
              <ViewField label="Điện thoại" value={current.phone} />
              <ViewField label="Email" value={current.email} />
              <div className="md:col-span-2"><ViewField label="Địa chỉ" value={current.address} /></div>
              <div className="md:col-span-2"><ViewField label="Ghi chú" value={current.note} /></div>
            </dl>
          ) : null}
        </SheetBody>
        <SheetFooter className="justify-end">
          {editing ? (
            <>
              <CloseGuard dirty={dirty} busy={saving} onClose={cancelEdit}>
                <Button type="button" variant="outline" disabled={saving}>Huỷ</Button>
              </CloseGuard>
              <Button type="button" onClick={submit} disabled={saving} className="min-w-28">{saving ? 'Đang lưu…' : 'Lưu'}</Button>
            </>
          ) : canEdit ? (
            <Button type="button" onClick={startEdit}>Chỉnh sửa</Button>
          ) : null}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/** Danh mục nhà cung cấp của Kho: thêm, sửa, ngừng dùng. */
export function SuppliersPage() {
  const { canManage, canWriteTransactions } = useInventoryPermissions();
  const canWrite = canWriteTransactions || canManage;
  const [rows, setRows] = useState<Supplier[]>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'active' | 'inactive' | 'all'>('active');
  const [editing, setEditing] = useState<'new' | Supplier>();

  const reload = useCallback(async () => {
    try {
      setRows(await loadSuppliers({ status: 'all' }));
      setError(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không đọc được danh sách nhà cung cấp.');
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const filtered = useMemo(() => {
    const needle = fold(query.trim());
    return (rows ?? []).filter((row) => {
      if (status === 'active' && !row.isActive) return false;
      if (status === 'inactive' && row.isActive) return false;
      return !needle || [row.code, row.name, row.taxCode ?? '', row.contactName ?? '', row.phone ?? ''].some((value) => fold(value).includes(needle));
    });
  }, [rows, query, status]);

  const columns = useMemo<DataColumn<Supplier>[]>(
    () => [
      { key: 'code', header: 'Mã', width: 130, minWidth: 110, sortValue: (row) => row.code, render: (row) => <span className="font-mono text-sm font-semibold text-slate-800">{row.code}</span> },
      { key: 'name', header: 'Tên nhà cung cấp', width: 280, minWidth: 160, sortValue: (row) => row.name, render: (row) => <span className="break-words text-sm text-slate-800">{row.name}</span> },
      { key: 'taxCode', header: 'Mã số thuế', width: 130, minWidth: 100, sortValue: (row) => row.taxCode ?? '', render: (row) => row.taxCode || '—' },
      { key: 'contact', header: 'Liên hệ', width: 200, minWidth: 120, sortValue: (row) => row.contactName ?? '', render: (row) => <span className="break-words">{[row.contactName, row.phone].filter(Boolean).join(' · ') || '—'}</span> },
      { key: 'email', header: 'Email', width: 200, minWidth: 120, sortValue: (row) => row.email ?? '', render: (row) => <span className="break-words">{row.email || '—'}</span> },
      {
        key: 'status',
        header: 'Trạng thái',
        width: 120,
        minWidth: 100,
        sortValue: (row) => (row.isActive ? 0 : 1),
        render: (row) => (
          <Badge className="whitespace-nowrap font-bold" style={row.isActive ? { background: '#f0fdf4', color: '#15803d', border: '1px solid #bbf7d0' } : { background: '#f1f5f9', color: '#64748b', border: '1px solid #e2e8f0' }}>
            {row.isActive ? 'Đang dùng' : 'Đã ngừng'}
          </Badge>
        ),
      },
    ],
    [],
  );

  return (
    <section className="flex flex-col gap-3">
      <FillCard>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-3 pb-3">
          <h2 className="m-0 text-base font-bold text-slate-900">Nhà cung cấp</h2>
          {canWrite ? (
            <Button type="button" onClick={() => setEditing('new')}>
              Thêm nhà cung cấp
            </Button>
          ) : null}
        </div>
        <FilterBar className="border-t">
          <FilterSearch value={query} onChange={setQuery} placeholder="Tìm mã, tên, mã số thuế, liên hệ…" aria-label="Tìm nhà cung cấp" />
          <FilterSelect aria-label="Trạng thái nhà cung cấp" value={status} options={STATUS_OPTIONS} onChange={(value) => setStatus((value || 'active') as 'active' | 'inactive' | 'all')} className="w-[160px]" />
          {query.trim() || status !== 'active' ? <FilterReset onClick={() => { setQuery(''); setStatus('active'); }} /> : null}
        </FilterBar>
        {error ? <p role="alert" className="m-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">{error}</p> : null}
        <DataTable<Supplier>
          tableId="inventory.suppliers"
          aria-label="Danh sách nhà cung cấp"
          columns={columns}
          rows={filtered}
          rowKey={(row) => row.id}
          onRowClick={(row) => setEditing(row)}
          loading={!rows && !error}
          className="min-h-0 flex-1"
          pagination={{ defaultPageSize: 20 }}
          empty={rows && rows.length === 0 ? 'Chưa có nhà cung cấp nào. Thêm nhà cung cấp trước khi lập đơn mua.' : 'Không có nhà cung cấp khớp bộ lọc.'}
        />
      </FillCard>
      {editing ? <SupplierDrawer supplier={editing === 'new' ? undefined : editing} suggestedCode={nextSupplierCode(rows ?? [])} canEdit={canWrite} onClose={() => setEditing(undefined)} onSaved={reload} /> : null}
    </section>
  );
}
