import {
  canonVietnamese,
  CONNECT_WORK_KIND_INFO,
  CONNECT_WORK_KINDS,
  DEFAULT_CONNECT_WORK_KEYWORDS,
  foldVietnamese,
  maintenanceReportCard,
  maintenanceTicketCard,
  maintenanceTicketLine,
  maintenanceTicketStages,
  normalizeWorkKeywords,
  slaRemainingText,
  suggestWorkKind,
  ticketTitle,
  workLinkNeedsAttention,
  workLinkSubtitle,
  workStatusDone,
  workStatusLabel,
  workStatusTone,
  type ConnectMaintenanceTicket,
} from './connect-work.js';

const ticket = (over: Partial<ConnectMaintenanceTicket> = {}): ConnectMaintenanceTicket => ({
  occurrenceId: '11111111-1111-4111-8111-111111111111',
  code: 'MT-2026-0381',
  title: 'lỗi E42',
  assetCode: 'Máy ép #3',
  priority: 'Emergency',
  status: 'in_progress',
  assigneeName: 'KS. Dũng',
  slaResolveDueAt: '2026-12-23T12:00:00.000Z',
  checkedInAt: null,
  completedAt: null,
  completionNote: null,
  acceptance: null,
  ...over,
});

describe('Biến thành…: nhãn đúng mẫu màn 15 và 18', () => {
  it('sáu loại theo đúng thứ tự, đúng chữ của menu và chip Hub', () => {
    expect(CONNECT_WORK_KINDS.map((k) => `${CONNECT_WORK_KIND_INFO[k].icon} ${CONNECT_WORK_KIND_INFO[k].label}`)).toEqual([
      'check-circle Task – giao việc',
      'folder Project – dự án',
      'file-text Contract – hợp đồng',
      'receipt Invoice – hoá đơn',
      'wrench Maintenance – sự cố / bảo trì',
      'headphones Customer Support – yêu cầu hỗ trợ',
    ]);
    expect(CONNECT_WORK_KINDS.map((k) => CONNECT_WORK_KIND_INFO[k].chip)).toEqual(['Task', 'Project', 'Contract', 'Invoice', 'Maint.', 'Support']);
  });
});

describe('Gợi ý theo từ khoá', () => {
  it('tin của mẫu ("dừng đột ngột, báo lỗi E42") gợi ý Maintenance và nêu từ khớp', () => {
    expect(suggestWorkKind('Máy ép số 3 dừng đột ngột, báo lỗi E42, cần xử lý gấp!')).toMatchObject({ kind: 'maintenance', keyword: 'dừng' });
  });

  it('hoá đơn / hóa đơn (hai kiểu đặt dấu) đều ra Invoice; VAT không phân biệt hoa thường', () => {
    expect(suggestWorkKind('Cảm ơn, cho mình xin hóa đơn VAT nhé.')?.kind).toBe('invoice');
    expect(suggestWorkKind('gửi giúp em hoá đơn tháng 11')?.kind).toBe('invoice');
    expect(suggestWorkKind('xuất vat giúp em')?.kind).toBe('invoice');
  });

  it('khách gõ không dấu vẫn khớp; tin có dấu thì so có dấu ("lời" không khớp "lỗi")', () => {
    expect(suggestWorkKind('may bi loi khong chay')?.kind).toBe('maintenance');
    expect(suggestWorkKind('Cảm ơn lời nhắn của anh')).toBeNull();
  });

  it('"xin lỗi" không bị coi là sự cố; nguyên từ mới khớp ("nhờ" không khớp trong "nhờn")', () => {
    expect(suggestWorkKind('Xin lỗi anh, em trả lời muộn')).toBeNull();
    expect(suggestWorkKind('Dầu nhờn đã giao chưa')).toBeNull();
    expect(suggestWorkKind('Nhờ anh xem giúp')?.kind).toBe('task');
  });

  it('khớp nhiều loại: việc gấp trước (Maintenance > Support > Invoice …), `kinds` liệt kê đủ', () => {
    const hit = suggestWorkKind('Máy hỏng, còn bảo hành không, gửi cả hoá đơn');
    expect(hit?.kind).toBe('maintenance');
    expect(hit?.kinds).toEqual(['maintenance', 'support', 'invoice']);
  });

  it('từ khoá công ty tự đặt thay mặc định; rỗng/không khớp → null', () => {
    const keywords = { ...DEFAULT_CONNECT_WORK_KEYWORDS, maintenance: ['rung lắc'] };
    expect(suggestWorkKind('Máy rung lắc mạnh', keywords)?.kind).toBe('maintenance');
    expect(suggestWorkKind('Máy dừng', keywords)).toBeNull();
    expect(suggestWorkKind('')).toBeNull();
    expect(suggestWorkKind(null)).toBeNull();
  });

  it('chuẩn hoá từ khoá: cắt khoảng trắng, bỏ trùng (kể cả khác kiểu dấu), giới hạn số lượng; loại vắng dùng mặc định', () => {
    const out = normalizeWorkKeywords({ invoice: ['  hoá đơn ', 'hóa đơn', '', 42, 'VAT'], task: Array.from({ length: 50 }, (_, i) => `t${i}`) });
    expect(out.invoice).toEqual(['hoá đơn', 'VAT']);
    expect(out.task).toHaveLength(30);
    expect(out.maintenance).toEqual(DEFAULT_CONNECT_WORK_KEYWORDS.maintenance);
  });

  it('chuẩn hoá chữ: một kiểu đặt dấu, bỏ dấu khi cần', () => {
    expect(canonVietnamese('  Hóa   Đơn ')).toBe('hoá đơn');
    expect(foldVietnamese('Hỏng đột ngột')).toBe('hong dot ngot');
  });
});

describe('Phiếu sự cố trong chat: giai đoạn, SLA, thẻ', () => {
  const states = (t: ConnectMaintenanceTicket) => maintenanceTicketStages(t).map((s) => `${s.label}:${s.state}`);

  it('chưa giao người: Tiếp nhận xong, Điều người là bước hiện tại', () => {
    expect(states(ticket({ assigneeName: null }))).toEqual(['Tiếp nhận:done', 'Điều người:current', 'Đang xử lý:todo', 'Nghiệm thu:todo']);
  });

  it('đã giao, chưa xong: Đang xử lý hiện tại (như mẫu màn 17)', () => {
    expect(states(ticket())).toEqual(['Tiếp nhận:done', 'Điều người:done', 'Đang xử lý:current', 'Nghiệm thu:todo']);
  });

  it('hoàn thành chờ khách: Nghiệm thu hiện tại; khách nghiệm thu: xong hết; chưa đạt (mở lại) về Đang xử lý', () => {
    expect(states(ticket({ status: 'completed' }))).toEqual(['Tiếp nhận:done', 'Điều người:done', 'Đang xử lý:done', 'Nghiệm thu:current']);
    expect(states(ticket({ status: 'completed', acceptance: { decision: 'accepted', note: null, byName: 'Chị Lan', at: '2026-12-23T10:00:00.000Z' } }))).toEqual([
      'Tiếp nhận:done', 'Điều người:done', 'Đang xử lý:done', 'Nghiệm thu:done',
    ]);
    expect(states(ticket({ status: 'in_progress', acceptance: { decision: 'rejected', note: 'còn rò', byName: 'Chị Lan', at: '2026-12-23T10:00:00.000Z' } }))).toEqual([
      'Tiếp nhận:done', 'Điều người:done', 'Đang xử lý:current', 'Nghiệm thu:todo',
    ]);
  });

  it('SLA còn / quá hạn; đã xong hoặc không có hạn thì không hiện', () => {
    const now = new Date('2026-12-23T08:48:00.000Z');
    expect(slaRemainingText('2026-12-23T12:00:00.000Z', now)).toBe('SLA còn 3h12');
    expect(slaRemainingText('2026-12-23T09:30:00.000Z', now)).toBe('SLA còn 42 phút');
    expect(slaRemainingText('2026-12-23T08:23:00.000Z', now)).toBe('Quá hạn SLA 25 phút');
    expect(slaRemainingText('2026-12-25T11:48:00.000Z', now)).toBe('SLA còn 2 ngày 3h');
    expect(slaRemainingText('2026-12-23T12:00:00.000Z', now, true)).toBeNull();
    expect(slaRemainingText(null, now)).toBeNull();
  });

  it('thẻ phiếu như mẫu: 🛠 mã, "thiết bị – sự cố", mức Khẩn cấp đỏ, "Phụ trách: … · SLA còn …", nền vàng, không nút', () => {
    const card = maintenanceTicketCard(ticket(), new Date('2026-12-23T08:48:00.000Z'));
    expect(card).toMatchObject({ source: 'maintenance.incident', variant: 'ticket', code: 'MT-2026-0381', icon: 'wrench', title: 'Máy ép #3 – lỗi E42', accent: 'warning', actions: [] });
    expect(card.status).toEqual({ label: 'Khẩn cấp', tone: 'danger' });
    expect(card.lines).toEqual(['Phụ trách: KS. Dũng · SLA còn 3h12']);
    expect(card.dueAt).toBe('2026-12-23T12:00:00.000Z');
  });

  it('thẻ KHÔNG mang trường nội bộ (khách nhìn thấy thẻ): chỉ đúng các khoá của ConnectErpCard', () => {
    const allowed = ['source', 'variant', 'recordId', 'code', 'title', 'icon', 'lines', 'status', 'stages', 'actions', 'links', 'resolved', 'accent', 'dueAt', 'updatedAt'];
    for (const card of [maintenanceTicketCard(ticket()), maintenanceReportCard(ticket({ status: 'completed', completionNote: 'thay cảm biến áp suất' }))]) {
      expect(Object.keys(card).filter((key) => !allowed.includes(key))).toEqual([]);
      expect(JSON.stringify(card)).not.toMatch(/crmCustomer|createdBy|internal/);
    }
  });

  it('thẻ "Báo cáo xử lý": hai nút cho KHÁCH (Chưa đạt hỏi ghi chú); đã bấm thì chốt, hết nút', () => {
    const open = maintenanceReportCard(ticket({ status: 'completed', completionNote: 'thay cảm biến áp suất' }));
    expect(open.title).toBe('Báo cáo xử lý – thay cảm biến áp suất');
    expect(open.actions.map((a) => `${a.id}:${a.label}:${a.audience}:${a.needsNote ? 'note' : ''}`)).toEqual(['accept:Nghiệm thu:customer:', 'reject:Chưa đạt:customer:note']);
    const done = maintenanceReportCard(ticket({ status: 'completed', acceptance: { decision: 'rejected', note: 'còn rò dầu', byName: 'Chị Lan', at: '2026-12-23T10:00:00.000Z' } }));
    expect(done.actions).toEqual([]);
    expect(done.resolved).toMatchObject({ actionId: 'reject', label: 'Chưa đạt', byName: 'Chị Lan', note: 'còn rò dầu' });
  });

  it('bot báo vào chat theo đúng câu của mẫu', () => {
    expect(maintenanceTicketLine('assigned', ticket(), 'SAVINA')).toBe('SAVINA đã điều KS. Dũng đến hiện trường.');
    expect(maintenanceTicketLine('checked_in', { ...ticket(), checkInNote: 'Line B' }, 'SAVINA')).toBe('KS. Dũng đã check-in tại Line B.');
    expect(maintenanceTicketLine('created', ticket({ assigneeName: null }), 'SAVINA')).toContain('đang điều người xử lý');
    expect(maintenanceTicketLine('status', ticket(), 'SAVINA')).toBeNull();
    expect(ticketTitle({ title: 'Máy ép #3 lỗi E42', assetCode: 'máy ép #3' })).toBe('Máy ép #3 lỗi E42');
  });
});

describe('Bản đệm trạng thái ở Hub', () => {
  it('nhãn, xong, sắc thái theo loại', () => {
    expect(workStatusLabel('maintenance', 'in_progress')).toBe('Đang xử lý');
    expect(workStatusLabel('support', 'RECEIVED')).toBe('Tiếp nhận');
    expect(workStatusLabel('task', 'mystery')).toBe('mystery');
    expect(workStatusDone('contract', 'LIQUIDATED')).toBe(true);
    expect(workStatusDone('invoice', 'DUE')).toBe(false);
    expect(workStatusTone('task', 'blocked')).toBe('danger');
    expect(workStatusTone('project', 'completed')).toBe('success');
  });

  it('"!" khi khẩn cấp hoặc quá hạn và chưa xong; dòng phụ "trạng thái · người"', () => {
    expect(workLinkNeedsAttention({ urgent: true, overdue: false, done: false })).toBe(true);
    expect(workLinkNeedsAttention({ urgent: false, overdue: true, done: false })).toBe(true);
    expect(workLinkNeedsAttention({ urgent: true, overdue: true, done: true })).toBe(false);
    expect(workLinkSubtitle({ statusLabel: 'Đang xử lý', ownerName: 'Dũng' })).toBe('Đang xử lý · Dũng');
    expect(workLinkSubtitle({ statusLabel: 'Khách chờ xác nhận', ownerName: null })).toBe('Khách chờ xác nhận');
  });
});
