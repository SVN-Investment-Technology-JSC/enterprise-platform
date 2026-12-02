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
  projectId: 'p-evn',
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
  changeProjects: jest.fn(async (_id: string, body: { projects: { id: string; label: string }[] }) =>
    order({ projects: body.projects, projectId: body.projects[0]?.id, projectLabel: body.projects[0]?.label }),
  ),
};
const PROJECTS = [
  { id: 'p1', code: 'DA-001', name: 'Điện mặt trời', status: 'active' },
  { id: 'p2', code: 'DA-002', name: 'Trạm biến áp', status: 'active' },
  { id: 'p3', code: 'DA-003', name: 'Đường dây 110kV', status: 'completed' },
];
jest.mock('../hrm-secondments-api', () => {
  const actual = jest.requireActual('../hrm-secondments-api');
  return {
    ...actual,
    get secondmentsApi() {
      return mockApi;
    },
    loadAllProjects: jest.fn(async () => PROJECTS),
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

  it('danh sách hiện tối đa 2 dự án liên quan kèm "+N"; chi tiết liệt kê hết', async () => {
    mockApi.list.mockResolvedValueOnce([
      order({
        projects: [
          { id: 'p1', label: 'DA-001 - Điện mặt trời' },
          { id: 'p2', label: 'DA-002 - Trạm biến áp' },
          { id: 'p3', label: 'DA-003 - Đường dây 110kV' },
        ],
        projectLabel: 'DA-001 - Điện mặt trời',
      }),
    ] as never);
    mockApi.get.mockResolvedValueOnce(
      order({
        projects: [
          { id: 'p1', label: 'DA-001 - Điện mặt trời' },
          { id: 'p2', label: 'DA-002 - Trạm biến áp' },
          { id: 'p3', label: 'DA-003 - Đường dây 110kV' },
        ],
      }) as never,
    );
    render(<SecondmentsScreen />);
    const table = await screen.findByTestId('secondments-table');
    expect(await within(table).findByText(/DA-001 - Điện mặt trời · DA-002 - Trạm biến áp/)).toBeTruthy();
    expect(within(table).getByText('+1')).toBeTruthy();
    expect(within(table).queryByText(/Đường dây 110kV/)).toBeNull();
    fireEvent.click(within(table).getByRole('button', { name: 'Chi tiết' }));
    const list = await screen.findByTestId('secondment-detail-projects');
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'DA-001 - Điện mặt trời',
      'DA-002 - Trạm biến áp',
      'DA-003 - Đường dây 110kV',
    ]);
  });

  it('lập lệnh: chọn nhiều dự án (cả dự án đã hoàn thành), có chip bỏ được; hộp rộng có nội dung cuộn và chân ghim', async () => {
    render(<SecondmentsScreen />);
    await screen.findByTestId('secondments-table');
    fireEvent.click(screen.getByRole('button', { name: /Lập lệnh điều động/ }));
    const dialog = await screen.findByTestId('secondment-dialog');
    // Bố cục: rộng min(860px, 100vw-32px), cao tối đa 90vh, nội dung cuộn riêng, chân ghim.
    expect(dialog.className).toContain('sm:w-[min(860px,calc(100vw-32px))]');
    expect(dialog.className).toContain('sm:max-h-[90vh]');
    expect(dialog.className).toContain('max-sm:h-dvh');
    const body = within(dialog).getByTestId('secondment-dialog-body');
    expect(body.className).toContain('overflow-y-auto');
    expect(body.className).toContain('flex-1');
    expect((within(dialog).getByRole('button', { name: 'Huỷ' }).parentElement as HTMLElement).className).toContain('shrink-0');
    expect((within(dialog).getByLabelText('Lý do') as HTMLElement).className).toContain('min-h-[120px]');

    const picker = within(dialog).getByTestId('secondment-project-picker');
    const open = () => fireEvent.click(within(picker).getAllByRole('textbox')[0]);
    open();
    expect(await screen.findByText('DA-003 - Đường dây 110kV')).toBeTruthy();
    expect(screen.getByText('Đã hoàn thành')).toBeTruthy();
    fireEvent.click(screen.getByText('DA-001 - Điện mặt trời'));
    open();
    fireEvent.click(await screen.findByText('DA-003 - Đường dây 110kV'));
    expect(within(picker).getByText('Đã chọn 2/20')).toBeTruthy();
    // Dự án đã chọn không còn trong danh sách xổ ra.
    open();
    await screen.findByText('DA-002 - Trạm biến áp');
    expect(screen.queryAllByText('DA-001 - Điện mặt trời')).toHaveLength(1); // chỉ còn chip
    fireEvent.keyDown(within(picker).getAllByRole('textbox')[0], { key: 'Escape' });
    // Bỏ một chip.
    fireEvent.click(within(picker).getByRole('button', { name: /Bỏ dự án DA-003/ }));
    expect(within(picker).getByText('Đã chọn 1/20')).toBeTruthy();
    expect(within(picker).queryByRole('button', { name: /Bỏ dự án DA-003/ })).toBeNull();
  });

  it('đổi dự án liên quan của lệnh đã duyệt: mở hộp, bỏ một dự án, lưu gọi API đổi dự án (không cần duyệt lại)', async () => {
    mockApi.list.mockResolvedValueOnce([
      order({ projects: [{ id: 'p1', label: 'DA-001 - Điện mặt trời' }, { id: 'p2', label: 'DA-002 - Trạm biến áp' }] }),
    ] as never);
    render(<SecondmentsScreen />);
    const table = await screen.findByTestId('secondments-table');
    fireEvent.click(await within(table).findByRole('button', { name: 'Dự án' }));
    const dialog = await screen.findByTestId('secondment-dialog');
    expect(within(dialog).getByText(/không cần duyệt lại/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /Bỏ dự án DA-002/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    await waitFor(() =>
      expect(mockApi.changeProjects).toHaveBeenCalledWith('o1', { projects: [{ id: 'p1', label: 'DA-001 - Điện mặt trời' }], reason: undefined }),
    );
  });

  it('các hộp sửa ngày, huỷ cùng chuẩn bố cục (nội dung cuộn, chân ghim, header thoáng)', async () => {
    render(<SecondmentsScreen />);
    const table = await screen.findByTestId('secondments-table');
    await within(table).findByText('Nguyễn Văn An');
    fireEvent.click(within(table).getAllByRole('button', { name: 'Sửa ngày' })[0]);
    const dialog = await screen.findByTestId('secondment-dialog');
    expect(dialog.className).toContain('sm:w-[min(560px,calc(100vw-32px))]');
    expect(within(dialog).getByTestId('secondment-dialog-body').className).toContain('overflow-y-auto');
    // Nút đóng ở header (cân với tiêu đề) và nút Đóng ở chân.
    expect(within(dialog).getAllByRole('button', { name: 'Đóng' })).toHaveLength(2);
  });

  it('thao tác theo trạng thái', () => {
    expect(secondmentActions({ status: 'DRAFT' } as never)).toMatchObject({ submit: true, changeDates: true, endEarly: false, cancel: true });
    expect(secondmentActions({ status: 'EFFECTIVE', procedureInstanceId: 'i' } as never)).toMatchObject({ submit: false, endEarly: true, sync: false });
    expect(secondmentActions({ status: 'EFFECTIVE', procedureInstanceId: 'i', coreSyncError: 'x' } as never).sync).toBe(true);
    expect(secondmentActions({ status: 'CANCELLED' } as never)).toMatchObject({ changeDates: false, cancel: false });
  });
});
