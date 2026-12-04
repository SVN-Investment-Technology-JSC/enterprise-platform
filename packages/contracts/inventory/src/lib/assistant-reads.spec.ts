import { assistantReadProblems } from '@enterprise-platform/contracts-assistant';
import { INVENTORY_ASSISTANT_READS } from './assistant-reads.js';
import type { StockMovementEntry, StockMovementLine, StockReportSerialRow } from './contracts-inventory.js';

const columnsOf = <T extends object>(read: { readonly columns: T }) => Object.keys(read.columns) as (keyof T)[];

describe('INVENTORY_ASSISTANT_READS', () => {
  const { movements, documents, serials } = INVENTORY_ASSISTANT_READS;

  it('khai báo hợp lệ theo chuẩn của Trợ lý', () => {
    expect(assistantReadProblems(INVENTORY_ASSISTANT_READS)).toEqual([]);
  });

  it('cột là trường có thật của phản hồi, không có đơn giá và giá trị', () => {
    const line: readonly (keyof StockMovementLine)[] = columnsOf(movements);
    const entry: readonly (keyof StockMovementEntry)[] = columnsOf(documents);
    const serial: readonly (keyof StockReportSerialRow)[] = columnsOf(serials);
    expect([...line, ...entry, ...serial].filter((column) => /cost|value|price/i.test(column))).toEqual([]);
  });
});
