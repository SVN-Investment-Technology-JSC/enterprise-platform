/** @jest-environment jsdom */
import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { HrmPayItem } from '@enterprise-platform/contracts-hrm';
import { HrmApiError, hrmFetch } from '../../hrm-api';
import { newLineKey, type LineDraft } from '../../pay-policy-form';
import { PayLinesEditor } from './pay-lines-editor';
import { EmployeePayPolicySection } from './pay-policy-preview';

jest.mock('../../hrm-api', () => {
  const actual = jest.requireActual('../../hrm-api');
  return { ...actual, hrmFetch: jest.fn() };
});
jest.mock('@enterprise-platform/shared-ui', () => {
  const actual = jest.requireActual('@enterprise-platform/shared-ui');
  return {
    ...actual,
    SearchableSelect: ({
      options,
      value,
      placeholder,
      onChange,
      disabled,
    }: {
      options: { value: string; label: string }[];
      value: string;
      placeholder?: string;
      disabled?: boolean;
      onChange: (value: string) => void;
    }) => (
      <select aria-label={placeholder ?? 'Lựa chọn'} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="">--</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    ),
  };
});

const fetchMock = hrmFetch as jest.MockedFunction<typeof hrmFetch>;
const NOW = '2026-12-01T00:00:00.000Z';
const item = (id: string, name: string, category: HrmPayItem['category']): HrmPayItem => ({
  id,
  code: id.toUpperCase(),
  name,
  category,
  taxable: true,
  insurable: false,
  sortOrder: 0,
  status: 'ACTIVE',
  systemKey: null,
  createdAt: NOW,
  updatedAt: NOW,
});
const ITEMS = [item('lunch', 'Phụ cấp ăn trưa', 'ALLOWANCE'), item('si', 'BHXH', 'INSURANCE')];

function Harness({ initial, readOnly = false }: { initial: LineDraft[]; readOnly?: boolean }) {
  const [lines, setLines] = useState(initial);
  return <PayLinesEditor lines={lines} items={ITEMS} readOnly={readOnly} onChange={setLines} />;
}

describe('PayLinesEditor', () => {
  it('chọn khoản gợi ý cách tính; đổi cách tính thì form thông số đổi theo; diễn giải cập nhật khi gõ', () => {
    render(<Harness initial={[{ key: newLineKey(), payItemId: '', method: '', params: {} }]} />);
    fireEvent.change(screen.getByLabelText('Chọn khoản (dòng 1)'), { target: { value: 'lunch' } });
    // Phụ cấp → mặc định "Cố định theo tháng": có ô số tiền mỗi tháng.
    expect(screen.getByLabelText('Số tiền mỗi tháng')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Chọn cách tính'), { target: { value: 'PER_WORKDAY' } });
    expect(screen.queryByLabelText('Số tiền mỗi tháng')).toBeNull();
    fireEvent.change(screen.getByLabelText('Số tiền mỗi công'), { target: { value: '30000' } });
    expect(screen.getByTestId('pay-line-explanation').textContent).toContain('30.000 đ × số công hưởng lương');
    // Cách tính chỉ dành cho bảo hiểm không có trong danh sách của khoản phụ cấp.
    const methods = [...(screen.getByLabelText('Chọn cách tính') as HTMLSelectElement).options].map((o) => o.value);
    expect(methods).not.toContain('INSURANCE');
    expect(methods).toContain('NONE');
  });

  it('công thức: bấm chọn biến và hàm chèn vào ô, hiện cách đọc và kết quả xem thử với số mẫu; công thức sai báo lỗi', () => {
    render(<Harness initial={[{ key: newLineKey(), payItemId: 'si', method: 'FORMULA', params: { expression: '' } }]} />);
    const box = screen.getByLabelText('Công thức') as HTMLTextAreaElement;
    // Biến thuộc nhóm đầu tiên; bấm hai biến và một phép tính.
    fireEvent.click(screen.getByRole('button', { name: 'Mức lương hồ sơ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chèn ÷' }));
    fireEvent.click(screen.getByRole('button', { name: 'Công chuẩn của kỳ' }));
    expect(box.value).toBe('BASE_SALARY / STANDARD_WORKDAYS');
    expect(screen.getByTestId('pay-formula-reading').textContent).toBe('= [Mức lương hồ sơ] ÷ [Công chuẩn của kỳ]');
    // Số mẫu có sẵn: 10.000.000 / 26.
    expect(screen.getByTestId('pay-formula-result').textContent).toContain('384.615,38');
    fireEvent.change(screen.getByLabelText('Số mẫu: Mức lương hồ sơ'), { target: { value: '13000000' } });
    expect(screen.getByTestId('pay-formula-result').textContent).toContain('500.000');
    // Chuyển nhóm: có biến chấm công.
    fireEvent.click(screen.getByRole('tab', { name: 'Đi muộn, về sớm, vắng' }));
    fireEvent.click(screen.getByRole('button', { name: 'Số lần đi muộn' }));
    expect(box.value).toBe('BASE_SALARY / STANDARD_WORKDAYS LATE_TIMES');
    expect(screen.getByTestId('pay-formula-error').textContent).toBeTruthy();
    // Khoản lương khác gọi bằng tên, chèn mã; không có chính khoản đang sửa.
    fireEvent.click(screen.getByRole('tab', { name: 'Khoản lương khác' }));
    expect(screen.queryByRole('button', { name: 'BHXH' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Phụ cấp ăn trưa' }));
    expect(box.value).toContain('LUNCH');
    expect(screen.getByTestId('pay-line-explanation').textContent).toContain('[Phụ cấp ăn trưa]');
  });

  it('công thức: chỉ xem thì không có bảng chọn biến', () => {
    render(<Harness readOnly initial={[{ key: newLineKey(), payItemId: 'si', method: 'FORMULA', params: { expression: 'BASE_SALARY * 2' } }]} />);
    expect((screen.getByLabelText('Công thức') as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.queryByRole('tab', { name: 'Lương và công' })).toBeNull();
    expect(screen.getByTestId('pay-formula-result').textContent).toContain('20.000.000');
  });

  it('chuyên cần: có các ô điều kiện, ô không bắt buộc ghi rõ', () => {
    render(<Harness initial={[{ key: newLineKey(), payItemId: 'lunch', method: 'ATTENDANCE_RULE', params: { amount: '500000', maxLateTimes: '3', prorate: 'NONE' } }]} />);
    expect(screen.getByLabelText('Đi muộn tối đa (lần) (không bắt buộc)')).toBeTruthy();
    expect(screen.getByTestId('pay-line-explanation').textContent).toBe(
      'Diễn giải500.000 đ nếu đi muộn không quá 3 lần; không đạt thì 0',
    );
  });

  it('chỉ xem: không có nút thêm, bỏ dòng; ô bị khoá', () => {
    render(<Harness readOnly initial={[{ key: newLineKey(), payItemId: 'lunch', method: 'PER_WORKDAY', params: { amount: '1' } }]} />);
    expect(screen.queryByRole('button', { name: /Thêm khoản/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Bỏ dòng/ })).toBeNull();
    expect((screen.getByLabelText('Chọn cách tính') as HTMLSelectElement).disabled).toBe(true);
  });

  it('thêm dòng mới', () => {
    render(<Harness initial={[]} />);
    expect(screen.getByText(/Chưa có khoản nào/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Thêm khoản/ }));
    expect(screen.getAllByTestId('pay-line')).toHaveLength(1);
  });
});

describe('EmployeePayPolicySection (trong hồ sơ lương nhân viên)', () => {
  beforeEach(() => fetchMock.mockReset());

  it('hiện các khoản đang áp dụng và nguồn ưu tiên của tháng chọn', async () => {
    fetchMock.mockResolvedValue({
      data: {
        employeeId: 'e1',
        employeeName: 'NV001 · An',
        month: '2026-12',
        from: '2026-12-01',
        to: '2026-12-31',
        warnings: [],
        segments: [
          {
            from: '2026-12-01',
            to: '2026-12-31',
            positionName: 'Kỹ sư',
            unitName: 'Phòng Kỹ thuật',
            excluded: [],
            lines: [
              {
                payItemId: 'lunch',
                payItemName: 'Phụ cấp ăn trưa',
                category: 'ALLOWANCE',
                method: 'PER_WORKDAY',
                methodLabel: 'Theo ngày công',
                params: { amount: 40000 },
                explanation: '40.000 đ × số công hưởng lương',
                source: {
                  scopeType: 'UNIT',
                  scopeLabel: 'Phòng Kỹ thuật',
                  assignmentId: 'a',
                  policyId: 'p',
                  policyName: 'Kỹ thuật',
                  versionId: 'v',
                  versionNo: 2,
                },
              },
            ],
          },
        ],
      },
    } as never);
    render(<EmployeePayPolicySection employeeId="e1" />);
    expect(await screen.findByText('40.000 đ × số công hưởng lương')).toBeTruthy();
    expect(screen.getByText('Phòng ban: Phòng Kỹ thuật')).toBeTruthy();
    expect(screen.getByText('Kỹ thuật · phiên bản 2')).toBeTruthy();
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/^\/pay-policy-preview\?employeeId=e1&month=\d{4}-\d{2}$/);
  });

  it('không có quyền xem (403): ẩn cả mục', async () => {
    fetchMock.mockRejectedValue(new HrmApiError('Bạn không có quyền', 403));
    const { container } = render(<EmployeePayPolicySection employeeId="e1" />);
    await waitFor(() => expect(container.querySelector('[data-testid="employee-pay-policy"]')).toBeNull());
  });
});
