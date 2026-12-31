/**
 * @jest-environment jsdom
 */
import { DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BusinessPlanProcessCard } from './business-plan-process-settings';
import { processBody, processForm, suggestCostKindCode } from './business-plan-process.model';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
  SearchableSelect: () => <div />,
  Popconfirm: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  VnNumberInput: (props: { value: string; onChange: (value: string) => void; 'aria-label'?: string }) => (
    <input aria-label={props['aria-label']} value={props.value} onChange={(event) => props.onChange(event.target.value)} />
  ),
}));

const mockApi = { loadBusinessPlanProcess: jest.fn(), saveBusinessPlanProcess: jest.fn(), listQuoteTypes: jest.fn() };
jest.mock('../crm-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
  loadBusinessPlanProcess: (...args: unknown[]) => mockApi.loadBusinessPlanProcess(...args),
  saveBusinessPlanProcess: (...args: unknown[]) => mockApi.saveBusinessPlanProcess(...args),
  listQuoteTypes: (...args: unknown[]) => mockApi.listQuoteTypes(...args),
}));
jest.mock('../crm-context', () => ({
  ...jest.requireActual('../crm-context'),
  useCrm: () => ({ capabilities: { ...jest.requireActual('@enterprise-platform/contracts-crm').CRM_NO_CAPABILITIES, canManage: true }, people: [] }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockApi.loadBusinessPlanProcess.mockResolvedValue(DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS);
  mockApi.listQuoteTypes.mockResolvedValue([{ id: 't1', name: 'Dự án', active: true }]);
  mockApi.saveBusinessPlanProcess.mockImplementation(async (body) => body);
});

describe('mô hình cấu hình PAKD', () => {
  it('gợi ý mã từ tên không dấu, tối đa 20 ký tự, không trùng', () => {
    expect(suggestCostKindCode('Quà tặng đối tác', [])).toBe('QUA_TANG_DOI_TAC');
    expect(suggestCostKindCode('Chi phí vận chuyển đường dài', []).length).toBeLessThanOrEqual(20);
    expect(suggestCostKindCode('Khác', ['KHAC'])).toBe('KHAC_2');
    expect(suggestCostKindCode('3 bên', [])).toBe('CP_3_BEN');
  });

  it('mặc định gửi lại đúng như cũ; thiếu tên hoặc số sai thì báo', () => {
    const form = processForm(DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS);
    expect(processBody(form)).toEqual({ ok: true, body: DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS });
    expect(processBody({ ...form, minMargin: '120' }).ok).toBe(false);
    expect(processBody({ ...form, kinds: [{ ...form.kinds[0], label: ' ' }] }).ok).toBe(false);
  });
});

describe('thẻ Phương án kinh doanh', () => {
  it('đổi cách dùng: Lưu chỉ mở hộp nêu hậu quả, đồng ý mới gọi API', async () => {
    render(<BusinessPlanProcessCard />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Bắt buộc duyệt trước báo giá' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dự án' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình phương án' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Đổi từ “Tuỳ chọn” sang “Bắt buộc duyệt trước báo giá”');
    expect(dialog.textContent).toContain('loại: Dự án');
    expect(mockApi.saveBusinessPlanProcess).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu cấu hình' }));
    await waitFor(() => expect(mockApi.saveBusinessPlanProcess).toHaveBeenCalledWith(expect.objectContaining({ mode: 'REQUIRED', requiredQuoteTypeIds: ['t1'] })));
  });

  it('loại đã lưu không xoá được và khoá mã; loại mới gợi ý mã theo tên', async () => {
    render(<BusinessPlanProcessCard />);
    const saved = await screen.findByRole('group', { name: 'Loại chi phí 1' });
    expect(within(saved).queryByRole('button', { name: 'Bỏ loại chi phí' })).toBeNull();
    expect((within(saved).getByRole('textbox', { name: 'Mã' }) as HTMLInputElement).readOnly).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Thêm loại chi phí/ }));
    const added = screen.getByRole('group', { name: 'Loại chi phí 5' });
    fireEvent.change(within(added).getByRole('textbox', { name: 'Tên loại chi phí' }), { target: { value: 'Hoa hồng' } });
    expect((within(added).getByRole('textbox', { name: 'Mã' }) as HTMLInputElement).value).toBe('HOA_HONG');
  });
});
