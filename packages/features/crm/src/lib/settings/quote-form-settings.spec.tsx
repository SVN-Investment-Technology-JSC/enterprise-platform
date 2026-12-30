/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type CrmCapabilities, type QuoteTemplate } from '@enterprise-platform/contracts-crm';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QuoteFormSettings } from './quote-form-settings';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('../components/crm-ui', () => ({
  CrmDialog: () => null,
  Field: ({ children }: { children: unknown }) => children,
  StatusPill: ({ children }: { children: unknown }) => <span>{children as never}</span>,
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  SearchableSelect: () => null,
  Popconfirm: ({ children }: { children: unknown }) => children,
  VnNumberInput: (props: { value: string; onChange: (value: string) => void; placeholder?: string; disabled?: boolean; 'aria-label'?: string; 'aria-invalid'?: boolean }) => (
    <input
      aria-label={props['aria-label']}
      aria-invalid={props['aria-invalid']}
      placeholder={props.placeholder}
      disabled={props.disabled}
      value={props.value}
      onChange={(event) => props.onChange(event.target.value)}
    />
  ),
  toast: { success: jest.fn(), error: jest.fn() },
}));

let mockCapabilities: CrmCapabilities = CRM_NO_CAPABILITIES;
jest.mock('../crm-context', () => ({ useCrm: () => ({ capabilities: mockCapabilities }) }));

const mockDesigner = jest.fn();
jest.mock('../quote-layout/layout-designer', () => ({
  LayoutDesigner: (props: { template: QuoteTemplate; onClose: () => void; onSaved: () => void }) => {
    mockDesigner(props);
    return (
      <div role="dialog" aria-label={`Thiết kế ${props.template.name}`}>
        <button type="button" onClick={props.onSaved}>
          giả lập lưu
        </button>
        <button type="button" onClick={props.onClose}>
          giả lập đóng
        </button>
      </div>
    );
  },
}));

const mockTemplates = jest.fn();
const mockLoadPrices = jest.fn();
const mockSavePrices = jest.fn();
jest.mock('../crm-api', () => ({
  errorMessage: (cause: { message?: string }, fallback: string) => cause?.message ?? fallback,
  listQuoteTemplates: () => mockTemplates(),
  getQuoteExcelSettings: async () => ({ version: 0, templates: [] }),
  listQuoteTypes: () => Promise.resolve([]),
  listQuoteCustomFields: () => Promise.resolve([]),
  loadQuoteCodeSettings: () => new Promise(() => undefined),
  loadQuoteLinePickerSettings: () => new Promise(() => undefined),
  loadQuotePriceHistorySettings: () => mockLoadPrices(),
  saveQuotePriceHistorySettings: (body: unknown) => mockSavePrices(body),
}));

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe = jest.fn();
    unobserve = jest.fn();
    disconnect = jest.fn();
  } as never;
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    addListener: jest.fn(),
    removeListener: jest.fn(),
  })) as never;
});

const template = (patch: Partial<QuoteTemplate>): QuoteTemplate => ({
  id: 't1',
  name: 'Báo giá thiết bị',
  discountMode: 'LINE',
  taxMode: 'LINE',
  description: null,
  active: true,
  isDefault: false,
  sortOrder: 1,
  hasLayout: false,
  ...patch,
});

const rows = [template({ id: 't1', name: 'Báo giá thiết bị', hasLayout: true }), template({ id: 't2', name: 'Báo giá dịch vụ', hasLayout: false, active: false })];

async function renderTemplates() {
  render(<QuoteFormSettings />);
  const section = await screen.findByRole('region', { name: 'Mẫu báo giá' });
  await within(section).findByText('Báo giá thiết bị');
  return section;
}

describe('QuoteFormSettings: bố cục mẫu', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockTemplates.mockResolvedValue(rows);
  });

  it('không còn tab "Trường tuỳ biến" (trường thêm ngay trong báo giá), các tab khác còn nguyên', async () => {
    mockCapabilities = { ...CRM_NO_CAPABILITIES, canManage: true };
    await renderTemplates();
    const tabs = screen.getByRole('tablist', { name: 'Phần cấu hình báo giá' });
    expect(within(tabs).queryByRole('tab', { name: /Trường tuỳ biến/ })).toBeNull();
    expect(within(tabs).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Mẫu báo giá', 'Loại báo giá', 'Mã báo giá', 'Gợi ý giá', 'Mẫu Excel']);
  });

  it('TC-DS-01, TC-DS-17: cột "Bố cục" ghi "Đã thiết kế" hoặc "Mặc định"', async () => {
    mockCapabilities = { ...CRM_NO_CAPABILITIES, canManage: true };
    const section = await renderTemplates();
    // Tiêu đề cột có thêm mũi tên sắp xếp và tay kéo độ rộng nên tên truy cập dài hơn chữ "Bố cục".
    expect(within(section).getByRole('columnheader', { name: /Bố cục/ })).toBeTruthy();
    const designed = within(section).getByText('Báo giá thiết bị').closest('tr') as HTMLElement;
    const plain = within(section).getByText('Báo giá dịch vụ').closest('tr') as HTMLElement;
    expect(within(designed).getByText('Đã thiết kế')).toBeTruthy();
    expect(within(plain).getByText('Mặc định')).toBeTruthy();
  });

  it('mở cấu hình mẫu Excel của công ty khi chưa có mẫu riêng', async () => {
    mockTemplates.mockResolvedValue(rows);
    await renderTemplates();
    fireEvent.click(screen.getByRole('tab', { name: 'Mẫu Excel' }));
    expect(await screen.findByText(/Chưa có mẫu riêng/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Thêm mẫu Excel' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('TC-P3PERM-03: không có crm.manage thì không có nút "Thiết kế bố cục"', async () => {
    mockCapabilities = { ...CRM_NO_CAPABILITIES, canWriteOpportunity: true };
    const section = await renderTemplates();
    expect(within(section).queryByRole('button', { name: 'Thiết kế bố cục' })).toBeNull();
  });

  it('có crm.manage (hoặc quản trị tenant): mỗi dòng có nút mở trình thiết kế; lưu thì tải lại danh sách mẫu', async () => {
    mockCapabilities = { ...CRM_NO_CAPABILITIES, isTenantAdmin: true };
    const section = await renderTemplates();
    const buttons = within(section).getAllByRole('button', { name: 'Thiết kế bố cục' });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]);
    expect(mockDesigner).toHaveBeenLastCalledWith(expect.objectContaining({ template: expect.objectContaining({ id: 't2' }) }));
    expect(mockTemplates).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'giả lập lưu' }));
    });
    expect(mockTemplates).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'giả lập đóng' }));
    expect(screen.queryByRole('dialog', { name: 'Thiết kế Báo giá dịch vụ' })).toBeNull();
  });
});

describe('QuoteFormSettings: gợi ý giá', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockTemplates.mockResolvedValue(rows);
    mockCapabilities = { ...CRM_NO_CAPABILITIES, canManage: true };
  });

  it('UI-16: hiện mức đang lưu kèm câu giải thích; đổi mức rồi lưu; lưu lỗi thì giữ lựa chọn và báo', async () => {
    mockLoadPrices.mockResolvedValue({ systemVisibility: 'ANONYMOUS' });
    await renderTemplates();
    fireEvent.click(screen.getByRole('tab', { name: 'Gợi ý giá' }));
    const group = await screen.findByRole('radiogroup', { name: 'Mức hiển thị khi lập báo giá' });
    expect(within(group).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Đầy đủ', 'Ẩn danh', 'Tắt']);
    expect(within(group).getByRole('radio', { name: 'Ẩn danh' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/không thấy mã chứng từ, tên khách/)).toBeTruthy();

    fireEvent.click(within(group).getByRole('radio', { name: 'Tắt' }));
    expect(screen.getByText(/chỉ thấy giá gần đây với chính khách/)).toBeTruthy();
    mockSavePrices.mockRejectedValueOnce(new Error('Mất kết nối'));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    expect(await screen.findByText('Mất kết nối')).toBeTruthy();
    expect(within(group).getByRole('radio', { name: 'Tắt' }).getAttribute('aria-checked')).toBe('true');

    mockSavePrices.mockResolvedValueOnce({ systemVisibility: 'OFF' });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' })));
    expect(mockSavePrices).toHaveBeenLastCalledWith({ systemVisibility: 'OFF' });
  });
});
