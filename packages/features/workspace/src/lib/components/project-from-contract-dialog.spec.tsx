import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProjectProposal } from '@enterprise-platform/contracts-workspace';
import { toast } from '@enterprise-platform/shared-ui';
import * as api from '../workspace-api';
import { ProjectFromContractDialog } from './project-from-contract-dialog';

jest.mock('../workspace-api', () => ({
  proposeProjectFromContract: jest.fn(),
  createProjectFromProposal: jest.fn(),
  loadCrmContractBrief: jest.fn(),
  listCrmContractFiles: jest.fn(),
  listCustomers: jest.fn().mockResolvedValue([]),
  searchCrmCustomers: jest.fn().mockResolvedValue({ enabled: true, items: [] }),
  listProjectGroups: jest.fn().mockResolvedValue({ items: [], canEdit: false }),
}));

jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn(), warning: jest.fn() },
}));

const mocked = api as jest.Mocked<typeof api>;

const PROPOSAL: ProjectProposal = {
  project: { name: 'Cung cấp tủ RMU', customerName: 'Công ty A' },
  contract: { code: 'HD-01', name: 'Mua bán tủ' },
  items: [
    {
      key: 'i1',
      title: 'Giao hàng',
      itemType: 'phase',
      children: [{ key: 'i1.1', title: 'Giao tủ', itemType: 'task', quote: 'bịa', grounded: false, children: [] }],
    },
  ],
  warnings: ['Hợp đồng chưa ghi ngày ký.'],
  source: { kind: 'upload', fileName: 'hd.docx', format: 'docx', chars: 100 },
};

function pickFile(name = 'hd.docx', size = 2048) {
  const file = new File([new Uint8Array(size)], name);
  fireEvent.change(screen.getByLabelText('Tệp hợp đồng', { selector: 'input' }), { target: { files: [file] } });
  return file;
}

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

describe('ProjectFromContractDialog', () => {
  it('UI-01: tải tệp, đọc, sửa bản nháp rồi tạo; khách khớp tên được chọn sẵn', async () => {
    mocked.listCustomers.mockResolvedValue([{ id: 'k1', code: 'KH01', name: 'Công ty A' } as never]);
    mocked.proposeProjectFromContract.mockResolvedValue(PROPOSAL);
    mocked.createProjectFromProposal.mockResolvedValue({
      id: 'p1',
      code: 'DA-001',
      name: 'Cung cấp tủ RMU (sửa)',
      tasks: { created: 2, failed: 0 },
      contract: { status: 'skipped', message: 'Không lưu hợp đồng.' },
    } as never);
    const onOpenProject = jest.fn();
    const onCreated = jest.fn();
    render(<ProjectFromContractDialog open onClose={jest.fn()} onOpenProject={onOpenProject} onCreated={onCreated} />);

    expect((screen.getByRole('button', { name: 'Đọc hợp đồng' }) as HTMLButtonElement | HTMLInputElement).disabled).toBe(true);
    const file = pickFile();
    fireEvent.click(screen.getByRole('button', { name: 'Đọc hợp đồng' }));
    await waitFor(() => expect(mocked.proposeProjectFromContract).toHaveBeenCalledWith({ file }, expect.any(AbortSignal)));

    expect(await screen.findByText('Hợp đồng chưa ghi ngày ký.')).toBeTruthy();
    expect(screen.getByText(/^AI suy luận$/)).toBeTruthy();
    expect(screen.queryByText(/Không thấy câu này/)).toBeNull();
    expect(screen.getByText(/1 mục có căn cứ do AI suy luận/)).toBeTruthy();
    await waitFor(() => expect(mocked.listCustomers).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText('Tên dự án'), { target: { value: 'Cung cấp tủ RMU (sửa)' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xoá Giao tủ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tạo dự án' }));

    await waitFor(() =>
      expect(mocked.createProjectFromProposal).toHaveBeenCalledWith({
        project: { name: 'Cung cấp tủ RMU (sửa)', customerId: 'k1' },
        items: [{ title: 'Giao hàng', itemType: 'phase' }],
        contract: { mode: 'none' },
      }),
    );
    expect(await screen.findByText(/Đã tạo 2 công việc/)).toBeTruthy();
    expect(onCreated).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Mở dự án' }));
    expect(onOpenProject).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }));
  });

  it('UI-26: nhóm khung không xoá được; nhóm dự án gợi ý được gửi khi tạo (E8.T5)', async () => {
    mocked.listProjectGroups.mockResolvedValue({
      items: [{ id: 'g1', name: 'Dịch vụ Thí nghiệm', sortOrder: 1, projectCount: 3 }],
      canEdit: false,
    });
    mocked.proposeProjectFromContract.mockResolvedValue({
      ...PROPOSAL,
      project: { ...PROPOSAL.project, projectType: 'Dịch vụ Thí nghiệm' },
      items: [
        { key: 'g1', title: '1. KÝ KẾT HỢP ĐỒNG', itemType: 'phase', frame: true, children: [{ key: 's1', title: 'Ký hợp đồng', itemType: 'milestone', children: [] }] },
        { key: 'g2', title: '2. CHI PHÍ', itemType: 'phase', frame: true, children: [] },
      ],
    });
    mocked.createProjectFromProposal.mockResolvedValue({
      id: 'p1',
      code: 'DA-001',
      name: 'Cung cấp tủ RMU',
      tasks: { created: 3, failed: 0 },
      contract: { status: 'skipped' },
    } as never);
    render(<ProjectFromContractDialog open onClose={jest.fn()} onOpenProject={jest.fn()} />);
    pickFile();
    fireEvent.click(screen.getByRole('button', { name: 'Đọc hợp đồng' }));
    expect(await screen.findByRole('button', { name: 'Xoá Ký hợp đồng' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Xoá 1. KÝ KẾT HỢP ĐỒNG' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xoá 2. CHI PHÍ' })).toBeNull();
    await waitFor(() => expect(mocked.listProjectGroups).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Tạo dự án' }));
    await waitFor(() =>
      expect(mocked.createProjectFromProposal).toHaveBeenCalledWith(
        expect.objectContaining({
          project: expect.objectContaining({ projectType: 'Dịch vụ Thí nghiệm' }),
          items: [
            { title: '1. KÝ KẾT HỢP ĐỒNG', itemType: 'phase', children: [{ title: 'Ký hợp đồng', itemType: 'milestone' }] },
            { title: '2. CHI PHÍ', itemType: 'phase' },
          ],
        }),
      ),
    );
  });

  it('UI-29: kéo tệp vào vùng chọn tệp rồi đọc (E8.T8)', async () => {
    mocked.proposeProjectFromContract.mockResolvedValue(PROPOSAL);
    render(<ProjectFromContractDialog open onClose={jest.fn()} onOpenProject={jest.fn()} />);
    const zone = screen.getByRole('button', { name: 'Kéo tệp hợp đồng vào đây hoặc chọn từ máy' });
    const file = new File([new Uint8Array(2048)], 'keo-vao.docx');
    fireEvent.dragOver(zone, { dataTransfer: { files: [file] } });
    fireEvent.drop(zone, { dataTransfer: { files: [file] } });
    expect(screen.getByText('keo-vao.docx')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đọc hợp đồng' }));
    await waitFor(() => expect(mocked.proposeProjectFromContract).toHaveBeenCalledWith({ file }, expect.any(AbortSignal)));
  });

  it('UI-30: kéo tệp sai định dạng thì báo lỗi, không đọc (E8.T8)', async () => {
    render(<ProjectFromContractDialog open onClose={jest.fn()} onOpenProject={jest.fn()} />);
    const zone = screen.getByRole('button', { name: 'Kéo tệp hợp đồng vào đây hoặc chọn từ máy' });
    fireEvent.drop(zone, { dataTransfer: { files: [new File([new Uint8Array(10)], 'bang-gia.xlsx')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Đọc hợp đồng' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Chỉ nhận')));
    expect(mocked.proposeProjectFromContract).not.toHaveBeenCalled();
  });

  it('UI-03: bản scan báo chưa hỗ trợ và quay về bước chọn tệp', async () => {
    mocked.proposeProjectFromContract.mockRejectedValue({ code: 'CONTRACT_SCANNED_UNSUPPORTED', message: 'x' });
    render(<ProjectFromContractDialog open onClose={jest.fn()} onOpenProject={jest.fn()} />);
    pickFile('scan.pdf');
    fireEvent.click(screen.getByRole('button', { name: 'Đọc hợp đồng' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('chưa hỗ trợ bản scan')));
    expect(screen.getByRole('button', { name: 'Đọc hợp đồng' })).toBeTruthy();
  });

  it('UI-04: tệp sai định dạng bị chặn trước khi gửi', async () => {
    render(<ProjectFromContractDialog open onClose={jest.fn()} onOpenProject={jest.fn()} />);
    pickFile('bang-gia.xlsx');
    fireEvent.click(screen.getByRole('button', { name: 'Đọc hợp đồng' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Chỉ nhận')));
    expect(mocked.proposeProjectFromContract).not.toHaveBeenCalled();
  });

  it('UI-05: bản nháp lỗi (xoá hết việc) thì không gửi', async () => {
    mocked.proposeProjectFromContract.mockResolvedValue(PROPOSAL);
    render(<ProjectFromContractDialog open onClose={jest.fn()} onOpenProject={jest.fn()} />);
    pickFile();
    fireEvent.click(screen.getByRole('button', { name: 'Đọc hợp đồng' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xoá Giao hàng' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tạo dự án' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Chưa có công việc nào để tạo.'));
    expect(mocked.createProjectFromProposal).not.toHaveBeenCalled();
  });

  it('UI-10: nguồn Kinh doanh chọn sẵn tệp Word đính kèm, gửi kèm mã hợp đồng và gắn hợp đồng', async () => {
    mocked.loadCrmContractBrief.mockResolvedValue({ id: 'c1', code: 'HD-9', title: 'Tủ RMU', customerName: 'Công ty B', status: 'ACTIVE' });
    mocked.listCrmContractFiles.mockResolvedValue([
      { id: 'd-pdf', name: 'Bản ký', fileName: 'ban-ky.pdf', sizeBytes: 1000 },
      { id: 'd-word', name: 'Bản Word', fileName: 'hd.docx', sizeBytes: 2000 },
    ]);
    mocked.proposeProjectFromContract.mockResolvedValue({
      ...PROPOSAL,
      project: { ...PROPOSAL.project, crmCustomerId: 'cc1', customerName: 'Công ty B' },
      source: { kind: 'crm', crmContractId: 'c1', crmDocumentId: 'd-word' },
    });
    mocked.createProjectFromProposal.mockResolvedValue({
      id: 'p2', code: 'DA-2', name: 'x', tasks: { created: 2, failed: 0 }, contract: { status: 'linked' },
    } as never);
    render(<ProjectFromContractDialog open crmContractId="c1" customersManagedByCrm onClose={jest.fn()} onOpenProject={jest.fn()} />);

    expect(await screen.findByText('HD-9 · Tủ RMU')).toBeTruthy();
    expect((screen.getByRole('radio', { name: /hd\.docx/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Đọc hợp đồng' }));
    await waitFor(() =>
      expect(mocked.proposeProjectFromContract).toHaveBeenCalledWith({ crmContractId: 'c1', crmDocumentId: 'd-word' }, expect.any(AbortSignal)),
    );
    expect((await screen.findByDisplayValue('Công ty B') as HTMLButtonElement | HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Tạo dự án' }));
    await waitFor(() =>
      expect(mocked.createProjectFromProposal).toHaveBeenCalledWith(
        expect.objectContaining({ project: expect.objectContaining({ crmCustomerId: 'cc1' }), contract: { mode: 'crm', crmContractId: 'c1' } }),
      ),
    );
    expect(await screen.findByText('Đã gắn hợp đồng Kinh doanh với dự án.')).toBeTruthy();
  });

  it('UI-11: nguồn Kinh doanh chỉ dùng thông tin hệ thống thì không gửi tệp', async () => {
    mocked.loadCrmContractBrief.mockResolvedValue({ id: 'c1', code: 'HD-9', title: 'Tủ', customerName: 'B', status: 'ACTIVE' });
    mocked.listCrmContractFiles.mockResolvedValue([]);
    mocked.proposeProjectFromContract.mockReturnValue(new Promise(() => undefined));
    render(<ProjectFromContractDialog open crmContractId="c1" onClose={jest.fn()} onOpenProject={jest.fn()} />);
    expect(await screen.findByText('HD-9 · Tủ')).toBeTruthy();
    expect((await screen.findByRole('radio', { name: /Chỉ dùng thông tin hợp đồng/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Đọc hợp đồng' }));
    expect(await screen.findByText('Đang đọc hợp đồng…')).toBeTruthy();
    expect(mocked.proposeProjectFromContract).toHaveBeenCalledWith({ crmContractId: 'c1' }, expect.any(AbortSignal));
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ đọc' }));
    expect(await screen.findByRole('button', { name: 'Đọc hợp đồng' })).toBeTruthy();
  });
});
