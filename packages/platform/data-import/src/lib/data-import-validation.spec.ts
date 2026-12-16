import type { DataImportDataset } from '@enterprise-platform/contracts-data-import';
import { validateImportDataset, type ExistingCoreImportState } from './data-import-validation.js';

const EMPTY: ExistingCoreImportState = {
  userEmails: new Set(),
  nodeTypeCodes: new Set(),
  treeCodes: new Set(),
  nodeCodes: new Set(),
  assignmentKeys: new Set(),
};

function dataset(emails: string[]): DataImportDataset {
  const empty = Object.fromEntries(
    ['organizationNodeTypes', 'organizationTrees', 'organizationNodes', 'organizationAssignments', 'inventorySettings',
      'inventoryWarehouses', 'inventoryMaterials', 'inventoryAssets', 'inventoryOpeningStock', 'procedureDefinitions',
      'procedureInstances', 'maintenanceSchedules'].map((key) => [key, []]),
  );
  return {
    ...empty,
    users: emails.map((email) => ({ fullName: 'A', email, temporaryPassword: 'secret1', systemRole: 'tenant-user' })),
  } as unknown as DataImportDataset;
}

describe('validateImportDataset: email người dùng theo tenant', () => {
  it('nhận mọi đuôi tên miền miễn nhãn sau @ đúng slug', () => {
    const issues = validateImportDataset(dataset(['a@posotec.com', 'b@posotec.vn', 'c@posotec.com.vn']), EMPTY, 'posotec');
    expect(issues.filter((issue) => issue.level === 'error')).toEqual([]);
  });

  it('báo lỗi email thuộc tenant khác hoặc tên miền lạ', () => {
    const issues = validateImportDataset(dataset(['a@savinajsc.com', 'b@gmail.com', 'c@inactive.invalid']), EMPTY, 'posotec');
    expect(issues.filter((issue) => issue.code === 'USER_EMAIL_TENANT_MISMATCH').map((issue) => issue.row)).toEqual([2, 3, 4]);
  });

  it('không truyền slug thì giữ hành vi cũ', () => {
    const issues = validateImportDataset(dataset(['a@gmail.com']), EMPTY);
    expect(issues.some((issue) => issue.code === 'USER_EMAIL_TENANT_MISMATCH')).toBe(false);
  });
});
