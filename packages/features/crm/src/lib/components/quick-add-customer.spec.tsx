/**
 * @jest-environment jsdom
 */
import {
  CRM_DUPLICATE_TAX_CODE,
  CRM_NO_CAPABILITIES,
  type CrmCapabilities,
  type CustomerDetail,
} from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import * as api from '../crm-api';
import { CrmDataProvider } from '../crm-context';
import { QuickAddCustomer } from './quick-add-customer';
import { SaleTargetFields } from './sale-target-fields';

jest.mock('../crm-api', () => ({
  createCustomer: jest.fn(),
  errorMessage: (cause: { message?: string }, fallback: string) =>
    cause?.message || fallback,
  findTaxCodeMatches: jest.fn().mockResolvedValue([]),
  listCustomers: jest.fn(),
  listOpportunities: jest.fn(),
  listGroups: jest.fn().mockResolvedValue([]),
  listKinds: jest.fn().mockResolvedValue([]),
  listPeople: jest.fn().mockResolvedValue([]),
  listPriceLists: jest.fn().mockResolvedValue([]),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { success: jest.fn(), error: jest.fn() },
}));

const mocked = api as jest.Mocked<typeof api>;
const writer: CrmCapabilities = {
  ...CRM_NO_CAPABILITIES,
  canWriteOpportunity: true,
};
const admin: CrmCapabilities = { ...CRM_NO_CAPABILITIES, isTenantAdmin: true };
const CREATED = {
  id: 'c-new',
  code: 'KH0009',
  name: 'Công ty Mới',
  taxCode: null,
} as unknown as CustomerDetail;
const EXISTING = { id: 'c-old', code: 'KH0001', name: 'Công ty Cũ' };

function renderButton(
  capabilities: CrmCapabilities,
  props: { disabled?: boolean } = {},
) {
  const onChosen = jest.fn();
  render(
    <CrmDataProvider capabilities={capabilities}>
      <QuickAddCustomer onChosen={onChosen} {...props}>
        <input aria-label="ô chọn" />
      </QuickAddCustomer>
    </CrmDataProvider>,
  );
  return { onChosen };
}

const openDialog = () =>
  fireEvent.click(
    screen.getByRole('button', { name: 'Thêm khách hàng nhanh' }),
  );
const save = () =>
  fireEvent.click(screen.getByRole('button', { name: /^(Lưu|Vẫn tạo mới)$/ }));

describe('QuickAddCustomer: dấu + cạnh ô chọn khách hàng', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mocked.findTaxCodeMatches.mockResolvedValue([]);
  });

  it('không có quyền tạo khách thì chỉ còn ô chọn, không có dấu +', () => {
    renderButton(CRM_NO_CAPABILITIES);
    expect(screen.getByLabelText('ô chọn')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Thêm khách hàng nhanh' }),
    ).toBeNull();
  });

  it('có quyền ghi khách (hoặc quản trị tenant) thì hiện dấu +', () => {
    const { unmount } = render(
      <CrmDataProvider capabilities={writer}>
        <QuickAddCustomer onChosen={jest.fn()}>
          <input aria-label="ô chọn" />
        </QuickAddCustomer>
      </CrmDataProvider>,
    );
    expect(
      screen.getByRole('button', { name: 'Thêm khách hàng nhanh' }),
    ).toBeTruthy();
    unmount();
    renderButton(admin);
    expect(
      screen.getByRole('button', { name: 'Thêm khách hàng nhanh' }),
    ).toBeTruthy();
  });

  it('ô chọn bị khoá thì dấu + cũng khoá', () => {
    renderButton(writer, { disabled: true });
    expect(
      (
        screen.getByRole('button', {
          name: 'Thêm khách hàng nhanh',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('mở hộp thì con trỏ vào ô tên; chỉ hỏi tên và mã số thuế', async () => {
    renderButton(writer);
    openDialog();
    const name = await screen.findByLabelText(/Tên khách hàng/);
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(screen.getByLabelText(/Mã số thuế/)).toBeTruthy();
    expect(screen.queryByLabelText(/Mã khách hàng/)).toBeNull();
  });

  it('thiếu tên thì báo ngay tại ô, không gọi API', async () => {
    renderButton(writer);
    openDialog();
    await screen.findByLabelText(/Tên khách hàng/);
    save();
    expect(
      await screen.findByText('Vui lòng nhập tên khách hàng.'),
    ).toBeTruthy();
    expect(mocked.createCustomer).not.toHaveBeenCalled();
  });

  it('lưu xong thì đóng hộp và trả khách vừa tạo cho form cha', async () => {
    mocked.createCustomer.mockResolvedValue(CREATED);
    const { onChosen } = renderButton(writer);
    openDialog();
    fireEvent.change(await screen.findByLabelText(/Tên khách hàng/), {
      target: { value: '  Công ty Mới ' },
    });
    save();
    await waitFor(() => expect(onChosen).toHaveBeenCalledWith(CREATED));
    expect(mocked.createCustomer).toHaveBeenCalledWith({
      name: 'Công ty Mới',
      taxCode: null,
      confirmDuplicateTaxCode: false,
    });
    expect(
      screen.queryByRole('dialog', { name: 'Thêm khách hàng' }),
    ).toBeNull();
  });

  it('MST trùng khách đã có: liệt kê để chọn, chọn thì không tạo thêm', async () => {
    mocked.findTaxCodeMatches.mockResolvedValue([EXISTING]);
    const { onChosen } = renderButton(writer);
    openDialog();
    fireEvent.change(await screen.findByLabelText(/Tên khách hàng/), {
      target: { value: 'Công ty Cũ' },
    });
    fireEvent.change(screen.getByLabelText(/Mã số thuế/), {
      target: { value: '0101234567' },
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Chọn khách này' }),
    );
    expect(onChosen).toHaveBeenCalledWith(EXISTING);
    expect(mocked.createCustomer).not.toHaveBeenCalled();
  });

  it('MST trùng mà đúng là khách khác thì "Vẫn tạo mới" gửi kèm xác nhận', async () => {
    mocked.findTaxCodeMatches.mockResolvedValue([EXISTING]);
    mocked.createCustomer.mockResolvedValue(CREATED);
    const { onChosen } = renderButton(writer);
    openDialog();
    fireEvent.change(await screen.findByLabelText(/Tên khách hàng/), {
      target: { value: 'Chi nhánh' },
    });
    fireEvent.change(screen.getByLabelText(/Mã số thuế/), {
      target: { value: '0101234567-001' },
    });
    await screen.findByRole('button', { name: 'Chọn khách này' });
    save();
    await waitFor(() => expect(onChosen).toHaveBeenCalledWith(CREATED));
    expect(mocked.createCustomer).toHaveBeenCalledWith({
      name: 'Chi nhánh',
      taxCode: '0101234567-001',
      confirmDuplicateTaxCode: true,
    });
  });

  it('server báo trùng MST (409) thì hiện khách trùng và giữ hộp mở', async () => {
    mocked.createCustomer.mockRejectedValue(
      Object.assign(new Error('trùng'), {
        code: CRM_DUPLICATE_TAX_CODE,
        matches: [EXISTING],
      }),
    );
    const { onChosen } = renderButton(writer);
    openDialog();
    fireEvent.change(await screen.findByLabelText(/Tên khách hàng/), {
      target: { value: 'Công ty X' },
    });
    fireEvent.change(screen.getByLabelText(/Mã số thuế/), {
      target: { value: '0101234567' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect(
      await screen.findByRole('button', { name: 'Chọn khách này' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Vẫn tạo mới' })).toBeTruthy();
    expect(onChosen).not.toHaveBeenCalled();
  });

  it('MST sai định dạng thì báo lỗi và không gọi API', async () => {
    renderButton(writer);
    openDialog();
    fireEvent.change(await screen.findByLabelText(/Tên khách hàng/), {
      target: { value: 'Công ty X' },
    });
    fireEvent.change(screen.getByLabelText(/Mã số thuế/), {
      target: { value: '123' },
    });
    save();
    expect(await screen.findByText(/10 số hoặc 10 số-3 số/)).toBeTruthy();
    expect(mocked.createCustomer).not.toHaveBeenCalled();
  });

  it('lỗi khác của server thì hiện câu lỗi gọn trong hộp', async () => {
    mocked.createCustomer.mockRejectedValue(
      new Error('Bạn không có quyền quản lý khách hàng, cơ hội.'),
    );
    renderButton(writer);
    openDialog();
    fireEvent.change(await screen.findByLabelText(/Tên khách hàng/), {
      target: { value: 'Công ty X' },
    });
    save();
    expect(
      await screen.findByText('Bạn không có quyền quản lý khách hàng, cơ hội.'),
    ).toBeTruthy();
  });
});

describe('Tạo nhanh khách rồi tự chọn vào ô chọn (SaleTargetFields)', () => {
  it('khách mới vào danh sách, được chọn, và dữ liệu form cha giữ nguyên', async () => {
    mocked.listCustomers.mockResolvedValue({
      items: [EXISTING],
      total: 1,
      page: 1,
      limit: 100,
    } as never);
    mocked.listOpportunities.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 100,
    } as never);
    mocked.createCustomer.mockResolvedValue(CREATED);
    const picked: string[] = [];
    function Parent() {
      const [customerId, setCustomerId] = useState('');
      const [note, setNote] = useState('Ghi chú đã gõ');
      return (
        <CrmDataProvider capabilities={writer}>
          <input
            aria-label="Ghi chú"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <SaleTargetFields
            customerId={customerId}
            opportunityId=""
            onCustomerChange={(id) => {
              picked.push(id);
              setCustomerId(id);
            }}
            onOpportunityChange={jest.fn()}
          />
        </CrmDataProvider>
      );
    }
    render(<Parent />);
    await waitFor(() => expect(mocked.listCustomers).toHaveBeenCalled());
    openDialog();
    fireEvent.change(await screen.findByLabelText(/Tên khách hàng/), {
      target: { value: 'Công ty Mới' },
    });
    save();
    await waitFor(() => expect(picked).toEqual(['c-new']));
    await waitFor(() =>
      expect(
        (screen.getByPlaceholderText('Chọn khách hàng') as HTMLInputElement)
          .value,
      ).toBe('Công ty Mới'),
    );
    expect((screen.getByLabelText('Ghi chú') as HTMLInputElement).value).toBe(
      'Ghi chú đã gõ',
    );
  });
});
