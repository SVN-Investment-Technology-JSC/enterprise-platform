/**
 * @jest-environment jsdom
 */
import { QUOTE_LAYOUT_BLOCK_TYPES, defaultQuoteLayout, validateQuoteLayout, type QuoteLayout } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  FIXTURE_PNG,
  fixtureCustomer,
  fixtureDetail,
  fixtureFullLayout,
  fixtureLine,
  fixtureSeller,
  fixtureSellerVersion,
  fixtureVersion,
  FIXTURE_XSS,
} from './quote-layout.fixtures';
import { buildQuoteLayoutData, emptyQuoteLayoutData, sampleQuoteLayoutData } from './quote-layout.data';
import { QuoteLayoutView, estimatePageBreaks, quoteLayoutPageCss, quoteLayoutPageSize } from './quote-layout-view';

jest.mock('./quote-layout.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

const now = new Date(2026, 10, 6);
const data = () =>
  buildQuoteLayoutData({ detail: fixtureDetail(fixtureSellerVersion()), customer: fixtureCustomer(), people: [{ userId: 'u1', displayName: 'Nguyễn Văn An' }], now });
const blocksOf = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('[data-block-type]'));

describe('QuoteLayoutView', () => {
  it('bố cục thử hợp lệ và có đủ 11 loại khối', () => {
    const layout = fixtureFullLayout();
    expect(validateQuoteLayout(layout).ok).toBe(true);
    expect(new Set(layout.blocks.map((block) => block.type))).toEqual(new Set(QUOTE_LAYOUT_BLOCK_TYPES));
  });

  it.each(['design', 'preview', 'print'] as const)('TC-RD-04: dựng đủ 11 loại khối ở chế độ %s', (mode) => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const layout = fixtureFullLayout();
    const { container } = render(<QuoteLayoutView layout={layout} data={data()} mode={mode} />);
    expect(blocksOf(container).map((element) => element.dataset.blockType)).toEqual(layout.blocks.map((block) => block.type));
    expect(screen.getByText('Công ty TNHH Thiết bị An Phát')).toBeTruthy();
    expect(screen.getByText('BÁO GIÁ')).toBeTruthy();
    expect(screen.getAllByText('Máy bơm').length).toBe(1);
    expect(screen.getByText('ĐẠI DIỆN BÊN BÁN')).toBeTruthy();
    expect(container.textContent).toContain('1.980.000');
    expect(container.textContent).toContain('Một triệu chín trăm tám mươi nghìn đồng');
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('điều khoản: giá trị nhiều dòng bắt đầu ở dòng dưới nhãn, một dòng thì liền sau nhãn', () => {
    const base = data();
    const multi = { ...base, values: { ...base.values, 'quote.note': 'a/ EX\nb/ EX' } };
    const { container, rerender } = render(<QuoteLayoutView layout={defaultQuoteLayout()} data={multi} mode="preview" />);
    const items = () => Array.from(container.querySelectorAll('[data-block-id="terms"] li')).map((item) => item.textContent);
    expect(items()[1]).toBe('Ghi chú:\na/ EX\nb/ EX');
    rerender(<QuoteLayoutView layout={defaultQuoteLayout()} data={{ ...base, values: { ...base.values, 'quote.note': 'Một dòng' } }} mode="preview" />);
    expect(items()[1]).toBe('Ghi chú: Một dòng');
  });

  it('căn lề theo khối', () => {
    const { container } = render(<QuoteLayoutView layout={fixtureFullLayout()} data={data()} mode="preview" />);
    expect(container.querySelector('[data-block-id="logo"] > div')?.className).toContain('alignCenter');
    expect(container.querySelector('[data-block-id="title"] > div')?.className).toContain('alignCenter');
    expect(container.querySelector('[data-block-id="totals"] > div')?.className).toContain('alignRight');
  });

  it('TC-RD-05: khổ và hướng giấy', () => {
    expect(quoteLayoutPageSize({ paper: 'A4', orientation: 'portrait' })).toEqual({ width: 210, height: 297 });
    expect(quoteLayoutPageSize({ paper: 'A4', orientation: 'landscape' })).toEqual({ width: 297, height: 210 });
    expect(quoteLayoutPageSize({ paper: 'A3', orientation: 'portrait' })).toEqual({ width: 297, height: 420 });
    expect(quoteLayoutPageSize({ paper: 'A3', orientation: 'landscape' })).toEqual({ width: 420, height: 297 });
    const { container } = render(
      <QuoteLayoutView layout={fixtureFullLayout({ paper: 'A3', orientation: 'landscape' })} data={data()} mode="preview" />,
    );
    const sheet = container.querySelector<HTMLElement>('[data-paper]');
    expect(sheet?.style.width).toBe('420mm');
    expect(sheet?.style.minHeight).toBe('297mm');
    expect(sheet?.style.padding).toBe('15mm 15mm 15mm 20mm');
    expect(sheet?.style.fontFamily).toContain('Times New Roman');
    expect(sheet?.style.fontSize).toBe('12pt');
  });

  it('TC-RD-05: thu phóng vừa bề ngang khung', () => {
    const width = jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(397);
    const { container } = render(<QuoteLayoutView layout={fixtureFullLayout()} data={data()} mode="preview" />);
    width.mockRestore();
    const viewport = container.firstElementChild as HTMLElement;
    // 210 mm = 793,7 px; khung 397 px → khoảng 0,5.
    expect(Number(viewport.dataset.scale)).toBeCloseTo(0.5, 2);
    expect((container.querySelector('[data-paper]') as HTMLElement).style.transform).toMatch(/^scale\(0\.5/);
  });

  it('TC-RD-06: thiết kế hiện chip biến rỗng, xem trước không lộ cú pháp biến', () => {
    const layout = fixtureFullLayout();
    const design = render(<QuoteLayoutView layout={layout} data={emptyQuoteLayoutData()} mode="design" />);
    const chip = design.container.querySelector('[data-variable="customer.name"]');
    expect(chip?.textContent).toBe('{{customer.name}}');
    design.unmount();
    const preview = render(<QuoteLayoutView layout={layout} data={emptyQuoteLayoutData()} mode="preview" />);
    expect(preview.container.textContent).not.toMatch(/\{\{[a-z]/);
    expect(preview.container.querySelector('[data-variable]')).toBeNull();
  });

  it('thiết kế có dữ liệu mẫu: chip hiện giá trị', () => {
    const { container } = render(<QuoteLayoutView layout={fixtureFullLayout()} data={sampleQuoteLayoutData([], now)} mode="design" />);
    expect(container.querySelector('[data-variable="customer.name"]')?.textContent).toBe('Công ty TNHH Xây dựng Minh Phát');
  });

  it('D3-13: biến lạ giữ nguyên văn ở xem trước', () => {
    const layout: QuoteLayout = { ...fixtureFullLayout(), blocks: [{ id: 't', type: 'text', align: 'left', runs: [{ text: 'A {{ quote.code }} {{{quote.code}}}' }] }] };
    const { container } = render(<QuoteLayoutView layout={layout} data={data()} mode="preview" />);
    expect(container.textContent).toContain('A {{ quote.code }} {{{quote.code}}}');
  });

  it('TC-RD-07: chuỗi HTML hiện nguyên văn, không sinh thẻ script hay img từ dữ liệu', () => {
    const detail = fixtureDetail(fixtureVersion({ lines: [fixtureLine({ materialName: '<img src=x onerror=alert(1)>' })] }));
    const xssData = buildQuoteLayoutData({ detail, customer: fixtureCustomer({ name: FIXTURE_XSS }), now });
    const layout = fixtureFullLayout();
    const withExternal: QuoteLayout = { ...layout, blocks: [...layout.blocks, { id: 'ext', type: 'image', src: 'https://example.com/a.png', heightMm: 10, align: 'left' }] };
    for (const mode of ['design', 'preview', 'print'] as const) {
      const { container, unmount } = render(<QuoteLayoutView layout={withExternal} data={xssData} mode={mode} />);
      expect(container.querySelector('script')).toBeNull();
      expect(container.querySelector('b')).toBeNull();
      // Chỉ có ảnh nhúng của khối logo; ảnh đường dẫn ngoài và chuỗi trong dữ liệu không thành thẻ img.
      const images = Array.from(container.querySelectorAll('img'));
      expect(images).toHaveLength(1);
      expect(images[0].getAttribute('src')).toMatch(/^data:image\/png;base64,/);
      expect(container.textContent).toContain(FIXTURE_XSS);
      expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
      unmount();
    }
  });

  it('TC-RD-09: bảng rỗng có dòng "Chưa có dòng hàng" khi xem, chỉ có tiêu đề khi in', () => {
    const empty = buildQuoteLayoutData({ detail: fixtureDetail(fixtureVersion({ lines: [] })), now });
    const preview = render(<QuoteLayoutView layout={fixtureFullLayout()} data={empty} mode="preview" />);
    expect(preview.getByText('Chưa có dòng hàng')).toBeTruthy();
    preview.unmount();
    const print = render(<QuoteLayoutView layout={fixtureFullLayout()} data={empty} mode="print" />);
    expect(print.queryByText('Chưa có dòng hàng')).toBeNull();
    const table = print.container.querySelector('[data-block-type="lineTable"] table') as HTMLTableElement;
    expect(table.tHead?.rows).toHaveLength(1);
    expect(table.tBodies[0].rows).toHaveLength(0);
  });

  it('TC-RD-09: 200 dòng đủ và đúng thứ tự', () => {
    const lines = Array.from({ length: 200 }, (_, index) => fixtureLine({ id: `l${index}`, materialName: `Hàng ${index + 1}` }));
    const long = buildQuoteLayoutData({ detail: fixtureDetail(fixtureVersion({ lines })), now });
    const { container } = render(<QuoteLayoutView layout={fixtureFullLayout()} data={long} mode="preview" />);
    const rows = Array.from(container.querySelectorAll('[data-block-type="lineTable"] tbody tr'));
    expect(rows).toHaveLength(200);
    expect(rows.map((row) => row.firstElementChild?.textContent)).toEqual(lines.map((_, index) => String(index + 1)));
    expect(rows[199].textContent).toContain('Hàng 200');
  });

  it('bảng: cột ẩn không hiện, nhóm theo nhóm hàng, độ rộng chuẩn hoá', () => {
    const layout = fixtureFullLayout();
    const grouped: QuoteLayout = {
      ...layout,
      blocks: layout.blocks.map((block) => (block.type === 'lineTable' ? { ...block, showGroupByCategory: true } : block)),
    };
    const lines = [fixtureLine({ id: 'a', category: 'Thiết bị' }), fixtureLine({ id: 'b', category: 'Vật tư' })];
    const { container } = render(
      <QuoteLayoutView layout={grouped} data={buildQuoteLayoutData({ detail: fixtureDetail(fixtureVersion({ lines })), now })} mode="preview" />,
    );
    const headers = Array.from(container.querySelectorAll('[data-block-type="lineTable"] th')).map((th) => th.textContent);
    expect(headers).toEqual(['TT', 'Tên hàng hoá, dịch vụ', 'ĐVT', 'Số lượng', 'Đơn giá', 'VAT (%)', 'Thành tiền', 'Tổng cộng']);
    expect(Array.from(container.querySelectorAll('tr.groupRow')).map((row) => row.textContent)).toEqual(['Thiết bị', 'Vật tư']);
    const widths = Array.from(container.querySelectorAll('col')).map((col) => parseFloat((col as HTMLElement).style.width));
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeCloseTo(100, 5);
  });

  it('TC-RD-10: ký tự đặc biệt và tiếng Việt tổ hợp hiện đúng', () => {
    const name = 'Hoà & <Bình> 😀'.normalize('NFD');
    const special = buildQuoteLayoutData({ detail: fixtureDetail(), customer: fixtureCustomer({ name }), now });
    const { container } = render(<QuoteLayoutView layout={fixtureFullLayout()} data={special} mode="preview" />);
    expect(container.textContent).toContain('Hoà & <Bình> 😀'.normalize('NFC'));
  });

  it('chế độ thiết kế: chọn khối, bỏ chọn, phần thêm của trình thiết kế', () => {
    const onSelect = jest.fn();
    const chrome = jest.fn(() => <span>thanh công cụ</span>);
    const { container } = render(
      <QuoteLayoutView
        layout={fixtureFullLayout()}
        data={data()}
        mode="design"
        selectedId="title"
        onSelect={onSelect}
        renderBlockChrome={chrome}
        blockProps={() => ({ draggable: true })}
      />,
    );
    const title = container.querySelector('[data-block-id="title"]') as HTMLElement;
    expect(title.className).toContain('blockSelected');
    expect(title.getAttribute('aria-pressed')).toBe('true');
    expect(title.getAttribute('draggable')).toBe('true');
    fireEvent.click(container.querySelector('[data-block-id="terms"]') as HTMLElement);
    expect(onSelect).toHaveBeenLastCalledWith('terms');
    fireEvent.keyDown(container.querySelector('[data-block-id="signature"]') as HTMLElement, { key: 'Enter' });
    expect(onSelect).toHaveBeenLastCalledWith('signature');
    fireEvent.click(container.querySelector('[data-paper]') as HTMLElement);
    expect(onSelect).toHaveBeenLastCalledWith(null);
    expect(chrome).toHaveBeenCalledWith(expect.objectContaining({ id: 'title' }), { index: 3, selected: true });
    expect(screen.getAllByText('thanh công cụ')).toHaveLength(fixtureFullLayout().blocks.length);
  });

  it('chế độ thiết kế: đường kẻ có vùng bấm rộng hơn nét kẻ, xem trước thì không', () => {
    const { container, rerender } = render(<QuoteLayoutView layout={fixtureFullLayout()} data={data()} mode="design" onSelect={jest.fn()} />);
    expect(container.querySelector('[data-block-id="company-divider"]')?.className).toContain('blockHitArea');
    expect(container.querySelector('[data-block-id="title"]')?.className).not.toContain('blockHitArea');
    rerender(<QuoteLayoutView layout={fixtureFullLayout()} data={data()} mode="preview" />);
    expect(container.querySelector('.blockHitArea')).toBeNull();
  });

  it('xem trước và in: khối không bấm chọn được', () => {
    const { container } = render(<QuoteLayoutView layout={fixtureFullLayout()} data={data()} mode="preview" selectedId="title" />);
    expect(container.querySelector('[role="button"]')).toBeNull();
    expect(container.querySelector('.blockSelected')).toBeNull();
  });
});

describe('ngắt trang và @page', () => {
  const layout = fixtureFullLayout();

  it('TC-RD-11: vạch ngắt trang ước lượng theo chiều cao trang trừ lề', () => {
    // A4 đứng, lề trên 15, dưới 15: mỗi trang chứa 267 mm.
    expect(estimatePageBreaks(297, layout)).toEqual([]);
    expect(estimatePageBreaks(600, layout)).toEqual([282, 549]);
  });

  it('TC-EX-04: luật @page theo khổ, hướng, lề', () => {
    expect(quoteLayoutPageCss(layout)).toBe('@page { size: A4 portrait; margin: 15mm 15mm 15mm 20mm; }');
    expect(quoteLayoutPageCss({ ...layout, paper: 'A3', orientation: 'landscape' })).toContain('size: A3 landscape');
  });
});

describe('Đầu trang công ty theo tổ chức báo giá (P3C6-06)', () => {
  const ORG_LOGO = FIXTURE_PNG;
  const BLOCK_LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
  const header = (container: HTMLElement) => container.querySelector('[data-block-type="companyHeader"]') as HTMLElement;
  const layoutWith = (patch: { logoFromOrganization?: boolean; logo?: string }) => {
    const base = fixtureFullLayout();
    return {
      ...base,
      blocks: base.blocks.map((block) => (block.type === 'companyHeader' ? { ...block, ...patch } : block)),
    } as QuoteLayout;
  };
  const orgData = (name: string, logo: string | null) =>
    buildQuoteLayoutData({
      detail: fixtureDetail(
        fixtureSellerVersion(
          fixtureSeller({ name, address: `Địa chỉ ${name}`, taxCode: '0102030405', phone: '0909 000 111', email: 'lienhe@b.vn' }),
          logo,
        ),
      ),
      now,
    });

  it('TC-ORG-16: bố cục mặc định hiện tên, địa chỉ, MST, điện thoại, email và logo của tổ chức; đổi tổ chức thì đổi theo', () => {
    const layout = layoutWith({});
    const { container, rerender } = render(<QuoteLayoutView layout={layout} data={orgData('Công ty A', ORG_LOGO)} mode="preview" />);
    const first = header(container);
    expect(first.textContent).toContain('Công ty A');
    expect(first.textContent).toContain('Địa chỉ: Địa chỉ Công ty A');
    expect(first.textContent).toContain('Mã số thuế: 0102030405');
    expect(first.textContent).toContain('Điện thoại: 0909 000 111');
    expect(first.textContent).toContain('Email: lienhe@b.vn');
    expect(first.textContent).not.toContain('TÊN CÔNG TY');
    expect(first.querySelector('img')?.getAttribute('src')).toBe(ORG_LOGO);

    rerender(<QuoteLayoutView layout={layout} data={orgData('Công ty B', null)} mode="preview" />);
    const second = header(container);
    expect(second.textContent).toContain('Công ty B');
    expect(second.textContent).not.toContain('Công ty A');
    // Tổ chức B không có logo, khối không có logo riêng: không có ảnh.
    expect(second.querySelector('img')).toBeNull();
  });

  it('logo: bật cờ mà tổ chức không có logo thì dùng logo của khối; tắt cờ thì luôn dùng logo của khối', () => {
    const fallback = render(<QuoteLayoutView layout={layoutWith({ logo: BLOCK_LOGO })} data={orgData('Công ty B', null)} mode="preview" />);
    expect(header(fallback.container).querySelector('img')?.getAttribute('src')).toBe(BLOCK_LOGO);
    fallback.unmount();
    const off = render(
      <QuoteLayoutView layout={layoutWith({ logo: BLOCK_LOGO, logoFromOrganization: false })} data={orgData('Công ty A', ORG_LOGO)} mode="preview" />,
    );
    expect(header(off.container).querySelector('img')?.getAttribute('src')).toBe(BLOCK_LOGO);
  });

  it('TC-ORG-18: trình thiết kế với dữ liệu mẫu hiện công ty mẫu và logo mẫu khi bật cờ', () => {
    const { container } = render(<QuoteLayoutView layout={layoutWith({ logoFromOrganization: true })} data={sampleQuoteLayoutData([], now)} mode="design" />);
    expect(header(container).textContent).toContain('Công ty Cổ phần Thiết bị Mẫu');
    expect(header(container).querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
  });
});

describe('khối "Thông tin bổ sung" tự thêm khi in', () => {
  const extraData = () =>
    buildQuoteLayoutData({
      detail: fixtureDetail(
        fixtureVersion({
          form: {
            ...fixtureVersion().form,
            extraFields: [
              {
                id: 'aaaa1111',
                label: 'Bảo hành',
                type: 'TEXT',
                value: '12 tháng',
              },
              {
                id: 'bbbb2222',
                label: FIXTURE_XSS,
                type: 'TEXT',
                value: '{{customer.name}} <b>đậm</b>',
              },
            ],
          },
        }),
      ),
      customer: fixtureCustomer(),
      now,
    });

  it.each(['preview', 'print'] as const)(
    'chế độ %s: mẫu có danh sách đánh số thì trường thêm nhanh nối tiếp số, cùng một danh sách, nhãn đậm rồi giá trị',
    (mode) => {
      const layout = defaultQuoteLayout();
      const { container } = render(
        <QuoteLayoutView layout={layout} data={extraData()} mode={mode} />,
      );
      // Không thêm khối nào: các mục nằm trong chính khối điều khoản đánh số (mẫu có 2 mục -> trường thêm là mục 3, 4).
      expect(blocksOf(container)).toHaveLength(layout.blocks.length);
      const list = container.querySelector('ol');
      expect(list).not.toBeNull();
      const items = Array.from(list?.querySelectorAll('li') ?? []);
      expect(items).toHaveLength(4);
      expect(items[2]?.textContent).toBe('Bảo hành: 12 tháng');
      expect(items[2]?.querySelector('span')?.textContent).toContain('Bảo hành');
      expect(screen.queryByText('Thông tin bổ sung')).toBeNull();
      expect(container.querySelector('script')).toBeNull();
      // Chữ người dùng gõ là chữ thuần: không bị đọc lại thành biến, không thành HTML.
      expect(container.textContent).toContain('{{customer.name}} <b>đậm</b>');
      expect(container.querySelector('b')).toBeNull();
    },
  );

  it('mẫu không đánh số: danh sách riêng không đánh số, dòng liền sau khối điều khoản', () => {
    const base = defaultQuoteLayout();
    const layout = { ...base, blocks: base.blocks.map((block) => (block.type === 'terms' ? { ...block, numbered: false } : block)) };
    const { container } = render(<QuoteLayoutView layout={layout} data={extraData()} mode="print" />);
    expect(container.querySelector('ol')).toBeNull();
    const types = blocksOf(container).map((element) => element.dataset.blockType);
    const termsAt = layout.blocks.findIndex((block) => block.type === 'terms');
    expect(types.slice(termsAt, termsAt + 2)).toEqual(['terms', 'terms']);
    const line = Array.from(container.querySelectorAll('[data-block-type="terms"] li')).find((item) => item.textContent?.startsWith('Bảo hành:'));
    expect(line?.textContent).toBe('Bảo hành: 12 tháng');
  });

  it('trường có giá trị rỗng không in và không chiếm số: các mục sau nối tiếp liền', () => {
    const detail = fixtureDetail(
      fixtureVersion({
        form: {
          ...fixtureVersion().form,
          extraFields: [
            { id: 'aaaa1111', label: 'Bảo hành', type: 'TEXT', value: '12 tháng' },
            { id: 'bbbb2222', label: 'Để trống', type: 'TEXT', value: '' },
            { id: 'cccc3333', label: 'Giao hàng', type: 'TEXT', value: 'Tại kho' },
          ],
        },
      }),
    );
    const { container } = render(
      <QuoteLayoutView layout={defaultQuoteLayout()} data={buildQuoteLayoutData({ detail, customer: fixtureCustomer(), now })} mode="print" />,
    );
    const items = Array.from(container.querySelector('ol')?.querySelectorAll('li') ?? []).map((item) => item.textContent);
    expect(items).toHaveLength(4);
    expect(items[2]).toBe('Bảo hành: 12 tháng');
    expect(items[3]).toBe('Giao hàng: Tại kho');
    expect(container.textContent).not.toContain('Để trống');
  });

  it('không có trường thì bố cục giữ nguyên; trình thiết kế không bao giờ thêm khối', () => {
    const layout = defaultQuoteLayout();
    const none = render(
      <QuoteLayoutView layout={layout} data={data()} mode="print" />,
    );
    expect(blocksOf(none.container)).toHaveLength(layout.blocks.length);
    none.unmount();
    const design = render(
      <QuoteLayoutView layout={layout} data={extraData()} mode="design" />,
    );
    expect(blocksOf(design.container)).toHaveLength(layout.blocks.length);
  });
});

describe('cột thêm nhanh của bảng dòng hàng khi in', () => {
  const columns = [
    { id: 'aaaa0001', label: 'Bảo hành {{quote.code}}', type: 'TEXT' as const, visible: true },
    { id: 'aaaa0002', label: 'Phí lắp', type: 'MONEY' as const, visible: true },
    { id: 'aaaa0003', label: 'Ngày giao', type: 'DATE' as const, visible: true },
    { id: 'aaaa0004', label: 'Ẩn', type: 'TEXT' as const, visible: false },
  ];
  const lines = [
    fixtureLine({ id: 'a', extraValues: { aaaa0001: FIXTURE_XSS, aaaa0002: 1_500_000, aaaa0003: '2026-12-15', aaaa0004: 'ẩn' } }),
    fixtureLine({ id: 'b', lineNo: 2 }),
  ];
  const withColumns = () => {
    const base = fixtureVersion({ lines });
    return fixtureDetail({ ...base, form: { ...base.form, lineColumns: columns } });
  };

  it('nối vào cuối bảng: tiêu đề, ô định dạng, canh lề cùng kiểu cho tiêu đề và ô, độ rộng tổng 100%, tên cột in nguyên văn', () => {
    const { container } = render(<QuoteLayoutView layout={fixtureFullLayout()} data={buildQuoteLayoutData({ detail: withColumns(), now })} mode="print" />);
    const headers = Array.from(container.querySelectorAll('[data-block-type="lineTable"] th'));
    expect(headers.map((th) => th.textContent)).toEqual([
      'TT', 'Tên hàng hoá, dịch vụ', 'ĐVT', 'Số lượng', 'Đơn giá', 'VAT (%)', 'Thành tiền', 'Tổng cộng', 'Bảo hành {{quote.code}}', 'Phí lắp', 'Ngày giao',
    ]);
    const cells = Array.from(container.querySelectorAll('[data-block-type="lineTable"] tbody tr:first-child td')).slice(-3);
    expect(cells.map((td) => td.textContent)).toEqual([FIXTURE_XSS, '1.500.000', '15/12/2026']);
    // Dòng không có giá trị: ô trống, vẫn đủ ô.
    expect(Array.from(container.querySelectorAll('[data-block-type="lineTable"] tbody tr:nth-child(2) td')).slice(-3).map((td) => td.textContent)).toEqual(['', '', '']);
    // Tiêu đề và ô cùng lớp canh lề (số, tiền: phải; ngày: giữa; chữ: trái).
    const alignOf = (element: Element) => element.className.replace(/\s+/g, ' ').trim();
    const bodyCells = Array.from(container.querySelectorAll('[data-block-type="lineTable"] tbody tr:first-child td')).slice(-3);
    expect(headers.slice(-3).map(alignOf)).toEqual(bodyCells.map(alignOf));
    expect(new Set(headers.slice(-3).map(alignOf)).size).toBe(3);
    const widths = Array.from(container.querySelectorAll('col')).map((col) => parseFloat((col as HTMLElement).style.width));
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeCloseTo(100, 5);
    expect(widths.slice(-3)).toEqual([10, 10, 10]);
    // Không sinh thẻ từ dữ liệu.
    expect(container.querySelector('script, b')).toBeNull();
    // Cột ẩn không in.
    expect(container.textContent).not.toContain('ẩn');
  });

  it('nhiều cột: tổng phần cột thêm nhanh không quá 45%; không có cột thêm nhanh thì bảng y như cũ', () => {
    const many = Array.from({ length: 10 }, (_, index) => ({ id: `bbbb${String(index).padStart(4, '0')}`, label: `C${index}`, type: 'TEXT' as const, visible: true }));
    const base = fixtureVersion({ lines });
    const detail = fixtureDetail({ ...base, form: { ...base.form, lineColumns: many } });
    const { container, unmount } = render(<QuoteLayoutView layout={fixtureFullLayout()} data={buildQuoteLayoutData({ detail, now })} mode="print" />);
    const widths = Array.from(container.querySelectorAll('col')).map((col) => parseFloat((col as HTMLElement).style.width));
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeCloseTo(100, 5);
    expect(widths.slice(-10).reduce((sum, width) => sum + width, 0)).toBeCloseTo(45, 5);
    unmount();
    const old = render(<QuoteLayoutView layout={fixtureFullLayout()} data={buildQuoteLayoutData({ detail: fixtureDetail(fixtureVersion({ lines })), now })} mode="print" />);
    expect(Array.from(old.container.querySelectorAll('[data-block-type="lineTable"] th')).map((th) => th.textContent)).toHaveLength(8);
  });
});

describe('in: mục điều khoản rỗng và cột chuẩn tắt theo báo giá', () => {
  const termsLayout = (): QuoteLayout => ({
    ...defaultQuoteLayout(),
    blocks: [
      {
        id: 'terms',
        type: 'terms',
        numbered: true,
        marginTopMm: 0,
        items: [
          { label: 'Hiệu lực', value: '{{quote.validUntil}}' },
          { label: 'Ghi chú', value: '{{quote.note}}' },
          { label: 'Thanh toán', value: 'Chuyển khoản trong 7 ngày' },
          { label: 'Điều khoản thanh toán', value: '{{custom.9ee8cc54-c100-47cb-89aa-b59f50572ea6}}' },
          { label: '', value: '{{extra.1.value}}' },
        ],
      },
    ],
  });
  const termTexts = (container: HTMLElement) => Array.from(container.querySelectorAll('[data-block-type="terms"] li')).map((item) => item.textContent);

  it('mục có giá trị (sau khi thay biến) rỗng không in dòng nhãn trống, số thứ tự nối liền; mục chữ cố định giữ', () => {
    const empty = buildQuoteLayoutData({ detail: fixtureDetail(fixtureVersion({ note: null })), now });
    const { container, rerender } = render(<QuoteLayoutView layout={termsLayout()} data={empty} mode="print" />);
    expect(termTexts(container)).toEqual(['Hiệu lực: 01/12/2026', 'Thanh toán: Chuyển khoản trong 7 ngày']);
    // Báo giá cũ đã có ghi chú: vẫn in như bình thường.
    const withNote = buildQuoteLayoutData({ detail: fixtureDetail(fixtureVersion({ note: 'Giao trong 7 ngày' })), now });
    rerender(<QuoteLayoutView layout={termsLayout()} data={withNote} mode="print" />);
    expect(termTexts(container)).toEqual(['Hiệu lực: 01/12/2026', 'Ghi chú: Giao trong 7 ngày', 'Thanh toán: Chuyển khoản trong 7 ngày']);
    // Chế độ thiết kế hiện đủ mục để chỉnh mẫu.
    rerender(<QuoteLayoutView layout={termsLayout()} data={empty} mode="design" />);
    expect(termTexts(container)).toHaveLength(5);
  });

  it('cột chuẩn tắt ở báo giá thì không in cột đó; độ rộng chuẩn hoá lại; tắt hết cột của mẫu thì vẫn in cột của mẫu', () => {
    const base = fixtureVersion();
    const detail = fixtureDetail({ ...base, form: { ...base.form, hiddenLineColumns: ['vat', 'unitPrice'] } });
    const { container } = render(<QuoteLayoutView layout={fixtureFullLayout()} data={buildQuoteLayoutData({ detail, now })} mode="print" />);
    const headers = Array.from(container.querySelectorAll('[data-block-type="lineTable"] th')).map((th) => th.textContent);
    expect(headers).toEqual(['TT', 'Tên hàng hoá, dịch vụ', 'ĐVT', 'Số lượng', 'Thành tiền', 'Tổng cộng']);
    const widths = Array.from(container.querySelectorAll('col')).map((col) => parseFloat((col as HTMLElement).style.width));
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeCloseTo(100, 5);
  });

  it('cột thêm nhanh dạng chữ mà mọi ô đều trông như số thì canh phải khi in; có chữ thường thì canh trái', () => {
    const column = { id: 'aaaa0001', label: 'Số máy', type: 'TEXT' as const, visible: true };
    const base = fixtureVersion({ lines: [fixtureLine({ id: 'a', extraValues: { aaaa0001: '1.500' } }), fixtureLine({ id: 'b', lineNo: 2, extraValues: { aaaa0001: '12,5' } })] });
    const align = (lines: typeof base.lines) =>
      buildQuoteLayoutData({ detail: fixtureDetail({ ...base, lines, form: { ...base.form, lineColumns: [column] } }), now }).lineExtraColumns?.[0].align;
    expect(align(base.lines)).toBe('right');
    expect(align([...base.lines, fixtureLine({ id: 'c', lineNo: 3, extraValues: { aaaa0001: 'SN-12' } })])).toBe('left');
  });
});

describe('in theo thứ tự cột của báo giá', () => {
  const DEFAULT = ['std:lineNo', 'std:material', 'std:quantity', 'std:stock', 'std:listPrice', 'std:priceSource', 'std:policies', 'std:discount', 'std:unitPrice', 'std:lineAmount', 'std:vat', 'std:cost', 'std:margin'];
  const column = { id: 'aaaa0001', label: 'Bảo hành', type: 'TEXT' as const, visible: true };
  const headersOf = (order: string[], hidden: string[] = [], columns = [column]) => {
    const base = fixtureVersion({ lines: [fixtureLine({ extraValues: { aaaa0001: '12 tháng' } })] });
    const detail = fixtureDetail({ ...base, form: { ...base.form, lineColumns: columns, lineColumnOrder: order, hiddenLineColumns: hidden } });
    const { container, unmount } = render(<QuoteLayoutView layout={fixtureFullLayout()} data={buildQuoteLayoutData({ detail, now })} mode="print" />);
    const headers = Array.from(container.querySelectorAll('[data-block-type="lineTable"] th')).map((th) => th.textContent);
    const widths = Array.from(container.querySelectorAll('col')).map((col) => parseFloat((col as HTMLElement).style.width));
    const cells = Array.from(container.querySelectorAll('[data-block-type="lineTable"] tbody tr:first-child td')).map((td) => td.textContent);
    unmount();
    return { headers, widths, cells };
  };

  it('thứ tự mặc định: giữ đúng thứ tự cột của mẫu, cột thêm nhanh ở cuối (báo giá cũ không đổi)', () => {
    expect(headersOf([...DEFAULT, 'aaaa0001']).headers).toEqual(['TT', 'Tên hàng hoá, dịch vụ', 'ĐVT', 'Số lượng', 'Đơn giá', 'VAT (%)', 'Thành tiền', 'Tổng cộng', 'Bảo hành']);
    expect(headersOf([]).headers).toEqual(headersOf([...DEFAULT, 'aaaa0001']).headers);
  });

  it('thứ tự tuỳ chỉnh: cột thêm nhanh xen giữa, cột chuẩn đổi chỗ (cột của mẫu theo vị trí cột chuẩn tương ứng), cột ẩn không in, độ rộng tổng 100%', () => {
    const order = ['std:lineNo', 'aaaa0001', 'std:material', 'std:lineAmount', 'std:quantity', 'std:unitPrice', 'std:vat', 'std:stock', 'std:listPrice', 'std:priceSource', 'std:policies', 'std:discount', 'std:cost', 'std:margin'];
    const { headers, widths, cells } = headersOf(order);
    expect(headers).toEqual(['TT', 'Bảo hành', 'Tên hàng hoá, dịch vụ', 'Thành tiền', 'ĐVT', 'Số lượng', 'Đơn giá', 'VAT (%)', 'Tổng cộng']);
    expect(cells[1]).toBe('12 tháng');
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeCloseTo(100, 5);
    expect(headersOf(order, ['vat']).headers).toEqual(['TT', 'Bảo hành', 'Tên hàng hoá, dịch vụ', 'Thành tiền', 'ĐVT', 'Số lượng', 'Đơn giá', 'Tổng cộng']);
  });

  it('cột thêm nhanh không có trong thứ tự thì xuống cuối; cột ẩn của cột thêm nhanh không in', () => {
    expect(headersOf(DEFAULT).headers.at(-1)).toBe('Bảo hành');
    expect(headersOf(['aaaa0001', ...DEFAULT], [], [{ ...column, visible: false }]).headers).not.toContain('Bảo hành');
  });
});
