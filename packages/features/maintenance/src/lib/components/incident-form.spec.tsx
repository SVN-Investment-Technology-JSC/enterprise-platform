/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { IncidentForm } from './incident-form';

type FormProps = Parameters<typeof IncidentForm>[0];

const ASSETS: FormProps['assets'] = [{ code: 'WTG-01', name: 'Tua bin số 1', type: 'WTG' }];

function renderForm(overrides: Partial<FormProps> = {}) {
  const props: FormProps = {
    assets: ASSETS,
    catalog: [],
    members: [],
    busy: false,
    onCancel: jest.fn(),
    onSubmit: jest.fn(),
    ...overrides,
  };
  render(<IncidentForm {...props} />);
  return { ...props, onCancel: props.onCancel as jest.Mock, onSubmit: props.onSubmit as jest.Mock };
}

describe('IncidentForm', () => {
  it('opens as a drawer with the priority preset to High and the occurrence time preset to now', () => {
    renderForm();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('radio', { name: /^Cao/, checked: true })).toBeTruthy();
    expect(screen.getByText(/Thời điểm xảy ra/)).toBeTruthy();
    expect((screen.getByLabelText('Giờ xảy ra sự cố (HH:mm)') as HTMLInputElement).value).toMatch(/^\d{2}:\d{2}$/);
    expect(screen.getByText(/Sự cố xảy ra lúc \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/)).toBeTruthy();
  });

  it('does not send occurredAt while the user keeps the default time', () => {
    const props = renderForm({ initialValues: { assetCode: 'WTG-01', title: 'Tua bin dừng' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Ghi nhận sự cố' }).pop() as HTMLElement);
    expect(props.onSubmit).toHaveBeenCalledTimes(1);
    expect(props.onSubmit.mock.calls[0][0].occurredAt).toBeUndefined();
  });

  it('sends occurredAt as ISO once the user picks another time, and blocks invalid times', () => {
    const props = renderForm({ initialValues: { assetCode: 'WTG-01', title: 'Tua bin dừng' } });
    const time = screen.getByLabelText('Giờ xảy ra sự cố (HH:mm)');
    fireEvent.change(time, { target: { value: '25:99' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Ghi nhận sự cố' }).pop() as HTMLElement);
    expect(screen.getByText(/Giờ chưa đúng/)).toBeTruthy();
    expect(props.onSubmit).not.toHaveBeenCalled();

    // 00:00 hôm nay luôn đã qua (trừ đúng nửa đêm): hợp lệ và khác giờ mặc định.
    fireEvent.change(time, { target: { value: '00:00' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Ghi nhận sự cố' }).pop() as HTMLElement);
    const sent = props.onSubmit.mock.calls[0]?.[0].occurredAt as string | undefined;
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    if (new Date().getHours() === 0 && new Date().getMinutes() === 0) return;
    expect(sent).toBe(midnight.toISOString());
  });

  it('shows required-field errors under the fields and does not submit', () => {
    const props = renderForm();
    fireEvent.click(screen.getAllByRole('button', { name: 'Ghi nhận sự cố' }).pop() as HTMLElement);
    expect(screen.getByText('Vui lòng chọn thiết bị phát sinh sự cố')).toBeTruthy();
    expect(screen.getByText('Vui lòng nhập tiêu đề sự cố')).toBeTruthy();
    expect(props.onSubmit).not.toHaveBeenCalled();
  });

  it('submits trimmed values with the chosen priority', () => {
    const props = renderForm({ initialValues: { assetCode: 'WTG-01' } });
    fireEvent.click(screen.getByRole('radio', { name: /^Thường/ }));
    fireEvent.change(screen.getByLabelText(/Tiêu đề sự cố/), { target: { value: '  Tua bin dừng  ' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Ghi nhận sự cố' }).pop() as HTMLElement);
    expect(props.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ assetCode: 'WTG-01', title: 'Tua bin dừng', priority: 'Normal' }),
      [],
    );
  });

  it('closes at once when nothing was typed', () => {
    const props = renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });

  it('asks first once the user has typed something', () => {
    const props = renderForm();
    fireEvent.change(screen.getByLabelText(/Tiêu đề sự cố/), { target: { value: 'Dở dang' } });
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(props.onCancel).not.toHaveBeenCalled();
    expect(screen.getByText('Đóng và bỏ các thay đổi đang nhập?')).toBeTruthy();
  });

  it('shows the server error inside the form', () => {
    renderForm({ error: 'Không tìm thấy thiết bị “WTG-09” trong Kho.' });
    expect(screen.getByText('Không tìm thấy thiết bị “WTG-09” trong Kho.')).toBeTruthy();
  });
});
