/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { secondmentActions } from '../hrm-secondments-api';
import SecondmentsScreen from './secondments-screen';

const mockActions = new Set<string>(['hrm.secondment.manage']);
jest.mock('../hrm-permissions', () => ({
  useHrmPermissions: () => ({
    actions: [...mockActions],
    loading: false,
    error: '',
    displayName: '',
    can: (p: string) => mockActions.has(p),
    any: (list: readonly string[]) => list.some((p) => mockActions.has(p)),
  }),
}));

const order = (over: Record<string, unknown> = {}) => ({
  id: 'o1',
  code: 'DD-2026-0001',
  employeeId: 'e1',
  employeeUserId: 'u1',
  employeeName: 'Nguyễn Văn An',
  destination: 'Dự án EVN Miền Trung',
  projectLabel: 'EVN - Điện lực',
  fromDate: '2026-12-05',
  toDate: '2026-12-20',
  actingManagerUserId: 'u-pm',
  actingManagerName: 'Trần Chủ Nhiệm',
  status: 'EFFECTIVE',
  displayStatus: 'EFFECTIVE',
  procedureInstanceId: 'i1',
  procedureInstanceCode: 'QT-DD-1',
  createdBy: 'u-hr',
  createdByName: 'HCNS',
  createdAt: '2026-12-02T00:00:00Z',
  updatedAt: '2026-12-02T00:00:00Z',
  ...over,
});

const mockApi = {
  list: jest.fn(async () => [order(), order({ id: 'o2', code: 'DD-2026-0002', employeeName: 'Lê Bình', status: 'PENDING', displayStatus: 'PENDING' })]),
  context: jest.fn(async () => ({ settings: { definitionIds: ['d1'], defaultDefinitionId: 'd1' }, procedures: [{ id: 'd1', code: 'QT-DD-NV', name: 'Quy trình điều động nhân viên' }], canManage: true })),
  get: jest.fn(async () => order({ history: [{ id: 'h1', action: 'DATES_CHANGED', oldFromDate: '2026-12-05', oldToDate: '2026-12-10', newFromDate: '2026-12-05', newToDate: '2026-12-20', note: 'Kéo dài', actorName: 'HCNS', createdAt: '2026-12-03T00:00:00Z' }] })),
  create: jest.fn(),
  submit: jest.fn(),
  changeDates: jest.fn(async () => order({ toDate: '2026-12-31' })),
  endEarly: jest.fn(),
  cancel: jest.fn(),
  sync: jest.fn(),
  procedureOptions: jest.fn(async () => []),
  saveSettings: jest.fn(),
};
jest.mock('../hrm-secondments-api', () => {
  const actual = jest.requireActual('../hrm-secondments-api');
  return {
    ...actual,
    get secondmentsApi() {
      return mockApi;
    },
    loadOpenProjects: jest.fn(async () => []),
  };
});
jest.mock('../hrm-api', () => {
  const actual = jest.requireActual('../hrm-api');
  return { ...actual, hrmEmployeeOptions: jest.fn(async () => []) };
});

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe = jest.fn();
    unobserve = jest.fn();
    disconnect = jest.fn();
  };
});

describe('màn Điều động', () => {
  it('liệt kê lệnh kèm nơi đến, dự án, thời gian, QLTT, trạng thái và đường tới hồ sơ duyệt', async () => {
    render(<SecondmentsScreen />);
    const table = await screen.findByTestId('secondments-table');
    expect(await within(table).findByText('Nguyễn Văn An')).toBeTruthy();
    expect(within(table).getAllByText('Dự án EVN Miền Trung').length).toBe(2);
    expect(within(table).getAllByText('Dự án: EVN - Điện lực').length).toBe(2);
    expect(within(table).getAllByText('05/12/2026 → 20/12/2026').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('Trần Chủ Nhiệm').length).toBeGreaterThan(0);
    expect(within(table).getByText('Có hiệu lực')).toBeTruthy();
    expect(within(table).getByText('Chờ duyệt')).toBeTruthy();
    expect(within(table).getAllByRole('link', { name: /Hồ sơ QT-DD-1/ })[0].getAttribute('href')).toBe('/modules/procedure#workspace/i1');
  });

  it('sửa ngày lệnh đã duyệt: báo rõ không cần duyệt lại và gọi API sửa ngày', async () => {
    render(<SecondmentsScreen />);
    const table = await screen.findByTestId('secondments-table');
    await within(table).findByText('Nguyễn Văn An');
    fireEvent.click(within(table).getAllByRole('button', { name: 'Sửa ngày' })[0]);
    expect(await screen.findByText(/đổi ngày không cần duyệt lại/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(mockApi.changeDates).toHaveBeenCalledWith('o1', { fromDate: '2026-12-05', toDate: '2026-12-20', reason: undefined }));
  });

  it('chi tiết hiện lịch sử sửa ngày (ngày cũ → mới, người sửa, lý do)', async () => {
    render(<SecondmentsScreen />);
    const table = await screen.findByTestId('secondments-table');
    fireEvent.click((await within(table).findAllByRole('button', { name: 'Chi tiết' }))[0]);
    expect(await screen.findByText('Sửa ngày', { selector: 'span' })).toBeTruthy();
    expect(screen.getByText('Kéo dài')).toBeTruthy();
  });

  it('thao tác theo trạng thái', () => {
    expect(secondmentActions({ status: 'DRAFT' } as never)).toMatchObject({ submit: true, changeDates: true, endEarly: false, cancel: true });
    expect(secondmentActions({ status: 'EFFECTIVE', procedureInstanceId: 'i' } as never)).toMatchObject({ submit: false, endEarly: true, sync: false });
    expect(secondmentActions({ status: 'EFFECTIVE', procedureInstanceId: 'i', coreSyncError: 'x' } as never).sync).toBe(true);
    expect(secondmentActions({ status: 'CANCELLED' } as never)).toMatchObject({ changeDates: false, cancel: false });
  });
});
