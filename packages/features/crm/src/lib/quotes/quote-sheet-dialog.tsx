'use client';

import {
  invalidSheetAmount, expectedSheetAmount, quoteExcelProblem, type QuoteExcelTemplate,
  quoteSheetLine,
  type QuoteDetail,
  type QuoteSheetRow,
  type QuoteChangesRequest,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { useState } from 'react';
import { CrmDialog } from '../components/crm-ui';
import { applyQuoteChanges } from '../crm-api';
import { layoutFromGrid } from './quote-excel-layout';
import { ExcelMapper } from './quote-excel-mapper';
import excel from './quote-excel.module.scss';
import { compareSheet, readGrid, readQuoteExcel, type Difference, type QuoteSheet } from './quote-sheet.model';
import styles from './quote-review.module.scss';

const fmt = (n: number) => n.toLocaleString('vi-VN', { maximumFractionDigits: 3 });
const cost = (r: QuoteSheetRow | null) => (r ? expectedSheetAmount(r) : 0);
const chosen = (row: Difference) => row.price || row.quantity || row.remove || row.add || row.acceptCode;

export function amountAfter(row: Difference) {
  if (row.remove) return 0;
  if (!row.original) return row.add ? cost(row.incoming) : 0;
  if (!row.incoming || (!row.quantity && !row.price)) return row.original.amount ?? cost(row.original);
  return expectedSheetAmount({
    ...(row.price ? row.incoming : row.original),
    quantity: row.quantity ? row.incoming.quantity : row.original.quantity,
  }, row.original);
}

export function editRows(detail: QuoteDetail): Difference[] {
  return detail.version.lines.map((line, index) => {
    const original = quoteSheetLine(detail.version, line);
    return {
      index,
      lineId: line.id,
      original,
      incoming: { ...original },
      price: false,
      quantity: false,
      add: false,
      remove: false,
    };
  });
}

export function reduced(rows: Difference[], percent: number, part: string): Difference[] {
  const scale = (n: number | null) => (n === null ? null : Math.round(n * (100 - percent)) / 100);
  return rows.map((r) => {
    const base = r.original;
    if (!r.incoming || !base) return r;
    const material = part === 'labor' ? base.material : scale(base.material);
    const labor = part === 'material' ? base.labor : scale(base.labor);
    return { ...r, incoming: { ...r.incoming, material, labor }, price: material !== base.material || labor !== base.labor };
  });
}

export function RowValues({ row, original }: { row: QuoteSheetRow | null; original?: QuoteSheetRow | null }) {
  if (!row) return <span>Không có</span>;
  return (
    <span className={styles.values}>
      {row.code !== undefined && <span className={original && row.code !== original.code ? excel.changed : undefined}>Mã {row.code || '—'}</span>}
      <b className={original && original.quantity !== row.quantity ? excel.changed : undefined}>{fmt(row.quantity)} {row.unit}</b>
      <span className={original && original.material !== row.material ? excel.changed : undefined}>
        {row.labor === null ? 'Đơn giá' : 'Vật tư'} {row.material === null ? '—' : fmt(row.material)}
      </span>
      {row.labor !== null && <span className={original && original.labor !== row.labor ? excel.changed : undefined}>Nhân công {fmt(row.labor)}</span>}
      <b className={original && row.amount !== original.amount ? excel.changed : undefined}>
        {row.amount === undefined ? 'Tạm tính ' + fmt(expectedSheetAmount(row, original)) : 'Thành tiền ' + (row.amount === null ? 'trống' : fmt(row.amount))} đ
      </b>
      {original?.amount != null && row.amount != null && Math.round(row.amount) !== original.amount &&
        <span className={excel.changed}>Chênh {row.amount > original.amount ? '+' : ''}{fmt(Math.round(row.amount) - original.amount)} đ</span>}
      {invalidSheetAmount(row, original) && <strong className={excel.changed}>Không khớp · Tính lại {fmt(expectedSheetAmount(row, original))} đ</strong>}
    </span>
  );
}

type Props = {
  profiles: QuoteExcelTemplate[];
  detail: QuoteDetail;
  mode: QuoteChangesRequest['source'];
  percent?: number;
  busy: boolean;
  close: () => void;
  run: (work: () => Promise<QuoteDetail>, success?: string) => Promise<boolean>;
};

export function QuoteSheetDialog({ profiles, detail, mode, percent, busy, close, run }: Props) {
  const editing = mode === 'EDIT';
  const feedback = mode === 'FEEDBACK';
  const [sheets, setSheets] = useState<QuoteSheet[]>([]);
  const [file, setFile] = useState('');
  const [sheet, setSheet] = useState<QuoteSheet>();
  const [mapping, setMapping] = useState<Record<number, string>>({});
  const [amountConfirmed, setAmountConfirmed] = useState(false);
  const [temporary, setTemporary] = useState<QuoteExcelTemplate>();
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [vat, setVat] = useState('');
  const [rate, setRate] = useState(percent ? String(percent) : '');
  const [part, setPart] = useState('both');
  const [rows, setRows] = useState<Difference[]>(() => {
    if (!editing) return [];
    const base = editRows(detail);
    return percent ? reduced(base, percent, 'both') : base;
  });
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(60);
  const version = detail.version;
  const selected = rows.filter(chosen);
  // Nhập lần đầu: mỗi dòng có ô chọn, dòng bỏ chọn không gửi nên không đòi xác nhận thành tiền.
  const pickRows = mode === 'INITIAL';
  const conflicts = editing ? [] : (pickRows ? selected : rows).filter((r) => invalidSheetAmount(r.incoming, r.original));
  const preview = rows.reduce((sum, r) => sum + amountAfter(r) - (r.original?.amount ?? cost(r.original)), 0);
  const missing = rows.filter((r) => !r.incoming);
  const hasNew = rows.some((r) => r.add);
  const noPrice = selected.filter((r) => (r.add || r.price) && r.incoming?.material == null && r.incoming?.labor == null).length;
  // Thuế theo tổng đơn: máy chủ bỏ qua thuế suất dòng nên không hỏi VAT.
  const needsVat = hasNew && version.form.taxMode !== 'ORDER';
  const visible = rows.filter((r) =>
    [r.original?.name, r.incoming?.name, r.original?.code, r.incoming?.code].join(' ').toLowerCase().includes(filter.trim().toLowerCase()),
  );
  function pick(s?: QuoteSheet) {
    setConfirmed(false);
    setAmountConfirmed(false);
    setTemporary(undefined);
    setMapping({});
    setSheet(s);
    setFilter('');
    setLimit(60);
    const wrong = feedback && s?.code !== undefined && (s.code !== detail.code || s.version !== version.versionNo);
    const problem = wrong ? 'Tệp thuộc báo giá hoặc phiên bản khác. Hãy chọn đúng tệp đã gửi.' : (s?.error ?? '');
    setError(problem);
    setRows(s && !problem ? compareSheet(detail, s) : []);
  }
  async function load(f: File) {
    setLoading(true);
    setSheets([]);
    setFile(f.name);
    pick();
    try {
      const list = await readQuoteExcel(f, profiles);
      setSheets(list);
      pick(list.length === 1 ? list[0] : undefined);
    } catch (e) {
      setError(
        e instanceof Error && /^(Chọn tệp|Tệp không|Không tìm)/.test(e.message)
          ? e.message
          : 'Không đọc được tệp Excel. Kiểm tra định dạng hoặc mật khẩu bảo vệ.',
      );
    } finally {
      setLoading(false);
    }
  }
  function patch(index: number, data: Partial<Difference>) {
    setRows((old) => old.map((row) => (row.index === index ? { ...row, ...data } : row)));
  }
  function pair(index: number, id: string) {
    if (!sheet) return;
    setAmountConfirmed(false);
    const next = { ...mapping, [index]: id };
    setMapping(next);
    const old = new Map(rows.filter((r) => r.incoming).map((r) => [r.index, r]));
    setRows(
      compareSheet(detail, sheet, next).map((row) => {
        const prev = old.get(row.index);
        return prev && prev.lineId === row.lineId ? prev : row;
      }),
    );
  }
  function value(row: Difference, key: 'quantity' | 'material' | 'labor', text: string) {
    if (!row.incoming) return;
    if (!editing) setAmountConfirmed(false);
    const incoming = { ...row.incoming, [key]: text === '' && key !== 'quantity' ? null : Number(text) };
    patch(row.index, {
      incoming,
      price: !!row.original && (incoming.material !== row.original.material || incoming.labor !== row.original.labor),
      quantity: !!row.original && incoming.quantity !== row.original.quantity,
    });
  }
  async function submit() {
    const payload = feedback ? rows : selected;
    const ok = await run(
      () =>
        applyQuoteChanges(detail.id, version.versionNo, {
          source: mode,
          revision: version.revision,
          file: file || undefined,
          sheet: sheet?.name,
          templateName: sheet?.templateName,
          confirmAmounts: !!conflicts.length && amountConfirmed,
          vat: needsVat ? Number(vat) : undefined,
          rows: payload.map(({ lineId, incoming, quantity, price, add, remove, acceptCode, keyChanged }) => ({
            ...(acceptCode ? { acceptCode } : {}),
            ...(keyChanged ? { keyChanged } : {}),
            lineId,
            incoming,
            quantity,
            price,
            add,
            remove,
          })),
        }),
      feedback ? 'Đã lưu phản hồi và tạo bản nháp mới.' : 'Đã cập nhật các dòng trên bản nháp.',
    );
    if (ok) close();
  }
  const invalid = selected.some(
    (r) => r.incoming && (r.incoming.quantity <= 0 || (r.incoming.labor ?? 0) < 0 || (r.incoming.material ?? 0) < 0),
  );
  return (
    <CrmDialog
      open
      extraWide
      title={editing ? 'Sửa hàng loạt' : feedback ? 'Đối chiếu phản hồi Excel' : 'Nhập báo giá Excel'}
      subtitle={`${detail.code}  /  ${detail.customerName}  /  Phiên bản ${version.versionNo}`}
      onClose={close}
      onSubmit={() => void submit()}
      submitting={busy}
      submitLabel={feedback ? 'Lưu và tạo nháp mới' : `Áp dụng ${selected.length} dòng`}
      submitDisabled={
        loading ||
        !!error ||
        !rows.length ||
        (!feedback && !selected.length) ||
        invalid ||
        !!noPrice ||
        (feedback && !sheet?.code && !confirmed) ||
        (!!conflicts.length && !amountConfirmed) ||
        (needsVat && (!vat || Number(vat) < 0 || Number(vat) > 100))
      }
      footerStart={needsVat && !vat ? <span role="status">Nhập mức VAT để áp dụng.</span> : undefined}
      error={
        error ||
        (invalid
          ? 'Kiểm tra số lượng và đơn giá.'
          : noPrice
            ? `Còn ${noPrice} dòng chưa có đơn giá. Nhập giá hoặc bỏ chọn các dòng đó.`
            : '')
      }
      dirty={!!selected.length}
      notice={
        rows.length ? (
          <div className={styles.sum}>
            <b>
              {selected.length} / {rows.length} dòng áp dụng
            </b>
            <span>
              Chênh lệch tiền hàng trước thuế dự kiến <b>{fmt(Math.round(preview))} đ</b>
            </span>
          </div>
        ) : undefined
      }
    >
      <div className={styles.dialog}>
        {editing ? (
          <div className={styles.flex}>
            <SearchableSelect
              height={38}
              value={part}
              options={[
                { value: 'both', label: 'Vật tư và nhân công' },
                { value: 'material', label: 'Chỉ vật tư' },
                { value: 'labor', label: 'Chỉ nhân công' },
              ]}
              onChange={setPart}
            />
            <label>
              Giảm (%){' '}
              <input type="number" min="0" max="99.99" step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} />
            </label>
            <button
              type="button"
              disabled={!(Number(rate) > 0 && Number(rate) < 100)}
              onClick={() => setRows(reduced(rows, Number(rate), part))}
            >
              Tính thử trên tất cả
            </button>
            <button type="button" onClick={() => setRows(editRows(detail))}>
              Đặt lại
            </button>
          </div>
        ) : (
          <>
            <div className={styles.flex}>
              <input
                aria-label="Chọn tệp Excel"
                type="file"
                accept=".xlsx"
                disabled={loading}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void load(f);
                  e.target.value = '';
                }}
              />
              {sheets.length > 0 && (
                <SearchableSelect
                  height={38}
                  value={sheet?.name ?? ''}
                  placeholder="Chọn trang tính"
                  options={sheets.map((s) => ({ value: s.name, label: s.name }))}
                  onChange={(name) => pick(sheets.find((s) => s.name === name))}
                />
              )}
            </div>
            {loading ? (
              'Đang đọc tệp…'
            ) : (
              <small>
                Excel .xlsx tối đa 5 MB · Chọn trang tính có bảng chi tiết. CRM chỉ lưu dữ liệu đối chiếu sau khi xác nhận, không lưu nguyên tệp.
              </small>
            )}
            {sheet?.templateName && !error && <small>Đang dùng mẫu <strong>{sheet.templateName}</strong></small>}
            {sheet?.grid && !sheet.grid.error && !!error && <>
              {!!sheet.candidates?.length && <SearchableSelect
                height={38}
                value="" placeholder="Chọn mẫu Excel phù hợp"
                options={sheet.candidates.map((t) => ({ value: t.id, label: t.name }))}
                onChange={(id) => { if (sheet.grid) pick(readGrid(sheet.grid, profiles, profiles.find((t) => t.id === id))); }}
              />}
              {!temporary ? <button type="button" onClick={() => {
                if (sheet.grid) setTemporary({ ...layoutFromGrid(sheet.grid), name: 'Ghép cột một lần' });
              }}>Ghép cột cho riêng tệp này</button> : <>
                <ExcelMapper grid={sheet.grid} value={temporary} onChange={setTemporary} />
                <button type="button" disabled={!!quoteExcelProblem(temporary)}
                  onClick={() => { if (sheet.grid) pick(readGrid(sheet.grid, profiles, temporary)); }}>Đọc theo cột đã chọn</button>
              </>}
            </>}
            {feedback && sheet && !sheet.code && !error && (
              <label className={styles.warn}>
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> Tệp thiếu mã. Tôi
                xác nhận tệp phản hồi thuộc {detail.code}, phiên bản {version.versionNo}.
              </label>
            )}
            {!!conflicts.length && <div className={excel.alert} role="alert">
              <strong>{conflicts.length} dòng có thành tiền trống hoặc khác số lượng × đơn giá.</strong>
              <label><input type="checkbox" checked={amountConfirmed} onChange={(e) => setAmountConfirmed(e.target.checked)} />
                Tôi xác nhận CRM tính lại theo số lượng và giá được chọn, bỏ qua thành tiền sai trong tệp.</label>
            </div>}
            {sheet && !error && !rows.length && <p>Không có khác biệt. Bản đã gửi vẫn được giữ nguyên.</p>}
          </>
        )}
        {!!rows.length && (
          <>
            <div className={styles.flex}>
              <input
                type="search"
                placeholder="Tìm hạng mục"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setLimit(60);
                }}
              />
              {feedback && (
                <b>
                  {rows.length} khác biệt · {missing.length} dòng thiếu
                </b>
              )}
              {needsVat && (
                <label>
                  VAT áp cho mọi dòng nhập (%){' '}
                  <input type="number" min="0" max="100" required value={vat} onChange={(e) => setVat(e.target.value)} />
                </label>
              )}
            </div>
            <small>
              {feedback
                ? 'Kiểm tra các dòng được ghép. Giá, mã, dòng mới và dòng thiếu chỉ áp dụng khi chọn. Mã trên báo giá không thay đổi liên kết Kho.'
                : 'Số lượng, vật tư và nhân công sửa trực tiếp. Dòng nhập mới là dòng tự do.'}{' '}
              CRM tính lại thuế, chiết khấu và tổng đơn khi lưu.
            </small>
            <div className={styles.grid}>
              <table className={feedback ? undefined : styles.editTable}>
                <thead>
                  <tr>
                    <th>Hạng mục</th>
                    {feedback ? (
                      <>
                        <th>Đã gửi</th>
                        <th>Khách phản hồi</th>
                        <th>Xử lý trên nháp</th>
                      </>
                    ) : (
                      <>
                        <th>SL</th>
                        <th>Vật tư (đ)</th>
                        <th>Nhân công (đ)</th>
                        <th>Thành tiền</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {visible.slice(0, limit).map((r) => {
                    const a = r.original,
                      b = r.incoming;
                    return (
                      <tr key={r.index}>
                        <td>
                          {pickRows ? (
                            <label className={styles.rowPick}>
                              <input
                                type="checkbox"
                                aria-label={`Chọn dòng ${b?.name}`}
                                checked={r.add}
                                onChange={(e) => {
                                  // Chọn thêm một dòng lệch thành tiền thì phải xác nhận lại.
                                  if (e.target.checked && invalidSheetAmount(b)) setAmountConfirmed(false);
                                  patch(r.index, { add: e.target.checked });
                                }}
                              />
                              <strong>{b?.name}</strong>
                            </label>
                          ) : (
                            <strong>{a?.name ?? b?.name}</strong>
                          )}
                          <small>
                            {(a ?? b)?.unit} · {(a ?? b)?.origin || 'Chưa rõ xuất xứ'}
                          </small>
                          {!feedback && b?.code && <small>Mã báo giá {b.code}</small>}
                          {r.keyChanged && <strong className={excel.changed}>Mã dòng Excel đã thay đổi. Kiểm tra lại hạng mục.</strong>}
                          {a && b && b.code !== undefined && a.code !== b.code && <strong className={excel.changed}>Thay đổi mã vật tư</strong>}
                          {a && b && a.name !== b.name && <small>Khách ghi “{b.name}”</small>}
                          {a && b && a.origin !== b.origin && <small>Xuất xứ trong tệp “{b.origin}”</small>}
                          {feedback && b && (!a || mapping[r.index]) && (
                            <SearchableSelect
                              value={mapping[r.index] ?? ''}
                              placeholder="Ghép dòng đổi tên"
                              clearable
                              options={[...missing, ...(a ? [r] : [])]
                                .filter((v) => v.original?.unit.toLowerCase() === b.unit.toLowerCase())
                                .map((v) => ({ value: v.lineId ?? '', label: v.original?.name ?? '',
                                  description: [v.original?.code, v.original?.unit, 'SL ' + v.original?.quantity].filter(Boolean).join(' · ') }))}
                              onChange={(id) => pair(r.index, id)}
                            />
                          )}
                        </td>
                        {feedback ? (
                          <>
                            <td>
                              <RowValues row={a} />
                            </td>
                            <td>
                              <RowValues row={b} original={a} />
                            </td>
                            <td>
                              {a && b && !!b.code && a.code !== b.code && (
                                <label>
                                  <input type="checkbox" checked={!!r.acceptCode}
                                    onChange={(e) => patch(r.index, { acceptCode: e.target.checked })} />
                                  Nhận mã trên báo giá
                                </label>
                              )}
                              {a && b && a.quantity !== b.quantity && (
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={r.quantity}
                                    onChange={(e) => patch(r.index, { quantity: e.target.checked })}
                                  />{' '}
                                  Nhận số lượng
                                </label>
                              )}
                              {a && b && (a.material !== b.material || a.labor !== b.labor) && (
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={r.price}
                                    onChange={(e) => patch(r.index, { price: e.target.checked })}
                                  />{' '}
                                  Nhận giá
                                </label>
                              )}
                              {!a && (
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={r.add}
                                    onChange={(e) => patch(r.index, { add: e.target.checked })}
                                  />{' '}
                                  Thêm dòng
                                </label>
                              )}
                              {!b && (
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={r.remove}
                                    onChange={(e) => patch(r.index, { remove: e.target.checked })}
                                  />{' '}
                                  Bỏ khỏi nháp
                                </label>
                              )}
                              {!chosen(r) && <small>{a ? 'Giữ nguyên' : 'Báo giá sau'}</small>}
                            </td>
                          </>
                        ) : (
                          <>
                            {(['quantity', 'material', 'labor'] as const).map((k) => (
                              <td key={k}>
                                <input
                                  type="number"
                                  min="0"
                                  step={k === 'quantity' ? '0.001' : '0.01'}
                                  aria-label={`${b?.name} • ${k === 'quantity' ? 'Số lượng' : k === 'material' ? 'Vật tư' : 'Nhân công'}`}
                                  value={b?.[k] ?? ''}
                                  onChange={(e) => value(r, k, e.target.value)}
                                />
                              </td>
                            ))}
                            <td>{fmt(Math.round(cost(b)))}
                              {!editing && invalidSheetAmount(b) && <strong className={excel.changed}>
                                Tệp ghi {b?.amount == null ? 'trống' : fmt(b.amount)} đ
                              </strong>}
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {visible.length > limit && (
                <button type="button" onClick={() => setLimit(limit + 100)}>
                  Xem thêm {visible.length - limit} dòng còn lại
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </CrmDialog>
  );
}
