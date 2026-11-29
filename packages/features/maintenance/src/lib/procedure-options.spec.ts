import type { MaintenanceProcedureCatalogEntry } from '@enterprise-platform/contracts-maintenance';
import { isProcedureUsable, procedureChoices, publishedProcedureOptions, selectableProcedures } from './procedure-options';

const entry = (definitionId: string, status: 'published' | 'archived'): MaintenanceProcedureCatalogEntry => ({
  definitionId,
  code: definitionId.toUpperCase(),
  name: 'Quy trình ' + definitionId,
  versionNumber: 1,
  status,
  synchronizedAt: '2026-11-11T00:00:00.000Z',
});

describe('procedure options', () => {
  const catalog = [entry('a', 'published'), entry('b', 'archived')];

  it('chỉ cho chọn quy trình đang công bố', () => {
    expect(selectableProcedures(catalog).map((item) => item.definitionId)).toEqual(['a']);
    expect(selectableProcedures(undefined)).toEqual([]);
  });

  it('quy trình đã ngừng dùng hoặc đã xoá không hiện trong bất kỳ ô chọn nào', () => {
    expect(publishedProcedureOptions(catalog).map((o) => o.value)).toEqual(['a']);
    expect(procedureChoices(catalog).map((o) => o.value)).toEqual(['a']);
    expect(procedureChoices(catalog).every((o) => !/ngừng|không còn/.test(o.label))).toBe(true);
    expect(procedureChoices(undefined)).toEqual([]);
  });

  it('isProcedureUsable: rỗng và bản đang công bố dùng được; ngừng dùng hoặc không còn trong danh mục thì không', () => {
    expect(isProcedureUsable(undefined, catalog)).toBe(true);
    expect(isProcedureUsable('a', catalog)).toBe(true);
    expect(isProcedureUsable('b', catalog)).toBe(false);
    expect(isProcedureUsable('gone', catalog)).toBe(false);
  });
});
