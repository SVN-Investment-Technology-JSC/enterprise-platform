/**
 * @jest-environment jsdom
 */
import type { MaintenanceProcedureCatalogEntry, MaintenanceSchedule } from '@enterprise-platform/contracts-maintenance';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DEFAULT_FREQUENCY_OPTIONS } from '../schedule-rules';
import { ScheduleCreateDialog, ScheduleEditDialog, type ScheduleCreateDialogProps } from './schedule-dialogs';

const existing: MaintenanceSchedule = {
  id: 's1',
  code: 'SCH-00000001',
  title: 'Bảo trì WTG-01',
  assetCode: 'WTG-01',
  frequency: 'month',
  priority: 'Low',
  status: 'paused',
  pausedReason: 'PROCEDURE_DEFINITION_UNAVAILABLE',
  startDate: '2026-11-01',
  timezone: 'Asia/Ho_Chi_Minh',
  procedureDefinitionId: 'old',
  procedureDefinitionCode: 'OLD',
  procedureDefinitionName: 'Quy trình cũ',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

const catalog: MaintenanceProcedureCatalogEntry[] = [
  { definitionId: 'old', code: 'OLD', name: 'Quy trình cũ', versionNumber: 1, status: 'archived', synchronizedAt: '2026-11-01T00:00:00.000Z' },
  { definitionId: 'new', code: 'NEW', name: 'Quy trình mới', versionNumber: 1, status: 'published', synchronizedAt: '2026-11-01T00:00:00.000Z' },
];

function renderCreate(overrides: Partial<ScheduleCreateDialogProps> = {}) {
  const props: ScheduleCreateDialogProps = {
    open: true,
    onClose: jest.fn(),
    busy: false,
    assets: [
      { code: 'WTG-01', name: 'Tua bin số 1' },
      { code: 'GEN-07', name: 'Máy phát dự phòng' },
    ],
    assetDirectoryAvailable: true,
    frequencies: DEFAULT_FREQUENCY_OPTIONS,
    schedules: [existing],
    procedureCatalog: catalog,
    members: [],
    onSubmit: jest.fn().mockResolvedValue(true),
    ...overrides,
  };
  render(<ScheduleCreateDialog {...props} />);
  return props;
}

beforeAll(() => {
  // jsdom thiếu PointerEvent mà ô tick của Base UI cần.
  if (!('PointerEvent' in window)) Object.defineProperty(window, 'PointerEvent', { value: MouseEvent, configurable: true });
});

describe('Hộp tạo lịch bảo trì', () => {
  it('ngày bắt đầu điền sẵn hôm nay (giờ máy)', () => {
    renderCreate();
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const input = screen.getAllByRole('textbox').find((element) => (element as HTMLInputElement).value.includes(`${now.getFullYear()}`));
    expect(input).toBeTruthy();
    expect((input as HTMLInputElement).value).toContain(dd);
    expect((input as HTMLInputElement).value).toContain(mm);
  });

  it('chưa chọn thiết bị mà bấm Tạo lịch thì báo ngay dưới ô và không gửi', async () => {
    const props = renderCreate();
    expect(screen.queryByText('Chọn thiết bị cần bảo trì.')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Tạo lịch' }));
    });
    expect(screen.getByText('Chọn thiết bị cần bảo trì.')).toBeTruthy();
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it('chưa nhập gì thì bấm Huỷ đóng ngay, không hỏi', () => {
    const props = renderCreate();
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('chưa có quy trình đang công bố thì nói rõ vẫn tạo được lịch nhắc việc', () => {
    renderCreate({ procedureCatalog: [catalog[0]] });
    expect(screen.getByText(/Chưa có quy trình nào được công bố/)).toBeTruthy();
  });
});

describe('Hộp sửa lịch bảo trì', () => {
  function renderEdit(onApply = jest.fn().mockResolvedValue(true), schedule: MaintenanceSchedule = existing) {
    const onClose = jest.fn();
    render(
      <ScheduleEditDialog
        schedule={schedule}
        onClose={onClose}
        busy={false}
        assetName="Tua bin số 1"
        frequencies={DEFAULT_FREQUENCY_OPTIONS}
        procedureCatalog={catalog}
        members={[]}
        onApply={onApply}
      />,
    );
    return { onApply, onClose };
  }

  it('cảnh báo quy trình đã ngừng dùng bằng lời dễ hiểu và nói rõ tần suất không đổi được', () => {
    renderEdit();
    expect(screen.getByText(/Quy trình đang gắn đã ngừng dùng/)).toBeTruthy();
    expect(screen.getByText(/Tần suất và ngày bắt đầu không đổi được sau khi tạo/)).toBeTruthy();
    expect(screen.getByText(/Chạy lại lịch sau khi lưu/)).toBeTruthy();
  });

  it('ngày bắt đầu luôn hiện dd/MM/yyyy, kể cả khi máy chủ trả chuỗi ngày thô "Sat Nov 28"', () => {
    renderEdit(undefined, { ...existing, startDate: '2026-11-28' });
    expect(screen.getByText('28/11/2026')).toBeTruthy();
    cleanup();
    renderEdit(undefined, { ...existing, startDate: 'Sat Nov 28', nextDueAt: '2026-12-28T00:00:00.000Z' });
    expect(screen.getByText('28/11/2026')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Sat Nov');
  });

  it('chưa đổi gì thì không lưu được; đòi chạy lại với quy trình hỏng thì chặn và nói lý do', async () => {
    const { onApply } = renderEdit();
    const save = screen.getByRole('button', { name: 'Lưu thay đổi' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Chạy lại lịch sau khi lưu/ }));
    expect(screen.getByText(/đã ngừng dùng. Hãy chọn một quy trình đang công bố/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    });
    expect(onApply).not.toHaveBeenCalled();
  });
});
