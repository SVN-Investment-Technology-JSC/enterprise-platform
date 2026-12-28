import type { ReportBlock, ReportCenterKey, ReportDocument } from '@enterprise-platform/contracts-workspace';
import { fixtureContext, TODAY } from './report-center.fixtures.js';
import type { RcWorkItem } from './report-center.port.js';
import { REPORT_BUILDERS } from './report-center.service.js';

type Table = Extract<ReportBlock, { type: 'table' }>;
type Kpis = Extract<ReportBlock, { type: 'kpis' }>;

const tables = (doc: ReportDocument): Table[] => doc.blocks.filter((block): block is Table => block.type === 'table');
const table = (doc: ReportDocument, title: string): Table => {
  const found = tables(doc).find((entry) => entry.title === title);
  if (!found) throw new Error(`Không có bảng "${title}": ${tables(doc).map((entry) => entry.title).join(' | ')}`);
  return found;
};
const kpi = (doc: ReportDocument, label: string) => {
  const items = doc.blocks.filter((block): block is Kpis => block.type === 'kpis').flatMap((block) => block.items);
  const found = items.find((entry) => entry.label === label);
  if (!found) throw new Error(`Không có chỉ số "${label}": ${items.map((entry) => entry.label).join(' | ')}`);
  return found;
};
const valueOf = (cell: unknown) => (cell !== null && typeof cell === 'object' ? (cell as { v: unknown }).v : cell);

const KEYS = Object.keys(REPORT_BUILDERS) as ReportCenterKey[];

describe('mọi báo cáo dựng được tài liệu đầy đủ từ dữ liệu giả lập', () => {
  it.each(KEYS)('%s', (key) => {
    const ctx = fixtureContext(key, key === 'project-detail' ? { projectIds: ['p-1'], params: { projectId: 'p-1' }, level: 'managed' } : {});
    const doc = REPORT_BUILDERS[key](ctx);
    expect(doc.key).toBe(key);
    expect(doc.title.length).toBeGreaterThan(3);
    expect(doc.header.company).toBe('Công ty TNHH Kỹ thuật Thí nghiệm An Phát');
    expect(doc.header.generatedBy.length).toBeGreaterThan(0);
    expect(doc.fileName).toMatch(/^[A-Za-z0-9_.-]+_20261206$/);
    expect(doc.blocks.length).toBeGreaterThan(1);
    // Mỗi bảng: mọi dòng chỉ dùng khoá cột đã khai; không ô nào là undefined.
    for (const block of tables(doc)) {
      const keys = new Set(block.columns.map((column) => column.key));
      for (const row of [...block.rows, ...(block.totals ? [block.totals] : [])]) {
        for (const [name, cell] of Object.entries(row)) {
          expect(keys.has(name)).toBe(true);
          expect(cell).not.toBeUndefined();
        }
      }
    }
    // Biểu đồ: độ dài chuỗi khớp số nhãn.
    for (const block of doc.blocks) {
      if (block.type === 'chart') for (const series of block.series) expect(series.values).toHaveLength(block.labels.length);
    }
  });
});

describe('Tổng quan danh mục dự án khớp số liệu của tenant demo', () => {
  const doc = REPORT_BUILDERS.portfolio(fixtureContext('portfolio'));

  it('8 dự án, hợp đồng 21,1 tỷ, đã thu 8,33 tỷ, công nợ 12,77 tỷ', () => {
    expect(kpi(doc, 'Tổng số dự án').value).toBe(8);
    expect(kpi(doc, 'Tổng giá trị hợp đồng').value).toBe(21_100_000_000);
    expect(kpi(doc, 'Đã thu').value).toBe(8_330_000_000);
    expect(kpi(doc, 'Công nợ phải thu').value).toBe(12_770_000_000);
    expect(kpi(doc, 'Đã hoàn thành').value).toBe(2);
    expect(kpi(doc, 'Đang chạy').value).toBe(5);
  });

  it('dòng tổng của danh mục bằng tổng các dòng', () => {
    const list = table(doc, 'Danh mục dự án');
    expect(list.rows).toHaveLength(8);
    const sum = (key: string) => list.rows.reduce((total, row) => total + Number(valueOf(row[key]) ?? 0), 0);
    expect(list.totals?.['value']).toBe(sum('value'));
    expect(list.totals?.['collected']).toBe(sum('collected'));
    expect(list.totals?.['receivable']).toBe(sum('receivable'));
  });

  it('dự án chậm nằm trong bảng rủi ro kèm lý do', () => {
    const risky = table(doc, 'Dự án chậm hoặc có rủi ro');
    expect(risky.rows.length).toBeGreaterThan(0);
    for (const row of risky.rows) expect(String(row['reasons']).length).toBeGreaterThan(5);
  });
});

describe('ẩn số tiền theo quyền: không rò số tiền ra tài liệu', () => {
  const MONEY = ['2400000000', '21100000000', '8330000000', '1200000000'];
  const leaks = (doc: ReportDocument) => MONEY.filter((figure) => JSON.stringify(doc).includes(figure));

  it('người không có quyền tài chính: tài liệu không chứa số tiền nào của dự án', () => {
    for (const key of ['portfolio', 'project-health', 'by-department', 'budget-cost', 'revenue-collection'] as const) {
      const doc = REPORT_BUILDERS[key](fixtureContext(key, { moneyFor: [] }));
      expect(leaks(doc)).toEqual([]);
    }
    const detail = REPORT_BUILDERS['project-detail'](fixtureContext('project-detail', { projectIds: ['p-1'], params: { projectId: 'p-1' }, moneyFor: [] }));
    expect(leaks(detail)).toEqual([]);
    expect(detail.notices.join(' ')).toContain('quyền xem tài chính');
    expect(tables(detail).map((entry) => entry.title)).not.toContain('Tài chính dự án');
  });

  it('chỉ thấy tiền của dự án mình quản lý: dự án khác bị loại khỏi báo cáo ngân sách và có lưu ý', () => {
    const ctx = fixtureContext('budget-cost', { moneyFor: ['p-1', 'p-3'] });
    const doc = REPORT_BUILDERS['budget-cost'](ctx);
    expect(table(doc, 'Ngân sách và chi phí theo dự án').rows.map((row) => row['code'])).toEqual(['DA-2026-003', 'DA-2026-001']);
    expect(doc.notices.join(' ')).toContain('6 dự án không có trong báo cáo');
  });

  it('danh mục vẫn liệt kê dự án nhưng không điền tiền của dự án không có quyền', () => {
    const doc = REPORT_BUILDERS.portfolio(fixtureContext('portfolio', { moneyFor: ['p-1'] }));
    const list = table(doc, 'Danh mục dự án');
    const byCode = new Map(list.rows.map((row) => [row['code'], row]));
    expect(byCode.get('DA-2026-001')?.['value']).toBe(2_400_000_000);
    expect(byCode.get('DA-2026-003')?.['value']).toBeNull();
    expect(kpi(doc, 'Tổng giá trị hợp đồng').value).toBe(2_400_000_000);
  });
});

describe('module Tài chính và Kho không trả lời: báo cáo vẫn ra, thiếu phần đó kèm lưu ý rõ ràng', () => {
  it('Tài chính không có quyền: bỏ số đã thu và công nợ, giữ hợp đồng', () => {
    const doc = REPORT_BUILDERS.portfolio(fixtureContext('portfolio', { vouchers: 'forbidden' }));
    expect(() => kpi(doc, 'Đã thu')).toThrow();
    expect(kpi(doc, 'Tổng giá trị hợp đồng').value).toBe(21_100_000_000);
    expect(doc.notices.join(' ')).toContain('quyền xem phiếu thu chi');
  });

  it('Tài chính chưa bật: lưu ý khác với thiếu quyền', () => {
    const doc = REPORT_BUILDERS.portfolio(fixtureContext('portfolio', { vouchers: 'unavailable' }));
    expect(doc.notices.join(' ')).toContain('chưa bật hoặc chưa trả lời');
  });

  it('Kho không có quyền: báo cáo dự án bỏ phần vật tư kèm lưu ý', () => {
    const doc = REPORT_BUILDERS['project-detail'](fixtureContext('project-detail', { projectIds: ['p-1'], params: { projectId: 'p-1' }, issues: 'forbidden' }));
    expect(tables(doc).map((entry) => entry.title)).not.toContain('Vật tư đã xuất kho cho dự án');
    expect(doc.notices.join(' ')).toContain('quyền xem phiếu xuất kho');
  });
});

describe('Báo cáo chi tiết một dự án', () => {
  const doc = REPORT_BUILDERS['project-detail'](fixtureContext('project-detail', { projectIds: ['p-1'], params: { projectId: 'p-1' } }));

  it('đủ các phần theo brief', () => {
    const titles = doc.blocks.map((block) => ('title' in block ? block.title : undefined)).filter(Boolean);
    for (const expected of [
      'Chỉ số chính',
      'Thông tin chung',
      'Tiến độ theo giai đoạn',
      'Sơ đồ Gantt tóm tắt và mốc quan trọng',
      'Công việc theo trạng thái',
      'Thành viên và khối lượng công việc',
      'Công việc quá hạn và rủi ro',
      'Tài chính dự án',
      'Vật tư đã xuất kho cho dự án',
      'Hồ sơ quy trình liên quan',
      'Hoạt động gần đây',
    ]) {
      expect(titles).toContain(expected);
    }
  });

  it('tài chính: hợp đồng, đã thu, còn phải thu của DA-2026-001', () => {
    const finance = table(doc, 'Tài chính dự án');
    const row = (name: string) => finance.rows.find((entry) => entry['item'] === name);
    expect(row('Giá trị hợp đồng')?.['amount']).toBe(2_400_000_000);
    expect(row('Đã thu (phiếu thu đã ghi sổ)')?.['amount']).toBe(1_200_000_000);
    expect(row('Còn phải thu')?.['amount']).toBe(1_200_000_000);
    expect(kpi(doc, 'Đã thu').value).toBe(1_200_000_000);
  });

  it('tiến độ so với kế hoạch và số việc quá hạn khớp cách tính của màn Báo cáo chuẩn', () => {
    const items = fixtureContext('project-detail', { projectIds: ['p-1'], params: { projectId: 'p-1' } }).data.items;
    const expectedOverdue = items.filter((item) => item.status !== 'done' && item.status !== 'cancelled' && item.plannedEnd !== null && item.plannedEnd < TODAY).length;
    expect(kpi(doc, 'Quá hạn').value).toBe(expectedOverdue);
    expect(kpi(doc, 'Tiến độ tổng').value).toBe(57);
  });

  it('Gantt chỉ có việc có ngày và khoảng ngày hợp lệ', () => {
    const gantt = doc.blocks.find((block) => block.type === 'gantt');
    expect(gantt && gantt.type === 'gantt' ? gantt.rows.length : 0).toBeGreaterThan(3);
    if (gantt?.type === 'gantt') for (const row of gantt.rows) expect(row.start <= row.end).toBe(true);
  });

  it('vật tư gom theo mã, cộng số lượng của các phiếu', () => {
    const materials = table(doc, 'Vật tư đã xuất kho cho dự án');
    const gloves = materials.rows.find((row) => row['code'] === 'VT-001');
    expect(gloves?.['quantity']).toBe(36);
    expect(gloves?.['docs']).toBe(2);
    expect(materials.totals?.['amount']).toBe(2_160_000 + 7_800_000 + 1_080_000 + 36_800_000);
  });
});

describe('báo cáo cá nhân chỉ gồm việc của chính người xuất', () => {
  it('Công việc của tôi: mọi việc thuộc người xuất hoặc việc giao lẻ của họ; việc quá hạn tính đúng', () => {
    const ctx = fixtureContext('my-tasks', { userId: 'u-ha' });
    const doc = REPORT_BUILDERS['my-tasks'](ctx);
    const list = table(doc, 'Danh sách công việc');
    expect(list.rows.length).toBeGreaterThan(0);
    const mine = new Set(ctx.data.items.map((item) => item.code));
    for (const row of list.rows) expect(mine.has(String(row['code'])) || String(row['project']) === 'Ngoài dự án').toBe(true);
    const overdue = list.rows.filter((row) => String((valueOf(row['timing']) as string) ?? '').startsWith('Trễ')).length;
    expect(kpi(doc, 'Quá hạn').value).toBe(overdue);
    // Việc quá hạn xếp lên đầu.
    expect(String(valueOf(list.rows[0]?.['timing']))).toMatch(/^Trễ/);
  });

  it('lọc theo kỳ chỉ giữ việc có hạn trong kỳ', () => {
    const doc = REPORT_BUILDERS['my-tasks'](fixtureContext('my-tasks', { userId: 'u-ha', from: '2026-12-01', to: '2026-12-31', hasPeriod: true }));
    for (const row of table(doc, 'Danh sách công việc').rows) {
      expect(String(row['end']) >= '2026-12-01' && String(row['end']) <= '2026-12-31').toBe(true);
    }
  });

  it('Khối lượng cá nhân: tổng theo tuần bằng số việc mở (không tính giai đoạn)', () => {
    const ctx = fixtureContext('my-workload', { userId: 'u-ha' });
    const doc = REPORT_BUILDERS['my-workload'](ctx);
    const weeks = table(doc, 'Theo tuần đến hạn');
    expect(weeks.totals?.['count']).toBe(kpi(doc, 'Việc đang mở').value);
    expect(weeks.rows.reduce((sum, row) => sum + Number(valueOf(row['count'])), 0)).toBe(weeks.totals?.['count']);
  });

  it('Nhật ký báo cáo: đếm ngày làm việc chưa báo cáo (thứ Hai đến thứ Sáu)', () => {
    const doc = REPORT_BUILDERS['my-progress-log'](fixtureContext('my-progress-log', { userId: 'u-ha', from: '2026-11-30', to: '2026-12-06', hasPeriod: true }));
    const missing = kpi(doc, 'Ngày làm việc chưa báo cáo').value as number;
    expect(missing).toBeGreaterThanOrEqual(0);
    expect(missing).toBeLessThanOrEqual(5);
  });
});

describe('báo cáo quản lý', () => {
  it('quá hạn và sắp đến hạn: bảng quá hạn xếp theo số ngày trễ giảm dần', () => {
    const doc = REPORT_BUILDERS['overdue-upcoming'](fixtureContext('overdue-upcoming'));
    const late = table(doc, 'Công việc quá hạn').rows.map((row) => Number(row['late']));
    expect(late.length).toBeGreaterThan(0);
    expect([...late].sort((a, b) => b - a)).toEqual(late);
    expect(kpi(doc, 'Việc quá hạn').value).toBe(late.length);
  });

  it('theo phòng ban: tổng số dự án bằng 8 và có đủ 3 phòng ban', () => {
    const doc = REPORT_BUILDERS['by-department'](fixtureContext('by-department'));
    const rows = table(doc, 'Tổng hợp theo phòng ban').rows;
    expect(rows.map((row) => row['name']).sort()).toEqual(['Phòng Kiểm định hiện trường', 'Phòng Thí nghiệm', 'Xưởng Cơ khí']);
    expect(rows.reduce((sum, row) => sum + Number(row['count']), 0)).toBe(8);
  });

  it('theo thành viên: lọc theo người chỉ còn người đó', () => {
    const doc = REPORT_BUILDERS['member-progress'](fixtureContext('member-progress', { params: { userId: 'u-anh' } }));
    const rows = table(doc, 'Tiến độ theo thành viên').rows;
    expect(rows.length).toBeLessThanOrEqual(1);
  });

  it('ngân sách: dự án vượt ngân sách dự kiến được tô đỏ và đếm đúng', () => {
    const doc = REPORT_BUILDERS['budget-cost'](fixtureContext('budget-cost'));
    const rows = table(doc, 'Ngân sách và chi phí theo dự án').rows;
    const over = rows.filter((row) => (row['forecast'] as { tone?: string }).tone === 'bad').length;
    expect(kpi(doc, 'Dự án vượt ngân sách').value).toBe(over);
  });
});

describe('báo cáo lãnh đạo', () => {
  it('Doanh thu và thu tiền: tổng ký trong năm 2026 = 21,1 tỷ; tổng thu = 8,33 tỷ', () => {
    const doc = REPORT_BUILDERS['revenue-collection'](fixtureContext('revenue-collection', { from: '2026-01-01', to: '2026-12-31', hasPeriod: true }));
    expect(kpi(doc, 'Giá trị hợp đồng ký trong kỳ').value).toBe(21_100_000_000);
    expect(kpi(doc, 'Đã thu trong kỳ').value).toBe(8_330_000_000);
    expect(kpi(doc, 'Công nợ phải thu hiện tại').value).toBe(12_770_000_000);
    const byPeriod = table(doc, 'Theo kỳ');
    expect(byPeriod.rows).toHaveLength(12);
    expect(byPeriod.totals?.['signed']).toBe(21_100_000_000);
  });

  it('Sức khoẻ dự án: số lượng các mức cộng lại bằng số dự án', () => {
    const doc = REPORT_BUILDERS['project-health'](fixtureContext('project-health'));
    const total = ['Tốt', 'Cần chú ý', 'Nguy cơ', 'Chưa bắt đầu / tạm dừng'].reduce((sum, label) => sum + Number(kpi(doc, label).value), 0);
    expect(total).toBe(8);
    const rank = table(doc, 'Bảng xếp hạng sức khoẻ dự án (đáng lo nhất trước)').rows;
    expect(rank[0]?.['rank']).toBe(1);
    // Đáng lo nhất trước: dòng đầu không thể là dự án xanh khi còn dự án đỏ.
    expect(valueOf(rank[0]?.['health'])).toBe('Nguy cơ');
  });

  it('Phân bổ nhân sự: có đủ ba bảng và mức tải có màu', () => {
    const doc = REPORT_BUILDERS.staffing(fixtureContext('staffing'));
    expect(tables(doc).map((entry) => entry.title)).toEqual(['Phân bổ theo nhân sự', 'Phân bổ theo dự án', 'Tổng hợp theo phòng ban']);
    const people = table(doc, 'Phân bổ theo nhân sự').rows;
    for (const row of people) expect(['good', 'warn', 'bad']).toContain((row['load'] as { tone: string }).tone);
  });
});

describe('Báo cáo chi tiết một dự án: Danh sách công việc', () => {
  const base = fixtureContext('project-detail', { projectIds: ['p-1'], params: { projectId: 'p-1' } });
  const sample = base.data.items.find((item) => item.itemType === 'task') as RcWorkItem;
  const make = (id: string, over: Partial<RcWorkItem> = {}): RcWorkItem => ({
    ...sample, id, code: id, title: `Việc ${id}`, parentId: null, status: 'todo', plannedStart: '2026-12-01', plannedEnd: '2026-12-31', participantIds: [], ...over,
  });
  const list = (items: readonly RcWorkItem[], itemListLimit = 40) => {
    const doc = REPORT_BUILDERS['project-detail']({ ...base, notices: [], itemListLimit, data: { ...base.data, items } });
    return { doc, block: table(doc, 'Danh sách công việc') };
  };
  const many = (count: number) => Array.from({ length: count }, (_, index) => make(`V${String(index).padStart(3, '0')}`));

  it('vượt giới hạn dòng thì hiện phần đầu kèm tổng số; bản dữ liệu đủ dòng và khớp chỉ số Công việc', () => {
    expect(list(many(40)).block).toMatchObject({ note: undefined });
    const cut = list(many(41)).block;
    expect(cut.rows).toHaveLength(40);
    expect(cut.note).toBe('Chỉ hiện 40 việc đầu trong 41 việc. Xuất Excel hoặc CSV để có đủ.');
    expect(list(many(100), 100).block.note).toBeUndefined();
    expect(list(many(101), 100).block.note).toBe('Chỉ hiện 100 việc đầu trong 101 việc. Xuất Excel hoặc CSV để có đủ.');
    const full = list([...many(41), make('HUY', { status: 'cancelled' })], Infinity);
    expect(full.block.note).toBeUndefined();
    expect(full.block.rows).toHaveLength(41);
    expect(kpi(full.doc, 'Công việc').value).toBe(41);
  });

  it('xếp theo giai đoạn rồi ngày bắt đầu; việc cấp dưới vẫn thuộc giai đoạn; việc ngoài giai đoạn ở cuối', () => {
    const rows = list([
      make('LE', { plannedStart: '2026-01-01' }),
      make('B1', { parentId: 'GDB' }),
      make('GDB', { itemType: 'phase', plannedStart: '2026-12-10' }),
      make('A1-CON', { parentId: 'A1', plannedStart: '2026-12-09' }),
      make('A2', { parentId: 'GDA', plannedStart: '2026-12-08', itemType: 'milestone' }),
      make('A1', { parentId: 'GDA', plannedStart: '2026-12-03' }),
      make('GDA', { itemType: 'phase', plannedStart: '2026-12-02' }),
    ]).block.rows;
    expect(rows.map((row) => row['code'])).toEqual(['GDA', 'A1', 'A2', 'A1-CON', 'GDB', 'B1', 'LE']);
    expect(rows.map((row) => row['phase'])).toEqual(['', 'GDA · Việc GDA', 'GDA · Việc GDA', 'GDA · Việc GDA', '', 'GDB · Việc GDB', '']);
    expect(rows.slice(0, 3).map((row) => row['type'])).toEqual(['Giai đoạn', 'Công việc', 'Mốc']);
  });

  it('cha con bị vòng hoặc thiếu cha: không treo, không mất dòng', () => {
    const rows = list([
      make('X', { parentId: 'Y', itemType: 'phase' }),
      make('Y', { parentId: 'X', itemType: 'phase' }),
      make('T', { parentId: 'T' }),
      make('M', { parentId: 'khong-co' }),
    ]).block.rows;
    expect(rows.map((row) => row['code']).sort()).toEqual(['M', 'T', 'X', 'Y']);
  });

  it('dự án trống có thông báo; giá trị từng ô đúng; không có cột chi phí', () => {
    expect(list([]).block).toMatchObject({ rows: [], emptyText: 'Dự án chưa có công việc nào.' });
    const { columns, rows } = list([
      make('Q', { plannedEnd: '2026-12-01', assigneeUserId: 'u-ha', participantIds: ['u-ha', 'u-minh', 'da-xoa'], estimateHours: 8 }),
      make('S', { status: 'done', plannedStart: '2026-12-02', plannedEnd: '2026-12-01', progressPercent: 60, actualStart: '2026-11-30', actualEnd: '2026-12-01' }),
    ]).block;
    expect(rows[0]).toMatchObject({ who: 'Phạm Thu Hà', co: 'Lê Quang Minh', late: 5, hours: 8 });
    expect(rows[1]).toMatchObject({ percent: 100, late: null, actualStart: '2026-11-30', actualEnd: '2026-12-01' });
    expect(columns).toHaveLength(15);
    expect(columns.some((column) => column.format === 'money')).toBe(false);
  });
});
