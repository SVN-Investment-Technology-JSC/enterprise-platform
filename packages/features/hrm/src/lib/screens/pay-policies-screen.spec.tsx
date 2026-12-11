/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { hrmFetch } from '../hrm-api';
import PayPoliciesScreen from './pay-policies-screen';

const mockActions = new Set<string>();
jest.mock('../hrm-permissions', () => ({
  useHrmPermissions: () => ({
    actions: [...mockActions],
    can: (p: string) => mockActions.has(p),
    any: (list: readonly string[]) => list.some((p) => mockActions.has(p)),
  }),
}));
jest.mock('../hrm-api', () => {
  const actual = jest.requireActual('../hrm-api');
  return { ...actual, hrmFetch: jest.fn() };
});

const fetchMock = hrmFetch as jest.MockedFunction<typeof hrmFetch>;
const NOW = '2026-12-01T00:00:00.000Z';
const lunch = {
  id: 'i-lunch',
  code: 'LUNCH',
  name: 'Phụ cấp ăn trưa',
  category: 'ALLOWANCE',
  taxable: true,
  insurable: false,
  sortOrder: 10,
  status: 'ACTIVE',
  systemKey: null,
  createdAt: NOW,
  updatedAt: NOW,
};
const assignment = (over: Record<string, unknown>) => ({
  id: 'a',
  policyId: 'p1',
  policyName: 'Chính sách chung',
  scopeType: 'COMPANY',
  scopeRef: null,
  scopeLabel: 'Toàn công ty',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  status: 'ACTIVE',
  note: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const policy = {
  id: 'p1',
  name: 'Chính sách chung',
  description: null,
  status: 'ACTIVE',
  itemCount: 1,
  assignmentCount: 2,
  versions: [
    {
      id: 'v1',
      policyId: 'p1',
      versionNo: 1,
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      lines: [{ payItemId: 'i-lunch', method: 'PER_WORKDAY', params: { amount: 30000 } }],
      explanations: ['30.000 đ × số công hưởng lương'],
      status: 'ACTIVE',
      createdAt: NOW,
      updatedAt: NOW,
    },
  ],
  assignments: [],
  createdAt: NOW,
  updatedAt: NOW,
};

function route(policies: unknown[] = [policy], payItems: unknown[] = [lunch]) {
  fetchMock.mockImplementation(async (path: string) => {
    const data: Record<string, unknown> = {
      '/pay-items': payItems,
      '/pay-policies': policies,
      '/pay-policy-assignments': [
        assignment({ id: 'a-co' }),
        assignment({ id: 'a-emp', scopeType: 'EMPLOYEE', scopeRef: 'e1', scopeLabel: 'NV001 · An', policyName: 'Riêng: An' }),
        assignment({ id: 'a-old', status: 'CANCELLED', scopeType: 'GROUP', scopeLabel: 'Lái xe' }),
      ],
      '/payroll-employee-groups': [],
      '/pay-policy-scope-options': { units: [], positions: [], employees: [] },
    };
    return { data: data[path] } as never;
  });
}

describe('PayPoliciesScreen', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    mockActions.clear();
  });

  const openAdvanced = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Nâng cao' }));
    return screen.findByTestId('pay-policy-assignments');
  };

  it('mặc định chỉ có danh mục khoản lương dạng bảng phẳng; chính sách, áp dụng, nhóm, xem thử nằm trong Nâng cao đang thu gọn', async () => {
    mockActions.add('hrm.payroll.policy.read');
    route();
    render(<PayPoliciesScreen />);
    const items = await screen.findByTestId('pay-items-block');
    const headers = within(items).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(expect.arrayContaining(['Khoản', 'Loại', 'Chịu thuế', 'Tính bảo hiểm', 'Trạng thái']));
    await waitFor(() => expect(within(items).getByText('Phụ cấp ăn trưa')).toBeTruthy());
    expect(within(items).getByText('(cộng)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nâng cao' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('pay-policy-assignments')).toBeNull();
    expect(screen.queryByTestId('pay-policy-cards')).toBeNull();
    expect(screen.queryByTestId('pay-policy-preview-block')).toBeNull();
    expect(screen.queryByText(/Cấu hình một lần/)).toBeNull();
  });

  it('người chỉ xem: trong Nâng cao thấy phân công theo ưu tiên, thẻ chính sách; không thấy nút ghi', async () => {
    mockActions.add('hrm.payroll.policy.read');
    route();
    render(<PayPoliciesScreen />);
    const assignments = await openAdvanced();
    await waitFor(() => expect(within(assignments).getByText('Riêng: An')).toBeTruthy());
    const rows = within(assignments).getAllByRole('row').slice(1);
    // Nhân viên đứng trước Toàn công ty; phân công đã huỷ bị ẩn.
    expect(rows[0].textContent).toContain('NV001 · An');
    expect(rows[1].textContent).toContain('Mọi nhân viên');
    expect(within(assignments).queryByText('Lái xe')).toBeNull();
    const card = within(screen.getByTestId('pay-policy-cards')).getByTestId('pay-policy-card');
    expect(card.textContent).toContain('1 khoản');
    expect(card.textContent).toContain('2 đối tượng đang áp dụng');
    for (const name of ['Tạo nhanh từ mẫu', 'Thêm khoản', 'Tạo chính sách', 'Áp dụng chính sách', 'Ngoại lệ cho một nhân viên'])
      expect(screen.queryByRole('button', { name: new RegExp(name) })).toBeNull();
    expect(within(assignments).queryByRole('button', { name: 'Sửa' })).toBeNull();
  });

  it('người quản lý: Tạo nhanh từ mẫu và Thêm khoản ở đầu trang; tạo chính sách, ngoại lệ, áp dụng và sửa, huỷ phân công trong Nâng cao', async () => {
    mockActions.add('hrm.payroll.policy.read').add('hrm.payroll.policy.manage');
    route();
    render(<PayPoliciesScreen />);
    expect(await screen.findByRole('button', { name: /Tạo nhanh từ mẫu/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Thêm khoản/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Ngoại lệ cho một nhân viên/ })).toBeNull();
    const assignments = await openAdvanced();
    expect(screen.getByRole('button', { name: /Ngoại lệ cho một nhân viên/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Tạo chính sách/ })).toBeTruthy();
    await waitFor(() => expect(within(assignments).getAllByRole('button', { name: 'Sửa' })).toHaveLength(2));
    expect(within(assignments).getAllByRole('button', { name: 'Huỷ' })).toHaveLength(2);
  });

  it('chưa có khoản lương: một dòng gợi ý dùng Tạo nhanh từ mẫu; hộp mẫu vẫn nhắc kiểm số liệu', async () => {
    mockActions.add('hrm.payroll.policy.manage');
    route([], []);
    render(<PayPoliciesScreen />);
    expect(await screen.findByText(/Chưa có khoản lương/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Tạo nhanh từ mẫu/ }));
    expect(await screen.findByText(/văn bản/i)).toBeTruthy();
  });

  it('bấm một khoản mở một hộp ngắn để sửa (chỉ người quản lý)', async () => {
    mockActions.add('hrm.payroll.policy.read').add('hrm.payroll.policy.manage');
    route();
    render(<PayPoliciesScreen />);
    fireEvent.click(await screen.findByText('Phụ cấp ăn trưa'));
    expect(await screen.findByRole('dialog', { name: 'Sửa khoản lương' })).toBeTruthy();
  });

  it('không hiện mã kỹ thuật của khoản', async () => {
    mockActions.add('hrm.payroll.policy.read');
    route();
    render(<PayPoliciesScreen />);
    await openAdvanced();
    await screen.findByTestId('pay-policy-card');
    expect(screen.queryByText('LUNCH')).toBeNull();
  });
});
