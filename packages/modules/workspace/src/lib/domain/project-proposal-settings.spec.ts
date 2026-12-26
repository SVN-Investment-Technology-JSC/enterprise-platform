import { PROJECT_PROPOSAL_SETTINGS_DEFAULTS } from '@enterprise-platform/contracts-workspace';
import { normalizeProposalSettings, readProposalSettingsBody } from './project-proposal-settings.js';

describe('normalizeProposalSettings', () => {
  it('chưa lưu: mặc định, tên doanh nghiệp lấy từ biến môi trường', () => {
    expect(normalizeProposalSettings(null, ['Công ty Env'])).toEqual({ ...PROJECT_PROPOSAL_SETTINGS_DEFAULTS, ownCompanies: ['Công ty Env'] });
  });

  it('thiếu trường hay sai kiểu thì lấy mặc định từng trường; đã lưu tên doanh nghiệp (kể cả rỗng) thì không dùng biến môi trường', () => {
    const settings = normalizeProposalSettings({ numberGroups: false, maxItems: 'x', ownCompanies: [] }, ['Công ty Env']);
    expect(settings.numberGroups).toBe(false);
    expect(settings.maxItems).toBe(PROJECT_PROPOSAL_SETTINGS_DEFAULTS.maxItems);
    expect(settings.groups).toEqual(PROJECT_PROPOSAL_SETTINGS_DEFAULTS.groups);
    expect(settings.ownCompanies).toEqual([]);
  });

  it('giữ khung rỗng (không dùng khung); vai trò lạ thành để trống', () => {
    expect(normalizeProposalSettings({ groups: [] }).groups).toEqual([]);
    expect(normalizeProposalSettings({ groups: [{ name: 'A', role: 'lạ' }] }).groups).toEqual([{ name: 'A', role: 'none' }]);
  });

  it('dữ liệu hỏng (vi phạm giới hạn) thì dùng mặc định', () => {
    const broken = normalizeProposalSettings({ groups: [{ name: 'A', role: 'signing' }, { name: 'B', role: 'signing' }], ownCompanies: ['X'] });
    expect(broken.groups).toEqual(PROJECT_PROPOSAL_SETTINGS_DEFAULTS.groups);
    expect(broken.ownCompanies).toEqual(['X']);
  });
});

describe('readProposalSettingsBody', () => {
  it('thiếu trường hay sai kiểu thì báo lỗi', () => {
    expect(() => readProposalSettingsBody(null)).toThrow('Cài đặt không hợp lệ');
    expect(() => readProposalSettingsBody({ ...PROJECT_PROPOSAL_SETTINGS_DEFAULTS, groups: 'x' })).toThrow('Khung dự án');
    expect(() => readProposalSettingsBody({ ...PROJECT_PROPOSAL_SETTINGS_DEFAULTS, numberGroups: 'true' })).toThrow();
    expect(() => readProposalSettingsBody({ ...PROJECT_PROPOSAL_SETTINGS_DEFAULTS, nameTemplate: '{la}' })).toThrow('{la}');
  });

  it('làm sạch khoảng trắng', () => {
    const settings = readProposalSettingsBody({
      ...PROJECT_PROPOSAL_SETTINGS_DEFAULTS,
      groups: [{ name: '  Ký   kết ', role: 'signing' }],
      nameTemplate: ' {ten} ',
      ownCompanies: [' A ', ' '],
    });
    expect(settings.groups).toEqual([{ name: 'Ký kết', role: 'signing' }]);
    expect(settings.nameTemplate).toBe('{ten}');
    expect(settings.ownCompanies).toEqual(['A']);
  });
});
