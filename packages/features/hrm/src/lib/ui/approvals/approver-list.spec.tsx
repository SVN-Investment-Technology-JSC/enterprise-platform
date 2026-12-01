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

  it('sắp xếp theo tỉ lệ đã duyệt; đơn không có dữ liệu xếp cuối khi tăng dần ngược', () => {
    const done = rowApprovalSummary({ ...row, status: 'APPROVED', approvedByName: 'X' } as unknown as Row, undefined);
    expect(compareApprovalSummaries(partial, done)).toBeLessThan(0);
    expect(compareApprovalSummaries(null, partial)).toBeLessThan(0);
    expect(chunkIds(Array.from({ length: 205 }, (_, i) => `id-${i}`)).map((chunk) => chunk.length)).toEqual([100, 100, 5]);
  });

  it('nhãn cách duyệt', () => {
    expect(approvalModeLabel('all', 2)).toBe('Cả hai phải duyệt');
    expect(approvalModeLabel(undefined, 2)).toBe('Một trong hai người duyệt là đủ');
    expect(approvalModeLabel('all', 1)).toBeNull();
  });

  it('danh sách từng người: đã duyệt kèm giờ dd/MM/yyyy HH:mm, không cần duyệt nữa kèm người đã duyệt', () => {
    render(
      <ApproverList
        modeLabel="Một trong hai người duyệt là đủ"
        approvers={[
          { slotId: 'a1', label: 'Trưởng phòng', status: 'approved', actorName: 'Nguyễn A', at: AT },
          { slotId: 'a2', label: 'Trần B', status: 'not_required', resolvedByName: 'Nguyễn A' },
        ]}
      />,
    );
    const items = within(screen.getByTestId('approver-list')).getAllByRole('listitem');
    expect(items[0]?.textContent).toMatch(/Nguyễn A \(Trưởng phòng\)Đã duyệt\d{2}\/12\/2026 \d{2}:05/);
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
    expect(steps[1]).toMatchObject({ sub: '1/2 đã duyệt', modeLabel: 'Cả hai phải duyệt', person: undefined });
    expect(steps[2]).toMatchObject({ person: 'Giám đốc' });
    expect(steps[2]?.approvers).toBeUndefined();

    render(<FlowStepper row={row} progress={progress} />);
    const list = screen.getByTestId('approver-list');
    expect(list.textContent).toContain('Cả hai phải duyệt');
    expect(within(list).getAllByRole('listitem').map((item) => item.getAttribute('data-status'))).toEqual([
      'approved',
      'pending',
    ]);
  });
});
