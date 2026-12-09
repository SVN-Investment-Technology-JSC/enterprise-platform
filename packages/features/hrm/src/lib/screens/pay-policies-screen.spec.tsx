/** @jest-environment jsdom */
import { render, screen, waitFor, within } from '@testing-library/react';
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

function route(policies: unknown[] = [policy]) {
  fetchMock.mockImplementation(async (path: string) => {
    const data: Record<string, unknown> = {
      '/pay-items': [lunch],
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

  it('người chỉ xem: thấy phân công theo ưu tiên, thẻ chính sách; không thấy nút ghi', async () => {
    mockActions.add('hrm.payroll.policy.read');
    route();
    render(<PayPoliciesScreen />);
    const assignments = await screen.findByTestId('pay-policy-assignments');
    expect(within(assignments).getByText(/Nhân viên, rồi Chức vụ, Phòng ban, Nhóm nhân viên/)).toBeTruthy();
    await waitFor(() => expect(within(assignments).getByText('Riêng: An')).toBeTruthy());
    const rows = within(assignments).getAllByRole('row').slice(1);
    // Nhân viên đứng trước Toàn công ty; phân công đã huỷ bị ẩn.
    expect(rows[0].textContent).toContain('NV001 · An');
    expect(rows[1].textContent).toContain('Mọi nhân viên');
    expect(within(assignments).queryByText('Lái xe')).toBeNull();
    const card = within(screen.getByTestId('pay-policy-cards')).getByTestId('pay-policy-card');
    expect(card.textContent).toContain('1 khoản');
    expect(card.textContent).toContain('2 đối tượng đang áp dụng');
    for (const name of ['Tạo nhanh từ mẫu', 'Tạo chính sách', 'Áp dụng chính sách', 'Ngoại lệ cho một nhân viên'])
      expect(screen.queryByRole('button', { name: new RegExp(name) })).toBeNull();
    expect(within(assignments).queryByRole('button', { name: 'Sửa' })).toBeNull();
  });

  it('người quản lý: có nút tạo, áp dụng, ngoại lệ và nút sửa, huỷ trên từng phân công', async () => {
    mockActions.add('hrm.payroll.policy.read').add('hrm.payroll.policy.manage');
    route();
    render(<PayPoliciesScreen />);
    expect(await screen.findByRole('button', { name: /Tạo nhanh từ mẫu/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Ngoại lệ cho một nhân viên/ })).toBeTruthy();
    const assignments = screen.getByTestId('pay-policy-assignments');
    await waitFor(() => expect(within(assignments).getAllByRole('button', { name: 'Sửa' })).toHaveLength(2));
    expect(within(assignments).getAllByRole('button', { name: 'Huỷ' })).toHaveLength(2);
  });

  it('chưa có chính sách: gợi ý tạo nhanh từ mẫu và nhắc kiểm số liệu theo văn bản hiện hành', async () => {
    mockActions.add('hrm.payroll.policy.manage');
    route([]);
    render(<PayPoliciesScreen />);
    expect(await screen.findByText('Chưa có chính sách lương')).toBeTruthy();
    expect(screen.getByText(/kiểm theo văn bản hiện hành/)).toBeTruthy();
  });

  it('không hiện mã kỹ thuật của khoản', async () => {
    mockActions.add('hrm.payroll.policy.read');
    route();
    render(<PayPoliciesScreen />);
    await screen.findByTestId('pay-policy-card');
    expect(screen.queryByText('LUNCH')).toBeNull();
  });
});
