/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { hrmEmployeeOptions, hrmFetch } from '../hrm-api';
import PayrollSetupScreen from './payroll-setup-screen';

const mockActions = new Set<string>();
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

jest.mock('../hrm-api', () => {
  const actual = jest.requireActual('../hrm-api');
  return { ...actual, hrmFetch: jest.fn(), hrmEmployeeOptions: jest.fn() };
});

const fetchMock = hrmFetch as jest.MockedFunction<typeof hrmFetch>;
const employeesMock = hrmEmployeeOptions as jest.MockedFunction<typeof hrmEmployeeOptions>;

// antd Table cần matchMedia, ResizeObserver và getComputedStyle(elt, pseudoElt), jsdom chưa hỗ trợ.
const nativeGetComputedStyle = window.getComputedStyle.bind(window);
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
  window.getComputedStyle = ((elt: Element) =>
    nativeGetComputedStyle(elt)) as typeof window.getComputedStyle;
});
afterAll(() => {
  window.getComputedStyle = nativeGetComputedStyle;
});

const grade = {
  id: 'g1',
  tenantId: 't1',
  code: 'GR-ENG',
  name: 'Ngạch kỹ sư',
  description: null,
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};
const step = {
  id: 's1',
  tenantId: 't1',
  salaryGradeId: 'g1',
  stepNo: 1,
  minSalary: 15000000,
  midSalary: 18500000,
  maxSalary: 22000000,
  baseSalary: 18000000,
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const SOD = { requireReview: true, separateCalcApprove: false, separateCalcFinalize: false, separateFinalizePublish: true, enforced: true };
let sod: Record<string, boolean> = { ...SOD };

function grant(...keys: string[]) {
  mockActions.clear();
  for (const key of keys) mockActions.add(key);
}

/** Tên các mục theo thứ tự hiển thị. */
function sectionNames() {
  return [...document.querySelectorAll('section[id^="payroll-setup-"]')].map((el) => el.getAttribute('aria-label'));
}

function section(name: string) {
  return screen.getByRole('region', { name });
}

function expandedOf(name: string) {
  return within(section(name)).getAllByRole('button')[0].getAttribute('aria-expanded');
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  fetchMock.mockReset();
  employeesMock.mockReset();
  employeesMock.mockResolvedValue([{ value: 'e1', label: 'NV001 · Nguyễn Văn An' }]);
  sod = { ...SOD };
  fetchMock.mockImplementation((async (path: string, init?: RequestInit) => {
    if (path === '/payroll-configuration') return { data: [] };
    if (path === '/salary-grades') return { data: [grade] };
    if (path === '/salary-grades/g1/steps') return { data: [step] };
    if (path === '/payroll-sod-settings') {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        sod = { ...body, enforced: true };
      }
      return { data: sod };
    }
    throw new Error(`Unexpected request ${path}`);
  }) as never);
});

describe('PayrollSetupScreen: các mục theo quyền', () => {
  it('quyền cấu hình lương thấy công tác phí, hệ số tăng ca, tách nhiệm vụ và Nâng cao; mở sẵn mục đầu, Nâng cao thu gọn', async () => {
    grant('hrm.payroll.configure');
    render(<PayrollSetupScreen />);
    expect(sectionNames()).toEqual([
      'Công tác phí',
      'Hệ số tăng ca',
      'Duyệt và tách nhiệm vụ tính, duyệt, chốt, phát hành',
      'Nâng cao: công thức lương và tham số riêng',
    ]);
    await waitFor(() => expect(expandedOf('Công tác phí')).toBe('true'));
    expect(expandedOf('Nâng cao: công thức lương và tham số riêng')).toBe('false');
    // Công thức và quy định OT chỉ tải khi mở mục dùng tới.
    expect(fetchMock).not.toHaveBeenCalledWith('/payroll-configuration');
    fireEvent.click(within(section('Hệ số tăng ca')).getAllByRole('button')[0]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/payroll-configuration'));
    expect(await within(section('Hệ số tăng ca')).findByText('Quy định tăng ca (OT)')).toBeTruthy();
    expect(within(section('Hệ số tăng ca')).queryByText('Công thức lương')).toBeNull();
  });

  it('chỉ có quyền xem lương (hrm.salary.read): chỉ thấy Ngạch bậc lương ở chế độ xem, không có nút ghi', async () => {
    grant('hrm.salary.read');
    render(<PayrollSetupScreen />);
    expect(sectionNames()).toEqual(['Ngạch bậc lương']);
    expect((await screen.findAllByText('GR-ENG')).length).toBeTruthy();
    expect(await screen.findByText(/18\.000\.000/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Thêm ngạch/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Thêm bậc lương/ })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith('/payroll-configuration');
    expect(fetchMock).not.toHaveBeenCalledWith('/payroll-sod-settings');
  });

  it('quản lý lương thấy Ngạch bậc lương (mở sẵn) và không gọi API công thức', async () => {
    grant('hrm.salary.read', 'hrm.salary.manage');
    render(<PayrollSetupScreen />);
    expect(sectionNames()).toEqual(['Ngạch bậc lương']);
    expect((await screen.findAllByText('GR-ENG')).length).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalledWith('/payroll-configuration');
  });

  it('liên kết cũ mở đúng mục (?section=advanced) kể cả mục Nâng cao', async () => {
    grant('hrm.payroll.configure');
    window.history.replaceState(null, '', '/?view=setup&section=advanced');
    render(<PayrollSetupScreen />);
    await waitFor(() => expect(expandedOf('Nâng cao: công thức lương và tham số riêng')).toBe('true'));
    expect(expandedOf('Công tác phí')).toBe('false');
    expect(await screen.findByRole('button', { name: /Thêm công thức lương/ })).toBeTruthy();
  });

  it('không có quyền thì báo không có quyền, không có mục nào', () => {
    grant('hrm.read');
    render(<PayrollSetupScreen />);
    expect(sectionNames()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain('không có quyền');
  });
});

describe('công chuẩn trong phiên bản công thức lương', () => {
  it('mặc định là công chuẩn động; chọn cố định thì nhập số ngày công và gửi đúng cấu hình', async () => {
    grant('hrm.payroll.configure');
    window.history.replaceState(null, '', '/?section=advanced');
    render(<PayrollSetupScreen />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/payroll-configuration'));
    fireEvent.click(await screen.findByRole('button', { name: /Thêm công thức lương/ }));
    const box = await screen.findByTestId('standard-work-config');
    expect(box.textContent).toContain('số ngày công thực tế của tháng');
    expect(box.querySelector('input[type="number"]')).toBeNull();
    fireEvent.click(box.querySelector('input') as HTMLElement);
    fireEvent.click(await screen.findByText(/Công chuẩn cố định: số ngày công do cấu hình/));
    const days = await waitFor(() => {
      const input = screen.getByTestId('standard-work-config').querySelector('input[type="number"]');
      if (!input) throw new Error('chưa có ô số ngày công');
      return input as HTMLInputElement;
    });
    fireEvent.change(days, { target: { value: '26' } });
    expect(screen.getByTestId('standard-work-config').textContent).toContain('công chuẩn cố định');
    expect((days as HTMLInputElement).value).toBe('26');
  });
});

describe('Ngạch bậc lương', () => {
  it('ẩn nút ghi khi chỉ có quyền xem (vào Thiết lập nhờ quyền cấu hình) và hiện bậc lương', async () => {
    grant('hrm.salary.read', 'hrm.payroll.configure');
    render(<PayrollSetupScreen />);
    expect((await screen.findAllByText('GR-ENG')).length).toBeTruthy();
    expect(await screen.findByText(/18\.000\.000/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Thêm ngạch/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Thêm bậc lương/ })).toBeNull();
  });

  it('cho tạo ngạch và bậc khi có hrm.salary.manage', async () => {
    grant('hrm.salary.read', 'hrm.salary.manage');
    render(<PayrollSetupScreen />);
    await screen.findAllByText('GR-ENG');
    expect(screen.getByRole('button', { name: /Thêm ngạch/ })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /Thêm bậc lương/ }));
    expect(await screen.findByRole('dialog', { name: /Thêm bậc lương cho ngạch GR-ENG/ })).toBeTruthy();
  });
});

describe('Tách nhiệm vụ', () => {
  async function openSod() {
    window.history.replaceState(null, '', '/?section=sod');
    render(<PayrollSetupScreen />);
    return screen.findAllByRole('switch');
  }

  const checked = (switches: HTMLElement[]) => switches.map((s) => s.getAttribute('aria-checked'));

  it('loads the four switches from the API, each with a one-line explanation', async () => {
    grant('hrm.payroll.configure');
    const switches = await openSod();
    expect(switches).toHaveLength(4);
    // Bắt buộc duyệt, người duyệt khác người tính, người chốt khác người tính, người phát hành khác người chốt.
    expect(checked(switches)).toEqual(['true', 'false', 'false', 'true']);
    const box = section('Duyệt và tách nhiệm vụ tính, duyệt, chốt, phát hành');
    expect(within(box).getByText('Bắt buộc duyệt trước khi chốt')).toBeTruthy();
    expect(within(box).getByText(/phải gửi duyệt và được duyệt mới chốt được/)).toBeTruthy();
    expect(within(box).getByText('Người duyệt khác người tính')).toBeTruthy();
    expect(within(box).getByText('Người bấm duyệt bảng lương không được là người đã tính lương lần đó.')).toBeTruthy();
    expect(within(box).getByText('Duyệt')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith('/payroll-sod-settings');
  });

  it('saves changes with PUT (all four flags) and confirms success', async () => {
    grant('hrm.payroll.configure');
    const switches = await openSod();
    const save = screen.getByRole('button', { name: 'Lưu thay đổi' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(switches[2]);
    expect(switches[2].getAttribute('aria-checked')).toBe('true');
    fireEvent.click(save);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/payroll-sod-settings',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({
            separateCalcFinalize: true,
            separateFinalizePublish: true,
            requireReview: true,
            separateCalcApprove: false,
          }),
        }),
      ),
    );
    expect((await screen.findByRole('status')).textContent).toContain('Đã lưu');
  });

  it('turning off "Bắt buộc duyệt" and turning on "Người duyệt khác người tính" sends both flags; flow hides the review step', async () => {
    grant('hrm.payroll.configure');
    const switches = await openSod();
    fireEvent.click(switches[0]);
    fireEvent.click(switches[1]);
    const box = section('Duyệt và tách nhiệm vụ tính, duyệt, chốt, phát hành');
    expect(within(box).queryByText('Duyệt')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([p, init]) => p === '/payroll-sod-settings' && init?.method === 'PUT');
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ requireReview: false, separateCalcApprove: true });
    });
  });

  it('shows the server error when saving fails', async () => {
    grant('hrm.payroll.configure');
    const switches = await openSod();
    fetchMock.mockImplementation((async (path: string, init?: RequestInit) => {
      if (path === '/payroll-sod-settings' && init?.method === 'PUT')
        throw new Error('Chưa áp dụng migration 0026');
      return { data: sod };
    }) as never);
    fireEvent.click(switches[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Chưa áp dụng migration 0026');
  });

  it('reports a load failure with a retry button', async () => {
    grant('hrm.payroll.configure');
    fetchMock.mockImplementation((async (path: string) => {
      if (path === '/payroll-sod-settings') throw new Error('Bạn không còn quyền thực hiện thao tác này.');
      return { data: [] };
    }) as never);
    window.history.replaceState(null, '', '/?section=sod');
    render(<PayrollSetupScreen />);
    expect((await screen.findByText(/Không tải được cấu hình tách nhiệm vụ/)).textContent).toContain('không còn quyền');
    expect(screen.getByRole('button', { name: 'Tải lại' })).toBeTruthy();
  });

  it('disables the switches when the system has not applied the settings table', async () => {
    grant('hrm.payroll.configure');
    sod = { requireReview: false, separateCalcApprove: false, separateCalcFinalize: false, separateFinalizePublish: false, enforced: false };
    const switches = await openSod();
    expect((switches[0] as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/chưa áp dụng bảng cấu hình/)).toBeTruthy();
  });
});
