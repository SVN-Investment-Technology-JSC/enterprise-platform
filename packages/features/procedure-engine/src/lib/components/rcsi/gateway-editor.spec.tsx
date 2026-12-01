/** @jest-environment jsdom */
import type {
  ProcedureConditionRule,
  ProcedureDefinition,
  ProcedureGatewayDefinition,
} from '@enterprise-platform/contracts-procedure-engine';
import { fireEvent, render, screen } from '@testing-library/react';
import { GatewayEditor } from './gateway-editor';

// jsdom của Jest chưa có structuredClone mà GatewayEditor dùng để sao bản nháp.
if (typeof globalThis.structuredClone !== 'function') {
  globalThis.structuredClone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
}

const definition: ProcedureDefinition = {
  id: 'def',
  code: 'DEF',
  name: 'Quy trình thử',
  kind: 'process',
  status: 'draft',
  versionNumber: 1,
  steps: [
    { id: 's1', key: 'B1', order: 1, name: 'Lập đề nghị', assignments: [], attributes: [{ id: 'a1', code: 'gia', name: 'Giá trị', type: 'money', required: true }] },
    { id: 's2', key: 'B2', order: 2, name: 'Duyệt', assignments: [] },
  ],
  attributes: [{ id: 'a2', code: 'ty_le', name: 'Tỷ lệ', type: 'percent', required: true }],
  createdAt: '2026-11-30T00:00:00.000Z',
  updatedAt: '2026-11-30T00:00:00.000Z',
};

const gatewayWith = (rule: ProcedureConditionRule): ProcedureGatewayDefinition => ({
  id: 'g1',
  key: 'G1',
  name: 'Theo giá trị',
  type: 'exclusive',
  afterStepId: 's1',
  branches: [
    { id: 'n1', key: 'N1', label: 'Lớn', isDefault: false, condition: { combinator: 'and', rules: [rule] }, stepIds: [] },
    { id: 'md', key: 'MD', label: 'Ngược lại', isDefault: true, stepIds: [] },
  ],
});

const renderEditor = (rule: ProcedureConditionRule) =>
  render(
    <GatewayEditor definition={definition} gateway={gatewayWith(rule)} onClose={jest.fn()} onSave={jest.fn()} onRemove={jest.fn()} />,
  );

describe('GatewayEditor: điều kiện công thức', () => {
  it('mỗi vế hiện đúng chế độ: biến, giá trị hoặc công thức', () => {
    renderEditor({ id: 'r1', kind: 'formula', operator: 'between', left: '[ty_le]', right: '2', rightTo: '[B1.gia] * 2' });
    // Vế trái là một biến: không có ô công thức ở vế trái.
    expect(screen.queryByLabelText('Vế trái: công thức')).toBeNull();
    // Vế phải là số thuần: ô giá trị.
    expect((screen.getByLabelText('Từ (vế phải): giá trị') as HTMLInputElement).value).toBe('2');
    // Cận trên là biểu thức: ô công thức.
    expect((screen.getByLabelText('Đến (cận trên): công thức') as HTMLTextAreaElement).value).toBe('[B1.gia] * 2');
  });

  it('lỗi cú pháp hiện ngay khi gõ, kèm vị trí', () => {
    renderEditor({ id: 'r1', kind: 'formula', operator: 'gt', left: '[ty_le] * 2', right: '1' });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(screen.getByLabelText('Vế trái: công thức'), { target: { value: '[ty_le] * (2 +' } });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/^Vị trí \d+: /);
    fireEvent.change(screen.getByLabelText('Vế trái: công thức'), { target: { value: '[ty_le] * 2' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('báo biến không nằm trong danh sách dùng được', () => {
    renderEditor({ id: 'r1', kind: 'formula', operator: 'gt', left: '[khong_co] + 1', right: '1' });
    expect(screen.getByRole('alert').textContent).toContain('[khong_co] không dùng được');
  });

  it('ô thử nhanh tính đúng kết quả', () => {
    renderEditor({ id: 'r1', kind: 'formula', operator: 'gt', left: '[ty_le] * 2 + [B1.gia]', right: '1' });
    fireEvent.click(screen.getByRole('button', { name: 'Thử nhanh' }));
    fireEvent.change(screen.getByLabelText('Giá trị mẫu của [ty_le]'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Giá trị mẫu của [B1.gia]'), { target: { value: '100' } });
    expect(screen.getByText('Kết quả: 110')).toBeTruthy();
  });

  it('có nút Chèn biến; mô tả điều kiện dùng tên thuộc tính', () => {
    renderEditor({ id: 'r1', kind: 'formula', operator: 'gte', left: '[ty_le] * 1.1', right: '[B1.gia] + 100' });
    expect(screen.queryAllByPlaceholderText('Chèn biến').length + screen.queryAllByText('Chèn biến').length).toBeGreaterThan(0);
    expect(screen.getByText('[Tỷ lệ] × 1,1 ≥ [Giá trị] + 100')).toBeTruthy();
  });

  it('luật đơn giản số có nút Dùng công thức; đổi xong thành luật công thức', () => {
    renderEditor({ id: 'r1', attribute: { scope: 'process', code: 'ty_le' }, operator: 'gt', value: 5 });
    fireEvent.click(screen.getByRole('button', { name: 'Dùng công thức' }));
    // Vế trái giờ là biến [ty_le], vế phải là giá trị 5.
    expect((screen.getByLabelText('Vế phải: giá trị') as HTMLInputElement).value).toBe('5');
  });

  it('không dùng thẻ select và không có emoji', () => {
    const { container } = renderEditor({ id: 'r1', kind: 'formula', operator: 'gt', left: '[ty_le] * 2', right: '1' });
    expect(container.querySelector('select')).toBeNull();
    expect(document.body.querySelector('select')).toBeNull();
    expect(/\p{Emoji_Presentation}/u.test(document.body.textContent ?? '')).toBe(false);
  });
});
