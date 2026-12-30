/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { utils, write } from 'xlsx';
import { fixtureDetail, fixtureVersion } from '../quote-layout/quote-layout.fixtures';
import { QuoteSheetDialog } from './quote-sheet-dialog';

const mockApply = jest.fn();
jest.mock('../crm-api', () => ({ applyQuoteChanges: (...args: unknown[]) => mockApply(...args) }));
jest.mock('@enterprise-platform/shared-ui', () => ({
  SearchableSelect: () => null,
  Popconfirm: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const VAT_LABEL = 'VAT áp cho mọi dòng nhập (%)';
const VAT_HINT = 'Nhập mức VAT để áp dụng.';
const PRICE_ERROR = 'Còn 1 dòng chưa có đơn giá. Nhập giá hoặc bỏ chọn các dòng đó.';

async function setup(taxMode: 'LINE' | 'ORDER') {
  mockApply.mockReset().mockResolvedValue({});
  const form = fixtureVersion().form;
  const detail = fixtureDetail(fixtureVersion({ lines: [], form: { ...form, taxMode } }));
  render(
    <QuoteSheetDialog profiles={[]} detail={detail} mode="INITIAL" busy={false} close={jest.fn()}
      run={async (work) => { await work(); return true; }} />,
  );
  const book = utils.book_new();
  utils.book_append_sheet(book, utils.aoa_to_sheet([
    ['STT', 'Tên vật tư', 'Nhãn hiệu/Xuất xứ', 'ĐVT', 'SL', 'Đơn giá (VNĐ)', null, 'Thành tiền (VNĐ)'],
    [null, null, null, null, null, 'Vật tư', 'Nhân công'],
    [1, 'Cáp điện', '', 'm', 10, 100, 0, 1000],
    [2, 'Đầu cốt', '', 'Cái', 5, null, null, null],
  ]), 'Bảng giá');
  const data = write(book, { type: 'array', bookType: 'xlsx' });
  const file = { name: 'bao-gia.xlsx', size: data.byteLength, arrayBuffer: async () => data };
  fireEvent.change(screen.getByLabelText('Chọn tệp Excel'), { target: { files: [file] } });
  await screen.findByLabelText('Chọn dòng Cáp điện');
}

const box = (name: string) => screen.getByLabelText('Chọn dòng ' + name) as HTMLInputElement;
const submit = (count: number) => screen.getByRole('button', { name: `Áp dụng ${count} dòng` }) as HTMLButtonElement;

describe('Nhập báo giá từ Excel', () => {
  it('chọn từng dòng: bỏ dòng chưa có giá thì hết lỗi, nhập VAT rồi mới áp dụng và chỉ gửi dòng đã chọn', async () => {
    await setup('LINE');
    expect(box('Cáp điện').checked).toBe(true);
    expect(box('Đầu cốt').checked).toBe(true);
    expect(screen.getByText(PRICE_ERROR)).toBeTruthy();
    expect(submit(2).disabled).toBe(true);

    fireEvent.click(box('Đầu cốt'));
    expect(screen.queryByText(PRICE_ERROR)).toBeNull();
    // Dòng đã bỏ chọn không đòi xác nhận thành tiền.
    expect(screen.queryByLabelText(/Tôi xác nhận CRM tính lại/)).toBeNull();
    expect(screen.getByText(VAT_HINT)).toBeTruthy();
    expect(submit(1).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText(VAT_LABEL), { target: { value: '8' } });
    expect(screen.queryByText(VAT_HINT)).toBeNull();
    expect(submit(1).disabled).toBe(false);
    fireEvent.click(submit(1));
    await waitFor(() => expect(mockApply).toHaveBeenCalled());
    const body = mockApply.mock.calls[0][2];
    expect(body.vat).toBe(8);
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]).toMatchObject({ add: true, incoming: { name: 'Cáp điện' } });
  });

  it('báo giá tính thuế theo tổng đơn: không hỏi VAT dòng', async () => {
    await setup('ORDER');
    fireEvent.click(box('Đầu cốt'));
    expect(screen.queryByLabelText(VAT_LABEL)).toBeNull();
    expect(screen.queryByText(VAT_HINT)).toBeNull();
    expect(submit(1).disabled).toBe(false);
    fireEvent.click(submit(1));
    await waitFor(() => expect(mockApply).toHaveBeenCalled());
    expect(mockApply.mock.calls[0][2].vat).toBeUndefined();
  });
});
