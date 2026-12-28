import type { CustomReportDocument } from '@enterprise-platform/contracts-workspace';
import { takeLegacyHiddenColumns } from './custom-report-columns';

const KEY = 'ep.workspace.customReport.hiddenColumns.savina-du-an';
const doc: CustomReportDocument = {
  key: 'savina-du-an',
  title: 'Báo cáo',
  generatedAt: 'now',
  blocks: [
    { type: 'table', title: 'Dự án', columns: [{ key: 'name', label: 'Tên dự án' }, { key: 'code', label: 'Mã dự án' }], rows: [] },
    { type: 'table', title: 'Mã', columns: [{ key: 'code', label: 'Mã dự án' }], rows: [] },
  ],
};

afterEach(() => window.localStorage.clear());

describe('chuyển lựa chọn "Cột hiển thị" cũ', () => {
  it('đổi khoá cột sang mã trường, bỏ qua bảng từng bị tắt hết cột, chỉ chuyển một lần', () => {
    window.localStorage.setItem(KEY, JSON.stringify(['code']));
    expect([...takeLegacyHiddenColumns('savina-du-an', doc)]).toEqual(['table-du-an.code']);
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(takeLegacyHiddenColumns('savina-du-an', doc).size).toBe(0);
  });

  it('dữ liệu cũ hỏng thì bỏ qua', () => {
    window.localStorage.setItem(KEY, '{hỏng');
    expect(takeLegacyHiddenColumns('savina-du-an', doc).size).toBe(0);
  });
});
