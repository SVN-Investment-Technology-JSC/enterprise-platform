import { PROJECT_PROPOSAL_SETTINGS_DEFAULTS, type ProposalItem } from '@enterprise-platform/contracts-workspace';
import {
  arrangeProposal,
  crmContractToText,
  flattenProposalTree,
  isHiddenValueWarning,
  nameKey,
  parseProposal,
  ProposalOutputError,
  stripPhaseNumber,
  validateProposalItems,
} from './project-proposal.rules.js';

/** Mục như Trợ lý trả: loại, ô chữ, câu trích, kết quả đối chiếu. */
interface Node {
  readonly title: string;
  readonly kind?: string;
  readonly quote?: string;
  readonly found?: boolean;
  readonly plannedStart?: string;
  readonly plannedEnd?: string;
  readonly children?: readonly Node[];
}
const entry = ({ kind = 'task', quote, found, children, ...fields }: Node): unknown => ({
  kind,
  fields,
  ...(quote ? { quote, found } : {}),
  ...(children ? { children: children.map(entry) } : {}),
});
/** Kết quả Trợ lý đọc hợp đồng (`AssistantOutlineResult`). */
const reading = (
  sections: Partial<Record<'signing' | 'execution' | 'payment', readonly Node[]>>,
  fields: Record<string, string> = {},
  rest: Record<string, unknown> = {},
) => ({
  status: 'ready',
  source: 'text',
  fields,
  sections: Object.fromEntries(Object.entries(sections).map(([name, items]) => [name, items.map(entry)])),
  warnings: [],
  ...rest,
});
const SIGNED: Node = { title: 'Ký hợp đồng', kind: 'milestone' };

describe('nameKey', () => {
  it('bỏ dấu câu, viết thường, giữ dấu tiếng Việt', () => {
    expect(nameKey('Công ty CP  Năng lượng, SAVINA.')).toBe('công ty cp năng lượng savina');
  });
});

describe('crmContractToText (BE-21)', () => {
  it('có dòng hàng, đợt thanh toán; không có đơn giá hay số tiền', () => {
    const textOut = crmContractToText({
      code: 'HD-01',
      title: 'Cung cấp tủ RMU',
      customerName: 'Công ty A',
      validFrom: '2027-01-05',
      validTo: '2027-04-30',
      signedDate: '2027-01-04',
      warrantyMonths: 24,
      lines: [{ name: 'Tủ RMU | 24kV', quantity: 4, unit: 'Bộ' }],
      paymentTerms: [
        { seq: 1, name: 'Tạm ứng', percent: 30, conditionLabel: 'Khi ký hợp đồng', dueDate: '2027-01-10' },
        { seq: 2, name: 'Nghiệm thu', conditionLabel: 'Khi nghiệm thu', dueDays: 15 },
      ],
    });
    expect(textOut).toContain('- Số hợp đồng: HD-01');
    expect(textOut).toContain('|1|Tủ RMU 24kV|4|Bộ||');
    expect(textOut).toContain('|2|Nghiệm thu|Khi nghiệm thu||15 ngày sau điều kiện|');
    expect(textOut).not.toMatch(/đơn giá|thành tiền|VND/i);
    // Giá trị chỉ ghi là đã ẩn (N1), không có số tiền nào.
    expect(textOut).toContain('- Giá trị: đã ẩn');
    expect(textOut).not.toMatch(/giá trị:\s*\d/i);
  });
});

describe('stripPhaseNumber (P4)', () => {
  it('bỏ tiền tố đánh số giai đoạn, giữ tên còn lại', () => {
    expect(stripPhaseNumber('Giai đoạn 1: Tạm ứng và chuẩn bị')).toBe('Tạm ứng và chuẩn bị');
    expect(stripPhaseNumber('GIAI ĐOẠN II - Thi công')).toBe('Thi công');
    expect(stripPhaseNumber('Giai đoạn 3. Nghiệm thu')).toBe('Nghiệm thu');
  });

  it('không đụng tên không có số hoặc chỉ còn tiền tố', () => {
    expect(stripPhaseNumber('Giai đoạn chuẩn bị')).toBe('Giai đoạn chuẩn bị');
    expect(stripPhaseNumber('Giao hàng đợt 1')).toBe('Giao hàng đợt 1');
    expect(stripPhaseNumber('Giai đoạn 2:')).toBe('Giai đoạn 2:');
    expect(stripPhaseNumber(undefined)).toBeUndefined();
  });
});

describe('cảnh báo giá trị ẩn (N1)', () => {
  it('nhận ra cảnh báo về giá trị bị ẩn hoặc không xác định, giữ cảnh báo khác', () => {
    expect(isHiddenValueWarning('Giá trị hợp đồng được ẩn, không xác định được tổng giá trị.')).toBe(true);
    expect(isHiddenValueWarning('Hợp đồng không ghi tổng giá trị.')).toBe(true);
    expect(isHiddenValueWarning('Giá trị hợp đồng là tạm tính, quyết toán theo thực tế.')).toBe(false);
    expect(isHiddenValueWarning('Chưa ghi ngày ký.')).toBe(false);
  });

  it('chỉ bỏ khi có gửi kèm dữ liệu Kinh doanh (giá trị đã ẩn)', () => {
    const raw = reading({ signing: [SIGNED] }, {}, { warnings: ['Giá trị hợp đồng được ẩn.', 'Chưa ghi ngày ký.'] });
    expect(parseProposal(raw, { valueHidden: true }).warnings).toEqual(['Chưa ghi ngày ký.']);
    expect(parseProposal(raw).warnings).toEqual(['Giá trị hợp đồng được ẩn.', 'Chưa ghi ngày ký.']);
  });
});

describe('parseProposal: tên giai đoạn (P4)', () => {
  it('bỏ "Giai đoạn N:" khỏi tên mục', () => {
    const { sections } = parseProposal(
      reading({ execution: [{ title: 'Giai đoạn 1: Giao hàng', kind: 'phase', children: [{ title: 'Giao tủ', kind: 'milestone' }] }] }),
    );
    expect(sections.execution[0]?.title).toBe('Giao hàng');
    expect(sections.execution[0]?.children[0]?.title).toBe('Giao tủ');
  });
});

describe('parseProposal (BE-22..BE-27)', () => {
  it('đọc 3 phần, sinh khoá, giữ kết quả đối chiếu câu gốc; ngày sai coi như không có', () => {
    const parsed = parseProposal(
      reading(
        {
          signing: [SIGNED],
          execution: [
            {
              title: 'Giao hàng',
              kind: 'phase',
              children: [
                { title: 'Giao tủ', quote: 'giao hàng trong vòng 30 ngày', found: true, plannedEnd: '2027-02-04' },
                { title: 'Giao xong', kind: 'milestone', quote: 'cam kết hoàn thành trong 10 ngày', found: false },
              ],
            },
          ],
          payment: [{ title: 'Nhận tạm ứng đợt 1', kind: 'milestone', quote: 'Đợt 1 tạm ứng 30%', found: true }],
        },
        {
          projectName: '  Cung cấp   tủ RMU ',
          customerName: 'Công ty A',
          startDate: '2027-01-05',
          endDate: '2027-04-30',
          projectGroup: ' Bán hàng ',
          contractCode: 'HD-01',
          contractName: 'Mua bán',
          contractValue: '0',
          signedDate: '2027-13-01',
        },
        { warnings: ['Chưa ghi ngày ký.'] },
      ),
    );
    expect(parsed.project).toEqual({
      name: 'Cung cấp tủ RMU',
      customerName: 'Công ty A',
      startDate: '2027-01-05',
      endDate: '2027-04-30',
      projectGroup: 'Bán hàng',
    });
    expect(parsed.contract).toEqual({ code: 'HD-01', name: 'Mua bán' });
    expect(parsed.sections.signing[0]).toMatchObject({ key: 's1', itemType: 'milestone' });
    expect(parsed.sections.execution[0]).toMatchObject({ key: 'e3', itemType: 'phase' });
    expect(parsed.sections.execution[0].quote).toBeUndefined();
    expect(parsed.sections.execution[0].children[0]).toMatchObject({ key: 'e3.4', grounded: true, plannedEnd: '2027-02-04' });
    expect(parsed.sections.execution[0].children[1]).toMatchObject({ itemType: 'milestone', grounded: false });
    expect(parsed.sections.payment[0]).toMatchObject({ key: 'p2', grounded: true });
    expect(parsed.warnings).toEqual(['Chưa ghi ngày ký.']);
  });

  it.each([
    ['59279000', 59279000],
    ['59.279.000', 59279000],
    [': 59,279,000 đồng', 59279000],
    ['3 462 448 000 VND', 3462448000],
    ['5 triệu', undefined],
    ['3,4 tỷ', undefined],
    ['1.234,56', undefined],
    ['', undefined],
  ])('giá trị hợp đồng %j', (contractValue, value) => {
    expect(parseProposal(reading({ signing: [SIGNED] }, { contractValue })).contract.value).toBe(value);
  });

  it('bản scan: câu trích không có kết quả đối chiếu, cảnh báo nói rõ, kể cả khi chỉ đọc một phần', () => {
    const scan = (pages: number, readPages: number) =>
      parseProposal(reading({ signing: [{ ...SIGNED, quote: 'ký ngày 05/12' }] }, {}, { source: 'image', pages, readPages, warnings: ['Phạt chậm.'] }));
    expect(scan(3, 3).sections.signing[0]).not.toHaveProperty('grounded');
    expect(scan(3, 3).warnings).toEqual(['Đọc từ bản scan nên câu trích chưa được đối chiếu với hợp đồng.', 'Phạt chậm.']);
    expect(scan(45, 30).warnings[0]).toBe('Bản scan có 45 trang, đã đọc 30 trang.');
  });

  it('chỉ phần thực hiện có giai đoạn; việc con không lồng thêm; mục không tên bị bỏ; ngày ngược bị xoá', () => {
    const parsed = parseProposal(
      reading({
        signing: [{ title: 'Ký', kind: 'phase', children: [{ title: 'X' }] }],
        execution: [
          {
            title: 'A',
            kind: 'phase',
            children: [
              { title: 'B', kind: 'phase', plannedStart: '2027-03-01', plannedEnd: '2027-02-01', children: [{ title: 'C' }] },
              { title: '  ' },
            ],
          },
          { title: 'Lẻ' },
        ],
      }),
    );
    expect(parsed.sections.signing[0]).toMatchObject({ itemType: 'task', children: [] });
    const b = parsed.sections.execution[0].children[0];
    expect(b).toMatchObject({ itemType: 'task', children: [] });
    expect(b.plannedStart).toBeUndefined();
    expect(parsed.sections.execution[0].children).toHaveLength(1);
    expect(parsed.sections.execution[1]).toMatchObject({ itemType: 'task' });
    expect(parsed.project.name).toBe('Dự án theo hợp đồng');
  });

  it('tắt mốc thì mốc thành công việc', () => {
    expect(parseProposal(reading({ signing: [SIGNED] }), { useMilestones: false }).sections.signing[0]?.itemType).toBe('task');
  });

  it('quá giới hạn an toàn thì cắt và thêm cảnh báo', () => {
    const payment = Array.from({ length: 200 }, (_, index) => ({ title: `Việc ${index}` }));
    expect(parseProposal(reading({ payment })).sections.payment).toHaveLength(150);
    const parsed = parseProposal(reading({ payment }), { maxItems: 20 });
    expect(parsed.sections.payment).toHaveLength(20);
    expect(parsed.warnings.at(-1)).toContain('20');
  });

  it('việc về tiền trong phần thực hiện chuyển sang ký kết/thanh toán; nghiệm thu giữ nguyên (E8.T7)', () => {
    const { sections } = parseProposal(
      reading({
        signing: [SIGNED],
        execution: [
          { title: 'Giao hàng', kind: 'phase', children: [{ title: 'Nộp bảo lãnh tạm ứng' }, { title: 'Giao máy cắt' }, { title: 'Nghiệm thu hàng hoá', kind: 'milestone' }] },
          { title: 'Thanh toán trước giao hàng', kind: 'phase', children: [{ title: 'Nhận thanh toán 70%', kind: 'milestone' }] },
        ],
        payment: [{ title: 'Nhận thanh toán 30%', kind: 'milestone' }],
      }),
    );
    expect(sections.signing.map((item) => item.title)).toEqual(['Ký hợp đồng', 'Nộp bảo lãnh tạm ứng']);
    expect(sections.execution.map((item) => [item.title, item.children.map((child) => child.title)])).toEqual([
      ['Giao hàng', ['Giao máy cắt', 'Nghiệm thu hàng hoá']],
    ]);
    expect(sections.payment.map((item) => item.title)).toEqual(['Nhận thanh toán 70%', 'Nhận thanh toán 30%']);
  });

  it('ngày bắt đầu trống thì lấy ngày ký; ngày kết thúc trước ngày ký thì bỏ (E8.T9)', () => {
    const project = (fields: Record<string, string>) => parseProposal(reading({ signing: [SIGNED] }, fields)).project;
    expect(project({ signedDate: '2026-11-20' })).toMatchObject({ startDate: '2026-11-20' });
    const late = project({ endDate: '2026-10-01', signedDate: '2026-11-20' });
    expect(late.startDate).toBe('2026-11-20');
    expect(late.endDate).toBeUndefined();
    expect(project({ startDate: '2026-12-01', endDate: '2027-02-28', signedDate: '2026-11-20' })).toMatchObject({ startDate: '2026-12-01', endDate: '2027-02-28' });
    expect(project({}).startDate).toBeUndefined();
  });

  it('vượt số mục gợi ý (E8.T6) thì giữ đủ, chỉ cảnh báo', () => {
    const payment = Array.from({ length: 30 }, (_, index) => ({ title: `Việc ${index}` }));
    const parsed = parseProposal(reading({ payment }), { maxItems: 146, suggestedItems: 25 });
    expect(parsed.sections.payment).toHaveLength(30);
    expect(parsed.warnings.at(-1)).toBe('AI đề xuất 30 mục, nhiều hơn mức gợi ý 25 trong Cài đặt; xem lại và xoá bớt nếu cần.');
    expect(parseProposal(reading({ payment: payment.slice(0, 25) }), { suggestedItems: 25 }).warnings).toEqual([]);
  });

  it('vượt số mục thì cắt phần thực hiện, giữ ký kết và thanh toán', () => {
    const many = (prefix: string, n: number) => Array.from({ length: n }, (_, index) => ({ title: `${prefix} ${index}` }));
    const { sections } = parseProposal(
      reading({ signing: many('Ký', 2), execution: [{ title: 'GĐ', kind: 'phase', children: many('Việc', 30) }], payment: many('Thu', 3) }),
      { maxItems: 10 },
    );
    expect(sections.signing).toHaveLength(2);
    expect(sections.payment).toHaveLength(3);
    expect(sections.execution[0]?.children).toHaveLength(4);
  });

  it('sai khung hoặc phần nào cũng rỗng là kết quả không dùng được', () => {
    expect(() => parseProposal({ fields: {} })).toThrow(ProposalOutputError);
    expect(() => parseProposal(reading({ signing: [], execution: [{ title: '' }], payment: [] }))).toThrow(ProposalOutputError);
    expect(() => parseProposal('x')).toThrow(ProposalOutputError);
    expect(() => parseProposal({ sections: { signing: 'x', execution: [null, 1] } })).toThrow(ProposalOutputError);
  });
});

describe('arrangeProposal (E8.T5)', () => {
  const item = (key: string, title: string, itemType: 'phase' | 'task' | 'milestone', children: ProposalItem[] = []): ProposalItem => ({
    key,
    title,
    itemType,
    children,
  });
  const sections = {
    signing: [item('s1', 'Ký hợp đồng', 'milestone')],
    execution: [item('e2', 'Thí nghiệm', 'phase', [item('e2.3', 'Lấy mẫu', 'task')])],
    payment: [item('p4', 'Nhận thanh toán', 'milestone')],
  };
  const groups = PROJECT_PROPOSAL_SETTINGS_DEFAULTS.groups;

  it('đặt từng phần vào nhóm khung có vai trò tương ứng, đánh số nhóm, giữ nhóm trống', () => {
    const tree = arrangeProposal(sections, { groups, numberGroups: true });
    expect(tree.map((node) => [node.title, node.itemType, node.frame, node.children.length])).toEqual([
      ['1. KÝ KẾT HỢP ĐỒNG', 'phase', true, 1],
      ['2. TRIỂN KHAI CÔNG VIỆC', 'phase', true, 1],
      ['3. CHI PHÍ LIÊN QUAN CỦA DỰ ÁN', 'phase', true, 0],
      ['4. HỒ SƠ THANH TOÁN', 'phase', true, 1],
    ]);
    // Giai đoạn thực hiện thành việc cha ở cấp 2, cây vẫn 3 cấp.
    expect(tree[1]?.children[0]).toMatchObject({ title: 'Thí nghiệm', itemType: 'task', children: [{ title: 'Lấy mẫu' }] });
    expect(new Set(tree.flatMap((node) => [node.key, ...node.children.map((child) => child.key)])).size).toBe(7);
  });

  it('không đánh số khi tắt; vai trò thiếu nhóm thì mục nằm ở cấp 1, không mất', () => {
    const tree = arrangeProposal(sections, { groups: [{ name: 'Thực hiện', role: 'execution' }], numberGroups: false });
    expect(tree.map((node) => [node.title, node.itemType])).toEqual([
      ['Ký hợp đồng', 'milestone'],
      ['Thực hiện', 'phase'],
      ['Nhận thanh toán', 'milestone'],
    ]);
  });

  it('không dùng khung: giai đoạn thực hiện ở cấp 1', () => {
    const tree = arrangeProposal(sections, { groups: [], numberGroups: true });
    expect(tree.map((node) => [node.title, node.itemType, node.frame])).toEqual([
      ['Ký hợp đồng', 'milestone', undefined],
      ['Thí nghiệm', 'phase', undefined],
      ['Nhận thanh toán', 'milestone', undefined],
    ]);
  });

  it('cây dựng ra qua được kiểm tra khi tạo', () => {
    const tree = arrangeProposal(sections, { groups, numberGroups: true });
    expect(() => validateProposalItems(tree)).not.toThrow();
  });
});

describe('validateProposalItems, flattenProposalTree (E4.T1.S4)', () => {
  it('làm sạch và duỗi phẳng theo thứ tự cha trước con', () => {
    const items = validateProposalItems([
      { title: ' Giai đoạn 1 ', itemType: 'phase', description: '', children: [{ title: 'Việc 1', itemType: 'task', plannedEnd: '2027-02-01' }] },
      { title: 'Nghiệm thu', itemType: 'milestone' },
    ]);
    expect(items[0]).toEqual({ title: 'Giai đoạn 1', itemType: 'phase', children: [{ title: 'Việc 1', itemType: 'task', plannedEnd: '2027-02-01' }] });
    const flat = flattenProposalTree(items);
    expect(flat.map((entry) => [entry.item.title, entry.depth, entry.parentIndex])).toEqual([
      ['Giai đoạn 1', 1, undefined],
      ['Việc 1', 2, 0],
      ['Nghiệm thu', 1, undefined],
    ]);
  });

  it.each([
    [[], 'Chưa có công việc'],
    [[{ title: '', itemType: 'task' }], 'không được để trống'],
    [[{ title: 'x'.repeat(201), itemType: 'task' }], 'tối đa 200'],
    [[{ title: 'A', itemType: 'epic' }], 'không hợp lệ'],
    [[{ title: 'A', itemType: 'task', children: [{ title: 'B', itemType: 'phase' }] }], 'cấp đầu'],
    [[{ title: 'A', itemType: 'task', plannedStart: '2027-02-02', plannedEnd: '2027-02-01' }], 'trước ngày bắt đầu'],
    [[{ title: 'A', itemType: 'task', plannedEnd: '2027-02-30' }], 'không hợp lệ'],
    [[{ title: 'A', itemType: 'task', children: [{ title: 'B', itemType: 'task', children: [{ title: 'C', itemType: 'task', children: [{ title: 'D', itemType: 'task' }] }] }] }], 'tối đa 3 cấp'],
    ['x', 'không hợp lệ'],
  ])('từ chối cây sai %#', (input, message) => {
    expect(() => validateProposalItems(input)).toThrow(message);
  });

  it('quá 150 mục thì từ chối', () => {
    const items = Array.from({ length: 151 }, (_, index) => ({ title: `V${index}`, itemType: 'task' }));
    expect(() => validateProposalItems(items)).toThrow('tối đa 150');
  });
});
