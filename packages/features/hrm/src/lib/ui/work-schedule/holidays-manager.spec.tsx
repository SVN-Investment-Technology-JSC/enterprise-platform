/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  cancelHoliday,
  createHoliday,
  fetchHolidays,
  stopHolidaySeries,
  updateHoliday,
  type HrmHolidayRow,
} from '../../hrm-work-schedule-api';
import { HolidaysManager } from './holidays-manager';

jest.mock('../../hrm-work-schedule-api', () => ({
  cancelHoliday: jest.fn(),
  createHoliday: jest.fn(),
  fetchHolidays: jest.fn(),
  stopHolidaySeries: jest.fn(),
  updateHoliday: jest.fn(),
}));

const fetchMock = fetchHolidays as jest.MockedFunction<typeof fetchHolidays>;
const createMock = createHoliday as jest.MockedFunction<typeof createHoliday>;
const stopMock = stopHolidaySeries as jest.MockedFunction<typeof stopHolidaySeries>;
const cancelMock = cancelHoliday as jest.MockedFunction<typeof cancelHoliday>;
const updateMock = updateHoliday as jest.MockedFunction<typeof updateHoliday>;

const row = (extra: Partial<HrmHolidayRow>): HrmHolidayRow => ({
  id: 'h-' + (extra.name ?? 'x'),
  name: 'Quốc khánh',
  kind: 'HOLIDAY',
  fromDate: '2027-09-02',
  toDate: '2027-09-03',
  scopeType: 'COMPANY',
  treatment: 'OFF',
  paid: true,
  status: 'ACTIVE',
  seriesId: null,
  repeatYearly: false,
  ...extra,
});

function renderManager() {
  return render(
    <HolidaysManager
      open
      onOpenChange={jest.fn()}
      shifts={[]}
      units={[]}
      employeeOptions={[]}
      employeesLoading={false}
      employeesError=""
      onChanged={jest.fn()}
    />,
  );
}

describe('HolidaysManager: ngày lễ lặp hằng năm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    stopMock.mockResolvedValue({ data: { id: 's1', cancelledCount: 2, cancelled: [] } });
    cancelMock.mockResolvedValue({ data: {} });
    updateMock.mockResolvedValue({ data: { id: 'x', changed: true, mode: 'FULL' } });
    createMock.mockResolvedValue({ data: { id: 'new', seriesId: 's9', repeatYears: [2026, 2027, 2028], repeatSkipped: [] } });
  });

  it('dòng thuộc series có nhãn Lặp hằng năm, dòng của series đã dừng có nhãn Đã dừng lặp, dòng thường không có nhãn', async () => {
    fetchMock.mockResolvedValue({
      data: [
        row({ name: 'Quốc khánh', seriesId: 's1', repeatYearly: true }),
        row({ name: 'Giải phóng', seriesId: 's2', repeatYearly: false }),
        row({ name: 'Lễ lẻ' }),
      ],
    });
    renderManager();
    await screen.findByText('Lễ lẻ');
    expect(screen.getAllByText('Lặp hằng năm')).toHaveLength(1);
    expect(screen.getAllByText('Đã dừng lặp')).toHaveLength(1);
    // Chỉ dòng lặp có hai hành động; dòng thường chỉ có "Hủy".
    expect(screen.getAllByRole('button', { name: 'Huỷ riêng năm này' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Dừng lặp từ năm sau' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Hủy' })).toHaveLength(2);
  });

  it('Dừng lặp từ năm sau cần xác nhận rồi gọi API dừng lặp theo mã series', async () => {
    fetchMock.mockResolvedValue({ data: [row({ seriesId: 's1', repeatYearly: true })] });
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Dừng lặp từ năm sau' }));
    expect(stopMock).not.toHaveBeenCalled();
    const confirmButton = (await screen.findAllByRole('button', { name: 'Dừng lặp' })).find((b) => b.textContent === 'Dừng lặp');
    fireEvent.click(confirmButton as HTMLElement);
    await waitFor(() => expect(stopMock).toHaveBeenCalledWith('s1'));
  });

  it('form tạo: ô Lặp lại hằng năm có chú thích dương lịch và gửi repeatYearly khi lưu', async () => {
    fetchMock.mockResolvedValue({ data: [] });
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Thêm ngày lễ' }));
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByText('Lặp theo ngày dương lịch; ngày lễ tính theo âm lịch như Tết, Giỗ Tổ cần tạo lại mỗi năm.'),
    ).toBeTruthy();
    const repeat = within(dialog).getByLabelText('Lặp lại hằng năm') as HTMLInputElement;
    expect(repeat.disabled).toBe(false);
    fireEvent.change(within(dialog).getByLabelText('Tên ngày lễ'), { target: { value: 'Quốc khánh' } });
    fireEvent.click(repeat);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu ngày lễ' }));
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock.mock.calls[0][0]).toMatchObject({ name: 'Quốc khánh', kind: 'HOLIDAY', repeatYearly: true });
  });

  it('không bật ô lặp thì không gửi repeatYearly; loại Tết và Bù vô hiệu ô lặp', async () => {
    fetchMock.mockResolvedValue({ data: [] });
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Thêm ngày lễ' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Tên ngày lễ'), { target: { value: 'Lễ lẻ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu ngày lễ' }));
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock.mock.calls[0][0]).not.toHaveProperty('repeatYearly');
  });

  it('chọn loại Tết thì ô lặp bị vô hiệu, bỏ tích và giải thích vì sao', async () => {
    fetchMock.mockResolvedValue({ data: [] });
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Thêm ngày lễ' }));
    const dialog = screen.getByRole('dialog');
    const repeat = within(dialog).getByLabelText('Lặp lại hằng năm') as HTMLInputElement;
    fireEvent.click(repeat);
    expect(repeat.checked).toBe(true);
    fireEvent.click(within(dialog).getByDisplayValue('Ngày lễ'));
    fireEvent.click((await screen.findAllByRole('option')).find((o) => o.textContent?.includes('Tết')) as HTMLElement);
    await waitFor(() => expect((within(dialog).getByLabelText('Lặp lại hằng năm') as HTMLInputElement).disabled).toBe(true));
    expect((within(dialog).getByLabelText('Lặp lại hằng năm') as HTMLInputElement).checked).toBe(false);
    expect(within(dialog).getByText(/Tết và Bù đổi ngày theo từng năm/)).toBeTruthy();
  });

  it('mỗi dòng đang áp dụng có nút Sửa, dòng đã huỷ thì không', async () => {
    fetchMock.mockResolvedValue({
      data: [row({ name: 'Lễ A' }), row({ name: 'Lễ B', status: 'CANCELLED' })],
    });
    renderManager();
    await screen.findByText('Lễ A');
    expect(screen.getAllByRole('button', { name: 'Sửa' })).toHaveLength(1);
  });

  it('bấm Sửa mở form "Sửa ngày lễ" điền sẵn dữ liệu và lưu bằng API sửa kèm expectedUpdatedAt', async () => {
    fetchMock.mockResolvedValue({
      data: [
        row({
          id: 'h-1',
          name: 'Quốc khánh 2026',
          kind: 'SPECIAL',
          fromDate: '2026-09-02',
          toDate: '2026-09-03',
          note: 'Ghi chú cũ',
          paid: false,
          updatedAt: '2026-11-01T03:00:00.000Z',
          scope: { type: 'COMPANY' },
        }),
      ],
    });
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Sửa ngày lễ')).toBeTruthy();
    expect((within(dialog).getByLabelText('Tên ngày lễ') as HTMLInputElement).value).toBe('Quốc khánh 2026');
    expect(within(dialog).getByDisplayValue('Ghi chú cũ')).toBeTruthy();
    // Ngày lễ tạo tay (chưa lặp) loại cho phép lặp có ô bật lặp hằng năm, mặc định chưa tích.
    expect((within(dialog).getByLabelText('Lặp lại hằng năm') as HTMLInputElement).checked).toBe(false);
    expect(within(dialog).queryByRole('button', { name: 'Lưu ngày lễ' })).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Tên ngày lễ'), { target: { value: 'Quốc khánh sửa' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock.mock.calls[0][0]).toBe('h-1');
    expect(updateMock.mock.calls[0][1]).toMatchObject({
      name: 'Quốc khánh sửa',
      kind: 'SPECIAL',
      fromDate: '2026-09-02',
      toDate: '2026-09-03',
      treatment: 'OFF',
      paid: false,
      note: 'Ghi chú cũ',
      scope: { type: 'COMPANY' },
      expectedUpdatedAt: '2026-11-01T03:00:00.000Z',
    });
    expect(updateMock.mock.calls[0][1]).not.toHaveProperty('applyToFollowingYears');
    expect(updateMock.mock.calls[0][1]).not.toHaveProperty('repeatYearly');
    expect(createMock).not.toHaveBeenCalled();
    // Lưu xong quay lại danh sách.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Lưu thay đổi' })).toBeNull());
  });

  it('sửa ngày lễ tạo tay: tích Lặp lại hằng năm thì gửi repeatYearly; loại Tết thì ô bị vô hiệu', async () => {
    fetchMock.mockResolvedValue({ data: [row({ id: 'h-p', kind: 'HOLIDAY' })] });
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText('Lặp lại hằng năm'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock.mock.calls[0][0]).toBe('h-p');
    expect(updateMock.mock.calls[0][1]).toMatchObject({ repeatYearly: true });
    expect(updateMock.mock.calls[0][1]).not.toHaveProperty('applyToFollowingYears');
  });

  it('dòng ngày lễ loại Tết khi sửa: ô Lặp lại hằng năm bị vô hiệu và không gửi repeatYearly', async () => {
    fetchMock.mockResolvedValue({ data: [row({ id: 'h-t', kind: 'TET' })] });
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa' }));
    const dialog = screen.getByRole('dialog');
    expect((within(dialog).getByLabelText('Lặp lại hằng năm') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock.mock.calls[0][1]).not.toHaveProperty('repeatYearly');
  });

  it('dòng của ngày lễ đang lặp có ô "Áp dụng cho các năm sau"; tích thì gửi applyToFollowingYears', async () => {
    fetchMock.mockResolvedValue({ data: [row({ id: 'h-s', seriesId: 's1', repeatYearly: true })] });
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText('Áp dụng cho các năm sau'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock.mock.calls[0][1]).toMatchObject({ applyToFollowingYears: true });
  });

  it('dòng của series đã dừng không có ô áp dụng các năm sau, chỉ có chú thích', async () => {
    fetchMock.mockResolvedValue({ data: [row({ seriesId: 's2', repeatYearly: false })] });
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByLabelText('Áp dụng cho các năm sau')).toBeNull();
    expect(within(dialog).getByText(/chỉ sửa năm này/)).toBeTruthy();
  });

  it('lỗi từ server (kỳ công khoá, đơn đã duyệt) hiện trong form và không đóng form', async () => {
    updateMock.mockRejectedValue(new Error('Kỳ công đã khóa; cần mở lại kỳ trước khi thay đổi dữ liệu'));
    fetchMock.mockResolvedValue({ data: [row({ id: 'h-2' })] });
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thay đổi' }));
    expect(await within(dialog).findByText(/Kỳ công đã khóa|kỳ công/i)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Lưu thay đổi' })).toBeTruthy();
  });

  it('thiếu tên thì báo lỗi ngay, không gọi API', async () => {
    fetchMock.mockResolvedValue({ data: [row({ id: 'h-3' })] });
    renderManager();
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Tên ngày lễ'), { target: { value: '  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thay đổi' }));
    expect(await within(dialog).findByText('Nhập tên ngày lễ.')).toBeTruthy();
    expect(updateMock).not.toHaveBeenCalled();
  });
});
