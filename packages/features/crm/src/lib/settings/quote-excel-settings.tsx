'use client';

import { quoteExcelProblem, type QuoteExcelSettings, type QuoteExcelTemplate } from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { FileSpreadsheet, Pencil, Plus, Star } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { errorMessage, getQuoteExcelSettings, saveQuoteExcelSettings } from '../crm-api';
import { AddExcelStandard, ExcelLibrary } from './quote-excel-library';
import type { QuoteExcelStandard } from '../quotes/quote-excel-library';
import { ExcelMapper } from '../quotes/quote-excel-mapper';
import { layoutFromGrid, readSheetGrids, type SheetGrid } from '../quotes/quote-excel-layout';
import styles from '../quotes/quote-excel.module.scss';
import form from '../sales.module.scss';
import { Card } from '../ui';

export function QuoteExcelPanel() {
  const [config, setConfig] = useState<QuoteExcelSettings>();
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<QuoteExcelTemplate | 'new'>();
  const [adding, setAdding] = useState<QuoteExcelStandard>();
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setError('');
    try { setConfig(await getQuoteExcelSettings()); }
    catch (e) { setError(errorMessage(e, 'Không tải được mẫu Excel.')); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function save(item: QuoteExcelTemplate) {
    if (!config || busy) return;
    if (adding && config.templates.some((t) => t.id === item.id)) {
      setError('Trùng mã mẫu. Hãy mở lại mẫu từ thư viện.');
      return;
    }
    const templates = config.templates.map((t) => t.id === item.id ? item : item.isDefault ? { ...t, isDefault: false } : t);
    if (!templates.some((t) => t.id === item.id)) templates.push(item);
    setBusy(true);
    try {
      const updated = await saveQuoteExcelSettings({ version: config.version, templates });
      setConfig(updated);
      setError('');
      setEditing(undefined);
      setAdding(undefined);
      toast.success('Đã lưu cấu hình Excel của công ty.');
    } catch (e) {
      setError(errorMessage(e, 'Không lưu được cấu hình Excel.'));
    } finally { setBusy(false); }
  }

  return (
    <Card title="Mẫu Excel báo giá" icon={<FileSpreadsheet size={17} />} aria-label="Mẫu Excel báo giá"
      extra={<button type="button" className={form.buttonPrimary} disabled={!config || busy || config.templates.length >= 20}
        onClick={() => { setEditing('new'); setError(''); }}><Plus size={15} /> Thêm mẫu Excel</button>}>
      <div className={styles.panel}>
        <p>Chọn mẫu từ thư viện bên dưới hoặc bấm <strong>Thêm mẫu Excel</strong> để tải tệp riêng của công ty lên.</p>
        {error && <p role="alert" className={styles.alert}>{error} <button className={form.linkButton} onClick={load}>Tải lại</button></p>}
        {!config && !error && <small>Đang tải cấu hình…</small>}
        {config && !config.templates.length && <div className={styles.empty}>Chưa có mẫu riêng. CRM đang dùng mẫu <strong>Báo giá cơ bản</strong> với một đơn giá.</div>}
        {config?.templates.map((item) => (
          <div className={styles.line} key={item.id}>
            <div>
              <strong>{item.name}</strong>
              <small>Dữ liệu từ dòng {item.firstRow} · {Object.keys(item.columns).length} cột đã ghép ·
                {item.columns.labor === undefined ? ' Một đơn giá' : ' Vật tư và nhân công'}</small>
            </div>
            {item.isDefault ? <StatusPill tone="success">Mặc định</StatusPill> : item.active ? (
              <button type="button" className={form.linkButton} disabled={busy}
                onClick={() => void save({ ...item, isDefault: true })}><Star size={14} /> Đặt mặc định</button>
            ) : <StatusPill tone="neutral">Đã tắt</StatusPill>}
            <button type="button" className={form.linkButton} disabled={busy}
              onClick={() => { setEditing(item); setError(''); }}><Pencil size={14} /> Chỉnh sửa</button>
          </div>
        ))}
        {config && <ExcelLibrary config={config} busy={busy} choose={(standard) => { setAdding(standard); setError(''); }} />}
        {adding && config && <AddExcelStandard standard={adding} config={config} error={error} busy={busy}
          close={() => setAdding(undefined)} save={save} />}
        {editing && config && <ExcelDialog item={editing} busy={busy} error={error} first={!config.templates.length}
          close={() => { setEditing(undefined); setError(''); }} save={save} />}
      </div>
    </Card>
  );
}

function ExcelDialog({ item, busy, error, first, close, save }: {
  item: QuoteExcelTemplate | 'new'; busy: boolean; error: string; first: boolean;
  close: () => void; save: (value: QuoteExcelTemplate) => Promise<void>;
}) {
  const [draft, setDraft] = useState(item === 'new' ? undefined : item);
  const [grids, setGrids] = useState<SheetGrid[]>([]);
  const [grid, setGrid] = useState<SheetGrid>();
  const [problem, setProblem] = useState('');
  const [loading, setLoading] = useState(false);
  function pick(next: SheetGrid) {
    setGrid(next);
    setProblem(next.error ?? '');
    if (next.error) return;
    const mapped = layoutFromGrid(next);
    setDraft({
      ...mapped, id: draft?.id ?? crypto.randomUUID(), name: draft?.name ?? next.name,
      heading: draft?.heading ?? (mapped.headerRow > 1 ? '{bao_gia} · {khach_hang}' : ''),
      footer: draft?.footer ?? '', active: draft?.active ?? true, isDefault: draft?.isDefault ?? first,
    });
  }
  async function upload(file: File) {
    setLoading(true);
    setProblem('');
    setGrid(undefined);
    setGrids([]);
    try {
      const list = await readSheetGrids(file);
      setGrids(list);
      if (list.length === 1) pick(list[0]);
    } catch (e) { setProblem(errorMessage(e, 'Không đọc được tệp mẫu.')); }
    finally { setLoading(false); }
  }
  return (
    <CrmDialog open extraWide title={item === 'new' ? 'Thêm mẫu Excel' : 'Chỉnh sửa mẫu Excel'}
      submitLabel="Lưu mẫu" onClose={close} onSubmit={() => { if (draft) void save(draft); }}
      submitting={busy} dirty={!!draft && draft !== item} error={problem || error}
      submitDisabled={loading || !!problem || !draft || (!!grids.length && !grid) || !!quoteExcelProblem(draft)}>
      <div className={styles.panel}>
        <div className={styles.upload}>
          <strong>{item === 'new' ? 'Tải tệp mẫu của công ty' : 'Thay tệp mẫu (nếu cần)'}</strong>
          <input type="file" accept=".xlsx" disabled={busy || loading} aria-label="Tệp Excel mẫu" onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
            e.target.value = '';
          }} />
          <small>.xlsx tối đa 5 MB. Chỉ lưu vùng tiêu đề, vị trí cột và nội dung anh/chị khai báo. Dữ liệu mẫu bên dưới chỉ dùng để xem trước.</small>
        </div>
        {loading && <small>Đang đọc tệp…</small>}
        {grids.length > 1 && <Field label="Trang tính mẫu" required>
          <SearchableSelect value={grid?.name ?? ''} placeholder="Chọn trang tính có bảng chi tiết"
            options={grids.map((s) => ({ label: s.name, value: s.name }))}
            onChange={(v) => { const next = grids.find((s) => s.name === v); if (next) pick(next); }} />
        </Field>}
        {draft && !problem && (!grids.length || grid) && <>
          <div className={styles.row}>
            <Field label="Tên mẫu Excel" required>
              <input className={form.input} maxLength={100} value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Field>
            <div className={styles.line}>
              <label><input type="checkbox" checked={draft.active} disabled={draft.isDefault}
                onChange={(e) => setDraft({ ...draft, active: e.target.checked })} /> Đang dùng</label>
              <label><input type="checkbox" checked={draft.isDefault}
                disabled={first || (item !== 'new' && item.isDefault)}
                onChange={(e) => setDraft({ ...draft, active: true, isDefault: e.target.checked })} /> Mặc định</label>
            </div>
          </div>
          <ExcelMapper grid={grid} value={draft} onChange={setDraft} />
          <div className={styles.fields}>
            <Field label="Đầu trang khi xuất" hint={'Tối đa ' + (draft.headerRow - 1) + ' dòng trước tiêu đề.'}>
              <textarea className={form.textarea} rows={3} disabled={draft.headerRow === 1 && !draft.heading}
                value={draft.heading} maxLength={2000} onChange={(e) => setDraft({ ...draft, heading: e.target.value })} />
            </Field>
            <Field label="Cuối trang khi xuất" hint="Hiển thị sau phần tổng cộng.">
              <textarea className={form.textarea} rows={3} value={draft.footer} maxLength={2000}
                onChange={(e) => setDraft({ ...draft, footer: e.target.value })} />
            </Field>
          </div>
          <small>{'Có thể dùng {khach_hang}, {bao_gia}, {ma}, {lan}, {ngay}. CRM dựng lại bảng, công thức và tổng tiền, không sao chép ảnh hoặc các trang khác.'}</small>
        </>}
      </div>
    </CrmDialog>
  );
}
