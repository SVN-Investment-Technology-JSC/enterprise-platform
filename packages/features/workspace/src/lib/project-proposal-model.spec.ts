import type { ProjectProposal } from '@enterprise-platform/contracts-workspace';
import {
  addChildItem,
  addRootItem,
  countDraftItems,
  draftError,
  draftFromProposal,
  draftToRequest,
  fileError,
  flattenDraft,
  matchCustomer,
  proposalErrorMessage,
  removeItem,
  updateItem,
} from './project-proposal-model';

const proposal: ProjectProposal = {
  project: { name: 'Cung cấp tủ RMU', customerName: 'Công ty Cổ phần Năng lượng Hòa Phú', startDate: '2027-01-05' },
  contract: { code: 'HD-01', name: 'Mua bán tủ', value: 1000, signedDate: '2027-01-04' },
  items: [
    {
      key: 'i1',
      title: 'Giao hàng',
      itemType: 'phase',
      children: [
        { key: 'i1.2', title: 'Giao tủ', itemType: 'task', quote: 'giao hàng 30 ngày', grounded: true, plannedEnd: '2027-02-04', children: [] },
        { key: 'i1.3', title: 'Tạm ứng', itemType: 'milestone', quote: 'bịa', grounded: false, children: [] },
      ],
    },
  ],
  warnings: ['Chưa ghi ngày ký.'],
  source: { kind: 'upload', fileName: 'hd.docx', format: 'docx', chars: 100 },
};

describe('project-proposal-model', () => {
  it('bản nháp từ đề xuất tải tệp: không lưu hợp đồng, giữ gợi ý khách; đếm mục không khớp câu gốc', () => {
    const draft = draftFromProposal(proposal);
    expect(draft).toMatchObject({ name: 'Cung cấp tủ RMU', contractMode: 'none', contractValue: '1000', customerHint: 'Công ty Cổ phần Năng lượng Hòa Phú' });
    expect(countDraftItems(draft.items)).toEqual({ total: 3, ungrounded: 1 });
  });

  it('nguồn Kinh doanh: mặc định gắn hợp đồng đó và khách CRM', () => {
    const draft = draftFromProposal({ ...proposal, project: { ...proposal.project, crmCustomerId: 'cc1' }, source: { kind: 'crm', crmContractId: 'k1' } });
    expect(draftToRequest(draft)).toMatchObject({ project: { crmCustomerId: 'cc1' }, contract: { mode: 'crm', crmContractId: 'k1' } });
  });

  it('sửa, xoá, thêm mục; không thêm con quá 3 cấp', () => {
    let items = draftFromProposal(proposal).items;
    items = updateItem(items, 'i1.2', { title: 'Giao tủ RMU' });
    items = removeItem(items, 'i1.3');
    items = addChildItem(items, 'i1.2');
    const deepKey = flattenDraft(items)[2].item.key;
    expect(flattenDraft(addChildItem(items, deepKey))).toHaveLength(3);
    items = addRootItem(items, 'milestone');
    expect(flattenDraft(items).map((row) => [row.item.title, row.depth, row.item.itemType])).toEqual([
      ['Giao hàng', 1, 'phase'],
      ['Giao tủ RMU', 2, 'task'],
      ['', 3, 'task'],
      ['', 1, 'milestone'],
    ]);
  });

  it('nhóm khung không xoá được; nhóm dự án vào request (E8.T5)', () => {
    const draft = draftFromProposal({
      ...proposal,
      project: { ...proposal.project, projectType: 'Bán hàng' },
      items: [{ key: 'g1', title: '1. KÝ KẾT', itemType: 'phase', frame: true, children: [{ key: 's1', title: 'Ký', itemType: 'milestone', children: [] }] }],
    });
    expect(draft.items[0]?.frame).toBe(true);
    expect(removeItem(draft.items, 'g1')).toHaveLength(1);
    expect(removeItem(draft.items, 's1')[0]?.children).toEqual([]);
    expect(draftToRequest(draft).project).toMatchObject({ projectType: 'Bán hàng' });
    expect(draftToRequest({ ...draft, projectType: '' }).project).not.toHaveProperty('projectType');
  });

  it('kiểm bản nháp: tên, ngày, mục trống, giai đoạn cấp dưới, phần hợp đồng', () => {
    const draft = draftFromProposal(proposal);
    expect(draftError(draft)).toBeUndefined();
    expect(draftError({ ...draft, name: ' ' })).toBe('Nhập tên dự án.');
    expect(draftError({ ...draft, endDate: '2027-01-01' })).toContain('trước ngày bắt đầu');
    expect(draftError({ ...draft, items: addRootItem(draft.items) })).toBe('Có công việc chưa có tên.');
    expect(draftError({ ...draft, items: updateItem(draft.items, 'i1.2', { itemType: 'phase' }) })).toContain('cấp đầu');
    expect(draftError({ ...draft, items: [] })).toContain('Chưa có công việc');
    expect(draftError({ ...draft, contractMode: 'create' })).toBe('Chọn khách hàng để lưu hợp đồng.');
    expect(draftError({ ...draft, contractMode: 'create', customerId: 'c1', contractCode: '' })).toBe('Nhập mã hợp đồng.');
  });

  it('đổi sang request: bỏ trường rỗng, lưu hợp đồng Workspace có giá trị số', () => {
    const draft = { ...draftFromProposal(proposal), customerId: 'c1', contractMode: 'create' as const };
    expect(draftToRequest(draft)).toEqual({
      project: { name: 'Cung cấp tủ RMU', startDate: '2027-01-05', customerId: 'c1' },
      items: [
        {
          title: 'Giao hàng',
          itemType: 'phase',
          children: [
            { title: 'Giao tủ', itemType: 'task', plannedEnd: '2027-02-04' },
            { title: 'Tạm ứng', itemType: 'milestone' },
          ],
        },
      ],
      contract: { mode: 'create', code: 'HD-01', name: 'Mua bán tủ', value: 1000, signedDate: '2027-01-04' },
    });
  });

  it('gợi ý khách: bỏ dấu, chứa nhau, mơ hồ thì không chọn', () => {
    const options = [{ id: '1', name: 'CÔNG TY CỔ PHẦN NĂNG LƯỢNG HOÀ PHÚ' }, { id: '2', name: 'Công ty B' }];
    expect(matchCustomer(options, 'Công ty Cổ phần Năng lượng Hòa Phú')?.id).toBe('1');
    expect(matchCustomer([{ id: '1', name: 'Công ty Cổ phần Năng lượng Hòa Phú' }], 'CONG TY CO PHAN NANG LUONG HOA PHU')?.id).toBe('1');
    expect(matchCustomer([{ id: '3', name: 'Năng lượng Hòa Phú' }], 'Công ty Cổ phần Năng lượng Hòa Phú')?.id).toBe('3');
    expect(matchCustomer(options, 'Công ty')).toBeUndefined();
    expect(matchCustomer(options, '')).toBeUndefined();
  });

  it('kiểm tệp và câu báo lỗi theo mã', () => {
    expect(fileError({ name: 'a.xlsx', size: 10 })).toContain('Chỉ nhận');
    expect(fileError({ name: 'a.PDF', size: 21 * 1024 * 1024 })).toContain('20 MB');
    expect(fileError({ name: 'a.docx', size: 10 })).toBeUndefined();
    expect(proposalErrorMessage({ code: 'CONTRACT_SCANNED_UNSUPPORTED', message: 'x' })).toContain('chưa hỗ trợ bản scan');
    expect(proposalErrorMessage({ code: 'KHAC', message: 'Câu máy chủ' })).toBe('Câu máy chủ');
    expect(proposalErrorMessage(new TypeError('Failed to fetch'))).toContain('Không đọc được');
  });
});
