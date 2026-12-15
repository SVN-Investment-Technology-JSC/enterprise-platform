/**
 * @jest-environment jsdom
 */
import type { OpportunityDetail, StageRef, StageRequirementCheck } from '@enterprise-platform/contracts-crm';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OpportunityFormDialog, StageMoveDialog } from './opportunity-dialogs';

jest.mock('@enterprise-platform/shared-ui', () => ({
  Popconfirm: ({ children }: { children: unknown }) => children,
  SearchableSelect: ({ options, onChange, placeholder }: { options: { value: string; label: string }[]; onChange: (value: string) => void; placeholder?: string }) => (
    <div aria-label={placeholder}>
      {options.map((option) => (
        <button key={option.value} type="button" onClick={() => onChange(option.value)}>{`chọn ${option.label}`}</button>
      ))}
    </div>
  ),
  VnNumberInput: ({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder?: string }) => (
    <input value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
  ),
  toast: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({ DatePickerInput: () => null }));

const mockApi = {
  changeOpportunityStage: jest.fn(),
  getStageRequirements: jest.fn(),
  createOpportunity: jest.fn(),
  listCustomers: jest.fn(),
  listPipelines: jest.fn(),
  createCustomer: jest.fn(),
};
jest.mock('../crm-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
  changeOpportunityStage: (...args: unknown[]) => mockApi.changeOpportunityStage(...args),
  getStageRequirements: (...args: unknown[]) => mockApi.getStageRequirements(...args),
  createOpportunity: (...args: unknown[]) => mockApi.createOpportunity(...args),
  listCustomers: (...args: unknown[]) => mockApi.listCustomers(...args),
  listPipelines: (...args: unknown[]) => mockApi.listPipelines(...args),
  createCustomer: (...args: unknown[]) => mockApi.createCustomer(...args),
  findTaxCodeMatches: jest.fn().mockResolvedValue([]),
  updateOpportunity: jest.fn(),
}));
jest.mock('../crm-context', () => ({
  useCrm: () => ({ people: [{ userId: 'u1', displayName: 'Nguyễn Văn An' }], currentUserId: 'u1' }),
  useCanWrite: () => true,
}));

const stage = (code: string, semantic: StageRef['semantic'] = 'OPEN'): StageRef => ({ id: `s-${code}`, code, name: code === 'LOST' ? 'Thua' : 'Báo giá', semantic });
const opportunity = {
  id: 'o1',
  name: 'Dự án bơm',
  version: 3,
  stageInfo: stage('SURVEY'),
  nextStages: [stage('QUOTE'), stage('LOST', 'LOST')],
} as Pick<OpportunityDetail, 'id' | 'name' | 'version' | 'nextStages' | 'stageInfo'>;
const check = (patch: Partial<StageRequirementCheck>): StageRequirementCheck => ({ kind: 'FIELD', ref: 'budget', required: true, met: false, message: 'Cần điền "Ngân sách".', ...patch });

beforeEach(() => {
  jest.clearAllMocks();
  mockApi.listPipelines.mockResolvedValue([]);
  mockApi.listCustomers.mockResolvedValue({ items: [], total: 0 });
});

describe('StageMoveDialog', () => {
  it('thiếu điều kiện bắt buộc thì liệt kê và khoá nút chuyển', async () => {
    mockApi.getStageRequirements.mockResolvedValue([check({})]);
    render(<StageMoveDialog opportunity={opportunity} onClose={jest.fn()} onMoved={jest.fn()} />);
    fireEvent.click(await screen.findByRole('radio', { name: /Báo giá/ }));
    expect(await screen.findByText('Cần điền "Ngân sách".')).toBeTruthy();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Chuyển sang Báo giá' }) as HTMLButtonElement).disabled).toBe(true));
    expect(mockApi.getStageRequirements).toHaveBeenCalledWith('o1', 'QUOTE');
  });

  it('sang Thua phải ghi lý do; gửi lý do và version, báo dự án mới ra ngoài', async () => {
    mockApi.getStageRequirements.mockResolvedValue([check({ kind: 'REASON', ref: '', message: 'Phải ghi lý do khi chuyển sang "Thua".' })]);
    const saved = { id: 'o1', stageInfo: stage('LOST', 'LOST') };
    mockApi.changeOpportunityStage.mockResolvedValue(saved);
    const onMoved = jest.fn();
    render(<StageMoveDialog opportunity={opportunity} onClose={jest.fn()} onMoved={onMoved} />);
    fireEvent.click(await screen.findByRole('radio', { name: /Thua/ }));
    // Điều kiện lý do không chặn nút mà thành ô nhập bắt buộc.
    const submit = await screen.findByRole('button', { name: 'Xác nhận thua' });
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(submit);
    });
    expect(await screen.findByText('Phải ghi lý do thua.')).toBeTruthy();
    expect(mockApi.changeOpportunityStage).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Khách chọn hãng khác' } });
    await act(async () => {
      fireEvent.click(submit);
    });
    expect(mockApi.changeOpportunityStage).toHaveBeenCalledWith('o1', { stage: 'LOST', reason: 'Khách chọn hãng khác', version: 3 });
    expect(onMoved).toHaveBeenCalledWith(saved);
  });
});

describe('OpportunityFormDialog', () => {
  it('thiếu khách và tên: báo lỗi ngay dưới từng ô, không gọi API', async () => {
    render(<OpportunityFormDialog onClose={jest.fn()} onSaved={jest.fn()} />);
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Tạo dự án' }));
    });
    expect(screen.getByText('Vui lòng chọn khách hàng.')).toBeTruthy();
    expect(screen.getByText('Vui lòng nhập tên dự án bán hàng.')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Vui lòng kiểm tra lại các ô được đánh dấu.');
    expect(mockApi.createOpportunity).not.toHaveBeenCalled();
  });

  it('dấu + thêm khách ngay tại ô chọn: lưu xong tự chọn khách mới, tên dự án đã gõ còn nguyên', async () => {
    mockApi.listCustomers.mockResolvedValue({ items: [] });
    mockApi.createCustomer.mockResolvedValue({ id: 'c-new', code: 'KH09', name: 'Công ty Mới', taxCode: null });
    mockApi.createOpportunity.mockResolvedValue({ id: 'o10' });
    render(<OpportunityFormDialog onClose={jest.fn()} onSaved={jest.fn()} />);
    fireEvent.change(await screen.findByPlaceholderText('Ví dụ: Cung cấp máy phát điện nhà máy A'), { target: { value: 'Dự án mới' } });
    fireEvent.click(screen.getByRole('button', { name: 'Thêm khách hàng nhanh' }));
    fireEvent.change(await screen.findByPlaceholderText('Tên công ty hoặc cá nhân'), { target: { value: 'Công ty Mới' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    });
    expect(mockApi.createCustomer).toHaveBeenCalledWith({ name: 'Công ty Mới', taxCode: null, confirmDuplicateTaxCode: false });
    expect(await screen.findByText('chọn Công ty Mới')).toBeTruthy();
    expect((screen.getByPlaceholderText('Ví dụ: Cung cấp máy phát điện nhà máy A') as HTMLInputElement).value).toBe('Dự án mới');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Tạo dự án' }));
    });
    expect(mockApi.createOpportunity).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'c-new', name: 'Dự án mới' }));
  });

  it('khách cố định từ trang khách: tạo với giá trị tiền dạng số, rỗng thành null', async () => {
    mockApi.createOpportunity.mockResolvedValue({ id: 'o9' });
    const onSaved = jest.fn();
    render(<OpportunityFormDialog customer={{ id: 'c1', code: 'KH01', name: 'Công ty A' }} onClose={jest.fn()} onSaved={onSaved} />);
    const name = await screen.findByPlaceholderText('Ví dụ: Cung cấp máy phát điện nhà máy A');
    fireEvent.change(name, { target: { value: '  Máy bơm  ' } });
    const [expected] = screen.getAllByPlaceholderText('0');
    fireEvent.change(expected, { target: { value: '150000000' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Tạo dự án' }));
    });
    expect(mockApi.createOpportunity).toHaveBeenCalledWith(
      expect.objectContaining({ customerId: 'c1', name: 'Máy bơm', probability: 10, expectedValue: 150000000, budget: null, ownerUserId: null, pipelineId: null }),
    );
    expect(onSaved).toHaveBeenCalledWith({ id: 'o9' });
  });
});
