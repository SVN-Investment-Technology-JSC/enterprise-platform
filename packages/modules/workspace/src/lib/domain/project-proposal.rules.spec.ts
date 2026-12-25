import {
  crmContractToText,
  extractJson,
  flattenProposalTree,
  groundingKey,
  isHiddenValueWarning,
  normalizeContractText,
  parseProposal,
  ProposalOutputError,
  stripPhaseNumber,
  validateProposalItems,
} from './project-proposal.rules.js';

const SOURCE = `Điều 2. Tiến độ: Bên B giao hàng trong vòng 30 ngày kể từ ngày ký hợp đồng.
Điều 3. Thanh toán: Đợt 1 tạm ứng 30% giá trị hợp đồng trong vòng 07 ngày kể từ ngày ký.`;

describe('normalizeContractText, groundingKey (BE-20)', () => {
  it('nén khoảng trắng và đường kẻ bảng', () => {
    expect(normalizeContractText('a \t b\r\n\n\n\n| x |  y |\n|---|---|---|')).toBe('a b\n\n|x|y|\n|---|');
  });

  it('bỏ dấu câu và markdown, giữ dấu tiếng Việt', () => {
    expect(groundingKey('**Giao hàng**, trong 30 ngày!')).toBe('giao hàng trong 30 ngày');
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

describe('extractJson', () => {
  it('nhận JSON thuần, trong khối ```json```, hoặc lẫn chữ', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractJson('Kết quả: {"a":3} xong')).toEqual({ a: 3 });
    expect(() => extractJson('không có json')).toThrow(ProposalOutputError);
  });
});

describe('cảnh báo giá trị ẩn (N1)', () => {
  it('nhận ra cảnh báo về giá trị bị ẩn hoặc không xác định, giữ cảnh báo khác', () => {
    expect(isHiddenValueWarning('Giá trị hợp đồng được ẩn, không xác định được tổng giá trị.')).toBe(true);
    expect(isHiddenValueWarning('Hợp đồng không ghi tổng giá trị.')).toBe(true);
    expect(isHiddenValueWarning('Giá trị hợp đồng là tạm tính, quyết toán theo thực tế.')).toBe(false);
    expect(isHiddenValueWarning('Chưa ghi ngày ký.')).toBe(false);
  });

  it('chỉ bỏ khi dữ liệu có dòng giá trị đã ẩn', () => {
    const raw = {
      project: { name: 'Dự án' },
      contract: {},
      items: [{ title: 'Ký hợp đồng', type: 'milestone', quote: '' }],
      warnings: ['Giá trị hợp đồng được ẩn.', 'Chưa ghi ngày ký.'],
    };
    expect(parseProposal(raw, `${SOURCE}\n- Giá trị: đã ẩn`).warnings).toEqual(['Chưa ghi ngày ký.']);
    expect(parseProposal(raw, SOURCE).warnings).toEqual(['Giá trị hợp đồng được ẩn.', 'Chưa ghi ngày ký.']);
  });
});

describe('parseProposal: tên giai đoạn (P4)', () => {
  it('bỏ "Giai đoạn N:" khỏi tên mục khi đọc câu trả lời', () => {
    const parsed = parseProposal(
      {
        project: { name: 'Dự án' },
        contract: {},
        warnings: [],
        items: [{ title: 'Giai đoạn 1: Tạm ứng', type: 'phase', quote: '', children: [{ title: 'Nhận tạm ứng', type: 'milestone', quote: '' }] }],
      },
      SOURCE,
    );
    expect(parsed.items[0]?.title).toBe('Tạm ứng');
    expect(parsed.items[0]?.children[0]?.title).toBe('Nhận tạm ứng');
  });
});

describe('parseProposal (BE-22..BE-27)', () => {
  const base = {
    project: { name: '  Cung cấp   tủ RMU ', customerName: 'Công ty A', startDate: '2027-01-05', endDate: '2027-04-30' },
    contract: { code: 'HD-01', name: 'Mua bán', value: 0, signedDate: '2027-13-01' },
    warnings: ['Chưa ghi ngày ký.'],
  };

  it('đọc cây hợp lệ, sinh khoá, đối chiếu câu gốc; value 0 và ngày sai coi như không có', () => {
    const parsed = parseProposal(
      {
        ...base,
        items: [
          {
            title: 'Giao hàng',
            type: 'phase',
            quote: '',
            children: [
              { title: 'Giao tủ', type: 'task', quote: 'giao hàng trong vòng 30 ngày kể từ ngày ký hợp đồng', plannedEnd: '2027-02-04' },
              { title: 'Tạm ứng', type: 'milestone', quote: 'Bên B cam kết hoàn thành trong 10 ngày' },
            ],
          },
        ],
      },
      SOURCE,
    );
    expect(parsed.project).toEqual({ name: 'Cung cấp tủ RMU', customerName: 'Công ty A', startDate: '2027-01-05', endDate: '2027-04-30' });
    expect(parsed.contract).toEqual({ code: 'HD-01', name: 'Mua bán' });
    expect(parsed.items[0]).toMatchObject({ key: 'i1', itemType: 'phase' });
    expect(parsed.items[0].quote).toBeUndefined();
    expect(parsed.items[0].children[0]).toMatchObject({ key: 'i1.2', grounded: true, plannedEnd: '2027-02-04' });
    expect(parsed.items[0].children[1]).toMatchObject({ itemType: 'milestone', grounded: false });
    expect(parsed.warnings).toEqual(['Chưa ghi ngày ký.']);
  });

  it('phase ở cấp dưới thành task; cấp 4 bị bỏ; mục không tên bị bỏ; ngày ngược bị xoá', () => {
    const parsed = parseProposal(
      {
        items: [
          {
            title: 'A',
            type: 'phase',
            children: [
              { title: 'B', type: 'phase', plannedStart: '2027-03-01', plannedEnd: '2027-02-01', children: [{ title: 'C', type: 'task', children: [{ title: 'D' }] }] },
              { title: '  ', type: 'task' },
            ],
          },
        ],
      },
      SOURCE,
    );
    const b = parsed.items[0].children[0];
    expect(b).toMatchObject({ itemType: 'task' });
    expect(b.plannedStart).toBeUndefined();
    expect(b.children[0].children).toEqual([]);
    expect(parsed.items[0].children).toHaveLength(1);
    expect(parsed.project.name).toBe('Dự án theo hợp đồng');
  });

  it('quá số mục thì cắt và thêm cảnh báo', () => {
    const items = Array.from({ length: 200 }, (_, index) => ({ title: `Việc ${index}`, type: 'task' }));
    const parsed = parseProposal({ items }, SOURCE);
    expect(parsed.items).toHaveLength(150);
    expect(parsed.warnings.at(-1)).toContain('150');
  });

  it('thiếu items hoặc cây rỗng là câu trả lời không dùng được', () => {
    expect(() => parseProposal({ project: {} }, SOURCE)).toThrow(ProposalOutputError);
    expect(() => parseProposal({ items: [{ title: '' }] }, SOURCE)).toThrow(ProposalOutputError);
    expect(() => parseProposal('x', SOURCE)).toThrow(ProposalOutputError);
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
