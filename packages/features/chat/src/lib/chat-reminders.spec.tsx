/** @jest-environment jsdom */
import type { ChatReminder } from '@enterprise-platform/contracts-chat';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatReminders } from './chat-reminders';
import type { ReminderAdapter } from './chat-reminders-api';

jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: jest.fn(),
  SearchableSelect: ({ value, onChange, options }: { value?: string; onChange?: (value: string) => void; options: { value: string; label: string }[] }) => (
    <select aria-label="Lặp lại" value={value} onChange={(event) => onChange?.(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({
  DateTimePickerInput: ({ value, onChange, 'aria-label': label }: { value?: string; onChange?: (iso: string) => void; 'aria-label'?: string }) => (
    <input aria-label={label} value={value ?? ''} onChange={(event) => onChange?.(event.target.value)} />
  ),
}));

const future = new Date(Date.now() + 2 * 3_600_000).toISOString();
const past = new Date(Date.now() - 3_600_000).toISOString();
const make = (over: Partial<ChatReminder>): ChatReminder => ({
  id: 'r1', conversationId: 'c1', messageId: null, title: 'Họp giao ban', remindAt: future, repeat: 'NONE', audience: 'SELF',
  createdBy: 'me', createdByName: 'An', done: false, fired: false, canManage: true, ...over,
});

function adapter(initial: ChatReminder[]): ReminderAdapter & { create: jest.Mock; update: jest.Mock; remove: jest.Mock } {
  return {
    id: 'core:c1',
    allowAll: true,
    allLabel: 'Mọi người trong nhóm',
    list: jest.fn(async () => initial),
    create: jest.fn(async (input) => make({ id: 'new', title: input.title, remindAt: input.remindAt, audience: input.audience ?? 'SELF' })),
    update: jest.fn(async (id, patch) => make({ id, ...patch, done: patch.done ?? false })),
    remove: jest.fn(async () => undefined),
  };
}

function renderControl(a: ReminderAdapter, extra: { draft?: { title: string; messageId: string | null } | null } = {}) {
  const onOpenChange = jest.fn();
  const onDraftHandled = jest.fn();
  const view = render(
    <ChatReminders adapter={a} open onOpenChange={onOpenChange} draft={extra.draft ?? null} onDraftHandled={onDraftHandled} />,
  );
  return { ...view, onOpenChange, onDraftHandled };
}

describe('ChatReminders', () => {
  it('hiện danh sách, đánh dấu đã đến giờ và huy hiệu trên nút', async () => {
    renderControl(adapter([make({ id: 'a', title: 'Nhắc sớm', remindAt: past, fired: true }), make({ id: 'b', title: 'Nhắc sau' })]));
    expect(await screen.findByText('Nhắc sớm')).toBeTruthy();
    expect(screen.getByText('Nhắc sau')).toBeTruthy();
    expect(screen.getAllByText(/Đã đến giờ/).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Nhắc hẹn \(1 đã đến giờ\)/ })).toBeTruthy();
  });

  it('đánh dấu hoàn thành gọi API; xoá hỏi lại rồi mới xoá', async () => {
    const a = adapter([make({})]);
    renderControl(a);
    fireEvent.click(await screen.findByRole('button', { name: 'Đánh dấu đã hoàn thành' }));
    await waitFor(() => expect(a.update).toHaveBeenCalledWith('r1', { done: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xoá nhắc hẹn' }));
    expect(a.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Xoá' }));
    await waitFor(() => expect(a.remove).toHaveBeenCalledWith('r1'));
  });

  it('người không phải chủ nhắc chỉ xem: không có nút sửa/xoá, không tick được', async () => {
    renderControl(adapter([make({ canManage: false })]));
    await screen.findByText('Họp giao ban');
    expect(screen.queryByRole('button', { name: 'Sửa nhắc hẹn' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xoá nhắc hẹn' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Đánh dấu đã hoàn thành' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('"Nhắc về tin này": mở thẳng hộp tạo đã điền sẵn và gửi kèm messageId', async () => {
    const a = adapter([]);
    const { onDraftHandled } = renderControl(a, { draft: { title: 'Nhớ gửi báo giá', messageId: 'm1' } });
    const input = (await screen.findByLabelText('Nội dung nhắc hẹn')) as HTMLInputElement;
    expect(input.value).toBe('Nhớ gửi báo giá');
    expect(onDraftHandled).toHaveBeenCalled();
    const buttons = screen.getAllByRole('button', { name: 'Tạo nhắc hẹn' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(a.create).toHaveBeenCalled());
    expect(a.create.mock.calls[0][0]).toMatchObject({ title: 'Nhớ gửi báo giá', messageId: 'm1', repeat: 'NONE', audience: 'SELF' });
  });

  it('hộp tạo báo lỗi nhập ngay trong hộp, không gọi API', async () => {
    const a = adapter([]);
    renderControl(a);
    fireEvent.click(await screen.findByRole('button', { name: /Tạo nhắc hẹn/ }));
    await screen.findByLabelText('Nội dung nhắc hẹn');
    const buttons = screen.getAllByRole('button', { name: 'Tạo nhắc hẹn' });
    fireEvent.click(buttons[buttons.length - 1]);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Nhập nội dung/);
    expect(a.create).not.toHaveBeenCalled();
  });

  it('chọn lặp lại hằng tuần và gửi cho mọi người', async () => {
    const a = adapter([]);
    renderControl(a, { draft: { title: 'Báo cáo tuần', messageId: null } });
    await screen.findByLabelText('Nội dung nhắc hẹn');
    fireEvent.change(screen.getByLabelText('Lặp lại'), { target: { value: 'WEEKLY' } });
    fireEvent.click(screen.getByLabelText('Mọi người trong nhóm'));
    const buttons = screen.getAllByRole('button', { name: 'Tạo nhắc hẹn' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(a.create).toHaveBeenCalled());
    expect(a.create.mock.calls[0][0]).toMatchObject({ title: 'Báo cáo tuần', repeat: 'WEEKLY', audience: 'ALL' });
  });
});
