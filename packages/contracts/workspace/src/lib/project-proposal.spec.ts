import {
  buildProposalProjectName,
  countProposalItems,
  formatProposalValue,
  isValidDateOnly,
  PROJECT_PROPOSAL_ERRORS,
  PROJECT_PROPOSAL_SETTINGS_DEFAULTS,
  projectProposalSettingsError,
} from './project-proposal.js';

describe('project-proposal', () => {
  it('isValidDateOnly chỉ nhận ngày YYYY-MM-DD có thật', () => {
    expect(isValidDateOnly('2027-02-28')).toBe(true);
    expect(isValidDateOnly('2028-02-29')).toBe(true);
    expect(isValidDateOnly('2027-02-30')).toBe(false);
    expect(isValidDateOnly('05/02/2027')).toBe(false);
    expect(isValidDateOnly('2027-2-5')).toBe(false);
    expect(isValidDateOnly(undefined)).toBe(false);
  });

  it('countProposalItems đếm cả mục con', () => {
    expect(countProposalItems([{ children: [{ children: [{}] }, {}] }, {}])).toBe(5);
    expect(countProposalItems([])).toBe(0);
  });

  it('mọi mã lỗi có câu tiếng Việt', () => {
    for (const message of Object.values(PROJECT_PROPOSAL_ERRORS)) expect(message.length).toBeGreaterThan(10);
    expect(PROJECT_PROPOSAL_ERRORS.CONTRACT_SCANNED_UNSUPPORTED).toContain('chưa hỗ trợ bản scan');
  });
});

describe('cài đặt tạo dự án từ hợp đồng', () => {
  const base = PROJECT_PROPOSAL_SETTINGS_DEFAULTS;

  it('mặc định hợp lệ, có 4 nhóm khung', () => {
    expect(projectProposalSettingsError(base)).toBeUndefined();
    expect(base.groups.map((group) => group.role)).toEqual(['signing', 'execution', 'none', 'payment']);
  });

  it('báo lỗi nhóm trống, trùng tên, trùng vai trò; cho nhiều nhóm để trống và khung rỗng', () => {
    expect(projectProposalSettingsError({ ...base, groups: [{ name: ' ', role: 'none' }] })).toContain('không được để trống');
    expect(projectProposalSettingsError({ ...base, groups: [{ name: 'A', role: 'none' }, { name: 'a', role: 'none' }] })).toContain('bị trùng');
    expect(projectProposalSettingsError({ ...base, groups: [{ name: 'A', role: 'signing' }, { name: 'B', role: 'signing' }] })).toContain('Chỉ một nhóm');
    expect(projectProposalSettingsError({ ...base, groups: [{ name: 'A', role: 'none' }, { name: 'B', role: 'none' }] })).toBeUndefined();
    expect(projectProposalSettingsError({ ...base, groups: [] })).toBeUndefined();
  });

  it('báo lỗi số mục, mẫu tên và biến lạ', () => {
    expect(projectProposalSettingsError({ ...base, maxItems: 2 })).toContain('Số mục');
    expect(projectProposalSettingsError({ ...base, maxItems: 10.5 })).toContain('Số mục');
    expect(projectProposalSettingsError({ ...base, nameTemplate: '' })).toContain('Mẫu tên');
    expect(projectProposalSettingsError({ ...base, nameTemplate: '{ten} - {kh}' })).toContain('{kh}');
    expect(projectProposalSettingsError({ ...base, extraInstructions: 'x'.repeat(2001) })).toContain('Hướng dẫn');
  });

  it('ghép tên theo mẫu, bỏ phần có biến trống', () => {
    const template = base.nameTemplate;
    expect(buildProposalProjectName(template, { ten: 'Thí nghiệm dầu MBA', khach: 'Công ty A', gia_tri: '39.193.200' })).toBe(
      'Thí nghiệm dầu MBA - Công ty A - 39.193.200 VND',
    );
    expect(buildProposalProjectName(template, { ten: 'Thí nghiệm dầu MBA', khach: 'Công ty A' })).toBe('Thí nghiệm dầu MBA - Công ty A');
    expect(buildProposalProjectName('{so_hd} {ten}', { ten: 'Cung cấp tủ', so_hd: 'HD-01' })).toBe('HD-01 Cung cấp tủ');
    expect(buildProposalProjectName('{khach}', { ten: 'Cung cấp tủ' })).toBe('Cung cấp tủ');
  });

  it('định dạng giá trị kiểu Việt Nam', () => {
    expect(formatProposalValue(223877520)).toMatch(/^223[.\u00a0]877[.\u00a0]520$/);
    expect(formatProposalValue(undefined)).toBe('');
    expect(formatProposalValue(0)).toBe('');
  });
});

