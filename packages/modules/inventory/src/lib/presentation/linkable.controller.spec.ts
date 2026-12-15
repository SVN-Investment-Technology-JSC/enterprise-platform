import type { LinkableObject } from '@enterprise-platform/contracts-integration';
import { withoutCostFields } from './linkable.controller.js';

describe('hồ sơ liên kết của Kho: giá nhập là giá vốn', () => {
  const material: LinkableObject = {
    kind: 'inventory_material',
    id: 'M1',
    code: 'M1',
    label: 'M1 - Cáp',
    launchUrl: '/modules/inventory#materials/M1',
    fields: [
      { key: 'name', label: 'Tên vật tư', type: 'text', value: 'Cáp' },
      { key: 'purchasePrice', label: 'Giá nhập', type: 'money', value: 800_000 },
      { key: 'salePrice', label: 'Giá bán', type: 'money', value: 1_000_000 },
    ],
    upstream: [],
  } as unknown as LinkableObject;

  it('bỏ dòng giá nhập (nằm trong danh sách fields nên che theo tên khoá của interceptor không bắt được), giữ giá bán và các dòng khác', () => {
    const result = withoutCostFields(material);
    expect(result.fields.map((field) => field.key)).toEqual(['name', 'salePrice']);
    expect(JSON.stringify(result)).not.toContain('800000');
    expect(material.fields).toHaveLength(3);
  });
});
