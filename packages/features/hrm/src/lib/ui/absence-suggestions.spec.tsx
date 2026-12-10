import { render, screen } from '@testing-library/react';
import type { HrmBoardDay } from '@enterprise-platform/contracts-hrm';
import { AbsenceSuggestions } from './absence-suggestions';

const day = (extra: Partial<HrmBoardDay>): HrmBoardDay => ({ date: '2026-11-03', ...extra }) as HrmBoardDay;

describe('AbsenceSuggestions: nút Tạo đơn vắng mặt ngay trên ngày công', () => {
  it('mỗi khoảng chưa có đơn là một nút, mở form điền sẵn ngày và giờ', () => {
    render(<AbsenceSuggestions day={day({ absenceSuggestions: [{ kind: 'LATE', from: '07:30', to: '08:30' }, { kind: 'EARLY', from: '11:00', to: '11:30' }] })} />);
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[0].textContent).toBe('Tạo đơn vắng mặt đi trễ 07:30 – 08:30');
    expect(links[0].getAttribute('href')).toContain('new=absence');
    expect(links[0].getAttribute('href')).toContain('date=2026-11-03');
    expect(links[0].getAttribute('href')).not.toContain('employee=');
  });
  it('xem người khác: kèm nhân viên để đi theo luồng tạo hộ; không có gợi ý thì không hiện gì', () => {
    const { container, rerender } = render(<AbsenceSuggestions employeeId="emp-9" day={day({ absenceSuggestions: [{ kind: 'ABSENT', from: '07:30', to: '11:30' }] })} />);
    expect(screen.getByRole('link').getAttribute('href')).toContain('employee=emp-9');
    rerender(<AbsenceSuggestions day={day({})} />);
    expect(container.textContent).toBe('');
  });
  it('không có quyền tạo đơn (cho mình hoặc tạo hộ) thì không hiện nút nào', () => {
    const { container } = render(
      <AbsenceSuggestions canCreate={false} day={day({ absenceSuggestions: [{ kind: 'ABSENT', from: '07:30', to: '11:30' }] })} />,
    );
    expect(container.textContent).toBe('');
    expect(screen.queryByRole('link')).toBeNull();
  });
});
