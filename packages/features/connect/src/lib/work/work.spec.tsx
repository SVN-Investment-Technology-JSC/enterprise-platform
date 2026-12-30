/** @jest-environment jsdom */
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import type { ConnectWorkCapabilities, ConnectWorkDraft, ConnectWorkLinkView } from '@enterprise-platform/contracts-connect';
import { DEFAULT_CONNECT_WORK_SETTINGS } from '@enterprise-platform/contracts-connect';
import type { WorkApi } from './work-api';
import { WorkDialog } from './work-dialog';
import { sortHubRows, WorkHub } from './work-hub';
import { resetWorkCapabilities } from './work-state';
import { messageSuggestion, useThreadWork } from './work-thread';
import { WorkTicketSection } from './work-ticket';

jest.mock('@enterprise-platform/shared-ui', () => ({ authFetch: jest.fn() }));
jest.mock('@enterprise-platform/feature-chat', () => ({
  // Ghi âm dùng chung thật (nút + dòng trạng thái).
  ...(jest.requireActual('../../../../chat/src/lib/voice-record') as Record<string, unknown>),
  ChatInfoSection: ({ title, children }: { title: string; children: unknown }) => (
    <section aria-label={title}>
      <h3>{title}</h3>
      {children as never}
    </section>
  ),
}));

const CONV = 'c0000000-0000-4000-8000-000000000001';
const MSG = 'm0000000-0000-4000-8000-000000000001';

const caps = (allowed: string[], over: Partial<ConnectWorkCapabilities> = {}): ConnectWorkCapabilities => ({
  enabled: true,
  kinds: ['task', 'project', 'contract', 'invoice', 'maintenance', 'support'].map((kind) => ({ kind: kind as never, allowed: allowed.includes(kind), reason: allowed.includes(kind) ? null : 'không' })),
  readableKinds: ['task', 'project', 'contract', 'invoice', 'maintenance', 'support'],
  settings: DEFAULT_CONNECT_WORK_SETTINGS,
  canConfigure: false,
  tenantName: 'SAVINA',
  ...over,
});

const link = (over: Partial<ConnectWorkLinkView> = {}): ConnectWorkLinkView => ({
  id: 'l1', kind: 'maintenance', icon: 'wrench', recordId: 'r1', code: 'MT-0381', title: 'Máy ép #3', statusLabel: 'Đang xử lý', statusTone: 'info', ownerName: 'Dũng', urgent: true, overdue: false, dueAt: null, done: false,
  conversationId: CONV, messageId: MSG, ticketConversationId: 't1', customerName: 'Minh Phát', staffPath: '/modules/maintenance#history/r1', createdByName: 'Lan', createdAt: '2026-12-23T02:00:00.000Z', updatedAt: '2026-12-23T02:00:00.000Z',
  ...over,
});

const maintenanceDraft: ConnectWorkDraft = {
  kind: 'maintenance',
  conversationId: CONV,
  source: { id: MSG, body: 'Máy ép số 3 dừng đột ngột, báo lỗi E42, cần xử lý gấp!', senderName: 'Minh Phát', senderType: 'customer', createdAt: '2026-12-23T02:12:00.000Z', attachments: [{ id: 'a1', fileName: 'loi.jpg', contentType: 'image/jpeg', sizeBytes: 10, isImage: true }] },
  customer: { accountId: 'k1', name: 'Minh Phát', crmCustomerId: 'crm1' },
  title: 'Máy ép số 3 dừng đột ngột, báo lỗi E42, cần xử lý gấp!',
  description: 'Máy ép số 3 dừng đột ngột…',
  maintenance: {
    tenantName: 'SAVINA',
    assets: [{ code: 'MAC-0103', name: 'Máy ép #3 – Line B' }],
    assetDirectoryAvailable: true,
    assignees: [{ userId: 'u-dung', name: 'KS. Dũng', open: 0, free: true }, { userId: 'u-thanh', name: 'KS. Thành', open: 2, free: false }],
    slaEnabled: true,
    sla: { Emergency: { responseMinutes: 30, resolveMinutes: 240 }, High: { responseMinutes: 60, resolveMinutes: 480 }, Normal: { responseMinutes: 240, resolveMinutes: 1440 }, Low: { responseMinutes: 480, resolveMinutes: 4320 } },
    suggestedPriority: 'Emergency',
  },
  warnings: [],
};

function fakeApi(over: Partial<Record<keyof WorkApi, jest.Mock>> = {}): WorkApi & Record<string, jest.Mock> {
  return {
    capabilities: jest.fn().mockResolvedValue(caps(['maintenance', 'support'])),
    settings: jest.fn(),
    saveSettings: jest.fn(),
    projects: jest.fn().mockResolvedValue({ items: [] }),
    people: jest.fn().mockResolvedValue({ items: [] }),
    draft: jest.fn().mockResolvedValue(maintenanceDraft),
    paymentTerms: jest.fn().mockResolvedValue({ items: [] }),
    create: jest.fn().mockResolvedValue({ link: link(), ticketConversationId: 't1', cardMessageId: 'card1', warnings: [] }),
    links: jest.fn().mockResolvedValue({ items: [], counts: { task: 0, project: 0, contract: 0, invoice: 0, maintenance: 0, support: 0 }, total: 0, nextBefore: null }),
    link: jest.fn(),
    conversationLinks: jest.fn().mockResolvedValue({ items: [] }),
    ...over,
  } as never;
}

beforeEach(() => resetWorkCapabilities());

describe('"⚡ Biến thành…" (mẫu màn 15)', () => {
  it('chỉ hiện loại được phép, đúng chữ của mẫu; loại gợi ý tô vàng và in đậm', () => {
    render(<WorkDialog api={fakeApi()} caps={caps(['task', 'maintenance', 'support'])} conversationId={CONV} messageId={MSG} suggested="maintenance" onClose={jest.fn()} />);
    const menu = screen.getByRole('menu', { name: 'Biến thành' });
    const rows = within(menu).getAllByRole('menuitem');
    expect(rows.map((r) => r.textContent)).toEqual(['Task – giao việc', 'Maintenance – sự cố / bảo trì', 'Customer Support – yêu cầu hỗ trợ']);
    expect(rows[1]?.getAttribute('data-suggested')).toBe('true');
    expect(within(rows[1]).getByText('Maintenance – sự cố / bảo trì').tagName).toBe('B');
    expect(screen.queryByText('📄')).toBeNull();
    expect(screen.getByText(/Chỉ hiện loại bạn được phép tạo/)).toBeTruthy();
  });

  it('form sự cố (màn 16): trích tin gốc, thiết bị gõ tự do, chip Khẩn cấp chọn sẵn, người rảnh chọn sẵn, SLA đổi theo mức; gửi đúng body', async () => {
    const api = fakeApi();
    const onOpenConversation = jest.fn();
    render(<WorkDialog api={api} caps={caps(['maintenance'])} conversationId={CONV} messageId={MSG} onClose={jest.fn()} onOpenConversation={onOpenConversation} />);
    expect(await screen.findByText(/Nội dung & ảnh\/video tự đính kèm từ chat/)).toBeTruthy();
    expect(screen.getByText('Điều người xử lý (SAVINA)')).toBeTruthy();
    expect(screen.getByRole('button', { name: '● Khẩn cấp' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('option', { name: /KS. Dũng.*đang rảnh/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('30 phút · Hạn xử lý 4 giờ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cao' }));
    expect(screen.getByText('1 giờ · Hạn xử lý 8 giờ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '● Khẩn cấp' }));
    fireEvent.change(screen.getByLabelText('Thiết bị'), { target: { value: 'Máy ép #3 – Line B (khách)' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo phiếu & điều người ngay' }));
    await waitFor(() => expect(api.create).toHaveBeenCalled());
    expect((api.create as jest.Mock).mock.calls[0][0]).toMatchObject({
      kind: 'maintenance', conversationId: CONV, messageId: MSG, attachFiles: true,
      maintenance: { assetCode: null, assetLabel: 'Máy ép #3 – Line B (khách)', priority: 'Emergency', assigneeId: 'u-dung', slaResponseMinutes: 30, slaResolveMinutes: 240 },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Mở chat phiếu' }));
    expect(onOpenConversation).toHaveBeenCalledWith('t1');
  });

  it('chọn thiết bị có trong Kho thì gửi mã thiết bị; lỗi máy chủ hiện câu của máy chủ', async () => {
    const api = fakeApi({ create: jest.fn().mockRejectedValue(new Error('Bạn không có quyền xử lý phiếu bảo trì.')) });
    render(<WorkDialog api={api} caps={caps(['maintenance'])} conversationId={CONV} messageId={MSG} onClose={jest.fn()} />);
    fireEvent.change(await screen.findByLabelText('Thiết bị'), { target: { value: 'MAC-0103' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo phiếu & điều người ngay' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Bạn không có quyền xử lý phiếu bảo trì.');
    expect((api.create as jest.Mock).mock.calls[0][0].maintenance).toMatchObject({ assetCode: 'MAC-0103', assetLabel: null });
  });
});

describe('Gợi ý trong khung chat', () => {
  const message = (over: Record<string, unknown> = {}) => ({ id: MSG, kind: 'text', senderType: 'customer', body: 'Máy ép số 3 dừng đột ngột', isDeleted: false, ...over }) as never;

  it('chỉ tin chữ của khách, chưa biến thành gì, gợi ý đang bật; loại gợi ý phải được phép (không thì loại khớp kế tiếp)', () => {
    expect(messageSuggestion(message(), caps(['maintenance']), false)).toBe('maintenance');
    expect(messageSuggestion(message({ senderType: 'staff' }), caps(['maintenance']), false)).toBeNull();
    expect(messageSuggestion(message(), caps(['maintenance']), true)).toBeNull();
    expect(messageSuggestion(message(), caps(['maintenance'], { settings: { ...DEFAULT_CONNECT_WORK_SETTINGS, suggestEnabled: false } }), false)).toBeNull();
    expect(messageSuggestion(message({ body: 'Máy hỏng, còn bảo hành không' }), caps(['support']), false)).toBe('support');
    expect(messageSuggestion(message(), null, false)).toBeNull();
  });

  it('menu của tin có "⚡ Biến thành…"; tin gợi ý được bọc viền + chip; chip bản ghi đã tạo dưới tin gốc', async () => {
    const api = fakeApi({ conversationLinks: jest.fn().mockResolvedValue({ items: [link({ messageId: 'other' })] }) });
    const { result } = renderHook(() => useThreadWork({ conversationId: CONV, refreshKey: 1, api }));
    await waitFor(() => expect(result.current.caps).not.toBeNull());
    expect(result.current.menuItems(message() as never).map((i) => i.label)).toEqual(['Biến thành…']);
    expect(result.current.menuItems(message({ isDeleted: true }) as never)).toEqual([]);
    render(<div>{result.current.decorate(message(), false, <div>bong bóng</div>)}</div>);
    expect(screen.getByRole('button', { name: 'Biến thành Maintenance – sự cố / bảo trì?' })).toBeTruthy();
    await waitFor(() => expect(result.current.links).toHaveLength(1));
    render(<div>{result.current.decorate(message({ id: 'other', body: 'ok' }), false, <div>tin khác</div>)}</div>);
    expect(screen.getByRole('button', { name: /MT-0381/ })).toBeTruthy();
    act(() => result.current.menuItems(message() as never)[0]?.onSelect?.());
    render(<div>{result.current.dialog}</div>);
    expect(screen.getAllByRole('menuitem').length).toBeGreaterThan(0);
  });
});

describe('Hub "Liên kết từ chat" (mẫu màn 18)', () => {
  it('chip Tất cả + từng loại kèm số; dòng "mã tên", "trạng thái · người", "!" khi khẩn cấp; bấm dòng mở đúng tin', async () => {
    const items = [link(), link({ id: 'l2', kind: 'task', icon: 'check-circle', code: 'TASK-771', title: 'Gửi báo giá', statusLabel: 'Hạn mai', ownerName: 'Lan', urgent: false, createdAt: '2026-12-23T03:00:00.000Z' })];
    const api = fakeApi({ links: jest.fn().mockResolvedValue({ items, counts: { task: 4, project: 2, contract: 1, invoice: 3, maintenance: 2, support: 5 }, total: 17, nextBefore: null }) });
    const onOpen = jest.fn();
    render(<WorkHub api={api} onOpen={onOpen} />);
    const tags = await screen.findByRole('group', { name: 'Lọc theo loại' });
    await waitFor(() => expect(within(tags).getAllByRole('button').map((b) => b.textContent)).toEqual(['Tất cả', 'Task 4', 'Project 2', 'Contract 1', 'Invoice 3', 'Maint. 2', 'Support 5']));
    const row = screen.getByRole('button', { name: /MT-0381 Máy ép #3/ });
    expect(within(row).getByText('Đang xử lý · Dũng')).toBeTruthy();
    expect(within(row).getByText('!')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /TASK-771/ })).queryByText('!')).toBeNull();
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'l1', messageId: MSG }));
    fireEvent.click(within(tags).getByRole('button', { name: 'Support 5' }));
    await waitFor(() => expect(api.links).toHaveBeenLastCalledWith({ kind: 'support' }));
  });

  it('việc cần chú ý lên đầu trang', () => {
    const rows = sortHubRows([link({ id: 'a', urgent: false, createdAt: '2026-12-23T05:00:00.000Z' }), link({ id: 'b', urgent: true, createdAt: '2026-12-22T05:00:00.000Z' })]);
    expect(rows.map((r) => r.id)).toEqual(['b', 'a']);
  });
});

describe('Cột thông tin: "Tạo ticket từ chat" (mẫu màn 7)', () => {
  it('có quyền Maintenance/Support: nút viền mở hộp chọn chỉ hai loại đó; đếm Ticket theo bản ghi của chat', async () => {
    const api = fakeApi({ capabilities: jest.fn().mockResolvedValue(caps(['task', 'maintenance', 'support'])), conversationLinks: jest.fn().mockResolvedValue({ items: [link()] }) });
    render(<WorkTicketSection api={api} conversationId={CONV} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo ticket từ chat' }));
    expect(screen.getAllByRole('menuitem').map((r) => r.textContent)).toEqual(['Maintenance – sự cố / bảo trì', 'Customer Support – yêu cầu hỗ trợ']);
    await waitFor(() => expect(screen.getByText(/Ticket: 1/)).toBeTruthy());
  });

  it('không có quyền tạo ticket và chưa có bản ghi: ẩn hẳn', async () => {
    const api = fakeApi({ capabilities: jest.fn().mockResolvedValue(caps(['task'])) });
    const { container } = render(<WorkTicketSection api={api} conversationId={CONV} />);
    await waitFor(() => expect(api.capabilities).toHaveBeenCalled());
    await waitFor(() => expect(api.conversationLinks).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});
