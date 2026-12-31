import React from 'react';
import { readFileSync } from 'fs';
import { join } from 'path';
import { cleanup, render, screen } from '@testing-library/react';
// eslint-disable-next-line @nx/enforce-module-boundaries
import {
  DocumentQuantityText,
  MIXED_UNIT_LABEL,
  QuantityText,
  UnitCell,
  UnitTag,
  documentQuantity,
  unitColumn,
} from '../../../packages/features/inventory/src/lib/components/movement-cells';

const line = (quantity: number, unit?: string) => ({ quantity, unit }) as never;
const documentOf = (...lines: { quantity: number; unit?: string }[]) => ({ lines }) as never;

afterEach(cleanup);

describe('Ô số lượng và cột ĐVT riêng', () => {
  it('QuantityText chỉ có số có dấu theo chiều, không nối đơn vị', () => {
    const { container } = render(
      <>
        <QuantityText direction="in" value={36} />
        <QuantityText direction="out" value={-1200} />
      </>,
    );
    const texts = Array.from(container.querySelectorAll('span')).map((span) => span.textContent);
    expect(texts).toEqual(['+36', '−1.200']);
    expect(container.querySelector('span')?.className).toContain('tabular-nums');
    expect(container.querySelectorAll('span')[1].className).toContain('text-red-700');
  });

  it('documentQuantity: cùng đơn vị thì có ĐVT, khác đơn vị thì mixed, tổng thô vẫn để sắp xếp', () => {
    expect(documentQuantity(documentOf(line(5, 'Mét'), line(3, 'Mét')))).toEqual({ total: 8, unit: 'Mét', mixed: false });
    expect(documentQuantity(documentOf(line(5, 'Mét'), line(3, 'Cái')))).toEqual({ total: 8, unit: undefined, mixed: true });
    expect(documentQuantity(documentOf(line(2)))).toEqual({ total: 2, unit: undefined, mixed: false });
  });

  it('DocumentQuantityText: nhiều đơn vị thì hiện "—" thay cho số tổng', () => {
    const { container, rerender } = render(<DocumentQuantityText direction="out" document={documentOf(line(5, 'Mét'), line(3, 'Mét'))} />);
    expect(container.textContent).toBe('−8');
    rerender(<DocumentQuantityText direction="out" document={documentOf(line(5, 'Mét'), line(3, 'Cái'))} />);
    expect(container.textContent).toBe('—');
  });

  it('UnitCell: chữ căn trái text-sm text-slate-600; trống là "—"; nhiều đơn vị ghi "nhiều ĐVT"', () => {
    const { container, rerender } = render(<UnitCell unit="Cái" />);
    expect(container.textContent).toBe('Cái');
    expect(container.querySelector('span')?.className).toMatch(/text-sm.*text-slate-600|text-slate-600.*text-sm/);
    rerender(<UnitCell unit="" />);
    expect(container.textContent).toBe('—');
    rerender(<UnitCell mixed />);
    expect(container.textContent).toBe(MIXED_UNIT_LABEL);
    expect(MIXED_UNIT_LABEL).toBe('nhiều ĐVT');
    expect(screen.getByTitle(/nhiều đơn vị tính/)).toBeTruthy();
  });

  it('UnitTag là phần tử riêng cạnh số, không có đơn vị thì không hiện gì', () => {
    const { container, rerender } = render(
      <span>
        36
        <UnitTag unit="Cái" />
      </span>,
    );
    expect(container.querySelectorAll('span')).toHaveLength(2);
    expect(container.querySelectorAll('span')[1].textContent).toBe('Cái');
    rerender(<UnitTag unit={undefined} />);
    expect(container.textContent).toBe('');
  });

  it('unitColumn: tiêu đề ĐVT, rộng 76 tối thiểu 72, sắp xếp theo chữ, ô nhiều đơn vị xếp theo nhãn', () => {
    const column = unitColumn<{ unit?: string; mixed?: boolean }>((row) => row.unit, { isMixed: (row) => Boolean(row.mixed) });
    expect(column.header).toBe('ĐVT');
    expect(column.width).toBe(76);
    expect(column.minWidth).toBe(72);
    expect(column.align).toBeUndefined();
    const sort = column.sortValue as (row: { unit?: string; mixed?: boolean }) => unknown;
    expect(sort({ unit: 'Mét' })).toBe('Mét');
    expect(sort({})).toBe('');
    expect(sort({ unit: 'Mét', mixed: true })).toBe('nhiều ĐVT');
    const { container } = render(<>{column.render({ unit: 'Mét' }, 0)}</>);
    expect(container.textContent).toBe('Mét');
  });
});

/**
 * Quét mã nguồn: cột số lượng/tồn của các bảng đã chuẩn hóa không được nối đơn vị vào số ("36 Cái"). Đơn vị phải ở
 * cột ĐVT riêng (`unitColumn`) hoặc nhãn riêng (`UnitTag`).
 */
describe('Không nối chuỗi số + đơn vị trong các màn Kho đã chuẩn hóa', () => {
  const COMPONENTS = join(__dirname, '../../../packages/features/inventory/src/lib/components');
  const FILES = [
    'movement-cells',
    'approval-queue-detail',
    'approval-queue-hub',
    'ledger-table',
    'movement-detail-drawer',
    'issue-request-panel',
    'stock-document-list',
    'stock-document-detail',
    'stock-document-parts',
    'warehouse-stock-tab',
    'lot-panel',
    'material-drawer-sections',
    'material-history',
    'material-requisitions-card',
    'trade-items-page',
    'spare-part-panel',
    'asset-list-modal',
  ];
  // Số rồi đến đơn vị liền nhau (kể cả qua {' '} hoặc xuống dòng): {formatNumber(x)} {unit} hoặc `${formatNumber(x)} ${unit}`.
  const NUMBER = String.raw`formatNumber\((?:[^()]|\([^()]*\))*\)`;
  const GLUED = new RegExp(NUMBER + "[}`]?\\s*(?:\\{' '\\}\\s*)?\\$?\\{[^{}]*\\bunit\\b");
  const GLUED_QUANTITY = /\bquantity\}\s*(?:\{' '\}\s*)?\{[^{}]*\bunit\b/;

  it('bộ dò bắt được các kiểu nối cũ và bỏ qua nhãn đơn vị riêng', () => {
    const squash = (text: string) => text.replace(/\s+/g, ' ');
    for (const glued of [
      '{formatNumber(row.quantity)} {material.unit}',
      '`${formatNumber(onHand)} ${line.unit}`',
      "{formatNumber(a)}{' '}\n   {material?.unit ?? ''}",
      '{formatNumber(Math.abs(x))} {props.unit ?? \'\'}',
      '{line.quantity} {line.unit ?? \'\'}',
    ]) {
      expect(GLUED.test(squash(glued)) || GLUED_QUANTITY.test(squash(glued))).toBe(true);
    }
    for (const clean of ['{formatNumber(x)}<UnitTag unit={unit} />', '{formatNumber(x)}', '<UnitTag unit={material.unit} />']) {
      expect(GLUED.test(squash(clean)) || GLUED_QUANTITY.test(squash(clean))).toBe(false);
    }
  });

  it.each(FILES)('%s: không có số nối liền đơn vị', (name) => {
    const source = readFileSync(join(COMPONENTS, `${name}.tsx`), 'utf8').replace(/\s+/g, ' ');
    expect(source.match(GLUED)).toBeNull();
    expect(source.match(GLUED_QUANTITY)).toBeNull();
  });

  it('QuantityText không còn nhận prop unit', () => {
    const source = readFileSync(join(COMPONENTS, 'movement-cells.tsx'), 'utf8');
    expect(source).toMatch(/export function QuantityText\(\{ direction, value \}/);
  });
});
