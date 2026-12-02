/** @jest-environment jsdom */
import { render, screen, within } from '@testing-library/react';
import {
  approvalColumnView,
  approvalModeLabel,
  chunkIds,
  compareApprovalSummaries,
  type ApprovalSummaryView,
} from '../../approver-status-view';
import { ApproverColumnCell, ApproverList } from './approver-list';
import { FlowStepper } from './approval-detail-panel';
import { approverFallback, flowSteps, rowApprovalSummary, type Row } from './approvals-model';
import { approverName, personNameOf, personNamesOf } from '../../approver-status-view';
import { formatDateTime } from '@enterprise-platform/shared-ui';

// Giờ hiển thị theo múi giờ máy chạy test (CI là UTC), nên so với formatDateTime thay vì viết cứng.
const DECIDED_AT = '2026-12-02T02:58:00.000Z';

const AT = '2026-12-01T02:05:00.000Z';

const row = {
  id: 'r1',
  key: 'LEAVE:r1',
  status: 'PENDING',
  source: { kind: 'LEAVE', label: 'Nghỉ phép' },
  employeeName: 'Phạm Nhân Viên',
  employeeCode: 'NV01',
  department: '',
  created: '2026-12-01T01:00:00.000Z',
  period: '',
  reasonLabel: '—',
  descriptionText: '—',
} as unknown as Row;

const partial: ApprovalSummaryView = {
  approvedCount: 1,
  requiredCount: 2,
  approvers: [
    { stepId: 's2', stepName: 'Phê duyệt', label: 'Nguyễn A', status: 'approved', actorName: 'Nguyễn A', at: AT, approvalMode: 'all' },
    { stepId: 's2', stepName: 'Phê duyệt', label: 'Trần B', status: 'pending', approvalMode: 'all' },
    { stepId: 's3', stepName: 'Giám đốc', label: 'Giám đốc', status: 'waiting', approvalMode: 'any' },
  ],
};

describe('Hiển thị ai đã duyệt của đơn nhiều người duyệt', () => {
  it('cột danh sách: "1/2 đã duyệt", từng người với trạng thái, bỏ người chưa tới lượt', () => {
    const view = approvalColumnView(partial);
    expect(view?.headline).toBe('1/2 đã duyệt');
    expect(view?.items.map((item) => `${item.name} ${item.short}`)).toEqual(['Nguyễn A đã duyệt', 'Trần B chờ']);
    expect(view?.items[0]?.title).toContain('01/12/2026');

    render(<ApproverColumnCell summary={partial} />);
    const cell = screen.getByTestId('approver-cell');
    expect(cell.textContent).toContain('1/2 đã duyệt');
    expect(cell.textContent).toContain('Nguyễn A');
    expect(cell.textContent).toContain('Trần B');
    // Không cắt chữ.
    expect(cell.innerHTML).not.toContain('truncate');
  });

  it('đơn duyệt trực tiếp một người: giữ như cũ (tên + trạng thái)', () => {
    const pending = { ...row, currentAssigneeName: 'Lê Quản Lý' } as unknown as Row;
    expect(approverFallback(pending)).toEqual({ name: 'Lê Quản Lý', status: 'pending' });
    const approved = { ...row, status: 'APPROVED', approvedByName: 'Lê Quản Lý' } as unknown as Row;
    expect(approverFallback(approved)).toEqual({ name: 'Lê Quản Lý', status: 'approved' });
    render(<ApproverColumnCell summary={undefined} fallback={approverFallback(approved)} />);
    expect(screen.getByTestId('approver-cell').textContent).toBe('Lê Quản Lý đã duyệt');
  });

  it('cột Người duyệt: tên kèm giờ quyết định; chưa quyết định thì kèm trạng thái ngắn', () => {
    const { unmount } = render(
      <ApproverColumnCell summary={undefined} fallback={{ name: 'Lê Minh Trí', status: 'approved', at: DECIDED_AT }} />,
    );
    expect(screen.getByTestId('approver-cell').textContent).toBe(`Lê Minh Trí ${formatDateTime(DECIDED_AT)}`);
    unmount();
    const rejected = render(
      <ApproverColumnCell summary={undefined} fallback={{ name: 'Lê Minh Trí', status: 'rejected', at: DECIDED_AT }} />,
    );
    expect(screen.getByTestId('approver-cell').textContent).toBe(`Lê Minh Trí ${formatDateTime(DECIDED_AT)}`);
    rejected.unmount();
    render(<ApproverColumnCell summary={undefined} fallback={{ name: 'Lê Minh Trí', status: 'pending' }} />);
    expect(screen.getByTestId('approver-cell').textContent).toBe('Lê Minh Trí đang chờ');
  });

  it('sắp xếp theo tỉ lệ đã duyệt; đơn không có dữ liệu xếp cuối khi tăng dần ngược', () => {
    const done = rowApprovalSummary({ ...row, status: 'APPROVED', approvedByName: 'X' } as unknown as Row, undefined);
    expect(compareApprovalSummaries(partial, done)).toBeLessThan(0);
    expect(compareApprovalSummaries(null, partial)).toBeLessThan(0);
    expect(chunkIds(Array.from({ length: 205 }, (_, i) => `id-${i}`)).map((chunk) => chunk.length)).toEqual([100, 100, 5]);
  });

  it('chỉ hiện TÊN người: bỏ chức danh trong ngoặc của nhãn suất; chưa phân giải được người thì giữ tên chức danh/bước', () => {
    expect(personNameOf('Quản lý trực tiếp (Nguyễn Tấn Thịnh)')).toBe('Nguyễn Tấn Thịnh');
    expect(personNameOf('Trưởng phòng Hành chính - Tổng hợp (Nguyễn Trần Như Quỳnh)')).toBe('Nguyễn Trần Như Quỳnh');
    expect(personNameOf('Nguyễn A')).toBe('Nguyễn A');
    expect(personNameOf('Trưởng phòng Hành chính')).toBe('Trưởng phòng Hành chính');
    expect(personNameOf('')).toBe('');
    expect(personNamesOf('Quản lý (Hà Nguyên Hoàng), Giám đốc (Lê B)')).toBe('Hà Nguyên Hoàng, Lê B');
    expect(approverName({ label: 'Quản lý trực tiếp (Hà Nguyên Hoàng)' })).toBe('Hà Nguyên Hoàng');
    expect(approverName({ label: 'Trưởng phòng (Lê A)', actorName: 'Lê A (duyệt thay)' })).toBe('Lê A (duyệt thay)');
    expect(approverName({ label: '' })).toBe('—');
  });

  it('khối quy trình: tên người của bước một người không kèm chức danh', () => {
    const steps = flowSteps(row, {
      status: 'running',
      currentStepId: 's2',
      steps: [{ id: 's2', name: 'Quản lý duyệt', status: 'active', order: 2, roleTitle: 'Quản lý trực tiếp (Hà Nguyên Hoàng)' }],
    });
    expect(steps[1].person).toBe('Hà Nguyên Hoàng');
  });

  it('nhãn cách duyệt', () => {
    expect(approvalModeLabel('all', 2)).toBe('Cần cả hai người duyệt');
    expect(approvalModeLabel('all', 3)).toBe('Cần cả 3 người duyệt');
    expect(approvalModeLabel(undefined, 2)).toBe('Một người duyệt là đủ');
    expect(approvalModeLabel('any', 3)).toBe('Một người duyệt là đủ');
    expect(approvalModeLabel('all', 1)).toBeNull();
  });

  it('danh sách từng người: đã duyệt kèm giờ dd/MM/yyyy HH:mm, không cần duyệt nữa kèm người đã duyệt', () => {
    render(
      <ApproverList
        modeLabel="Một người duyệt là đủ"
        approvers={[
          { slotId: 'a1', label: 'Trưởng phòng', status: 'approved', actorName: 'Nguyễn A', at: AT },
          { slotId: 'a2', label: 'Trần B', status: 'not_required', resolvedByName: 'Nguyễn A' },
        ]}
      />,
    );
    const items = within(screen.getByTestId('approver-list')).getAllByRole('listitem');
    // Chỉ tên người, không kèm chức danh "Trưởng phòng".
    expect(items[0]?.textContent).toMatch(/^Nguyễn AĐã duyệt\d{2}\/12\/2026 \d{2}:05$/);
    expect(items[1]?.textContent).toBe('Trần BKhông cần duyệt nữaĐã được Nguyễn A duyệt');
  });

  it('khối "Quy trình phê duyệt": bước nhiều người liệt kê từng người, bước một người giữ như cũ', () => {
    const progress = {
      instanceId: 'i1',
      status: 'running',
      currentStepId: 's2',
      activity: [],
      steps: [
        {
          id: 's2',
          name: 'Phê duyệt',
          status: 'ready',
          order: 2,
          roleTitle: 'Nguyễn A, Trần B',
          approvalMode: 'all' as const,
          approvers: [
            { slotId: 'a1', label: 'Nguyễn A', status: 'approved' as const, actorName: 'Nguyễn A', at: AT },
            { slotId: 'a2', label: 'Trần B', status: 'pending' as const },
          ],
        },
        { id: 's3', name: 'Giám đốc', status: 'pending', order: 3, roleTitle: 'Giám đốc' },
      ],
    };
    const steps = flowSteps(row, progress);
    expect(steps[1]).toMatchObject({ sub: '1/2 đã duyệt', modeLabel: 'Cần cả hai người duyệt', person: undefined });
    expect(steps[2]).toMatchObject({ person: 'Giám đốc' });
    expect(steps[2]?.approvers).toBeUndefined();

    render(<FlowStepper row={row} progress={progress} />);
    const list = screen.getByTestId('approver-list');
    expect(list.textContent).toContain('Cần cả hai người duyệt');
    expect(within(list).getAllByRole('listitem').map((item) => item.getAttribute('data-status'))).toEqual([
      'approved',
      'pending',
    ]);
  });
});
