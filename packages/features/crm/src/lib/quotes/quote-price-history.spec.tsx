/**
 * @jest-environment jsdom
 */
import type { CrmCatalogMaterial, QuoteLine, QuotePriceHistory, QuotePriceHistoryItem } from '@enterprise-platform/contracts-crm';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import * as api from '../crm-api';
import { LineDialog, MaterialPicker } from './quote-line-dialogs';

const material = (id: string): CrmCatalogMaterial => ({
  id, code: id.toUpperCase(), name: `Mặt hàng ${id}`, unit: 'Cái', kind: 'STOCK', category: null,
  salePrice: null, avgCost: null, totalAvailable: 0, availableByWarehouse: null,
});
const mockItems = [material('h'), material('k')];

jest.mock('../crm-api', () => ({
  loadQuotePriceHistory: jest.fn(),
  loadQuoteLinePickerSettings: () => new Promise(() => undefined),
  errorMessage: (cause: { message?: string }, fallback: string) => cause?.message || fallback,
}));
jest.mock('../crm-context', () => ({ useCrm: () => ({ people: [{ userId: 'u-b', displayName: 'Trần Bình' }] }) }));
jest.mock('../components/catalog-search', () => ({
  useCatalogSearch: () => ({ items: mockItems, loading: false, error: undefined }),
  catalogKindLabel: () => '',
  CatalogSearchBar: () => null,
  CatalogPager: () => null,
}));
// Bảng thật cần đo kích thước: thay bằng danh sách ô, bấm dòng để chọn.
jest.mock('../ui', () => ({
  ...jest.requireActual('../ui'),
  DataTable: ({ rows, columns, onRowClick }: { rows: CrmCatalogMaterial[]; columns: { key?: string; render?: (value: unknown, row: CrmCatalogMaterial) => ReactNode }[]; onRowClick: (row: CrmCatalogMaterial) => void }) => (
    <div>
      {rows.map((row) => (
        <div key={row.id}>
          <button type="button" onClick={() => onRowClick(row)}>{`Chọn ${row.code}`}</button>
          {columns.filter((column) => column.key).map((column) => <span key={column.key}>{column.render?.(undefined, row)}</span>)}
        </div>
      ))}
    </div>
  ),
}));

const load = api.loadQuotePriceHistory as jest.Mock;
const item = (extra: Partial<QuotePriceHistoryItem> = {}): QuotePriceHistoryItem => ({
  source: 'QUOTE', at: '2026-12-01T20:00:00.000Z', quantity: 2.5, unit: 'Cái', unitPrice: 1_250_000, closed: true, orderDiscounted: false, ...extra,
});
const history = (extra: Partial<QuotePriceHistory> = {}): QuotePriceHistory => ({ systemVisibility: 'FULL', customer: [], system: [], ...extra });
const pricedFor = { quoteId: 'q1', versionNo: 2 };

const line = (extra: Partial<QuoteLine> = {}) =>
  ({
    id: 'l1', lineNo: 1, materialId: 'h', materialCode: 'H', materialName: 'Mặt hàng h', unit: 'Cái', materialKind: 'STOCK', quantity: 1,
    listPrice: 100, unitPrice: 100, priceSource: 'STANDARD_LIST', policyPercent: 0, discountPercent: 0, vatRate: 10, lineAmount: 100, vatAmount: 10,
    overrideUnitPrice: null, overrideDiscountPercent: null, overrideVatRate: null, availableStock: 1, estUnitCost: null, estCost: 0, appliedPolicies: [], ...extra,
  }) as unknown as QuoteLine;

const renderLine = (onSave = jest.fn().mockResolvedValue(undefined), extra: Partial<QuoteLine> = {}) => {
  render(<LineDialog line={line(extra)} pricedFor={pricedFor} onClose={jest.fn()} onSave={onSave} />);
  return onSave;
};
const priceInput = (code: string) => screen.getByLabelText(`Đơn giá ghi đè ${code}`);

beforeEach(() => load.mockReset());

describe('gợi ý giá ở hộp sửa dòng', () => {
  it('UI-12: hiện sẵn hai nhóm, đủ ngày (giờ Việt Nam), nhãn, số lượng, nguồn, ghi chú chiết khấu tổng', async () => {
    load.mockResolvedValue(
      history({
        customer: [item({ code: 'BG-1', customerName: 'Khách X', ownerUserId: 'u-b', closed: false, orderDiscounted: true })],
        system: [item({ code: 'DH-2', customerName: 'Khách Y', ownerUserId: 'u-b' })],
      }),
    );
    renderLine();
    const mine = await screen.findByRole('region', { name: 'Giá gần đây với khách này' });
    expect(load).toHaveBeenCalledWith('q1', 2, 'h');
    expect(mine.textContent).toContain('1.250.000');
    expect(within(mine).getByText('2,5 Cái')).toBeTruthy();
    expect(within(mine).getByText('02/12/2026')).toBeTruthy();
    expect(within(mine).getByText('Đã chào')).toBeTruthy();
    expect(within(mine).getByText('BG-1 · Trần Bình')).toBeTruthy();
    expect(within(mine).getByText('Chưa trừ chiết khấu tổng đơn')).toBeTruthy();
    const all = screen.getByRole('region', { name: 'Giá đã chốt gần nhất trên hệ thống' });
    expect(within(all).getByText('Đã chốt')).toBeTruthy();
    expect(within(all).getByText('DH-2 · Khách Y · Trần Bình')).toBeTruthy();
  });

  it('UI-13: chưa có giá thì báo trống; mức Tắt ẩn nhóm hệ thống; dòng tự do không gọi API', async () => {
    load.mockResolvedValue(history({ systemVisibility: 'OFF' }));
    renderLine();
    expect(await screen.findByText('Chưa có giá nào với khách này.')).toBeTruthy();
    expect(screen.queryByText('Giá đã chốt gần nhất trên hệ thống')).toBeNull();
    load.mockClear();
    renderLine(undefined, { materialId: '00000000-0000-4000-8000-0123456789ab', materialCode: '' });
    expect(load).not.toHaveBeenCalled();
  });

  it('UI-14: tra lỗi thì báo trong khung, vẫn lưu được', async () => {
    load.mockRejectedValue(new Error('Lỗi máy chủ'));
    const onSave = renderLine();
    expect(await screen.findByText('Lỗi máy chủ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Lưu/ }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });
});

describe('gợi ý giá ở hộp "Thêm dòng báo giá"', () => {
  const open = () => {
    render(<MaterialPicker pricedFor={pricedFor} existingMaterialIds={new Set()} onClose={jest.fn()} onAdd={jest.fn()} />);
    for (const code of ['H', 'K']) fireEvent.click(screen.getByText(`Chọn ${code}`));
  };

  it('UI-11: chỉ hiện khi đang ở ô giá, nằm ngoài hộp thoại, không tự điền giá; mở lại không tra lại', async () => {
    load.mockResolvedValue(history({ customer: [item()] }));
    open();
    expect(load).not.toHaveBeenCalled();
    fireEvent.focus(priceInput('H'));
    const hint = await screen.findByRole('tooltip');
    await within(hint).findByText('02/12/2026');
    expect(hint.parentElement).toBe(document.body);
    expect(priceInput('H').getAttribute('aria-describedby')).toBe(hint.id);
    expect((priceInput('H') as HTMLInputElement).value).toBe('');
    fireEvent.blur(priceInput('H'));
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(priceInput('H'));
    expect(within(screen.getByRole('tooltip')).getByText('02/12/2026')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('MT-03: màn hình thấp thì khung rộng ra, xếp hai cột; chỉ một nhóm hoặc đủ cao thì giữ khung hẹp', async () => {
    const height = window.innerHeight;
    const widthAt = async (innerHeight: number, data: QuotePriceHistory) => {
      window.innerHeight = innerHeight;
      load.mockResolvedValue(data);
      const view = render(<MaterialPicker pricedFor={pricedFor} existingMaterialIds={new Set()} onClose={jest.fn()} onAdd={jest.fn()} />);
      fireEvent.click(screen.getByText('Chọn H'));
      fireEvent.focus(priceInput('H'));
      await screen.findByText('Chưa có giá nào với khách này.');
      const { width } = screen.getByRole('tooltip').style;
      view.unmount();
      return width;
    };
    try {
      expect(await widthAt(500, history())).toBe('760px');
      expect(await widthAt(500, history({ systemVisibility: 'OFF' }))).toBe('400px');
      expect(await widthAt(900, history())).toBe('400px');
    } finally {
      window.innerHeight = height;
    }
  });

  it('UI-15: đổi mặt hàng nhanh, trả lời muộn của mặt hàng trước không hiện nhầm', async () => {
    const answers = new Map<string, (value: QuotePriceHistory) => void>();
    load.mockImplementation((_q, _v, id: string) => new Promise((resolve) => answers.set(id, resolve)));
    open();
    fireEvent.focus(priceInput('H'));
    fireEvent.blur(priceInput('H'));
    fireEvent.focus(priceInput('K'));
    await act(async () => answers.get('h')?.(history({ customer: [item({ unitPrice: 111 })] })));
    expect(screen.getByRole('tooltip').textContent).toContain('Đang tải');
    await act(async () => answers.get('k')?.(history({ customer: [item({ unitPrice: 222 })] })));
    expect(screen.getByRole('tooltip').textContent).toContain('222');
    expect(screen.getByRole('tooltip').textContent).not.toContain('111');
  });
});
