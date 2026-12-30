'use client';

import {
  QUOTE_EXCEL_FIELDS, QUOTE_EXCEL_REQUIRED, excelFieldKeys, quoteExcelLabel, quoteExcelProblem,
  type QuoteExcelTemplate,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Field } from '../components/crm-ui';
import { columnName, layoutFromGrid, type SheetGrid } from './quote-excel-layout';
import styles from './quote-excel.module.scss';
import form from '../sales.module.scss';

export function ExcelMapper({ grid, value, onChange }: {
  grid?: SheetGrid;
  value: QuoteExcelTemplate;
  onChange: (next: QuoteExcelTemplate) => void;
}) {
  const { columns, widths, firstRow, headerRow } = value;
  const choices = widths.map((_, i) => ({
    value: String(i), label: columnName(i) + ' · ' + (quoteExcelLabel(value, i) || 'Không có tiêu đề'),
    description: grid ? String(grid.cells[firstRow - 1]?.[i] ?? '').slice(0, 70) : undefined,
  }));
  const problem = quoteExcelProblem(value);
  function reset(header: number, start?: number) {
    if (!grid) return;
    const { headers, widths, merges, headerRow, firstRow, columns } = layoutFromGrid(grid, header, start);
    onChange({ ...value, headers, widths, merges, headerRow, firstRow, columns });
  }
  return (
    <div className={styles.mapper}>
      <div className={styles.row}>
        <Field label="Dòng đầu tiêu đề">
          <input type="number" className={form.input} disabled={!grid} value={headerRow || ''} min={1} max={80}
            onChange={(e) => reset(Number(e.target.value))} />
        </Field>
        <Field label="Dòng đầu dữ liệu">
          <input type="number" className={form.input} disabled={!grid} value={firstRow || ''} min={headerRow + 1} max={81}
            onChange={(e) => reset(headerRow, Number(e.target.value))} />
        </Field>
        <small>{grid ? 'Đổi vị trí dòng sẽ nhận diện lại các cột.' : 'Chọn tệp mới để thay vùng tiêu đề.'}</small>
      </div>
      <div className={styles.preview}>
        <table aria-label="Xem trước bảng Excel">
          <thead><tr><th>Dòng</th>{widths.map((_, i) => <th key={i}>{columnName(i)}</th>)}</tr></thead>
          <tbody>
            {[...value.headers, ...(grid ? grid.cells.slice(firstRow - 1, firstRow + 2) : [])].map((r, i) => (
              <tr key={i} className={i < value.headers.length ? styles.head : undefined}>
                <th>{headerRow + i}</th>
                {widths.map((_, j) => <td key={j} title={String(r[j] ?? '')}>{String(r[j] ?? '')}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className={styles.fields}>
        {excelFieldKeys.map((key) => (
          <Field key={key} label={QUOTE_EXCEL_FIELDS[key]} required={QUOTE_EXCEL_REQUIRED.includes(key)}>
            <SearchableSelect
              height={38}
              options={choices} value={columns[key] === undefined ? '' : String(columns[key])}
              placeholder="Không sử dụng" clearable
              onChange={(id) => {
                const updated = { ...columns };
                if (id === '') delete updated[key];
                else updated[key] = Number(id);
                onChange({ ...value, columns: updated });
              }}
            />
          </Field>
        ))}
      </div>
      <small>Nếu chỉ có một đơn giá, chọn cột đó ở “Đơn giá / Vật tư” và để trống cột nhân công.</small>
      {problem && <p className={styles.alert} role="alert">{problem}</p>}
    </div>
  );
}
