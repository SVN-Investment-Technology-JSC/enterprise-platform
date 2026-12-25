import type { ReportSection } from '@enterprise-platform/contracts-workspace';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReportExportActions } from './report-export-actions';

const sections: ReportSection[] = [{ id: 'table-du-an', label: 'Dự án', fields: [{ id: 'table-du-an.ten', label: 'Tên' }, { id: 'table-du-an.ma', label: 'Mã' }] }];

function setup(over: Partial<Parameters<typeof ReportExportActions>[0]> = {}) {
  const props = { hidden: new Set<string>(), onHidden: jest.fn(), loadSections: jest.fn(async () => sections), onExport: jest.fn(async () => undefined), onError: jest.fn(), disabled: false, canExport: true, ...over };
  render(<ReportExportActions {...props} />);
  return props;
}

afterEach(cleanup);

describe('ReportExportActions', () => {
  it('xuất đúng định dạng của từng nút', async () => {
    const props = setup();
    for (const [name, format] of [['Xuất Excel', 'xlsx'], ['Xuất PDF', 'pdf'], ['Xuất Word', 'docx']] as const) {
      fireEvent.click(await screen.findByRole('button', { name }));
      await waitFor(() => expect(props.onExport).toHaveBeenLastCalledWith(format));
      await waitFor(() => expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(false));
    }
  });

  it('chọn nội dung: bỏ một trường rồi Áp dụng', async () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Chọn nội dung' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Mã' }));
    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng' }));
    expect([...props.onHidden.mock.calls[0][0]]).toEqual(['table-du-an.ma']);
  });

  it('không có quyền xuất thì chỉ còn Chọn nội dung; lỗi của server được báo lên', async () => {
    setup({ canExport: false, hidden: new Set(['a']) });
    expect(screen.getAllByRole('button').map((button) => button.textContent?.trim())).toEqual(['Chọn nội dung (đã bỏ 1)']);
    cleanup();
    const props = setup({ onExport: jest.fn(async () => Promise.reject({ message: 'Bạn không có quyền xuất tệp báo cáo.' })) });
    fireEvent.click(screen.getByRole('button', { name: 'Xuất PDF' }));
    await waitFor(() => expect(props.onError).toHaveBeenLastCalledWith('Bạn không có quyền xuất tệp báo cáo.'));
  });
});
