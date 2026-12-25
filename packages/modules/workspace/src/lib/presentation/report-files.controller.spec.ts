import { ReportForbiddenError } from '../domain/workspace.error.js';
import type { ReportFileService } from '../application/report-center/report-file.service.js';
import { ReportFilesController } from './report-files.controller.js';

const request = { workspaceActor: { tenantId: 't', userId: 'u', displayName: 'U' } } as never;
const file = { body: Buffer.from('abc'), contentType: 'application/pdf', fileName: 'BaoCaoChuan.pdf' };

function setup() {
  const files = { standardSections: jest.fn(async () => ({ sections: [] })), exportStandard: jest.fn(async () => file), exportCustom: jest.fn(async () => file) };
  return { files, controller: new ReportFilesController(files as unknown as ReportFileService) };
}

describe('ReportFilesController', () => {
  it('chỉ chuyển tham số đã khai và là chuỗi; trả tệp kèm tên', async () => {
    const { files, controller } = setup();
    const response = await controller.standard(request, { from: 'a', tagIds: 't1', hide: 'x', statuses: 'bỏ', groups: ['mảng'], format: 'pdf' });
    expect(files.exportStandard).toHaveBeenCalledWith(expect.anything(), { from: 'a', tagIds: 't1', hide: 'x' }, 'pdf');
    expect(response.getHeaders()).toMatchObject({ type: 'application/pdf', disposition: 'attachment; filename="BaoCaoChuan.pdf"', length: 3 });
    await controller.custom(request, 'savina-du-an', { latest: '1', projectFrom: '2026-01-01', tagIds: 'bỏ' });
    expect(files.exportCustom).toHaveBeenCalledWith(expect.anything(), 'savina-du-an', { latest: '1', projectFrom: '2026-01-01' }, '');
  });

  it('không đủ quyền: 403; không có danh tính: 401', async () => {
    const { files, controller } = setup();
    files.exportStandard.mockRejectedValueOnce(new ReportForbiddenError());
    await expect(controller.standard(request, {})).rejects.toMatchObject({ status: 403 });
    await expect(controller.sections({} as never, {})).rejects.toMatchObject({ status: 401 });
  });
});
