import { fireEvent, render, screen } from '@testing-library/react';
import { RequestDetailCard } from './my-requests-view';

const row = { key: 'k1', kind: 'leave', typeName: 'Nghỉ phép', code: 'DX-1' } as never;

describe('RequestDetailCard: chia sẻ link (người làm đơn)', () => {
  it('có nút Chia sẻ ở tiêu đề khi có link và đã chọn đơn', () => {
    render(<RequestDetailCard row={row} status={null} fields={null} workflow={null} actions={null} shareLinks={[{ label: 'Link đơn', path: '/modules/hrm/approvals?request=1' }]} />);
    expect(screen.getByRole('button', { name: 'Sao chép link chia sẻ' })).toBeTruthy();
  });

  it('đơn có hồ sơ quy trình: nút Chia sẻ mở menu hai lựa chọn', () => {
    render(
      <RequestDetailCard
        row={row}
        status={null}
        fields={null}
        workflow={null}
        actions={null}
        shareLinks={[
          { label: 'Link đơn', path: '/modules/hrm/approvals?request=1' },
          { label: 'Link hồ sơ quy trình', path: '/modules/procedure#workspace/PR-1' },
        ]}
      />,
    );
    const button = screen.getByRole('button', { name: 'Chia sẻ link' });
    fireEvent.click(button);
    expect(screen.getByRole('menuitem', { name: 'Link đơn' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Link hồ sơ quy trình' })).toBeTruthy();
  });

  it('chưa chọn đơn hoặc không có link thì không có nút', () => {
    render(<RequestDetailCard row={null} status={null} fields={null} workflow={null} actions={null} shareLinks={[{ label: 'Link đơn', path: '/x' }]} />);
    expect(screen.queryByRole('button', { name: /chia sẻ/i })).toBeNull();
  });
});
