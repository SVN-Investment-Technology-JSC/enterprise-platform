import { StreamableFile } from '@nestjs/common';
import { ProjectForbiddenError } from '../domain/workspace.error.js';
import type { ReportCenterService } from '../application/report-center/report-center.service.js';
import { ReportCenterController } from './report-center.controller.js';

const request = (token?: string) => ({ workspaceActor: { tenantId: 't', userId: 'u', displayName: 'U' }, headers: token ? { authorization: `Bearer ${token}` } : {}, cookies: {} }) as never;

function setup() {
  const center = {
    catalog: jest.fn(async () => ({ items: [], canSeeMoney: false })),
    settings: jest.fn(async () => ({ catalog: [], settings: [], canEdit: false })),
    saveSettings: jest.fn(async () => ({ catalog: [], settings: [], canEdit: true })),
    run: jest.fn(async () => ({ key: 'portfolio' })),
    export: jest.fn(async () => ({ body: Buffer.from('abc'), contentType: 'application/pdf', fileName: 'BaoCao_20261206.pdf' })),
  };
  return { center, controller: new ReportCenterController(center as unknown as ReportCenterService) };
}

describe('ReportCenterController', () => {
  it('xem báo cáo: chỉ chuyển tham số dạng chuỗi, bỏ mảng và đối tượng; kèm access token của người gọi', async () => {
    const { center, controller } = setup();
    await controller.run(request('tok'), 'portfolio', { from: '2026-01-01', projectIds: 'a,b', statuses: ['x', 'y'], userId: { $ne: 1 }, nonsense: 'bỏ' });
    expect(center.run).toHaveBeenCalledWith(expect.anything(), 'portfolio', { from: '2026-01-01', projectIds: 'a,b' }, 'tok');
  });

  it('xuất tệp: trả luồng nhị phân kèm tên tệp và loại nội dung', async () => {
    const { center, controller } = setup();
    const file = await controller.export(request('tok'), 'portfolio', { format: 'pdf', projectId: 'p1' });
    expect(center.export).toHaveBeenCalledWith(expect.anything(), 'portfolio', { projectId: 'p1' }, 'pdf', 'tok');
    expect(file).toBeInstanceOf(StreamableFile);
    expect(file.getHeaders()).toMatchObject({ type: 'application/pdf', disposition: 'attachment; filename="BaoCao_20261206.pdf"', length: 3 });
  });

  it('thiếu định dạng: chuyển chuỗi rỗng để service báo lỗi hợp lệ', async () => {
    const { center, controller } = setup();
    await controller.export(request(), 'portfolio', {});
    expect(center.export).toHaveBeenCalledWith(expect.anything(), 'portfolio', {}, '', undefined);
  });

  it('lỗi nghiệp vụ đổi thành HTTP có mã máy đọc được', async () => {
    const { center, controller } = setup();
    center.run.mockRejectedValueOnce(new ProjectForbiddenError());
    await expect(controller.run(request(), 'portfolio', {})).rejects.toMatchObject({ status: 403 });
  });

  it('không có danh tính tin cậy: 401', async () => {
    const { controller } = setup();
    await expect(controller.catalog({} as never)).rejects.toMatchObject({ status: 401 });
  });
});
