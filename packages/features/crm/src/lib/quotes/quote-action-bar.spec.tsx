/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { QuoteActionBar } from './quote-workspace';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('./quote-workspace.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

const onSubmit = jest.fn();
const show = (dirty: boolean) =>
  render(
    <QuoteActionBar
      dirty={dirty}
      busy={false}
      canSave={dirty}
      canSubmit
      canSend={false}
      submitSummary={<p>Tổng cộng 10.000.000</p>}
      onCancel={jest.fn()}
      onSave={jest.fn()}
      onSubmit={onSubmit}
      onSend={jest.fn()}
    />,
  );

beforeEach(() => jest.clearAllMocks());

describe('Trình duyệt báo giá: hai bước', () => {
  it('bấm Trình duyệt chỉ mở hộp nêu tổng tiền và việc lưu, khoá sửa; Xem lại thì không gửi', () => {
    show(true);
    fireEvent.click(screen.getByRole('button', { name: 'Trình duyệt' }));
    const dialog = screen.getByRole('dialog', { name: 'Trình duyệt báo giá?' });
    expect(dialog.textContent).toContain('Tổng cộng 10.000.000');
    expect(dialog.textContent).toContain('được lưu trước khi gửi');
    expect(dialog.textContent).toContain('không sửa được');
    fireEvent.click(screen.getByRole('button', { name: 'Xem lại' }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('đồng ý mới gửi, đúng một lần', () => {
    show(false);
    fireEvent.click(screen.getByRole('button', { name: 'Trình duyệt' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog').textContent).not.toContain('được lưu trước khi gửi');
    fireEvent.click(screen.getByRole('button', { name: 'Đồng ý trình duyệt' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
