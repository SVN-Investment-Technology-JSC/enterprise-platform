import { DEFAULT_CONTRACT_PROCESS_SETTINGS } from '@enterprise-platform/contracts-crm';
import {
  matchesAssignee,
  normalizeContractProcessSettings,
  parseContractSigner,
  readContractProcessSettings,
} from './contract-process.js';

const ID = '11111111-1111-4111-8111-111111111111';
const step = (extra: Record<string, unknown> = {}) => ({ id: 'mau', name: 'Thống nhất mẫu', gate: 'SUBMIT', ...extra });
const settings = (steps: unknown[], signerMode = 'OFF') => ({ steps, signerMode });
const ids = () => {
  let n = 0;
  return () => `new-${++n}`;
};

describe('cấu hình bước chuẩn bị hợp đồng', () => {
  it('điền giá trị mặc định, cấp mã cho bước trống hoặc trùng mã', () => {
    const result = normalizeContractProcessSettings(settings([step(), step(), step({ id: '' })]), ids());
    expect(result.steps.map((item) => item.id)).toEqual(['mau', 'new-1', 'new-2']);
    expect(result.steps[0]).toEqual({
      id: 'mau',
      name: 'Thống nhất mẫu',
      description: null,
      gate: 'SUBMIT',
      requireDocument: false,
      documentTypeId: null,
      requireNote: false,
      resetOnEdit: false,
      contractTypes: [],
      assignees: [],
      active: true,
    });
  });

  it('bỏ loại tài liệu khi bước không yêu cầu tài liệu', () => {
    expect(normalizeContractProcessSettings(settings([step({ documentTypeId: ID })])).steps[0].documentTypeId).toBeNull();
  });

  it.each([
    ['quá số bước', settings(Array.from({ length: 13 }, (_, i) => step({ id: `s${i}` })))],
    ['mã không an toàn', settings([step({ id: 'a/b' })])],
    ['thiếu tên', settings([step({ name: ' ' })])],
    ['gate lạ', settings([step({ gate: 'X' })])],
    ['loại hợp đồng lạ', settings([step({ contractTypes: ['X'] })])],
    ['loại tài liệu không phải uuid', settings([step({ requireDocument: true, documentTypeId: 'abc' })])],
    ['người thực hiện sai', settings([step({ assignees: [{ type: 'team', id: ID }] })])],
    ['người thực hiện trùng', settings([step({ assignees: [{ type: 'user', id: ID }, { type: 'user', id: ID }] })])],
    ['cách ghi người ký lạ', settings([], 'ALWAYS')],
  ])('từ chối: %s', (_label, input) => {
    expect(() => normalizeContractProcessSettings(input)).toThrow();
  });

  it('dữ liệu lưu hỏng rơi về mặc định', () => {
    expect(readContractProcessSettings('hỏng')).toEqual(DEFAULT_CONTRACT_PROCESS_SETTINGS);
    expect(readContractProcessSettings({ steps: 1, signerMode: 'OFF' })).toEqual(DEFAULT_CONTRACT_PROCESS_SETTINGS);
  });

  it('khớp người thực hiện theo người, chức danh, đơn vị cha', () => {
    const assignees = [{ type: 'unit' as const, id: ID, label: '' }];
    expect(matchesAssignee(assignees, 'u1', ['con', ID.toUpperCase()])).toBe(true);
    expect(matchesAssignee(assignees, 'u1', ['khac'])).toBe(false);
    expect(matchesAssignee([{ type: 'user', id: ID, label: '' }], ID.toUpperCase())).toBe(true);
  });

  it('người ký theo cách ghi', () => {
    expect(parseContractSigner('OFF', { name: 'A' })).toBeNull();
    expect(parseContractSigner('OPTIONAL', { title: 'GĐ' })).toBeNull();
    expect(parseContractSigner('OPTIONAL', { name: ' A ' })).toEqual({ name: 'A', title: null, authorization: null });
    expect(() => parseContractSigner('REQUIRED', {})).toThrow('họ tên người ký');
    expect(() => parseContractSigner('REQUIRED', { name: 'x'.repeat(201) })).toThrow('200');
  });
});
