/**
 * @jest-environment jsdom
 */
import {
  CRM_NO_CAPABILITIES,
  defaultQuoteLayout,
  type CrmCapabilities,
  type CustomFieldDefinition,
  type PriceListSummary,
  type QuoteDetail,
  type QuoteLayout,
  type QuoteLineColumn,
  type QuoteTemplate,
  type QuoteVersion,
  type SalesOrganization,
  type SalesOrganizationSummary,
} from '@enterprise-platform/contracts-crm';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useState, type ReactNode } from 'react';
import { emptyQuoteLayoutData } from '../quote-layout/quote-layout.data';
import { fixtureCustomer, fixtureDetail, fixtureLine, fixtureSeller, fixtureSellerVersion, fixtureVersion } from '../quote-layout/quote-layout.fixtures';
import { clearTemplateLayoutCache } from '../quote-layout/use-template-layout';
import { clearSalesOrganizationCache } from './use-sales-organizations';
import {
  EMPTY_SELLER_STATE,
  MANUAL_ORGANIZATION,
  sameSeller,
  savedSeller,
  sellerErrors,
  sellerPatch,
  sellerStateFromOrganization,
  withSellerDraft,
} from './quote-seller.model';
import {
  QUOTE_APPROVER_LEFT_TEXT,
  QUOTE_APPROVER_NOTE,
  QUOTE_READ_ONLY_NOTE,
  QuoteEditor,
  TAX_BY_ORDER_HINT,
  openPickerAfterLoad,
} from './quote-editor';
import { VAT_OVERRIDDEN_TAG } from './quote-lines-table';
import { MISSING_SNAPSHOT_NOTE, QuotePreviewPane, previewLayoutChoice } from './quote-preview-pane';
import { GeneralFields, type GeneralState } from './quote-form-parts';
import {
  QuoteActionBar,
  QuoteWorkspace,
  blankQuoteDetail,
  draftedDetail,
  generalPatch,
  sameGeneral,
  savedGeneral,
} from './quote-workspace';
import { CreateQuoteDialog, NewQuoteScreen, QuotesPage, customerOptions, newQuoteHash } from './quotes-page';
import { fixtureTask, fixtureTaskList } from '../tasks/tasks.fixtures';

// --- Mô phỏng ------------------------------------------------------------------------------------------------------

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('../pricing/pricing.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('./quote-workspace.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('../quote-layout/quote-layout.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

jest.mock('antd', () => ({
  // Menu "Thêm thao tác": hiện luôn các mục thành nút để spec bấm thẳng.
  Dropdown: ({
    children,
    menu,
  }: {
    children: ReactNode;
    menu: { items: ({ key: string; label?: ReactNode; type?: string } | null)[]; onClick: (info: { key: string; domEvent: { stopPropagation: () => void } }) => void };
  }) => (
    <>
      {children}
      {menu.items.map((item) =>
        item && item.type !== 'divider' ? (
          <button key={item.key} type="button" onClick={() => menu.onClick({ key: item.key, domEvent: { stopPropagation: () => undefined } })}>
            {item.label}
          </button>
        ) : null,
      )}
    </>
  ),
  Table: ({
    columns,
    dataSource,
    rowKey,
    onRow,
    locale,
  }: {
    columns: { key?: string; dataIndex?: string; render?: (value: unknown, row: unknown, index: number) => unknown }[];
    dataSource: Record<string, unknown>[];
    rowKey: string;
    onRow?: (row: unknown, index: number) => Record<string, unknown>;
    locale?: { emptyText?: string };
  }) => (
    <table>
      <tbody>
        {dataSource.length ? (
          dataSource.map((row, index) => (
            <tr key={String(row[rowKey])} data-row-key={String(row[rowKey])} {...(onRow?.(row, index) ?? {})}>
              {columns.map((column, cell) => (
                <td key={column.key ?? column.dataIndex ?? cell}>
                  {(column.render ? column.render(column.dataIndex ? row[column.dataIndex] : undefined, row, index) : row[column.dataIndex ?? '']) as never}
                </td>
              ))}
            </tr>
          ))
        ) : (
          <tr>
            <td>{locale?.emptyText}</td>
          </tr>
        )}
      </tbody>
    </table>
  ),
}));

const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('@enterprise-platform/shared-ui', () => ({
  SearchableSelect: ({
    options,
    value,
    placeholder,
    clearable,
    onChange,
  }: {
    options: { value: string; label: string }[];
    value: string;
    placeholder?: string;
    clearable?: boolean;
    onChange: (value: string) => void;
  }) => (
    <div data-select-value={value} data-placeholder={placeholder}>
      {options.map((option) => (
        <button key={option.value} type="button" onClick={() => onChange(option.value)}>{`chọn ${option.label}`}</button>
      ))}
      {clearable && value ? (
        <button type="button" onClick={() => onChange('')}>{`bỏ chọn ${placeholder ?? ''}`}</button>
      ) : null}
    </div>
  ),
  Popconfirm: ({ children }: { children: ReactNode }) => <>{children}</>,
  // Ô số thật: gõ "12.500" ra giá trị chuẩn 12500, "8,5" ra 8.5.
  VnNumberInput: jest.requireActual('@enterprise-platform/shared-ui').VnNumberInput,
  formatDateTime: (value: string) => value,
  toast: { success: (...args: unknown[]) => mockToast.success(...args), error: (...args: unknown[]) => mockToast.error(...args) },
}));
jest.mock('@enterprise-platform/shared-ui/date-picker', () => ({
  DatePickerInput: ({ value, onChange, 'aria-label': label }: { value?: string; onChange: (v: string) => void; 'aria-label'?: string }) => (
    <input aria-label={label} value={value ?? ''} onChange={(event) => onChange(event.target.value)} />
  ),
}));

const mockExportMenu = jest.fn();
jest.mock('../quote-layout/export-menu', () => ({
  ExportMenu: (props: { fileName: string; disabled?: boolean }) => {
    mockExportMenu(props);
    return (
      <button type="button" disabled={props.disabled} data-file-name={props.fileName}>
        Xuất
      </button>
    );
  },
}));

// Các khối thu gọn có API riêng, đã có spec riêng: thay bằng khung rỗng.
jest.mock('./business-plan-panel', () => ({ BusinessPlanPanel: () => <div>PAKD</div> }));
jest.mock('./quote-promotions-panel', () => ({ QuotePromotionsPanel: () => <div>Khuyến mãi</div> }));
jest.mock('./quote-document-references', () => ({ QuoteDocumentReferences: () => <div>Tham chiếu tài liệu</div> }));
jest.mock('./quote-compare', () => ({ QuoteCompare: () => <div>So sánh</div> }));
jest.mock('../documents', () => ({ DocumentsPanel: () => <div>Tài liệu</div> }));
jest.mock('./quote-volume-files', () => ({ useQuoteVolumeFiles: () => ({ files: [], refresh: () => undefined }), QuoteVolumeFilesBlock: () => null }));
jest.mock('./quote-form-parts', () => ({
  ...jest.requireActual('./quote-form-parts'),
  FollowersPanel: () => <div>Người theo dõi</div>,
  LinksPanel: () => <div>Đối tượng liên quan</div>,
}));

const mockExcelSettings = jest.fn().mockResolvedValue({ version: 0, templates: [] });
const mockExcelExport = jest.fn().mockResolvedValue(undefined);
jest.mock('./quote-excel-export', () => ({
  exportMappedSheet: (...args: unknown[]) => mockExcelExport(...args),
}));

const mockApi = {
  getQuote: jest.fn(),
  getCustomer: jest.fn(),
  getOpportunity: jest.fn(),
  updateQuoteVersion: jest.fn(),
  quoteAction: jest.fn(),
  addQuoteLines: jest.fn(),
  addQuoteLine: jest.fn(),
  removeQuoteLine: jest.fn(),
  updateQuoteLine: jest.fn(),
  convertQuote: jest.fn(),
  searchCatalog: jest.fn(),
  loadQuoteLinePickerSettings: jest.fn(),
  loadQuotePriceHistory: jest.fn(async () => ({ systemVisibility: 'ANONYMOUS', customer: [], system: [] })),
  listCatalogTradeCategories: jest.fn(),
  listQuoteTemplates: jest.fn(),
  listQuoteTypes: jest.fn(),
  listQuoteCustomFields: jest.fn(),
  generateQuoteCode: jest.fn(),
  getQuoteTemplateLayout: jest.fn(),
  createQuote: jest.fn(),
  listCustomers: jest.fn(),
  listOpportunities: jest.fn(),
  listQuotes: jest.fn(),
  listSalesOrganizations: jest.fn(),
  getSalesOrganization: jest.fn(),
  getMyTasks: jest.fn(),
  deleteQuote: jest.fn(),
  listPriceLists: jest.fn(),
  getMyQuoteSavedFields: jest.fn(),
  saveMyQuoteSavedFields: jest.fn(),
  getMyQuoteSavedColumns: jest.fn(),
  getMyQuoteSavedLayout: jest.fn(),
  saveMyQuoteSavedLayout: jest.fn(),
  saveMyQuoteSavedColumns: jest.fn(),
  getMyQuoteSavedItems: jest.fn(),
  saveMyQuoteSavedItems: jest.fn(),
  listQuoteExtraFieldLabels: jest.fn(),
  loadTestinghubInbound: jest.fn().mockResolvedValue([]),
  loadQuoteApprovalWaiting: jest.fn().mockResolvedValue(null),
  getProcedureDecisionOptions: jest.fn(),
  decideProcedure: jest.fn(),
};
jest.mock('../crm-api', () => ({
  quoteReviews: async () => [],
  getQuoteExcelSettings: () => mockExcelSettings(),
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
  // Nhà máy mock chạy trước khi `mockApi` khởi tạo: chỉ tra hàm lúc gọi.
  ...Object.fromEntries(
    [
      'getQuote', 'getCustomer', 'getOpportunity', 'updateQuoteVersion', 'quoteAction', 'addQuoteLines', 'removeQuoteLine',
      'updateQuoteLine', 'convertQuote', 'searchCatalog', 'listQuoteTemplates', 'listQuoteTypes', 'listQuoteCustomFields',
      'generateQuoteCode', 'getQuoteTemplateLayout', 'createQuote', 'listCustomers', 'listOpportunities', 'listQuotes',
      'listSalesOrganizations', 'getSalesOrganization', 'getMyTasks', 'deleteQuote', 'loadQuoteLinePickerSettings', 'listCatalogTradeCategories',
      'listPriceLists', 'getMyQuoteSavedFields', 'saveMyQuoteSavedFields', 'listQuoteExtraFieldLabels', 'addQuoteLine',
      'getMyQuoteSavedColumns', 'saveMyQuoteSavedColumns', 'getMyQuoteSavedLayout', 'saveMyQuoteSavedLayout', 'getMyQuoteSavedItems', 'saveMyQuoteSavedItems',
      'loadTestinghubInbound', 'loadQuoteApprovalWaiting', 'loadQuotePriceHistory', 'getProcedureDecisionOptions', 'decideProcedure',
    ].map((name) => [name, (...args: unknown[]) => mockApi[name as keyof typeof mockApi](...args)]),
  ),
}));

const WRITER: CrmCapabilities = { ...CRM_NO_CAPABILITIES, canRead: true, canWriteQuote: true, canDeleteQuote: true } as CrmCapabilities;
const READER: CrmCapabilities = { ...CRM_NO_CAPABILITIES, canRead: true } as CrmCapabilities;
let mockCrm = { capabilities: WRITER, people: [{ userId: 'u1', displayName: 'Nguyễn Văn An' }], currentUserId: 'u9' };
jest.mock('../crm-context', () => ({
  ...jest.requireActual('../crm-context'),
  useCrm: () => mockCrm,
}));

// --- Dữ liệu ---------------------------------------------------------------------------------------------------------

const titled = (text: string, extra: QuoteLayout['blocks'] = []): QuoteLayout => {
  const base = defaultQuoteLayout();
  return { ...base, blocks: [...base.blocks.map((block) => (block.type === 'title' ? { ...block, text } : block)), ...extra] };
};
const template = (id: string, patch: Partial<QuoteTemplate> = {}): QuoteTemplate => ({
  id,
  name: `Mẫu ${id}`,
  discountMode: 'LINE',
  taxMode: 'LINE',
  description: null,
  active: true,
  isDefault: false,
  sortOrder: 0,
  hasLayout: true,
  ...patch,
});
const TEMPLATES = [template('t1', { isDefault: true }), template('t2', { discountMode: 'ORDER', hasLayout: true }), template('t3', { hasLayout: false })];
const layoutFor = (id: string) => Promise.resolve({ layout: titled(`TIÊU ĐỀ ${id}`), updatedAt: null, updatedBy: null });

const sent = (patch: Partial<QuoteVersion> = {}) => fixtureVersion({ versionNo: 2, status: 'SENT', sentAt: '2026-11-02T00:00:00.000Z', ...patch });

const priceList = (id: string, patch: Partial<PriceListSummary> = {}): PriceListSummary => ({
  id,
  code: id.toUpperCase(),
  name: `Bảng giá ${id}`,
  listType: 'DERIVED',
  ratioPercent: 100,
  isStandard: false,
  currency: 'VND',
  validFrom: '2026-01-01',
  validTo: null,
  status: 'ACTIVE',
  note: null,
  itemCount: 3,
  usageCount: 0,
  updatedAt: '2026-01-01T00:00:00Z',
  ...patch,
});
const PRICE_LISTS: PriceListSummary[] = [
  priceList('pl-md', { code: 'BG-MAC-DINH', name: 'Bảng giá mặc định', listType: 'DEFAULT', ratioPercent: null }),
  priceList('pl-105', { code: 'BG-105', name: 'Bảng giá 105', ratioPercent: 105 }),
  priceList('pl-off', { code: 'BG-TAT', name: 'Bảng giá đã tắt', status: 'INACTIVE' }),
  priceList('pl-old', { code: 'BG-CU', name: 'Bảng giá hết hạn', validTo: '2026-06-30' }),
];

function stubLookups(fields: CustomFieldDefinition[] = []) {
  mockApi.listQuoteTemplates.mockResolvedValue(TEMPLATES);
  mockApi.listQuoteTypes.mockResolvedValue([{ id: 'qt1', name: 'Thiết bị', description: null, active: true, isDefault: true, sortOrder: 0 }]);
  mockApi.listQuoteCustomFields.mockResolvedValue(fields);
}

beforeEach(() => {
  jest.clearAllMocks();
  clearTemplateLayoutCache();
  clearSalesOrganizationCache();
  mockCrm = { capabilities: WRITER, people: [{ userId: 'u1', displayName: 'Nguyễn Văn An' }], currentUserId: 'u9' };
  stubLookups();
  mockApi.getQuoteTemplateLayout.mockImplementation(layoutFor);
  mockApi.getCustomer.mockResolvedValue(fixtureCustomer());
  mockApi.searchCatalog.mockResolvedValue({ items: [], nextCursor: null });
  mockApi.loadQuoteLinePickerSettings.mockResolvedValue({ columns: ['name', 'unit'] });
  mockApi.listCatalogTradeCategories.mockResolvedValue(['Thiết bị điện']);
  mockApi.listCustomers.mockResolvedValue({ items: [] });
  mockApi.listOpportunities.mockResolvedValue({ items: [] });
  mockApi.listSalesOrganizations.mockResolvedValue([]);
  mockApi.listPriceLists.mockResolvedValue(PRICE_LISTS);
  mockApi.getMyQuoteSavedFields.mockResolvedValue({ fields: [], updatedAt: null });
  mockApi.saveMyQuoteSavedFields.mockResolvedValue({ fields: [], updatedAt: null });
  mockApi.getMyQuoteSavedColumns.mockResolvedValue({ columns: [], updatedAt: null });
  mockApi.saveMyQuoteSavedColumns.mockImplementation(async (body: { columns: unknown[] }) => ({ columns: body.columns, updatedAt: null }));
  mockApi.getMyQuoteSavedLayout.mockResolvedValue({ items: [], updatedAt: null });
  mockApi.saveMyQuoteSavedLayout.mockImplementation(async (body: { items: unknown[] }) => ({ items: body.items, updatedAt: null }));
  mockApi.getMyQuoteSavedItems.mockResolvedValue({ items: [], updatedAt: null });
  mockApi.saveMyQuoteSavedItems.mockImplementation(async (body: { items: unknown[] }) => ({ items: body.items, updatedAt: null }));
  mockApi.listQuoteExtraFieldLabels.mockResolvedValue(['Bảo hành']);
});

const title = () => document.querySelector('[data-block-type="title"]')?.textContent ?? '';

// --- Hàm thuần -------------------------------------------------------------------------------------------------------

const afterColumnValue = (panel: HTMLElement) =>
  (within(panel).getByText('Chèn sau').closest('label')?.querySelector('[data-select-value]') as HTMLElement | null)?.getAttribute('data-select-value');

/** Đồng ý ở hộp xác nhận vừa mở. */
const agree = () => fireEvent.click(screen.getByRole('button', { name: /^Đồng ý/ }));

describe('previewLayoutChoice (P3C4-03)', () => {
  const snapshot = titled('BẢN CHỤP');

  it.each(['DRAFT', 'PENDING', 'APPROVED', 'REJECTED'] as const)('TC-QW-04, TC-QW-05: %s dùng bố cục hiện tại của mẫu', (status) => {
    expect(previewLayoutChoice(fixtureVersion({ status, layoutSnapshot: snapshot }))).toEqual({ snapshot: null, missingSnapshot: false });
  });

  it.each(['SENT', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'SUPERSEDED'] as const)('TC-QW-05: %s có bản chụp thì dùng bản chụp', (status) => {
    expect(previewLayoutChoice(sent({ status, layoutSnapshot: snapshot }))).toEqual({ snapshot, missingSnapshot: false });
  });

  it('TC-QW-08: đã gửi mà không có bản chụp thì dùng mẫu hiện tại và ghi chú', () => {
    expect(previewLayoutChoice(sent({ layoutSnapshot: null }))).toEqual({ snapshot: null, missingSnapshot: true });
  });

  it('phiên bản thay thế chưa từng gửi: không ghi chú; báo giá mới: bố cục mẫu', () => {
    expect(previewLayoutChoice(fixtureVersion({ status: 'SUPERSEDED', sentAt: null }))).toEqual({ snapshot: null, missingSnapshot: false });
    expect(previewLayoutChoice(undefined)).toEqual({ snapshot: null, missingSnapshot: false });
  });
});

describe('thông tin chung đang sửa', () => {
  it('savedGeneral, sameGeneral, generalPatch ánh xạ như hộp thoại cập nhật thông tin', () => {
    const detail = fixtureDetail();
    const saved = savedGeneral(detail);
    expect(saved).toEqual({ code: 'BG2600001', name: 'Báo giá bơm', quoteDate: '2026-11-01', validUntil: '2026-12-01', templateId: 't1', typeId: 'qt1' });
    expect(sameGeneral(saved, { ...saved })).toBe(true);
    expect(sameGeneral(saved, { ...saved, name: 'Khác' })).toBe(false);
    expect(generalPatch(detail, { ...saved, name: ' Tên mới ', validUntil: '' })).toEqual({
      revision: 3,
      code: undefined,
      quoteName: 'Tên mới',
      quoteDate: '2026-11-01',
      templateId: 't1',
      quoteTypeId: 'qt1',
      validUntil: null,
    });
    expect(generalPatch(detail, { ...saved, code: 'BG-MOI' }).code).toBe('BG-MOI');
  });

  it('draftedDetail: thông tin đang nhập đè lên bản lưu, tiền giữ theo lần tính gần nhất', () => {
    const detail = fixtureDetail();
    const next = draftedDetail(detail, { ...savedGeneral(detail), code: 'BG-MOI', templateId: 't2' }, { templates: TEMPLATES, types: [] });
    expect(next.code).toBe('BG-MOI');
    expect(next.version.form.templateId).toBe('t2');
    expect(next.version.form.templateName).toBe('Mẫu t2');
    expect(next.version.form.discountMode).toBe('LINE');
    expect(next.version.totals).toBe(detail.version.totals);
  });

  it('blankQuoteDetail: báo giá chưa lưu không có dòng, tiền 0, bỏ trường tuỳ biến trống', () => {
    const detail = blankQuoteDetail({
      general: { code: '', name: 'Mới', quoteDate: '', validUntil: '2026-12-31', templateId: 't2', typeId: '' },
      note: ' Ghi chú ',
      customFields: { a: 'x', b: null },
      customer: { id: 'c1', code: 'KH01', name: 'Công ty A' },
      ownerUserId: 'u1',
      templates: TEMPLATES,
      types: [],
      today: '2026-11-06T00:00:00.000Z',
    });
    expect(detail.version.lines).toEqual([]);
    expect(detail.version.totals.totalAmount).toBe(0);
    expect(detail.version.form.discountMode).toBe('ORDER');
    expect(detail.version.form.customFields).toEqual({ a: 'x' });
    expect(detail.version.note).toBe('Ghi chú');
    expect(detail.customerName).toBe('Công ty A');
  });

  it('newQuoteHash: điền sẵn khách hoặc dự án', () => {
    expect(newQuoteHash()).toBe('new');
    expect(newQuoteHash({ customerId: 'c1' })).toBe('new?customerId=c1');
    expect(newQuoteHash({ opportunityId: 'o1', customerId: 'c1' })).toBe('new?opportunityId=o1');
  });

  it('TC-QW-29: lựa chọn khách có mã ở phần mô tả để gõ mã cũng tìm ra', () => {
    expect(customerOptions([{ id: 'c1', name: 'QA Công ty TNHH Khách hàng 01', code: 'QA-CRM-KH01' }])).toEqual([
      { value: 'c1', label: 'QA Công ty TNHH Khách hàng 01', description: 'QA-CRM-KH01' },
    ]);
  });
});

// --- Khung xem trước -----------------------------------------------------------------------------------------------

describe('QuotePreviewPane (P3C4-03, P3C4-07)', () => {
  const data = emptyQuoteLayoutData();

  it('TC-QW-05, TC-QW-31, TC-QW-32: đã gửi có bản chụp thì dựng và xuất đúng bản chụp, không tải mẫu', () => {
    const snapshot = titled('BẢN CHỤP LÚC GỬI');
    render(<QuotePreviewPane choice={previewLayoutChoice(sent({ layoutSnapshot: snapshot }))} templateId="t1" data={data} fileName="BG2600001_v2" />);
    expect(title()).toContain('BẢN CHỤP LÚC GỬI');
    expect(screen.getByText('Bản chụp lúc gửi khách')).toBeTruthy();
    expect(mockApi.getQuoteTemplateLayout).not.toHaveBeenCalled();
    expect(mockExportMenu).toHaveBeenLastCalledWith(expect.objectContaining({ layout: snapshot, fileName: 'BG2600001_v2', disabled: false }));
  });

  it('TC-QW-04, TC-QW-08: bố cục hiện tại của mẫu; đã gửi mà không có bản chụp thì có ghi chú', async () => {
    render(<QuotePreviewPane choice={previewLayoutChoice(sent())} templateId="t1" templateName="Mẫu t1" data={data} fileName="f" />);
    expect(screen.getByRole('status').textContent).toBe('Đang tải mẫu…');
    expect(screen.getByText('Xuất').hasAttribute('disabled')).toBe(true);
    await waitFor(() => expect(title()).toContain('TIÊU ĐỀ t1'));
    expect(screen.getByText(MISSING_SNAPSHOT_NOTE)).toBeTruthy();
    expect(screen.getByText('Mẫu: Mẫu t1')).toBeTruthy();
    expect(mockExportMenu).toHaveBeenLastCalledWith(expect.objectContaining({ layout: expect.objectContaining({ blocks: expect.any(Array) }), disabled: false }));
  });

  it('TC-QW-06: mẫu chưa có bố cục thì dựng bố cục mặc định, không lỗi', () => {
    render(<QuotePreviewPane choice={previewLayoutChoice(undefined)} templateId="t3" templateHasLayout={false} data={data} fileName="f" />);
    expect(title()).toContain('BÁO GIÁ');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mockApi.getQuoteTemplateLayout).not.toHaveBeenCalled();
  });

  it('TC-QW-07: lỗi tải thì báo lỗi, vẫn dựng bố cục mặc định; Thử lại thì hiện bố cục đúng', async () => {
    mockApi.getQuoteTemplateLayout.mockRejectedValueOnce({ status: 500 });
    render(<QuotePreviewPane choice={previewLayoutChoice(undefined)} templateId="t1" data={data} fileName="f" />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Không tải được mẫu. Thử lại.');
    expect(title()).toContain('BÁO GIÁ');
    fireEvent.click(within(alert).getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(title()).toContain('TIÊU ĐỀ t1'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('TC-QW-09: đổi mẫu thì xem trước đổi theo bố cục mẫu mới', async () => {
    const { rerender } = render(<QuotePreviewPane choice={previewLayoutChoice(undefined)} templateId="t1" data={data} fileName="f" />);
    await waitFor(() => expect(title()).toContain('TIÊU ĐỀ t1'));
    rerender(<QuotePreviewPane choice={previewLayoutChoice(undefined)} templateId="t2" data={data} fileName="f" />);
    await waitFor(() => expect(title()).toContain('TIÊU ĐỀ t2'));
  });
});

// --- Khung 2 cột và nút ----------------------------------------------------------------------------------------------

describe('QuoteWorkspace (P3C4-02)', () => {
  it('TC-QW-01: màn rộng có 2 cột và thanh nút dưới xem trước, không có tab', () => {
    render(<QuoteWorkspace left={<p>Nhập</p>} preview={<p>Xem</p>} actions={<button type="button">Lưu</button>} />);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByTestId('quote-workspace-left').hidden).toBe(false);
    expect(screen.getByTestId('quote-workspace-right').hidden).toBe(false);
    expect(within(screen.getByTestId('quote-workspace-right')).getByRole('toolbar').className).not.toContain('actionBarFixed');
  });

  it('TC-QW-02: màn hẹp có hai tab "Nhập liệu" và "Xem trước", nút ở thanh dưới cố định', () => {
    render(<QuoteWorkspace narrow left={<p>Nhập</p>} preview={<p>Xem</p>} actions={<button type="button">Lưu</button>} />);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Nhập liệu', 'Xem trước']);
    expect(screen.getByTestId('quote-workspace-right').hidden).toBe(true);
    expect(screen.getByRole('toolbar').className).toContain('actionBarFixed');
    fireEvent.click(screen.getByRole('tab', { name: 'Xem trước' }));
    expect(screen.getByTestId('quote-workspace-left').hidden).toBe(true);
    expect(screen.getByTestId('quote-workspace-right').hidden).toBe(false);
    expect(screen.getByText('Nhập')).toBeTruthy();
  });

  it('TC-QW-02: CSS không để `display` của cột đè thuộc tính `hidden` (jsdom không tính CSS nên kiểm luật trong file)', () => {
    const scss = readFileSync(join(__dirname, 'quote-workspace.module.scss'), 'utf8');
    expect(scss).toMatch(/\.left\[hidden\],\s*\.right\[hidden\]\s*\{\s*display:\s*none;/);
  });

  it('TC-QW-29: gõ ô khác trong lúc "Sinh lại" đang chờ mã: không mất phần vừa gõ', async () => {
    let resolveCode: (value: { code: string }) => void = () => undefined;
    mockApi.generateQuoteCode.mockReturnValueOnce(new Promise((resolve) => (resolveCode = resolve)));
    function Harness() {
      const [general, setGeneral] = useState<GeneralState>({ code: '', name: 'Tên cũ', quoteDate: '', validUntil: '', templateId: '', typeId: '' });
      return <GeneralFields value={general} onChange={setGeneral} templates={[]} types={[]} codeEditable generateCode />;
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Sinh lại' }));
    fireEvent.change(screen.getByDisplayValue('Tên cũ'), { target: { value: 'Tên mới' } });
    await act(async () => resolveCode({ code: 'BG2600999' }));
    expect((screen.getByLabelText('Mã báo giá') as HTMLInputElement).value).toBe('BG2600999');
    expect(screen.getByDisplayValue('Tên mới')).toBeTruthy();
  });

  it('người chỉ đọc: không có thanh nút', () => {
    render(<QuoteWorkspace left={<p>Nhập</p>} preview={<p>Xem</p>} />);
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('tóm tắt trạng thái nằm đầu thanh nút dưới xem trước; người chỉ đọc vẫn thấy tóm tắt', () => {
    const { unmount } = render(<QuoteWorkspace left={<p>Nhập</p>} preview={<p>Xem</p>} actions={<button type="button">Lưu</button>} summary={<span>BG1 · Nháp · Phiên bản 2</span>} />);
    const bar = screen.getByRole('toolbar', { name: 'Thao tác báo giá' });
    expect(within(bar).getByRole('group', { name: 'Tình trạng báo giá' }).textContent).toBe('BG1 · Nháp · Phiên bản 2');
    expect(within(screen.getByTestId('quote-workspace-right')).getByText('BG1 · Nháp · Phiên bản 2')).toBeTruthy();
    unmount();
    render(<QuoteWorkspace left={<p>Nhập</p>} preview={<p>Xem</p>} summary={<span>BG1 · Đã gửi</span>} />);
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(screen.getByRole('group', { name: 'Tình trạng báo giá' }).textContent).toBe('BG1 · Đã gửi');
  });
});

describe('QuoteActionBar (P3C4-05)', () => {
  const props = () => ({
    dirty: false,
    busy: false,
    canSave: false,
    canSubmit: true,
    canSend: false,
    onCancel: jest.fn(),
    onSave: jest.fn(),
    onSubmit: jest.fn(),
    onSend: jest.fn(),
  });

  it('TC-QW-23: không có thay đổi thì Huỷ tắt; có thay đổi thì hỏi trước khi bỏ', () => {
    const base = props();
    const { rerender } = render(<QuoteActionBar {...base} />);
    expect((screen.getByRole('button', { name: 'Huỷ' }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<QuoteActionBar {...base} dirty canSave />);
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    const dialog = screen.getByRole('dialog', { name: 'Bỏ các thay đổi chưa lưu?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ở lại' }));
    expect(base.onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ thay đổi' }));
    expect(base.onCancel).toHaveBeenCalledTimes(1);
  });

  it('TC-QW-21: nút bật tắt theo can*, đang bận thì tắt hết', () => {
    const base = props();
    const { rerender } = render(<QuoteActionBar {...base} />);
    const enabled = () => ['Huỷ', 'Lưu', 'Trình duyệt', 'Đã gửi khách'].filter((name) => !(screen.getByRole('button', { name }) as HTMLButtonElement).disabled);
    expect(enabled()).toEqual(['Trình duyệt']);
    rerender(<QuoteActionBar {...base} canSubmit={false} canSend />);
    expect(enabled()).toEqual(['Đã gửi khách']);
    rerender(<QuoteActionBar {...base} busy canSend dirty canSave />);
    expect(enabled()).toEqual([]);
  });
});

// --- Màn báo giá (tích hợp) ------------------------------------------------------------------------------------------

function renderEditor(detail: QuoteDetail) {
  mockApi.getQuote.mockResolvedValue(detail);
  return render(<QuoteEditor quoteId={detail.id} onBack={jest.fn()} onOpenCustomer={jest.fn()} onOpenOpportunity={jest.fn()} />);
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('QuoteEditor 2 cột (P3C4-02 đến P3C4-05)', () => {
  it('Sales xem thử giảm cả hai cột, không sửa nháp trước khi xác nhận', async () => {
    mockCrm = { ...mockCrm, currentUserId: 'u1' };
    const line = fixtureLine({ id: 'line', materialName: 'Cáp M70', quantity: 100, unitPrice: 260000 });
    renderEditor(
      fixtureDetail(
        fixtureVersion({ lines: [line], priceParts: { line: { material: 235000, labor: 25000, origin: 'Việt Nam' } } }),
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa hàng loạt' }));
    fireEvent.change(screen.getByLabelText('Giảm (%)'), { target: { value: '5' } });
    fireEvent.click(button('Tính thử trên tất cả'));
    expect(screen.getByDisplayValue('223250')).toBeTruthy();
    expect(screen.getByDisplayValue('23750')).toBeTruthy();
    expect(button('Áp dụng 1 dòng').disabled).toBe(false);
    fireEvent.click(button('Đặt lại'));
    expect(button('Áp dụng 0 dòng').disabled).toBe(true);
  });

  it('một mẫu đang dùng thì xuất thẳng đúng mẫu, không có ô chọn mẫu thường trực', async () => {
    const poso = { id: 'poso', name: 'Mẫu riêng POSO', isDefault: true, active: true };
    mockExcelSettings.mockResolvedValueOnce({ version: 7, templates: [poso, { ...poso, id: 'old', active: false }] });
    mockCrm = { ...mockCrm, currentUserId: 'u1' };
    const detail = fixtureDetail(fixtureVersion({ status: 'SENT', lines: [fixtureLine()] }));
    renderEditor(detail);
    await waitFor(() => expect(button('Xuất Excel chi tiết').disabled).toBe(false));
    const group = screen.getByRole('region', { name: 'Excel và hỗ trợ Sales' });
    expect(group.querySelector('input, [data-select-value]')).toBeNull();
    expect(button('Xuất Excel chi tiết').title).toContain(poso.name);
    fireEvent.click(button('Xuất Excel chi tiết'));
    await waitFor(() => expect(mockExcelExport).toHaveBeenCalledWith(expect.objectContaining({ id: detail.id }), poso));
  });

  it('nhiều mẫu thì menu xuất chỉ có mẫu đang dùng, chọn mẫu khác cho đúng lần tải này', async () => {
    const other = { id: 'other', name: 'Mẫu dịch vụ', active: true };
    const poso = { id: 'poso', name: 'Mẫu POSO', active: true, isDefault: true };
    mockExcelSettings.mockResolvedValueOnce({ version: 2, templates: [other, poso, { id: 'off', name: 'Mẫu đã tắt', active: false }] });
    mockCrm = { ...mockCrm, currentUserId: 'u1' };
    renderEditor(fixtureDetail(fixtureVersion({ lines: [fixtureLine()] })));
    await waitFor(() => expect(button('Xuất Excel chi tiết').getAttribute('aria-haspopup')).toBe('menu'));
    expect(button('Mẫu POSO · Mặc định')).toBeTruthy();
    expect(screen.queryByText('Mẫu đã tắt')).toBeNull();
    fireEvent.click(button('Mẫu dịch vụ'));
    await waitFor(() => expect(mockExcelExport).toHaveBeenCalledWith(expect.anything(), other));
  });

  it('Sales có thể nhập Excel cho nháp trống và nhận tệp ở bản đã gửi', async () => {
    mockCrm = { ...mockCrm, currentUserId: 'u1' };
    const first = renderEditor(fixtureDetail(fixtureVersion({ lines: [] })));
    await waitFor(() => expect(button('Nhập Excel').disabled).toBe(false));
    // Nút nằm ở khối dòng hàng, cạnh "Thêm dòng", và bảng trống nhắc thêm cách nhập từ tệp.
    const lines = screen.getByLabelText('Dòng báo giá');
    expect(within(lines).getByRole('button', { name: 'Nhập Excel' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Excel và hỗ trợ Sales' })).queryByRole('button', { name: 'Nhập Excel' })).toBeNull();
    expect(await screen.findByText('Chọn từ danh mục, gõ tay, hoặc nhập từ tệp Excel.')).toBeTruthy();
    fireEvent.click(button('Nhập Excel'));
    expect(screen.getByRole('dialog', { name: 'Nhập báo giá Excel' })).toBeTruthy();
    first.unmount();
    renderEditor(fixtureDetail(fixtureVersion({ status: 'SENT', lines: [fixtureLine()] })));
    await waitFor(() => expect(button('Nhận phản hồi Excel').disabled).toBe(false));
    fireEvent.click(button('Nhận phản hồi Excel'));
    expect(screen.getByLabelText('Chọn tệp Excel')).toBeTruthy();
    expect(button('Lưu và tạo nháp mới').disabled).toBe(true);
  });

  it('Sales ghép cột tạm thời, xác nhận nguồn và chênh lệch thành tiền trước khi nhận mã mới', async () => {
    mockCrm = { ...mockCrm, currentUserId: 'u1' };
    const line = fixtureLine({ materialCode: '001', materialName: 'Cáp điện', unit: 'm', quantity: 3, unitPrice: 100, lineAmount: 300 });
    renderEditor(fixtureDetail(fixtureVersion({ status: 'SENT', lines: [line] })));
    await waitFor(() => expect(button('Nhận phản hồi Excel').disabled).toBe(false));
    fireEvent.click(button('Nhận phản hồi Excel'));
    const x = await import('xlsx');
    const book = x.utils.book_new();
    x.utils.book_append_sheet(book, x.utils.aoa_to_sheet([
      ['Mã hàng', 'Mô tả', 'Đơn giá', 'SL', 'ĐVT', 'Thành tiền'],
      ['002', 'Cáp điện', 100, 3, 'm', 280],
    ]), 'Thiết bị');
    const data = x.write(book, { type: 'array', bookType: 'xlsx' });
    const file = { name: 'phan-hoi.xlsx', size: data.byteLength, arrayBuffer: async () => data };
    fireEvent.change(screen.getByLabelText('Chọn tệp Excel'), { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Ghép cột cho riêng tệp này' }));
    fireEvent.click(button('Đọc theo cột đã chọn'));
    expect(screen.getByText('Thay đổi mã vật tư')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Nhận mã trên báo giá'));
    fireEvent.click(screen.getByLabelText(/Tệp thiếu mã/));
    expect(button('Lưu và tạo nháp mới').disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/Tôi xác nhận CRM tính lại/));
    expect(button('Lưu và tạo nháp mới').disabled).toBe(false);
  });

  it('quản lý thấy trao đổi nội bộ, không sửa hàng loạt trên báo giá của Sales', async () => {
    mockCrm = { ...mockCrm, capabilities: { ...WRITER, canApproveQuote: true, canWriteQuote: false }, currentUserId: 'u2' };
    renderEditor(fixtureDetail(fixtureVersion({ lines: [fixtureLine()] })));
    fireEvent.click(await screen.findByRole('button', { name: 'Trao đổi nội bộ' }));
    expect(screen.queryByRole('button', { name: 'Sửa hàng loạt' })).toBeNull();
    expect(button('Gửi đề xuất cho Sales').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Trao đổi'), { target: { value: 'Khách còn vướng giá cáp' } });
    expect(button('Gửi đề xuất cho Sales').disabled).toBe(false);
  });

  it('xoá báo giá: người phụ trách thấy nút, hỏi lại, xoá xong về danh sách; người khác không thấy nút', async () => {
    mockCrm = { ...mockCrm, currentUserId: 'u1' };
    mockApi.deleteQuote.mockResolvedValue(undefined);
    const single = fixtureDetail(fixtureVersion(), { versions: [{ versionNo: 1, status: 'DRAFT', totalAmount: 0, createdAt: '2026-11-01T00:00:00Z' }] as QuoteDetail['versions'] });
    mockApi.getQuote.mockResolvedValue(single);
    const onBack = jest.fn();
    const { unmount } = render(<QuoteEditor quoteId="q1" onBack={onBack} onOpenCustomer={jest.fn()} onOpenOpportunity={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Xoá báo giá' }));
    const dialog = screen.getByRole('dialog', { name: /Xoá báo giá/ });
    expect(dialog.textContent).toContain('không khôi phục được');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xoá báo giá' }));
    await waitFor(() => expect(onBack).toHaveBeenCalled());
    expect(mockApi.deleteQuote).toHaveBeenCalledWith('q1');
    unmount();
    mockCrm = { ...mockCrm, currentUserId: 'u9' };
    renderEditor(single);
    await screen.findByText('Thông tin chung');
    expect(screen.queryByRole('button', { name: 'Xoá báo giá' })).toBeNull();
  });

  it('UI-02/03: hoàn tác phản hồi của khách: bắt buộc lý do, quá hạn thì cảnh báo; đã chuyển hợp đồng thì không có nút', async () => {
    const accepted = (extra: Partial<QuoteDetail> = {}) =>
      fixtureDetail(fixtureVersion({ status: 'ACCEPTED', revision: 7, validUntil: '2020-01-01' }), { status: 'ACCEPTED', ...extra });
    mockApi.quoteAction.mockResolvedValue(fixtureDetail(fixtureVersion({ status: 'SENT', revision: 8 }), { status: 'SENT' }));
    const { unmount } = renderEditor(accepted());
    fireEvent.click(await screen.findByRole('button', { name: 'Hoàn tác phản hồi của khách' }));
    const dialog = screen.getByRole('dialog', { name: /Hoàn tác phản hồi của khách/ });
    expect(dialog.textContent).toContain('đã quá hạn hiệu lực');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hoàn tác' }));
    expect(dialog.textContent).toContain('Vui lòng ghi lý do.');
    expect(mockApi.quoteAction).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Bấm nhầm' } });
    expect(dialog.textContent).not.toContain('Vui lòng ghi lý do.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hoàn tác' }));
    await waitFor(() => expect(mockApi.quoteAction).toHaveBeenCalledWith('q1', 1, 'reopen', { revision: 7, reason: 'Bấm nhầm' }));
    unmount();
    renderEditor(accepted({ convertedAt: '2026-12-01T00:00:00Z' }));
    await screen.findByText('Thông tin chung');
    expect(screen.queryByRole('button', { name: 'Hoàn tác phản hồi của khách' })).toBeNull();
  });

  it('TC-QW-01: trái có Thông tin chung, Dòng hàng, các tab thông tin thêm; phải có Xem trước và 4 nút', async () => {
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    const left = screen.getByTestId('quote-workspace-left');
    expect(within(left).getByRole('region', { name: 'Dòng báo giá' })).toBeTruthy();
    const tabs = within(within(left).getByRole('tablist', { name: 'Thông tin thêm của báo giá' })).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent?.replace(/\d+$/, ''))).toEqual(['Phương án kinh doanh', 'Khuyến mãi', 'Tài liệu', 'Liên quan', 'Lịch sử']);
    // Tab mặc định là PAKD; đổi tab thì khung nội dung đổi theo.
    expect(within(left).getByRole('tabpanel').getAttribute('aria-label')).toBe('Phương án kinh doanh');
    fireEvent.click(within(left).getByRole('tab', { name: /^Lịch sử/ }));
    expect(within(left).getByRole('tabpanel').getAttribute('aria-label')).toBe('Lịch sử');
    expect(within(left).getByRole('region', { name: 'Lịch sử duyệt' })).toBeTruthy();
    // Đầu trang: mã, trạng thái, thanh tiến độ 4 bước.
    expect(screen.getByRole('list', { name: 'Tiến độ phiên bản 1' }).querySelectorAll('li')).toHaveLength(4);
    const right = screen.getByTestId('quote-workspace-right');
    expect(within(right).getByRole('region', { name: 'Xem trước báo giá' })).toBeTruthy();
    expect(within(right).getAllByRole('button').map((item) => item.textContent?.trim())).toEqual(expect.arrayContaining(['Huỷ', 'Lưu', 'Trình duyệt', 'Đã gửi khách']));
    await waitFor(() => expect(title()).toContain('TIÊU ĐỀ t1'));
    expect(mockExportMenu).toHaveBeenLastCalledWith(expect.objectContaining({ fileName: 'BG2600001_v1' }));
    // Không lộ giá vốn, lợi nhuận trong xem trước.
    expect(within(right).queryByText(/Giá vốn|Lợi nhuận/)).toBeNull();
  });

  it('TC-QW-09: đổi mẫu chưa lưu thì xem trước đổi ngay; Lưu gửi mẫu mới', async () => {
    const saved = fixtureDetail(fixtureVersion({ revision: 4 }));
    mockApi.updateQuoteVersion.mockResolvedValue(saved);
    renderEditor(fixtureDetail());
    await waitFor(() => expect(title()).toContain('TIÊU ĐỀ t1'));
    // Ô chọn mẫu nằm ở đầu khung xem trước (cạnh Xuất), không còn ở cột trái.
    const preview = screen.getByRole('region', { name: 'Xem trước báo giá' });
    expect(within(screen.getByTestId('quote-workspace-left')).queryByRole('button', { name: 'chọn Mẫu t2' })).toBeNull();
    expect(within(preview).getByText('Mẫu')).toBeTruthy();
    fireEvent.click(within(preview).getByRole('button', { name: 'chọn Mẫu t2' }));
    await waitFor(() => expect(title()).toContain('TIÊU ĐỀ t2'));
    expect(mockApi.updateQuoteVersion).not.toHaveBeenCalled();
    fireEvent.click(button('Lưu'));
    await waitFor(() => expect(mockApi.updateQuoteVersion).toHaveBeenCalledWith('q1', 1, expect.objectContaining({ revision: 3, templateId: 't2' })));
    expect(mockToast.success).toHaveBeenCalledWith('Đã lưu báo giá.');
  });

  it('Cập nhật thông tin báo giá ngay trên trang: thu gọn mặc định, mở ra nhập ghi chú, phí vận chuyển; lưu bằng nút Lưu, không còn hộp thoại', async () => {
    const saved = fixtureDetail(fixtureVersion({ revision: 4 }));
    mockApi.updateQuoteVersion.mockResolvedValue(saved);
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    const block = screen.getByRole('region', { name: 'Cập nhật thông tin báo giá' });
    const toggle = within(block).getByRole('button', { name: /Cập nhật thông tin báo giá/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(block).queryByLabelText(/^Ghi chú/)).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.change(within(block).getByLabelText(/^Ghi chú/), { target: { value: 'Giao trong 10 ngày' } });
    fireEvent.change(within(block).getByLabelText(/^Phí vận chuyển thu khách/), { target: { value: '200000' } });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button('Lưu'));
    await waitFor(() =>
      expect(mockApi.updateQuoteVersion).toHaveBeenCalledWith(
        'q1',
        1,
        expect.objectContaining({ note: 'Giao trong 10 ngày', shipping: expect.objectContaining({ amount: 200000 }) }),
      ),
    );
    // Thu gọn lại được.
    fireEvent.click(toggle);
    expect(within(block).queryByLabelText(/^Ghi chú/)).toBeNull();
  });

  it('TC-QW-10: xem trước cập nhật sau khi ngừng gõ khoảng 300 ms', async () => {
    renderEditor(fixtureDetail());
    await waitFor(() => expect(title()).toContain('Số: BG2600001'));
    jest.useFakeTimers();
    try {
      fireEvent.change(screen.getByLabelText('Mã báo giá'), { target: { value: 'BG-M' } });
      fireEvent.change(screen.getByLabelText('Mã báo giá'), { target: { value: 'BG-MOI' } });
      act(() => jest.advanceTimersByTime(200));
      expect(title()).toContain('Số: BG2600001');
      act(() => jest.advanceTimersByTime(150));
      expect(title()).toContain('Số: BG-MOI');
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-QW-19, TC-QW-23: Lưu chỉ bật khi có thay đổi; Huỷ hỏi rồi đưa form về giá trị đã lưu', async () => {
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    expect(button('Lưu').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Mã báo giá'), { target: { value: 'BG-MOI' } });
    expect(button('Lưu').disabled).toBe(false);
    fireEvent.click(button('Huỷ'));
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ thay đổi' }));
    expect((screen.getByLabelText('Mã báo giá') as HTMLInputElement).value).toBe('BG2600001');
    expect(button('Lưu').disabled).toBe(true);
  });

  it('TC-QW-20: Trình duyệt khi có thay đổi thì lưu trước rồi gửi duyệt với revision mới', async () => {
    const saved = fixtureDetail(fixtureVersion({ revision: 4 }));
    mockApi.updateQuoteVersion.mockResolvedValue(saved);
    mockApi.quoteAction.mockResolvedValue(fixtureDetail(fixtureVersion({ revision: 5, status: 'PENDING' })));
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    fireEvent.change(screen.getByLabelText('Mã báo giá'), { target: { value: 'BG-MOI' } });
    fireEvent.click(button('Trình duyệt'));
    agree();
    await waitFor(() => expect(mockApi.quoteAction).toHaveBeenCalledWith('q1', 1, 'submit', { revision: 4 }));
    expect(mockApi.updateQuoteVersion.mock.invocationCallOrder[0]).toBeLessThan(mockApi.quoteAction.mock.invocationCallOrder[0]);
    expect(mockApi.updateQuoteVersion).toHaveBeenCalledWith('q1', 1, expect.objectContaining({ code: 'BG-MOI' }));
  });

  it('Trình duyệt khi không có thay đổi: gửi duyệt ngay, không lưu', async () => {
    mockApi.quoteAction.mockResolvedValue(fixtureDetail(fixtureVersion({ status: 'PENDING' })));
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    fireEvent.click(button('Trình duyệt'));
    agree();
    await waitFor(() => expect(mockApi.quoteAction).toHaveBeenCalledWith('q1', 1, 'submit', { revision: 3 }));
    expect(mockApi.updateQuoteVersion).not.toHaveBeenCalled();
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Đã trình duyệt, đang chờ duyệt.'));
  });

  it('Trình duyệt mà máy chủ trả Đã duyệt thì báo được duyệt ngay', async () => {
    mockApi.quoteAction.mockResolvedValue(fixtureDetail(fixtureVersion({ status: 'APPROVED' })));
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    fireEvent.click(button('Trình duyệt'));
    agree();
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('Báo giá được duyệt ngay, có thể gửi khách.'));
    expect(mockToast.success).not.toHaveBeenCalledWith('Đã trình duyệt, đang chờ duyệt.');
  });

  it('TC-QW-22: tự lưu lỗi thì dừng, không trình duyệt', async () => {
    mockApi.updateQuoteVersion.mockRejectedValue({ status: 409, message: 'Mã báo giá đã tồn tại.' });
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    fireEvent.change(screen.getByLabelText('Mã báo giá'), { target: { value: 'BG-TRUNG' } });
    fireEvent.click(button('Trình duyệt'));
    agree();
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled());
    expect(mockApi.quoteAction).not.toHaveBeenCalled();
  });

  it('trường tuỳ biến cấu hình sẵn đánh dấu bắt buộc không còn chặn lưu hay trình duyệt (UI không còn ô đó)', async () => {
    stubLookups([
      { id: 'f1', name: 'Điều khoản thanh toán', fieldType: 'TEXT', required: true, active: true, options: [], sortOrder: 0 } as unknown as CustomFieldDefinition,
    ]);
    mockApi.updateQuoteVersion.mockResolvedValue(fixtureDetail());
    mockApi.quoteAction.mockResolvedValue(fixtureDetail(fixtureVersion({ status: 'APPROVED' })));
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    await waitFor(() => expect(mockApi.listQuoteCustomFields).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('Mã báo giá'), { target: { value: 'BG-MOI' } });
    fireEvent.click(button('Trình duyệt'));
    agree();
    await waitFor(() => expect(mockApi.updateQuoteVersion).toHaveBeenCalled());
    expect(mockToast.error).not.toHaveBeenCalledWith(expect.stringContaining('Điều khoản thanh toán'));
  });

  it('Nội dung in kèm: không còn ô Ghi chú, Điều khoản, Thông tin liên hệ mặc định; chỉ hiện nếu báo giá này đã có giá trị cũ', async () => {
    stubLookups([
      { id: 'f1', name: 'Điều khoản thanh toán', fieldType: 'TEXT', required: false, active: true, options: [], sortOrder: 0 } as unknown as CustomFieldDefinition,
      { id: 'f2', name: 'Thông tin liên hệ', fieldType: 'TEXT', required: false, active: true, options: [], sortOrder: 1 } as unknown as CustomFieldDefinition,
    ]);
    const open = async () => {
      await screen.findByText('Thông tin chung');
      await waitFor(() => expect(mockApi.listQuoteCustomFields).toHaveBeenCalled());
      const block = screen.getByRole('region', { name: 'Cập nhật thông tin báo giá' });
      fireEvent.click(within(block).getByRole('button', { name: /Cập nhật thông tin báo giá/ }));
      return block;
    };
    // Báo giá chưa có ghi chú, chưa có giá trị trường cấu hình sẵn: chỉ còn "Thêm trường".
    const empty = renderEditor(fixtureDetail(fixtureVersion({ note: null })));
    let block = await open();
    expect(within(block).queryByLabelText(/^Ghi chú/)).toBeNull();
    expect(within(block).queryByLabelText(/^Điều khoản thanh toán/)).toBeNull();
    expect(within(block).queryByLabelText(/^Thông tin liên hệ/)).toBeNull();
    expect(within(block).getByRole('button', { name: /Thêm trường/ })).toBeTruthy();
    empty.unmount();
    // Báo giá cũ đã có giá trị: vẫn hiện (và vẫn in), để không mất thông tin; trường còn trống thì không hiện.
    const base = fixtureVersion({ note: 'Giao trong 7 ngày' });
    renderEditor(fixtureDetail({ ...base, form: { ...base.form, customFields: { f2: 'HỒ THỌ' } } }));
    block = await open();
    expect((within(block).getByLabelText(/^Ghi chú/) as HTMLTextAreaElement).value).toBe('Giao trong 7 ngày');
    expect((within(block).getByLabelText(/^Thông tin liên hệ/) as HTMLTextAreaElement | HTMLInputElement).value).toBe('HỒ THỌ');
    expect(within(block).queryByLabelText(/^Điều khoản thanh toán/)).toBeNull();
  });

  it('TC-P3PERM-08: không có quyền xem giá vốn thì cột trái không hiện giá vốn, lợi nhuận ước tính', async () => {
    const { unmount } = renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    expect(screen.getByText('Lợi nhuận ước tính')).toBeTruthy();
    unmount();

    renderEditor(fixtureDetail(fixtureVersion({ costHidden: true })));
    await screen.findByText('Thông tin chung');
    expect(screen.queryByText(/Giá vốn ước tính|Lợi nhuận ước tính/)).toBeNull();
  });

  it('TC-QW-18: hộp xem dòng chỉ đọc có một nút Đóng ở chân (cùng nút X), không có Huỷ', async () => {
    renderEditor(fixtureDetail(fixtureVersion({ status: 'PENDING' })));
    await screen.findByText('Thông tin chung');
    fireEvent.doubleClick(screen.getAllByRole('row', { name: /^Dòng 1:/ })[0]);
    const dialog = await screen.findByRole('dialog', { name: /^Dòng 1:/ });
    expect(within(dialog).getAllByRole('button', { name: 'Đóng' })).toHaveLength(2);
    expect(within(dialog).queryByRole('button', { name: 'Huỷ' })).toBeNull();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Đóng' })[1]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Dòng 1:/ })).toBeNull());
  });

  it('TC-QW-21: Chờ duyệt thì Đã gửi khách tắt; Đã duyệt thì hỏi lại rồi mới ghi nhận gửi khách', async () => {
    const pending = fixtureDetail(fixtureVersion({ status: 'PENDING' }));
    const { unmount } = renderEditor(pending);
    await screen.findByText('Thông tin chung');
    expect(button('Đã gửi khách').disabled).toBe(true);
    expect(button('Trình duyệt').disabled).toBe(true);
    unmount();

    mockApi.quoteAction.mockResolvedValue(fixtureDetail(sent({ versionNo: 1 })));
    renderEditor(fixtureDetail(fixtureVersion({ status: 'APPROVED' })));
    await screen.findByText('Thông tin chung');
    expect(button('Đã gửi khách').disabled).toBe(false);
    fireEvent.click(button('Đã gửi khách'));
    const confirm = screen.getByRole('dialog', { name: 'Ghi nhận đã gửi báo giá cho khách?' });
    expect(confirm.textContent).toContain(
      'Hệ thống không tự gửi, hãy xuất PDF hoặc Excel và gửi trước. Sau bước này không quay lại được trạng thái Đã duyệt.',
    );
    fireEvent.click(within(confirm).getByRole('button', { name: 'Chưa gửi' }));
    expect(mockApi.quoteAction).not.toHaveBeenCalled();
    fireEvent.click(button('Đã gửi khách'));
    fireEvent.click(screen.getByRole('button', { name: 'Ghi nhận đã gửi' }));
    await waitFor(() => expect(mockApi.quoteAction).toHaveBeenCalledWith('q1', 1, 'send', { revision: 3 }));
    expect(mockToast.success).toHaveBeenCalledWith('Đã đánh dấu gửi khách.');
  });

  it('TC-P3PERM-04: người chỉ đọc xem trước và xuất được, không thấy Lưu, Trình duyệt, Báo giá', async () => {
    mockCrm = { ...mockCrm, capabilities: READER };
    const snapshot = titled('BẢN CHỤP');
    renderEditor(fixtureDetail(sent({ versionNo: 1, layoutSnapshot: snapshot })));
    await screen.findByText('Thông tin chung');
    expect(screen.queryByRole('button', { name: 'Lưu' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Trình duyệt' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Đã gửi khách' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Thêm dòng hàng' })).toBeNull();
    expect(title()).toContain('BẢN CHỤP');
    expect(within(screen.getByRole('region', { name: 'Xem trước báo giá' })).queryByRole('button', { name: /^chọn Mẫu/ })).toBeNull();
    expect(button('Xuất').disabled).toBe(false);
    expect(mockExportMenu).toHaveBeenLastCalledWith(expect.objectContaining({ layout: snapshot, fileName: 'BG2600001_v1' }));
  });

  it('người chỉ đọc mở báo giá Nháp: có dòng báo chỉ có quyền xem; người lập thì không có', async () => {
    const { unmount } = renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    expect(screen.queryByText(QUOTE_READ_ONLY_NOTE)).toBeNull();
    unmount();

    mockCrm = { ...mockCrm, capabilities: READER };
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    expect(within(screen.getByTestId('quote-workspace-left')).getByRole('note').textContent).toContain(QUOTE_READ_ONLY_NOTE);
  });

  it('TC-QW-14: menu Chèn mở chọn mặt hàng và thêm với beforeLineNo của dòng đang chọn', async () => {
    const detail = fixtureDetail(fixtureVersion({ lines: [fixtureLine({ id: 'l1', lineNo: 1 }), fixtureLine({ id: 'l2', lineNo: 2, materialId: 'm2', materialCode: 'VT-02' })] }));
    mockApi.searchCatalog.mockResolvedValue({
      items: [{ id: 'm9', code: 'VT-09', name: 'Van', unit: 'Cái', kind: 'STOCK', totalAvailable: 3, avgCost: null, salePrice: null }],
      nextCursor: null,
    });
    mockApi.addQuoteLines.mockResolvedValue(detail);
    renderEditor(detail);
    await screen.findByText('Thông tin chung');
    fireEvent.contextMenu(screen.getByRole('row', { name: /^Dòng 2:/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Chèn' }));
    const dialog = await screen.findByRole('dialog', { name: 'Chèn dòng trước dòng 2' });
    fireEvent.click(await within(dialog).findByText('VT-09'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm 1 dòng' }));
    await waitFor(() =>
      expect(mockApi.addQuoteLines).toHaveBeenCalledWith('q1', 1, expect.objectContaining({ revision: 3, beforeLineNo: 2, lines: [expect.objectContaining({ materialId: 'm9' })] })),
    );
    expect(mockToast.success).toHaveBeenCalledWith('Đã chèn 1 dòng trước dòng 2.');
  });

  it('thêm dòng: chỉ hiện cột quản trị chọn; phân trang 1, 2 theo cursor; chỉ tìm mặt hàng có giá cho báo giá', async () => {
    const detail = fixtureDetail(fixtureVersion({ lines: [fixtureLine({ id: 'l1', lineNo: 1 })] }));
    const van = { id: 'm9', code: 'VT-09', name: 'Van', unit: 'Cái', kind: 'STOCK', totalAvailable: 3, avgCost: 5, salePrice: null };
    mockApi.searchCatalog.mockImplementation(async (query: { cursor?: string | null }) =>
      query.cursor ? { items: [{ ...van, id: 'm10', code: 'VT-10', name: 'Bơm' }], nextCursor: null } : { items: [van], nextCursor: 'VT-09' },
    );
    renderEditor(detail);
    await screen.findByText('Thông tin chung');
    fireEvent.contextMenu(screen.getByRole('row', { name: /^Dòng 1:/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Chèn' }));
    const dialog = await screen.findByRole('dialog', { name: 'Chèn dòng trước dòng 1' });
    await within(dialog).findByText('VT-09');
    // Cấu hình chỉ Tên, ĐVT: không còn ô giá vốn (5 ₫).
    await waitFor(() => expect(dialog.textContent).not.toContain('₫'));
    expect(within(dialog).getByText('Van')).toBeTruthy();
    expect(mockApi.searchCatalog).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: null, pricedFor: { quoteId: 'q1', versionNo: 1 } }));
    const pager = within(dialog).getByRole('navigation', { name: 'Phân trang mặt hàng' });
    fireEvent.click(within(pager).getByRole('button', { name: '2' }));
    await within(dialog).findByText('VT-10');
    expect(mockApi.searchCatalog).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'VT-09' }));
    // Trang 2 thay trang 1; trang cuối thì "Sau" tắt, quay lại trang 1 được.
    expect(within(dialog).queryByText('VT-09')).toBeNull();
    expect((within(pager).getByRole('button', { name: 'Trang sau' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(pager).getByRole('button', { name: '1' }));
    await within(dialog).findByText('VT-09');
    expect(mockApi.searchCatalog).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: null }));
  });

  it('TC-QW-18: báo giá đã gửi bấm đúp mở dòng chỉ đọc: chỉ có thông tin, không có ô nhập', async () => {
    renderEditor(fixtureDetail(sent({ versionNo: 1 })));
    await screen.findByText('Thông tin chung');
    fireEvent.doubleClick(screen.getByRole('row', { name: /^Dòng 1:/ }));
    const dialog = screen.getByRole('dialog', { name: 'Dòng 1: VT-01' });
    expect(within(dialog).queryAllByRole('textbox')).toHaveLength(0);
    expect(within(dialog).getByText('Đơn giá gốc')).toBeTruthy();
  });

  it('TC-QW-09: nút Chiết khấu mở phần chiết khấu tổng đơn khi mẫu theo tổng đơn', async () => {
    const order = fixtureVersion();
    renderEditor(fixtureDetail({ ...order, form: { ...order.form, templateId: 't2', templateName: 'Mẫu t2', discountMode: 'ORDER' } }));
    await screen.findByText('Thông tin chung');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa % chiết khấu' }));
    // Mở khối thông tin báo giá ngay trên trang, có ô chiết khấu tổng đơn; không có hộp thoại, chưa lưu gì.
    const block = screen.getByRole('region', { name: 'Cập nhật thông tin báo giá' });
    expect(within(block).getByRole('button', { name: /Cập nhật thông tin báo giá/ }).getAttribute('aria-expanded')).toBe('true');
    expect(within(block).getByLabelText(/Chiết khấu tổng đơn \(%\)/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mockApi.updateQuoteVersion).not.toHaveBeenCalled();
  });

  it('đổi sang mẫu chiết khấu tổng đơn chưa lưu: "Sửa % chiết khấu" bật, bấm thì mở ô chiết khấu tổng đơn ngay (chưa cần lưu)', async () => {
    const order = fixtureVersion({ revision: 4 });
    mockApi.updateQuoteVersion.mockResolvedValue(fixtureDetail({ ...order, form: { ...order.form, templateId: 't2', templateName: 'Mẫu t2', discountMode: 'ORDER' } }));
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    const discount = screen.getByRole('button', { name: 'Sửa % chiết khấu' }) as HTMLButtonElement;
    expect(discount.disabled).toBe(true);
    fireEvent.click(within(screen.getByRole('region', { name: 'Xem trước báo giá' })).getByRole('button', { name: 'chọn Mẫu t2' }));
    expect(discount.disabled).toBe(false);
    fireEvent.click(discount);
    const block = screen.getByRole('region', { name: 'Cập nhật thông tin báo giá' });
    const percent = within(block).getByLabelText(/Chiết khấu tổng đơn \(%\)/) as HTMLInputElement;
    expect(percent.disabled).toBe(false);
    fireEvent.change(percent, { target: { value: '5' } });
    fireEvent.click(button('Lưu'));
    await waitFor(() =>
      expect(mockApi.updateQuoteVersion).toHaveBeenCalledWith('q1', 1, expect.objectContaining({ templateId: 't2', orderDiscount: { percent: 5 } })),
    );
  });

  it('TC-QW-28: báo giá vừa lập bằng nút + thì mở chọn mặt hàng ngay khi tải xong', async () => {
    openPickerAfterLoad('q1', 'van');
    renderEditor(fixtureDetail());
    const dialog = await screen.findByRole('dialog', { name: 'Thêm dòng báo giá' });
    expect((within(dialog).getByRole('searchbox') as HTMLInputElement).value).toBe('van');
  });
});

// --- Màn lập mới ---------------------------------------------------------------------------------------------------

const CUSTOMER_ID = '11111111-2222-4333-8444-555555555555';

describe('NewQuoteScreen (P3C4-06)', () => {
  it('TC-QW-30: không có quyền lập thì báo và có nút về danh sách, không gọi createQuote', () => {
    mockCrm = { ...mockCrm, capabilities: READER };
    const onBack = jest.fn();
    render(<NewQuoteScreen onBack={onBack} onCreated={jest.fn()} />);
    expect(screen.getByRole('alert').textContent).toBe('Bạn không có quyền lập báo giá.');
    fireEvent.click(screen.getByRole('button', { name: /Danh sách báo giá/ }));
    expect(onBack).toHaveBeenCalled();
    expect(mockApi.createQuote).not.toHaveBeenCalled();
  });

  it('TC-QW-24, TC-QW-26: chọn sẵn mẫu mặc định, xem trước hiện ngay, dòng hàng khoá', async () => {
    render(<NewQuoteScreen onBack={jest.fn()} onCreated={jest.fn()} />);
    expect(screen.getByText('Lưu báo giá để thêm dòng hàng')).toBeTruthy();
    await waitFor(() => expect(mockApi.getQuoteTemplateLayout).toHaveBeenCalledWith('t1'));
    await waitFor(() => expect(title()).toContain('TIÊU ĐỀ t1'));
    expect(button('Trình duyệt').disabled).toBe(true);
    expect(button('Đã gửi khách').disabled).toBe(true);
    // Màn lập mới: chọn mẫu ở khung xem trước, đổi là xem trước đổi theo.
    const preview = screen.getByRole('region', { name: 'Xem trước báo giá' });
    expect(within(screen.getByTestId('quote-workspace-left')).queryByRole('button', { name: 'chọn Mẫu t2' })).toBeNull();
    fireEvent.click(within(preview).getByRole('button', { name: 'chọn Mẫu t2' }));
    await waitFor(() => expect(title()).toContain('TIÊU ĐỀ t2'));
  });

  it('TC-QW-25: customerId hợp lệ thì điền sẵn khách và xem trước có tên; id sai thì bỏ qua', async () => {
    mockApi.getCustomer.mockResolvedValue(fixtureCustomer({ id: CUSTOMER_ID, name: 'Công ty Mới' }));
    const { unmount } = render(<NewQuoteScreen customerId={CUSTOMER_ID} onBack={jest.fn()} onCreated={jest.fn()} />);
    await waitFor(() => expect(document.querySelector(`[data-select-value="${CUSTOMER_ID}"]`)).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId('quote-workspace-right').textContent).toContain('Công ty Mới'));
    unmount();

    mockApi.getCustomer.mockClear();
    render(<NewQuoteScreen customerId="abc" onBack={jest.fn()} onCreated={jest.fn()} />);
    expect(mockApi.getCustomer).not.toHaveBeenCalled();
    expect(screen.getByText('Lập báo giá')).toBeTruthy();
  });

  it('TC-QW-29: thiếu khách thì báo ngay ở form, không gọi API', async () => {
    render(<NewQuoteScreen onBack={jest.fn()} onCreated={jest.fn()} />);
    fireEvent.click(button('Lưu'));
    expect(screen.getByText('Vui lòng chọn dự án bán hàng hoặc khách hàng.')).toBeTruthy();
    expect(mockApi.createQuote).not.toHaveBeenCalled();
  });

  it('TC-QW-27, TC-QW-29: Lưu lập báo giá một lần dù bấm hai lần; lỗi server giữ dữ liệu', async () => {
    mockApi.listCustomers.mockResolvedValue({ items: [fixtureCustomer({ id: CUSTOMER_ID })] });
    let resolve: (value: unknown) => void = () => undefined;
    mockApi.createQuote.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    const onCreated = jest.fn();
    render(<NewQuoteScreen onBack={jest.fn()} onCreated={onCreated} />);
    fireEvent.click(await screen.findByText('chọn Công ty A'));
    fireEvent.change(screen.getByLabelText(/^Tên báo giá/), { target: { value: 'Báo giá trạm bơm' } });
    fireEvent.change(screen.getByLabelText('Mã báo giá'), { target: { value: 'BG-01' } });
    await waitFor(() => expect(document.querySelector('[data-select-value="t1"]')).toBeTruthy());
    fireEvent.click(button('Lưu'));
    fireEvent.click(button('Lưu'));
    expect(mockApi.createQuote).toHaveBeenCalledTimes(1);
    expect(mockApi.createQuote).toHaveBeenCalledWith(expect.objectContaining({ customerId: CUSTOMER_ID, code: 'BG-01', templateId: 't1', quoteTypeId: 'qt1' }));
    await act(async () => resolve({ id: 'q-new', code: 'BG-01' }));
    expect(onCreated).toHaveBeenCalledWith('q-new');

    mockApi.createQuote.mockRejectedValueOnce({ status: 409, code: 'QUOTE_CODE_EXISTS', message: 'Mã báo giá đã tồn tại.' });
    fireEvent.click(button('Lưu'));
    await screen.findByText('Mã báo giá đã tồn tại.');
    expect((screen.getByLabelText('Mã báo giá') as HTMLInputElement).value).toBe('BG-01');
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('chỉ có quyền báo giá thì không thấy tạo nhanh dự án', async () => {
    mockApi.listCustomers.mockResolvedValue({ items: [fixtureCustomer({ id: CUSTOMER_ID })] });
    render(<NewQuoteScreen onBack={jest.fn()} onCreated={jest.fn()} />);
    fireEvent.click(await screen.findByText('chọn Công ty A'));
    expect(screen.queryByRole('button', { name: 'Tạo nhanh dự án' })).toBeNull();
  });

  it('tạo nhanh đi từ hộp thoại sang màn đầy đủ, chỉ gửi tên dự án cùng lúc lưu báo giá', async () => {
    mockCrm = { ...mockCrm, capabilities: { ...WRITER, canWriteOpportunity: true } };
    mockApi.listCustomers.mockResolvedValue({ items: [fixtureCustomer({ id: CUSTOMER_ID })] });
    mockApi.getCustomer.mockResolvedValue(fixtureCustomer({ id: CUSTOMER_ID }));
    mockApi.createQuote.mockResolvedValue({ id: 'q1', code: 'BG01' });
    const { unmount } = render(<CreateQuoteDialog onClose={jest.fn()} onCreated={jest.fn()} onOpenFull={jest.fn()} />);
    expect(button('Tạo nhanh dự án').disabled).toBe(true);
    fireEvent.click(await screen.findByText('chọn Công ty A'));
    fireEvent.click(button('Tạo nhanh dự án'));
    fireEvent.change(screen.getByLabelText(/^Tên báo giá/), { target: { value: 'Gói thiết bị' } });
    fireEvent.change(screen.getByLabelText(/^Tên dự án mới/), { target: { value: '  ORI GARDEN  ' } });
    fireEvent.click(button('Mở màn đầy đủ'));
    unmount();
    const onCreated = jest.fn();
    render(<NewQuoteScreen customerId={CUSTOMER_ID} onBack={jest.fn()} onCreated={onCreated} />);
    expect((screen.getByLabelText(/^Tên dự án mới/) as HTMLInputElement).value).toBe('  ORI GARDEN  ');
    expect(mockApi.createQuote).not.toHaveBeenCalled();
    fireEvent.click(button('Lưu'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('q1'));
    expect(mockApi.createQuote).toHaveBeenCalledWith(expect.objectContaining({
      opportunityId: null, customerId: CUSTOMER_ID, newOpportunityName: 'ORI GARDEN', quoteName: 'Gói thiết bị',
    }));
  });

  it('nhận diện trùng ở trang sau theo khách, dùng lại dự án đang mở và giữ nội dung báo giá', async () => {
    mockCrm = { ...mockCrm, capabilities: { ...WRITER, canWriteOpportunity: true } };
    mockApi.listCustomers.mockResolvedValue({ items: [fixtureCustomer({ id: CUSTOMER_ID })] });
    mockApi.listOpportunities.mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [], nextCursor: 'next' })
      .mockResolvedValueOnce({ items: [
        { id: 'o1', customerId: CUSTOMER_ID, name: 'Tòa Đông', stageInfo: { name: 'Đang báo giá', semantic: 'OPEN' } },
        { id: 'o2', customerId: CUSTOMER_ID, name: 'Tòa Đông', stageInfo: { name: 'Đã thắng', semantic: 'WON' } },
      ] });
    mockApi.createQuote.mockResolvedValue({ id: 'q1', code: 'BG01' });
    render(<NewQuoteScreen onBack={jest.fn()} onCreated={jest.fn()} />);
    fireEvent.click(await screen.findByText('chọn Công ty A'));
    fireEvent.click(button('Tạo nhanh dự án'));
    fireEvent.change(screen.getByLabelText(/^Tên báo giá/), { target: { value: 'Thiết bị điện' } });
    fireEvent.change(screen.getByLabelText(/^Tên dự án mới/), { target: { value: 'TOA    dong' } });
    const reuse = await screen.findByRole('button', { name: 'Dùng dự án này' });
    expect(mockApi.listOpportunities).toHaveBeenCalledWith(expect.objectContaining({ cursor: 'next', customerId: CUSTOMER_ID }));
    fireEvent.click(button('Lưu'));
    expect(mockApi.createQuote).not.toHaveBeenCalled();
    fireEvent.click(reuse);
    fireEvent.click(button('Lưu'));
    await waitFor(() => expect(mockApi.createQuote).toHaveBeenCalledWith(expect.objectContaining({
      opportunityId: 'o1', quoteName: 'Thiết bị điện', customerId: null,
    })));
    expect(mockApi.createQuote.mock.calls[0][0]).not.toHaveProperty('newOpportunityName');
  });

  it('sau xung đột tải lại gợi ý, có thể hủy tạo dự án để lập thẳng cho khách', async () => {
    mockCrm = { ...mockCrm, capabilities: { ...WRITER, canWriteOpportunity: true } };
    mockApi.listCustomers.mockResolvedValue({ items: [fixtureCustomer({ id: CUSTOMER_ID })] });
    mockApi.createQuote.mockRejectedValueOnce({ code: 'OPPORTUNITY_NAME_EXISTS', message: 'Trùng dự án' })
      .mockResolvedValueOnce({ id: 'q1', code: 'BG01' });
    render(<NewQuoteScreen onBack={jest.fn()} onCreated={jest.fn()} />);
    fireEvent.click(await screen.findByText('chọn Công ty A'));
    fireEvent.click(button('Tạo nhanh dự án'));
    fireEvent.change(screen.getByLabelText(/^Tên báo giá/), { target: { value: 'Vật tư' } });
    fireEvent.click(button('Lưu'));
    expect(mockApi.createQuote).not.toHaveBeenCalled();
    mockApi.listOpportunities.mockResolvedValue({ items: [
      { id: 'o3', customerId: CUSTOMER_ID, name: 'ORI', stageInfo: { name: 'Mới', semantic: 'OPEN' } },
    ] });
    fireEvent.change(screen.getByLabelText(/^Tên dự án mới/), { target: { value: 'ORI' } });
    fireEvent.click(button('Lưu'));
    expect(await screen.findByRole('button', { name: 'Dùng dự án này' })).toBeTruthy();
    expect((screen.getByLabelText(/^Tên báo giá/) as HTMLInputElement).value).toBe('Vật tư');
    fireEvent.click(button('Hủy tạo mới'));
    fireEvent.click(button('Lưu'));
    expect(mockApi.createQuote.mock.calls[1][0]).not.toHaveProperty('newOpportunityName');
    expect(mockApi.createQuote.mock.calls[1][0]).toMatchObject({ customerId: CUSTOMER_ID, opportunityId: null });
  });

  it('TC-QW-28: bấm + khi chưa lưu thì lập báo giá rồi chuyển sang báo giá với chọn mặt hàng mở sẵn', async () => {
    mockApi.listCustomers.mockResolvedValue({ items: [fixtureCustomer({ id: CUSTOMER_ID })] });
    mockApi.createQuote.mockResolvedValue({ id: 'q1', code: 'BG2600001' });
    const onCreated = jest.fn();
    const { unmount } = render(<NewQuoteScreen onBack={jest.fn()} onCreated={onCreated} />);
    fireEvent.click(await screen.findByText('chọn Công ty A'));
    fireEvent.change(screen.getByLabelText(/^Tên báo giá/), { target: { value: 'Báo giá trạm bơm' } });
    // C4.2: chưa chọn bảng giá thì nút + khoá, có dòng nhắc.
    expect(button('Thêm dòng hàng').disabled).toBe(true);
    expect(screen.getByText('Chọn bảng giá trước', { selector: 'p' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'chọn Bảng giá 105' }));
    expect(button('Thêm dòng hàng').disabled).toBe(false);
    fireEvent.click(button('Thêm dòng hàng'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('q1'));
    expect(mockApi.createQuote).toHaveBeenCalledWith(expect.objectContaining({ priceListId: 'pl-105' }));
    unmount();
    renderEditor(fixtureDetail());
    expect(await screen.findByRole('dialog', { name: 'Thêm dòng báo giá' })).toBeTruthy();
  });

  it('TC-QW-33: hộp thoại lập báo giá "Mở màn đầy đủ" chuyển sang màn lập mới, giữ dữ liệu đã nhập', async () => {
    mockApi.listCustomers.mockResolvedValue({ items: [fixtureCustomer({ id: CUSTOMER_ID })] });
    const onOpenFull = jest.fn();
    const onClose = jest.fn();
    const { unmount } = render(<CreateQuoteDialog onClose={onClose} onCreated={jest.fn()} onOpenFull={onOpenFull} />);
    fireEvent.click(await screen.findByText('chọn Công ty A'));
    fireEvent.change(screen.getByLabelText(/^Tên báo giá/), { target: { value: 'Báo giá trạm bơm' } });
    fireEvent.change(screen.getByLabelText('Mã báo giá'), { target: { value: 'BG-HOP-THOAI' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mở màn đầy đủ' }));
    expect(onClose).toHaveBeenCalled();
    expect(onOpenFull).toHaveBeenCalledWith(`new?customerId=${CUSTOMER_ID}`);
    unmount();

    render(<NewQuoteScreen customerId={CUSTOMER_ID} onBack={jest.fn()} onCreated={jest.fn()} />);
    expect((screen.getByLabelText('Mã báo giá') as HTMLInputElement).value).toBe('BG-HOP-THOAI');
    expect(document.querySelector(`[data-select-value="${CUSTOMER_ID}"]`)).toBeTruthy();
  });

  it('TC-QW-33: hộp thoại vẫn lập báo giá như phase 2', async () => {
    mockApi.createQuote.mockResolvedValue({ id: 'q2', code: 'BG2600002' });
    const onCreated = jest.fn();
    render(<CreateQuoteDialog opportunityId="o1" onClose={jest.fn()} onCreated={onCreated} />);
    fireEvent.change(screen.getByLabelText(/^Tên báo giá/), { target: { value: 'Báo giá trạm bơm' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lập báo giá' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('q2', 'BG2600002'));
    expect(mockApi.createQuote).toHaveBeenCalledWith(expect.objectContaining({ opportunityId: 'o1', customerId: null }));
  });
});

// --- Tổ chức báo giá (P3C6-06) --------------------------------------------------------------------------------------

const LOGO_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAEElEQVR4nGOQkzsBRwzIHABkaggh4UPC6AAAAABJRU5ErkJggg==';
const LOGO_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';

function organization(patch: Partial<SalesOrganization>): SalesOrganization {
  return {
    id: 'org-a',
    code: null,
    name: 'Công ty An Phát',
    shortName: null,
    address: '25 Trần Duy Hưng, Hà Nội',
    taxCode: '0101111111',
    phone: '024 3333 1111',
    email: 'baogia@anphat.vn',
    website: null,
    bankAccount: null,
    bankName: null,
    representative: null,
    representativeTitle: null,
    hasLogo: true,
    isDefault: true,
    active: true,
    sortOrder: 0,
    inUse: false,
    updatedAt: '2026-11-09T00:00:00.000Z',
    logo: LOGO_A,
    ...patch,
  };
}
const ORG_A = organization({});
const ORG_B = organization({
  id: 'org-b',
  name: 'Công ty Bình Minh',
  address: '9 Nguyễn Huệ, TP. Hồ Chí Minh',
  taxCode: '0302222222',
  phone: '028 3888 2222',
  email: 'sales@binhminh.vn',
  isDefault: false,
  logo: LOGO_B,
});
/** Danh sách không có logo. */
const summaryOf = (org: SalesOrganization): SalesOrganizationSummary =>
  Object.fromEntries(Object.entries(org).filter(([key]) => key !== 'logo')) as unknown as SalesOrganizationSummary;

function stubOrganizations() {
  mockApi.listSalesOrganizations.mockResolvedValue([summaryOf(ORG_A), summaryOf(ORG_B)]);
  mockApi.getSalesOrganization.mockImplementation((id: string) => Promise.resolve(id === 'org-b' ? ORG_B : ORG_A));
}

/** Mục Tổ chức báo giá, mở ra nếu đang thu gọn (thu gọn mặc định). */
const sellerSection = () => {
  const section = screen.getByRole('region', { name: 'Tổ chức báo giá' });
  const toggle = within(section).getByRole('button', { name: /^Tổ chức báo giá/ });
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
  return section;
};
const sellerInput = (label: string) => within(sellerSection()).getByLabelText(label) as HTMLInputElement;
const previewHeader = () => document.querySelector('[data-block-type="companyHeader"]') as HTMLElement;
const savedWithA = (patch: Partial<QuoteVersion> = {}) =>
  fixtureDetail(fixtureSellerVersion(fixtureSeller({ name: ORG_A.name, address: ORG_A.address, taxCode: ORG_A.taxCode, phone: ORG_A.phone, email: ORG_A.email, shortName: null }), LOGO_A, patch));

describe('Tổ chức báo giá: hàm thuần (P3C6-06)', () => {
  it('savedSeller, sameSeller, sellerPatch: rỗng hết thì gửi seller null; chỉ khác khoảng trắng coi là không đổi', () => {
    const saved = savedSeller(savedWithA());
    expect(saved.organizationId).toBe('org-a');
    expect(saved.seller.name).toBe('Công ty An Phát');
    expect(sameSeller(saved, { ...saved, seller: { ...saved.seller, phone: ` ${saved.seller.phone} ` } })).toBe(true);
    expect(sameSeller(saved, { ...saved, seller: { ...saved.seller, phone: '0900' } })).toBe(false);
    expect(sameSeller(saved, { ...saved, organizationId: 'org-b' })).toBe(false);
    expect(sellerPatch(EMPTY_SELLER_STATE)).toEqual({ organizationId: null, seller: null });
    // Nhập thủ công: không gắn tổ chức, gửi thông tin đang nhập; không chọn: bỏ cả thông tin còn sót.
    expect(sellerPatch({ ...saved, organizationId: MANUAL_ORGANIZATION })).toMatchObject({ organizationId: null, seller: { name: 'Công ty An Phát' } });
    expect(sellerPatch({ ...saved, organizationId: '' })).toEqual({ organizationId: null, seller: null });
    expect(sellerPatch({ ...saved, seller: { ...saved.seller, phone: ' 0900 ' } }).seller).toMatchObject({ phone: '0900', website: null });
  });

  it('sellerErrors chỉ kiểm độ dài, không ép bắt buộc', () => {
    expect(sellerErrors(EMPTY_SELLER_STATE)).toEqual({});
    expect(sellerErrors({ organizationId: '', seller: { ...EMPTY_SELLER_STATE.seller, phone: '1'.repeat(51) } }).phone).toBe('Điện thoại tối đa 50 ký tự.');
  });

  it('withSellerDraft: giữ tổ chức đã lưu thì dùng sellerLogo của server; đổi tổ chức thì logo, tên theo tổ chức mới; bỏ chọn thì không logo', () => {
    const detail = savedWithA();
    const same = withSellerDraft(detail, savedSeller(detail), ORG_B);
    expect(same.version.sellerLogo).toBe(LOGO_A);
    const changed = withSellerDraft(detail, sellerStateFromOrganization(ORG_B), ORG_B);
    expect(changed.version.sellerLogo).toBe(LOGO_B);
    expect(changed.version.form).toMatchObject({ organizationId: 'org-b', organizationName: 'Công ty Bình Minh', seller: expect.objectContaining({ name: 'Công ty Bình Minh' }) });
    const cleared = withSellerDraft(detail, EMPTY_SELLER_STATE, null);
    expect(cleared.version.sellerLogo).toBeNull();
    expect(cleared.version.form.seller).toBeNull();
  });
});

describe('Bảng giá trên báo giá (C4)', () => {
  const noList = (patch: Partial<QuoteVersion> = {}) =>
    fixtureVersion({ priceListId: null, priceListCode: null, priceListName: null, priceListStatus: null, lines: [], ...patch });
  const priceField = () => screen.getByText('Bảng giá', { selector: 'span' }).closest('label') as HTMLElement;

  it('C4.1: báo giá mới có ô "Bảng giá" bắt buộc, trống; chỉ có bảng đang bật, còn hiệu lực (C4.4)', async () => {
    render(<NewQuoteScreen onBack={jest.fn()} onCreated={jest.fn()} />);
    await within(priceField()).findByText('chọn Bảng giá 105');
    const field = priceField();
    expect(field.textContent).toContain('*');
    expect(field.querySelector('[data-select-value]')?.getAttribute('data-select-value')).toBe('');
    expect(within(field).getByText('chọn Bảng giá mặc định')).toBeTruthy();
    expect(within(field).queryByText(/Bảng giá đã tắt/)).toBeNull();
    expect(within(field).queryByText(/Bảng giá hết hạn/)).toBeNull();
  });

  it('C4.5: không có bảng giá nào thì nhắc liên hệ quản trị CRM', async () => {
    mockApi.listPriceLists.mockResolvedValue([]);
    render(<NewQuoteScreen onBack={jest.fn()} onCreated={jest.fn()} />);
    await waitFor(() => expect(priceField().textContent).toContain('Chưa có bảng giá. Liên hệ quản trị CRM.'));
  });

  it('C4.2, C4.6: chưa chọn thì nút + khoá kèm dòng nhắc; chọn (chưa có dòng) thì lưu ngay, không hỏi, mở khoá thêm dòng', async () => {
    const saved = fixtureDetail(fixtureVersion({ lines: [], revision: 4 }));
    mockApi.updateQuoteVersion.mockResolvedValue(saved);
    renderEditor(fixtureDetail(noList()));
    await screen.findByText('Thông tin chung');
    expect(button('Thêm dòng hàng').disabled).toBe(true);
    expect(screen.getByText('Chọn bảng giá trước', { selector: 'p' })).toBeTruthy();
    fireEvent.click(await within(priceField()).findByText('chọn Bảng giá 105'));
    await waitFor(() => expect(mockApi.updateQuoteVersion).toHaveBeenCalledWith('q1', 1, { revision: 3, priceListId: 'pl-105' }));
    expect(screen.queryByRole('dialog', { name: 'Đổi bảng giá?' })).toBeNull();
    await waitFor(() => expect(button('Thêm dòng hàng').disabled).toBe(false));
    expect(screen.queryByText('Chọn bảng giá trước', { selector: 'p' })).toBeNull();
  });

  it('C4.8: đổi bảng giá khi có dòng rồi Huỷ thì giữ bảng cũ, không gửi', async () => {
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    fireEvent.click(await within(priceField()).findByText('chọn Bảng giá mặc định'));
    const dialog = screen.getByRole('dialog', { name: 'Đổi bảng giá?' });
    expect(dialog.textContent).toContain('tính lại');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Huỷ' }));
    expect(screen.queryByRole('dialog', { name: 'Đổi bảng giá?' })).toBeNull();
    expect(mockApi.updateQuoteVersion).not.toHaveBeenCalled();
    expect(priceField().querySelector('[data-select-value]')?.getAttribute('data-select-value')).toBe('pl-105');
  });

  it('C4.7: đổi bảng giá khi có dòng rồi Đồng ý thì gửi yêu cầu, giá dòng cập nhật theo kết quả', async () => {
    const repriced = fixtureVersion({
      revision: 4,
      priceListId: 'pl-md',
      priceListCode: 'BG-MAC-DINH',
      priceListName: 'Bảng giá mặc định',
      lines: [fixtureLine({ listPrice: 12345, priceSource: 'GROUP_LIST', priceReferenceCode: 'BG-MAC-DINH' })],
    });
    mockApi.updateQuoteVersion.mockResolvedValue(fixtureDetail(repriced));
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    fireEvent.click(await within(priceField()).findByText('chọn Bảng giá mặc định'));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Đổi bảng giá?' })).getByRole('button', { name: 'Đồng ý' }));
    await waitFor(() => expect(mockApi.updateQuoteVersion).toHaveBeenCalledWith('q1', 1, { revision: 3, priceListId: 'pl-md' }));
    await waitFor(() => expect(priceField().querySelector('[data-select-value]')?.getAttribute('data-select-value')).toBe('pl-md'));
    expect(screen.getByRole('row', { name: /^Dòng 1:/ }).textContent).toContain('Bảng giá BG-MAC-DINH');
  });

  it('C4.9: đổi bảng giá bị PRICE_NOT_FOUND thì hiện lỗi kèm dòng, ô chọn quay về bảng cũ', async () => {
    const message = 'Dòng 1: mặt hàng VT-01 chưa có giá trong bảng giá BG-MAC-DINH.';
    mockApi.updateQuoteVersion.mockRejectedValue({ statusCode: 400, code: 'PRICE_NOT_FOUND', message });
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    fireEvent.click(await within(priceField()).findByText('chọn Bảng giá mặc định'));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Đổi bảng giá?' })).getByRole('button', { name: 'Đồng ý' }));
    await waitFor(() => expect(priceField().textContent).toContain(message));
    expect(mockToast.error).toHaveBeenCalledWith(message);
    expect(priceField().querySelector('[data-select-value]')?.getAttribute('data-select-value')).toBe('pl-105');
  });

  it('C4.10: thêm mặt hàng chưa có giá báo lỗi tại dòng, gợi ý đơn giá ghi đè; nhập ghi đè thì gửi kèm', async () => {
    const detail = fixtureDetail(fixtureVersion({ lines: [] }));
    mockApi.searchCatalog.mockResolvedValue({
      items: [{ id: 'm4', code: 'VT-04', name: 'Van chưa giá', unit: 'Cái', kind: 'STOCK', totalAvailable: 3, avgCost: null, salePrice: null }],
      nextCursor: null,
    });
    mockApi.addQuoteLines
      .mockRejectedValueOnce({
        statusCode: 400,
        code: 'LINES_INVALID',
        message: 'Có dòng không hợp lệ.',
        errors: [{ line: 1, materialId: 'm4', code: 'PRICE_NOT_FOUND', message: 'Mặt hàng VT-04 chưa nhập giá ở Kho; vui lòng nhập đơn giá ghi đè.' }],
      })
      .mockResolvedValueOnce(detail);
    renderEditor(detail);
    await screen.findByText('Thông tin chung');
    fireEvent.click(button('Thêm dòng hàng'));
    const dialog = await screen.findByRole('dialog', { name: 'Thêm dòng báo giá' });
    // Thanh "Đã chọn" có sẵn trước khi tick nên bảng không tụt xuống.
    const clear = within(dialog).getByRole('button', { name: 'Bỏ chọn tất cả' }) as HTMLButtonElement;
    expect(clear.disabled).toBe(true);
    fireEvent.click(await within(dialog).findByText('VT-04'));
    expect(clear.disabled).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm 1 dòng' }));
    await within(dialog).findByText('Dòng 1 (VT-04): Mặt hàng VT-04 chưa nhập giá ở Kho; vui lòng nhập đơn giá ghi đè.');
    expect(dialog.textContent).toContain('Đơn giá ghi đè');
    fireEvent.change(within(dialog).getByLabelText('Đơn giá ghi đè VT-04'), { target: { value: '12.500' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm 1 dòng' }));
    await waitFor(() =>
      expect(mockApi.addQuoteLines).toHaveBeenLastCalledWith('q1', 1, expect.objectContaining({ lines: [{ materialId: 'm4', quantity: 1, overrideUnitPrice: 12500 }] })),
    );
  });

  it('thêm dòng: ô "Thuế suất (%)" gợi ý thuế suất Kho; nhập "8,5" thì gửi overrideVatRate 8.5', async () => {
    const detail = fixtureDetail(fixtureVersion({ lines: [] }));
    mockApi.searchCatalog.mockResolvedValue({
      items: [{ id: 'm4', code: 'VT-04', name: 'Van', unit: 'Cái', kind: 'STOCK', totalAvailable: 3, avgCost: null, salePrice: 1000, vatRate: 8 }],
      nextCursor: null,
    });
    mockApi.addQuoteLines.mockResolvedValue(detail);
    renderEditor(detail);
    await screen.findByText('Thông tin chung');
    fireEvent.click(button('Thêm dòng hàng'));
    const dialog = await screen.findByRole('dialog', { name: 'Thêm dòng báo giá' });
    fireEvent.click(await within(dialog).findByText('VT-04'));
    const vat = within(dialog).getByLabelText('Thuế suất VT-04') as HTMLInputElement;
    expect(vat.placeholder).toBe('Kho: 8%');
    expect(vat.disabled).toBe(false);
    fireEvent.change(vat, { target: { value: '101' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm 1 dòng' }));
    expect(await within(dialog).findByText('Thuế suất phải từ 0 đến 100.')).toBeTruthy();
    expect(mockApi.addQuoteLines).not.toHaveBeenCalled();
    fireEvent.change(vat, { target: { value: '8,5' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm 1 dòng' }));
    await waitFor(() =>
      expect(mockApi.addQuoteLines).toHaveBeenCalledWith('q1', 1, expect.objectContaining({ lines: [{ materialId: 'm4', quantity: 1, overrideVatRate: 8.5 }] })),
    );
  });

  it('mẫu tính thuế theo tổng đơn: ô thuế suất ở hộp thêm dòng bị khoá, có lời nhắc; không gửi overrideVatRate', async () => {
    const base = fixtureVersion({ lines: [] });
    const detail = fixtureDetail({ ...base, form: { ...base.form, taxMode: 'ORDER' } });
    mockApi.searchCatalog.mockResolvedValue({
      items: [{ id: 'm4', code: 'VT-04', name: 'Van', unit: 'Cái', kind: 'STOCK', totalAvailable: 3, avgCost: null, salePrice: 1000, vatRate: 8 }],
      nextCursor: null,
    });
    mockApi.addQuoteLines.mockResolvedValue(detail);
    renderEditor(detail);
    await screen.findByText('Thông tin chung');
    fireEvent.click(button('Thêm dòng hàng'));
    const dialog = await screen.findByRole('dialog', { name: 'Thêm dòng báo giá' });
    fireEvent.click(await within(dialog).findByText('VT-04'));
    const vat = within(dialog).getByLabelText('Thuế suất VT-04') as HTMLInputElement;
    expect(vat.disabled).toBe(true);
    expect(vat.title).toBe(TAX_BY_ORDER_HINT);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm 1 dòng' }));
    await waitFor(() => expect(mockApi.addQuoteLines).toHaveBeenCalledWith('q1', 1, expect.objectContaining({ lines: [{ materialId: 'm4', quantity: 1 }] })));
  });

  it('sửa dòng: "Thuế suất (%)" gửi overrideVatRate; bỏ trống là theo bảng giá (null); dòng sửa tay có nhãn ở cột VAT', async () => {
    const line = fixtureLine({ id: 'l1', lineNo: 1, overrideVatRate: 5, vatRate: 5 });
    const detail = fixtureDetail(fixtureVersion({ lines: [line] }));
    mockApi.updateQuoteLine.mockResolvedValue(detail);
    renderEditor(detail);
    await screen.findByText('Thông tin chung');
    const row = screen.getByRole('row', { name: /^Dòng 1:/ });
    expect(row.textContent).toContain(VAT_OVERRIDDEN_TAG);
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hiệu chỉnh' }));
    const dialog = await screen.findByRole('dialog', { name: /^Dòng 1:/ });
    const vat = within(dialog).getByLabelText(/Thuế suất \(%\)/) as HTMLInputElement;
    expect(vat.value).toBe('5');
    fireEvent.change(vat, { target: { value: '8,5' } });
    // Sửa thuế suất không cần duyệt: không hiện cảnh báo ghi đè.
    expect(dialog.textContent).not.toContain('báo giá phải được duyệt');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    await waitFor(() =>
      expect(mockApi.updateQuoteLine).toHaveBeenCalledWith('q1', 1, 'l1', expect.objectContaining({ revision: 3, materialId: 'm1', overrideVatRate: 8.5 })),
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Dòng 1:/ })).toBeNull());
    fireEvent.contextMenu(screen.getByRole('row', { name: /^Dòng 1:/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hiệu chỉnh' }));
    const again = await screen.findByRole('dialog', { name: /^Dòng 1:/ });
    fireEvent.change(within(again).getByLabelText(/Thuế suất \(%\)/), { target: { value: '' } });
    fireEvent.click(within(again).getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(mockApi.updateQuoteLine).toHaveBeenLastCalledWith('q1', 1, 'l1', expect.objectContaining({ overrideVatRate: null })));
  });

  it('sửa dòng ở mẫu thuế theo tổng đơn: ô thuế suất bị khoá kèm lời nhắc', async () => {
    const base = fixtureVersion({ lines: [fixtureLine({ id: 'l1', lineNo: 1, vatRate: 0, vatAmount: 0 })] });
    const detail = fixtureDetail({ ...base, form: { ...base.form, taxMode: 'ORDER' } });
    mockApi.updateQuoteLine.mockResolvedValue(detail);
    renderEditor(detail);
    await screen.findByText('Thông tin chung');
    fireEvent.contextMenu(screen.getByRole('row', { name: /^Dòng 1:/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hiệu chỉnh' }));
    const dialog = await screen.findByRole('dialog', { name: /^Dòng 1:/ });
    const vat = within(dialog).getByLabelText(/Thuế suất \(%\)/) as HTMLInputElement;
    expect(vat.disabled).toBe(true);
    expect(vat.closest('label')?.textContent).toContain(TAX_BY_ORDER_HINT);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(mockApi.updateQuoteLine).toHaveBeenCalledWith('q1', 1, 'l1', expect.objectContaining({ overrideVatRate: null })));
  });

  it('C4.11, C4.12: báo giá đã gửi hiện tên bảng giá dạng chữ, không có ô chọn; bảng đã tắt kèm "(Ngừng áp dụng)"', async () => {
    const { unmount } = renderEditor(fixtureDetail(sent({ versionNo: 1 })));
    await screen.findByText('Thông tin chung');
    const left = screen.getByTestId('quote-workspace-left');
    expect(within(left).getByText('Bảng giá', { selector: 'dt' }).nextElementSibling?.textContent).toContain('Bảng giá 105');
    expect(within(left).queryByText('chọn Bảng giá 105')).toBeNull();
    unmount();
    renderEditor(fixtureDetail(sent({ versionNo: 1, priceListStatus: 'INACTIVE' })));
    await screen.findByText('Thông tin chung');
    expect(screen.getByText('Bảng giá', { selector: 'dt' }).nextElementSibling?.textContent).toContain('Bảng giá 105 (Ngừng áp dụng)');
  });
});

describe('Tổ chức báo giá trên màn báo giá (P3C6-06)', () => {
  beforeEach(stubOrganizations);

  it('TC-ORG-15: màn lập mới chọn sẵn A (chỉ xem thông tin); đổi B thì thông tin và xem trước đổi theo; Nhập thủ công mới hiện ô, Lưu gửi thông tin sửa tay', async () => {
    mockApi.listCustomers.mockResolvedValue({ items: [fixtureCustomer({ id: CUSTOMER_ID })] });
    mockApi.createQuote.mockResolvedValue({ id: 'q-new', code: 'BG-01' });
    render(<NewQuoteScreen onBack={jest.fn()} onCreated={jest.fn()} />);
    await waitFor(() => expect(sellerSection().textContent).toContain('Công ty An Phát'));
    expect(sellerSection().querySelector('[data-select-value="org-a"]')).toBeTruthy();
    // Chọn tổ chức: thông tin chỉ xem, chưa có ô nhập.
    expect(within(sellerSection()).queryAllByRole('textbox')).toHaveLength(0);
    await waitFor(() => expect(previewHeader().textContent).toContain('Mã số thuế: 0101111111'));
    await waitFor(() => expect(previewHeader().querySelector('img')?.getAttribute('src')).toBe(LOGO_A));

    fireEvent.click(within(sellerSection()).getByText('chọn Công ty Bình Minh'));
    expect(sellerSection().textContent).toContain('9 Nguyễn Huệ, TP. Hồ Chí Minh');
    await waitFor(() => expect(previewHeader().textContent).toContain('Công ty Bình Minh'));
    await waitFor(() => expect(previewHeader().querySelector('img')?.getAttribute('src')).toBe(LOGO_B));
    expect(previewHeader().textContent).not.toContain('An Phát');

    // Nhập thủ công: hiện ô, điền sẵn thông tin đang có (của B) để sửa; không còn logo tổ chức.
    fireEvent.click(within(sellerSection()).getByText('chọn Nhập thủ công'));
    expect(sellerInput('Tên công ty').value).toBe('Công ty Bình Minh');
    fireEvent.change(sellerInput('Điện thoại'), { target: { value: '0900 000 999' } });
    await waitFor(() => expect(previewHeader().textContent).toContain('Điện thoại: 0900 000 999'));
    expect(previewHeader().querySelector('img')).toBeNull();
    fireEvent.click(await screen.findByText('chọn Công ty A'));
    fireEvent.change(screen.getByLabelText(/^Tên báo giá/), { target: { value: 'Báo giá trạm bơm' } });
    await act(async () => {
      fireEvent.click(button('Lưu'));
    });
    expect(mockApi.createQuote).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: null,
        seller: expect.objectContaining({ name: 'Công ty Bình Minh', phone: '0900 000 999', taxCode: '0302222222' }),
      }),
    );
  });

  it('màn lập mới: bỏ chọn tổ chức thì không có thông tin, gửi organizationId và seller null; hộp thoại lập nhỏ không gửi tổ chức', async () => {
    mockApi.listCustomers.mockResolvedValue({ items: [fixtureCustomer({ id: CUSTOMER_ID })] });
    mockApi.createQuote.mockResolvedValue({ id: 'q-new', code: 'BG-01' });
    const { unmount } = render(<NewQuoteScreen onBack={jest.fn()} onCreated={jest.fn()} />);
    await waitFor(() => expect(sellerSection().textContent).toContain('Công ty An Phát'));
    expect(sellerSection().textContent).toContain(ORG_A.address);
    fireEvent.click(within(sellerSection()).getByText('bỏ chọn Không chọn tổ chức'));
    expect(sellerSection().textContent).not.toContain(ORG_A.address);
    expect(within(sellerSection()).queryAllByRole('textbox')).toHaveLength(0);
    expect(within(sellerSection()).queryByRole('button', { name: /Lấy lại từ tổ chức/ })).toBeNull();
    fireEvent.click(await screen.findByText('chọn Công ty A'));
    fireEvent.change(screen.getByLabelText(/^Tên báo giá/), { target: { value: 'Báo giá trạm bơm' } });
    await act(async () => {
      fireEvent.click(button('Lưu'));
    });
    expect(mockApi.createQuote).toHaveBeenCalledWith(expect.objectContaining({ organizationId: null, seller: null }));
    unmount();

    mockApi.createQuote.mockResolvedValue({ id: 'q2', code: 'BG2600002' });
    render(<CreateQuoteDialog opportunityId="o1" onClose={jest.fn()} onCreated={jest.fn()} />);
    expect(screen.queryByRole('region', { name: 'Tổ chức báo giá' })).toBeNull();
    fireEvent.change(screen.getByLabelText(/^Tên báo giá/), { target: { value: 'Báo giá trạm bơm' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Lập báo giá' }));
    });
    const request = mockApi.createQuote.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(request).not.toHaveProperty('organizationId');
    expect(request).not.toHaveProperty('seller');
  });

  it('mục Tổ chức báo giá nằm trên Thông tin chung', async () => {
    renderEditor(savedWithA());
    await screen.findByText('Thông tin chung');
    const left = screen.getByTestId('quote-workspace-left');
    const seller = within(left).getByRole('region', { name: 'Tổ chức báo giá' });
    const general = within(left).getByRole('region', { name: 'Thông tin báo giá' });
    expect(seller.compareDocumentPosition(general) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('TC-ORG-15, TC-ORG-16: báo giá Nháp dùng A, đổi sang B: thông tin, logo xem trước đổi theo; Lấy lại từ tổ chức; Nhập thủ công rồi Lưu', async () => {
    mockApi.updateQuoteVersion.mockResolvedValue(fixtureDetail(fixtureVersion({ revision: 4 })));
    renderEditor(savedWithA());
    await waitFor(() => expect(previewHeader()?.textContent).toContain('Công ty An Phát'));
    expect(previewHeader().querySelector('img')?.getAttribute('src')).toBe(LOGO_A);
    expect(sellerSection().textContent).toContain('baogia@anphat.vn');
    expect(button('Lưu').disabled).toBe(true);

    fireEvent.click(within(sellerSection()).getByText('chọn Công ty Bình Minh'));
    expect(button('Lưu').disabled).toBe(false);
    await waitFor(() => expect(previewHeader().textContent).toContain('Công ty Bình Minh'));
    await waitFor(() => expect(previewHeader().querySelector('img')?.getAttribute('src')).toBe(LOGO_B));
    expect(mockApi.getSalesOrganization).toHaveBeenCalledWith('org-b');
    fireEvent.click(within(sellerSection()).getByRole('button', { name: /Lấy lại từ tổ chức/ }));
    expect(sellerSection().textContent).toContain('028 3888 2222');

    fireEvent.click(within(sellerSection()).getByText('chọn Nhập thủ công'));
    fireEvent.change(sellerInput('Điện thoại'), { target: { value: '0900 111 222' } });
    await act(async () => {
      fireEvent.click(button('Lưu'));
    });
    expect(mockApi.updateQuoteVersion).toHaveBeenCalledWith(
      'q1',
      1,
      expect.objectContaining({
        revision: 3,
        organizationId: null,
        seller: expect.objectContaining({ name: 'Công ty Bình Minh', phone: '0900 111 222' }),
      }),
    );
  });

  it('báo giá đã lưu ở dạng nhập thủ công mở ra vẫn là Nhập thủ công; Huỷ về bản đã lưu; lỗi trường từ server hiện tại ô', async () => {
    const saved = savedWithA();
    const manual = { ...saved, version: { ...saved.version, sellerLogo: null, form: { ...saved.version.form, organizationId: null, organizationName: null } } };
    expect(savedSeller(manual).organizationId).toBe(MANUAL_ORGANIZATION);
    renderEditor(manual);
    await waitFor(() => expect(sellerInput('Tên công ty').value).toBe('Công ty An Phát'));
    expect(sellerSection().querySelector(`[data-select-value="${MANUAL_ORGANIZATION}"]`)).toBeTruthy();
    fireEvent.change(sellerInput('Tên công ty'), { target: { value: 'Tên sửa tay' } });
    fireEvent.click(button('Huỷ'));
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ thay đổi' }));
    expect(sellerInput('Tên công ty').value).toBe('Công ty An Phát');

    mockApi.updateQuoteVersion.mockRejectedValueOnce({
      statusCode: 400,
      code: 'SALES_ORGANIZATION_INVALID',
      message: 'Email tối đa 200 ký tự.',
      fieldErrors: [{ field: 'email', message: 'Email tối đa 200 ký tự.' }],
    });
    fireEvent.change(sellerInput('Email'), { target: { value: 'x@y.vn' } });
    await act(async () => {
      fireEvent.click(button('Lưu'));
    });
    expect(within(sellerSection()).getByText('Email tối đa 200 ký tự.')).toBeTruthy();
  });

  it('TC-ORG-19: báo giá đã gửi: mục Tổ chức báo giá chỉ xem; xem trước dùng logo chụp lúc gửi dù tổ chức đã đổi logo', async () => {
    mockApi.getSalesOrganization.mockResolvedValue({ ...ORG_A, logo: LOGO_B, phone: '024 9999 9999' });
    renderEditor(savedWithA({ versionNo: 2, status: 'SENT', sentAt: '2026-11-02T00:00:00.000Z' }));
    await waitFor(() => expect(previewHeader()?.textContent).toContain('Công ty An Phát'));
    const section = sellerSection();
    expect(within(section).queryAllByRole('textbox')).toHaveLength(0);
    expect(within(section).queryByRole('button', { name: /Lấy lại từ tổ chức/ })).toBeNull();
    expect(section.textContent).toContain('Công ty An Phát');
    expect(section.textContent).toContain('024 3333 1111');
    expect(previewHeader().textContent).toContain('Điện thoại: 024 3333 1111');
    expect(previewHeader().querySelector('img')?.getAttribute('src')).toBe(LOGO_A);
  });

  it('TC-ORG-19: người chỉ có quyền xem mở báo giá Nháp: mục Tổ chức báo giá chỉ xem; không chọn tổ chức thì ghi rõ', async () => {
    mockCrm = { ...mockCrm, capabilities: READER };
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    const section = sellerSection();
    expect(within(section).queryAllByRole('textbox')).toHaveLength(0);
    expect(section.textContent).toContain('Không chọn tổ chức');
  });
});

describe('Việc cần xử lý trên màn báo giá (P3C7-06)', () => {
  const procedureTarget = { subject: 'QUOTE', mode: 'PROCEDURE', procedureInstanceId: 'inst-1', procedureInstanceCode: 'HS-0007' } as const;

  afterEach(() => {
    window.location.hash = '';
  });

  const approvalPanel = () => screen.findByRole('region', { name: /Báo giá phiên bản 1/ });

  it('TC-TSK-17: báo giá chờ chính người xem duyệt qua Quy trình: khối duyệt dưới đầu trang kèm nút Duyệt trên Quy trình, quay về đúng màn', async () => {
    window.location.hash = '#quotes/q1';
    renderEditor(fixtureDetail(fixtureVersion({ status: 'PENDING' }), { awaitingMyApproval: procedureTarget }));
    const panel = await approvalPanel();
    // Dưới đầu trang, không nằm trong cột nhập liệu.
    expect(screen.getByTestId('quote-workspace-left').contains(panel)).toBe(false);
    expect(panel.textContent).toContain('HS-0007');
    const link = within(panel).getByRole('link', { name: 'Duyệt trên Quy trình' });
    expect(link.getAttribute('href')).toBe(`/modules/procedure?returnTo=${encodeURIComponent('/modules/crm#quotes/q1')}#workspace/inst-1`);
    expect(within(panel).queryByRole('button', { name: /Duyệt báo giá/ })).toBeNull();
  });

  it('TC-TSK-17: người khác (không chờ mình duyệt) chỉ thấy đang chờ duyệt, không có nút quyết định', async () => {
    renderEditor(fixtureDetail(fixtureVersion({ status: 'PENDING' }), { awaitingMyApproval: null }));
    const panel = await approvalPanel();
    expect(panel.textContent).toContain('đang chờ duyệt');
    expect(panel.textContent).toContain('Người có quyền duyệt báo giá');
    expect(screen.queryByText(/Chờ bạn duyệt/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Duyệt trên Quy trình' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Duyệt báo giá/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Từ chối duyệt/ })).toBeNull();
  });

  it('duyệt trực tiếp: Duyệt và Từ chối duyệt cạnh nhau ở khối duyệt, không ở thanh nút đầu trang; từ chối bắt buộc lý do', async () => {
    mockCrm = { ...mockCrm, capabilities: { ...WRITER, canApproveQuote: true } as CrmCapabilities };
    mockApi.quoteAction.mockResolvedValue(fixtureDetail(fixtureVersion({ status: 'REJECTED', decisionReason: 'Giá thấp quá' })));
    renderEditor(
      fixtureDetail(fixtureVersion({ status: 'PENDING', approvalReasons: [{ code: 'DISCOUNT', message: 'Chiết khấu vượt 10%' }] }), {
        awaitingMyApproval: { ...procedureTarget, mode: 'DIRECT', procedureInstanceId: null, procedureInstanceCode: null },
      }),
    );
    const panel = await approvalPanel();
    expect(panel.textContent).toContain('Chờ bạn duyệt');
    expect(within(panel).getByRole('list', { name: 'Lý do cần duyệt' }).textContent).toContain('Chiết khấu vượt 10%');
    expect(within(panel).queryByRole('link')).toBeNull();
    // Mỗi nút chỉ có một chỗ.
    expect(screen.getAllByRole('button', { name: /Duyệt báo giá/ })).toHaveLength(1);
    fireEvent.click(within(panel).getByRole('button', { name: /Từ chối duyệt/ }));
    expect(within(panel).getByRole('alert').textContent).toContain('lý do');
    expect(mockApi.quoteAction).not.toHaveBeenCalled();
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Ý kiến duyệt' }), { target: { value: 'Giá thấp quá' } });
    fireEvent.click(within(panel).getByRole('button', { name: /Từ chối duyệt/ }));
    expect(mockApi.quoteAction).not.toHaveBeenCalled();
    agree();
    await waitFor(() => expect(mockApi.quoteAction).toHaveBeenCalledWith('q1', 1, 'reject', { revision: 3, reason: 'Giá thấp quá' }));
    // Sau khi từ chối: khối duyệt hiện lý do từ chối cho người lập.
    const rejected = await screen.findByRole('region', { name: /bị từ chối/ });
    expect(rejected.textContent).toContain('Giá thấp quá');
  });

  it('duyệt trực tiếp: Duyệt không cần ý kiến, gửi đúng revision', async () => {
    mockCrm = { ...mockCrm, capabilities: { ...WRITER, canApproveQuote: true } as CrmCapabilities };
    mockApi.quoteAction.mockResolvedValue(fixtureDetail(fixtureVersion({ status: 'APPROVED' })));
    renderEditor(fixtureDetail(fixtureVersion({ status: 'PENDING' })));
    const panel = await approvalPanel();
    fireEvent.click(within(panel).getByRole('button', { name: /Duyệt báo giá/ }));
    agree();
    await waitFor(() => expect(mockApi.quoteAction).toHaveBeenCalledWith('q1', 1, 'approve', { revision: 3, reason: undefined }));
    expect(mockToast.success).toHaveBeenCalledWith('Đã duyệt báo giá.');
  });

  it('người duyệt ngoài phạm vi: chỉ xem; duyệt xong hết quyền đọc thì chỉ báo đã duyệt và quay về danh sách', async () => {
    const back = jest.fn();
    mockApi.getProcedureDecisionOptions.mockResolvedValue({ canApprove: true, canReject: true, stepId: 's1', roleStage: 'A', blocker: null });
    mockApi.decideProcedure.mockResolvedValue({ status: 'completed', currentStepId: null, currentRoleStage: null });
    const detail = fixtureDetail(fixtureVersion({ status: 'PENDING' }), {
      readOnly: true,
      approverOnly: true,
      awaitingMyApproval: procedureTarget,
    });
    mockApi.getQuote.mockResolvedValueOnce(detail).mockRejectedValue({ statusCode: 404, message: 'Không tìm thấy báo giá.' });
    render(<QuoteEditor quoteId="q1" onBack={back} onOpenCustomer={jest.fn()} onOpenOpportunity={jest.fn()} />);
    const panel = await approvalPanel();
    expect(screen.getByText('Chỉ xem để duyệt')).toBeTruthy();
    expect(screen.getByText(QUOTE_APPROVER_NOTE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: detail.customerName })).toBeNull();
    expect(screen.queryByRole('tab', { name: /^Tài liệu/ })).toBeNull();
    expect(screen.queryByRole('tab', { name: /^Liên quan/ })).toBeNull();

    fireEvent.click(await within(panel).findByRole('button', { name: /Duyệt báo giá/ }));
    agree();
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
    // Chỉ một thông báo: câu thứ hai sẽ che mất kết quả duyệt.
    expect(mockToast.success.mock.calls).toEqual([['Đã duyệt báo giá.']]);
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(screen.queryByText('Không tìm thấy báo giá.')).toBeNull();
  });

  it.each([
    ['còn bước sau', 'approve', /Duyệt báo giá/, 'running', 'Đã duyệt; hồ sơ chờ bước duyệt tiếp theo.'],
    ['từ chối', 'reject', /Từ chối duyệt/, 'rejected', 'Đã từ chối duyệt báo giá.'],
  ])('người duyệt ngoài phạm vi, %s: về danh sách và giữ nguyên câu kết quả', async (_label, action, name, status, message) => {
    const back = jest.fn();
    mockApi.getProcedureDecisionOptions.mockResolvedValue({ canApprove: true, canReject: true, stepId: 's1', roleStage: 'A', blocker: null });
    mockApi.decideProcedure.mockResolvedValue({ status, currentStepId: null, currentRoleStage: null });
    const detail = fixtureDetail(fixtureVersion({ status: 'PENDING' }), {
      readOnly: true,
      approverOnly: true,
      awaitingMyApproval: procedureTarget,
    });
    mockApi.getQuote.mockResolvedValueOnce(detail).mockRejectedValue({ statusCode: 404, message: 'Không tìm thấy báo giá.' });
    render(<QuoteEditor quoteId="q1" onBack={back} onOpenCustomer={jest.fn()} onOpenOpportunity={jest.fn()} />);
    const panel = await approvalPanel();
    const button = await within(panel).findByRole('button', { name });
    if (action === 'reject') fireEvent.change(within(panel).getByRole('textbox'), { target: { value: 'Giá thấp.' } });
    fireEvent.click(button);
    agree();
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
    expect(mockToast.success.mock.calls).toEqual([[message]]);
  });

  it('người duyệt ngoài phạm vi: hồ sơ đã xử lý nơi khác thì báo không còn chờ duyệt và quay về danh sách', async () => {
    const back = jest.fn();
    mockApi.getProcedureDecisionOptions.mockResolvedValue({ canApprove: true, canReject: true, stepId: 's1', roleStage: 'A', blocker: null });
    mockApi.decideProcedure.mockRejectedValue({ statusCode: 409, message: 'Hồ sơ đã chuyển bước.' });
    const detail = fixtureDetail(fixtureVersion({ status: 'PENDING' }), {
      readOnly: true,
      approverOnly: true,
      awaitingMyApproval: procedureTarget,
    });
    mockApi.getQuote.mockResolvedValueOnce(detail).mockRejectedValue({ statusCode: 404, message: 'Không tìm thấy báo giá.' });
    render(<QuoteEditor quoteId="q1" onBack={back} onOpenCustomer={jest.fn()} onOpenOpportunity={jest.fn()} />);
    const panel = await approvalPanel();
    fireEvent.click(await within(panel).findByRole('button', { name: /Duyệt báo giá/ }));
    agree();
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
    expect(mockToast.success.mock.calls).toEqual([[QUOTE_APPROVER_LEFT_TEXT]]);
  });

  it('PAKD trình riêng chờ mình duyệt: khối duyệt PAKD có nút mở khối PAKD', async () => {
    renderEditor(
      fixtureDetail(fixtureVersion(), {
        awaitingMyApproval: { subject: 'BUSINESS_PLAN', mode: 'DIRECT', procedureInstanceId: null, procedureInstanceCode: null },
      }),
    );
    const planPanel = await screen.findByRole('region', { name: /Phương án kinh doanh: đang chờ/ });
    fireEvent.click(screen.getByRole('tab', { name: /^Lịch sử/ }));
    expect(document.getElementById('quote-section-business-plan')).toBeNull();
    fireEvent.click(within(planPanel).getByRole('button', { name: 'Mở Phương án kinh doanh' }));
    expect(screen.getByRole('tab', { name: 'Phương án kinh doanh' }).getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('quote-section-business-plan')).toBeTruthy();
  });

  it('TC-TSK-15: mở từ việc PAKD thì khối PAKD mở sẵn và có nút quay về Việc cần xử lý', async () => {
    const back = jest.fn();
    mockApi.getQuote.mockResolvedValue(fixtureDetail());
    render(
      <QuoteEditor quoteId="q1" openPanel="business-plan" onBack={jest.fn()} onBackToTasks={back} onOpenCustomer={jest.fn()} onOpenOpportunity={jest.fn()} />,
    );
    await screen.findByText('Thông tin chung');
    expect(screen.getByRole('tab', { name: 'Phương án kinh doanh' }).getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('quote-section-business-plan')).toBeTruthy();
    fireEvent.click(button('Quay lại Việc cần xử lý'));
    expect(back).toHaveBeenCalled();
  });

  it('mở bình thường: không có nút quay về Việc cần xử lý', async () => {
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    expect(screen.queryByRole('button', { name: 'Quay lại Việc cần xử lý' })).toBeNull();
  });
});

describe('Danh sách báo giá: Cần tôi duyệt (TC-TSK-16)', () => {
  const summary = { ...fixtureDetail(), version: undefined };

  it('không còn khối ở đầu danh sách; bộ lọc Cần tôi duyệt gửi awaitingMyApproval=true, tắt thì không gửi', async () => {
    mockApi.getMyTasks.mockResolvedValue(fixtureTaskList({ awaitingMe: [fixtureTask()] }));
    mockApi.listQuotes.mockResolvedValue({ items: [summary], total: 1 });
    render(<QuotesPage onOpen={jest.fn()} onCreate={jest.fn()} />);
    await waitFor(() => expect(mockApi.listQuotes).toHaveBeenCalled());
    expect(mockApi.listQuotes.mock.calls[0][0].awaitingMyApproval).toBeUndefined();

    fireEvent.click(screen.getByRole('radio', { name: 'Cần tôi duyệt' }));
    await waitFor(() => expect(mockApi.listQuotes).toHaveBeenLastCalledWith(expect.objectContaining({ awaitingMyApproval: true, page: 1 })));
    fireEvent.click(screen.getByRole('radio', { name: 'Tất cả báo giá' }));
    await waitFor(() => expect(mockApi.listQuotes.mock.calls.at(-1)?.[0].awaitingMyApproval).toBeUndefined());
    expect(screen.queryByText(/Cần tôi duyệt \(/)).toBeNull();
    expect(mockApi.getMyTasks).not.toHaveBeenCalled();
  });

  it('bật lọc Cần tôi duyệt mà không có báo giá thì câu trống riêng', async () => {
    mockApi.listQuotes.mockResolvedValue({ items: [], total: 0 });
    render(<QuotesPage onOpen={jest.fn()} onCreate={jest.fn()} />);
    await screen.findByText('Chưa có báo giá nào');
    fireEvent.click(screen.getByRole('radio', { name: 'Cần tôi duyệt' }));
    expect(await screen.findByText('Không có báo giá nào đang chờ bạn duyệt')).toBeTruthy();
  });
});


describe('Danh sách báo giá đang theo dõi', () => {
  beforeEach(() => {
    mockApi.getMyTasks.mockResolvedValue(fixtureTaskList());
  });

  it('Quản lý xem phản hồi, lịch hẹn và hai mức giá, lọc theo Sales rồi xoá bộ lọc ngay trong Theo dõi nhóm', async () => {
    mockCrm = { ...mockCrm, capabilities: { ...WRITER, canApproveQuote: true, canWriteQuote: false } };
    const quote = {
      ...fixtureDetail(),
      quoteName: 'Báo giá thiết bị',
      opportunityName: 'Gói điện',
      currentVersion: 2,
      totalAmount: 1800000,
      tracking: {
        latest: { signal: 'HELP', text: 'Cần nguồn nhập tốt hơn', nextAt: '2020-01-10T01:00:00Z' },
        lastSent: { version: 1, total: 2000000 },
        feedbackCount: 3,
      },
    };
    mockApi.listQuotes.mockResolvedValue({ items: [quote], total: 1 });
    const onOpen = jest.fn();
    render(<QuotesPage onOpen={onOpen} onCreate={jest.fn()} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Theo dõi nhóm' }));
    const row = within(await screen.findByRole('row', { name: /Báo giá thiết bị/ }));
    expect(row.getByText('Dự án · Gói điện')).toBeTruthy();
    expect(row.getByText('Cần hỗ trợ')).toBeTruthy();
    expect(row.getByText('Quá hẹn')).toBeTruthy();
    expect(row.getByText('Excel · 3 khác biệt')).toBeTruthy();
    expect(row.getByText('Phiên bản 1')).toBeTruthy();
    expect(row.getByText('2.000.000')).toBeTruthy();
    expect(row.getByText('1.800.000')).toBeTruthy();
    fireEvent.click(row.getByText('Cần nguồn nhập tốt hơn'));
    expect(onOpen).toHaveBeenCalledWith(quote.id);
    fireEvent.click(button('chọn Có phản hồi Excel'));
    fireEvent.click(button('chọn Nguyễn Văn An'));
    await waitFor(() => expect(mockApi.listQuotes).toHaveBeenLastCalledWith(expect.objectContaining({ tracking: 'feedback', ownerUserId: 'u1' })));
    fireEvent.click(button('Xoá bộ lọc'));
    await waitFor(() => expect(mockApi.listQuotes).toHaveBeenLastCalledWith(expect.objectContaining({ tracking: 'open', ownerUserId: '', page: 1 })));
  });

  it('Sales thấy dữ liệu chưa cập nhật, không có bộ lọc người phụ trách khi đang theo dõi cá nhân', async () => {
    mockApi.listQuotes.mockResolvedValue({ items: [fixtureDetail()], total: 1 });
    render(<QuotesPage onOpen={jest.fn()} onCreate={jest.fn()} />);
    expect(button('chọn Nguyễn Văn An')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Đang theo' }));
    expect(await screen.findByText('Chưa cập nhật')).toBeTruthy();
    expect(screen.getByText('Chưa gửi')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'chọn Nguyễn Văn An' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Theo dõi nhóm' })).toBeNull();
    fireEvent.click(button('chọn Khả thi'));
    fireEvent.click(screen.getByRole('radio', { name: 'Tất cả báo giá' }));
    await waitFor(() => expect(mockApi.listQuotes).toHaveBeenLastCalledWith(expect.objectContaining({ tracking: undefined })));
    expect(screen.queryByText('Chưa cập nhật')).toBeNull();
  });
});

describe('Trường thêm nhanh và "Lưu dùng lại" trên màn báo giá', () => {
  const SAVED = [
    { label: 'Thông tin liên hệ', type: 'TEXT' as const, value: 'HỒ THỌ\nDEV' },
    { label: 'Bảo hành', type: 'TEXT' as const, value: '12 tháng' },
  ];
  const openDetails = async () => {
    await screen.findByText('Thông tin chung');
    const block = screen.getByRole('region', { name: 'Cập nhật thông tin báo giá' });
    fireEvent.click(within(block).getByRole('button', { name: /Cập nhật thông tin báo giá/ }));
    return block;
  };

  it('không còn mục Chữ ký báo giá', async () => {
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    expect(screen.queryByRole('region', { name: 'Chữ ký báo giá' })).toBeNull();
  });

  it('màn lập mới tự thêm sẵn các trường đã lưu của người lập (đúng thứ tự, đã tick) và gửi kèm khi lập', async () => {
    mockApi.getMyQuoteSavedFields.mockResolvedValue({ fields: SAVED, updatedAt: '2026-12-01T00:00:00Z' });
    mockApi.listCustomers.mockResolvedValue({ items: [fixtureCustomer({ id: CUSTOMER_ID })] });
    mockApi.createQuote.mockResolvedValue({ id: 'q-new', code: 'BG-01' });
    stubOrganizations();
    render(<NewQuoteScreen onBack={jest.fn()} onCreated={jest.fn()} />);
    await waitFor(() => expect((screen.getByLabelText('Tên trường 1') as HTMLInputElement).value).toBe('Thông tin liên hệ'));
    expect((screen.getByLabelText('Giá trị 1') as HTMLTextAreaElement | HTMLInputElement).value).toBe('HỒ THỌ\nDEV');
    expect((screen.getByLabelText('Tên trường 2') as HTMLInputElement).value).toBe('Bảo hành');
    expect((screen.getByLabelText('Lưu dùng lại trường 1') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Lưu dùng lại trường 2') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(await screen.findByText('chọn Công ty A'));
    fireEvent.change(screen.getByLabelText(/^Tên báo giá/), { target: { value: 'Báo giá trạm bơm' } });
    await act(async () => {
      fireEvent.click(button('Lưu'));
    });
    expect(mockApi.createQuote).toHaveBeenCalledWith(
      expect.objectContaining({
        extraFields: [
          { label: 'Thông tin liên hệ', type: 'TEXT', value: 'HỒ THỌ\nDEV' },
          { label: 'Bảo hành', type: 'TEXT', value: '12 tháng' },
        ],
      }),
    );
  });

  it('màn lập mới: xoá hết hàng tự thêm thì vẫn gửi extraFields rỗng (server không thêm lại); tải lỗi thì không gửi (server tự thêm)', async () => {
    mockApi.getMyQuoteSavedFields.mockResolvedValue({ fields: SAVED, updatedAt: null });
    mockApi.listCustomers.mockResolvedValue({ items: [fixtureCustomer({ id: CUSTOMER_ID })] });
    mockApi.createQuote.mockResolvedValue({ id: 'q-new', code: 'BG-01' });
    stubOrganizations();
    const { unmount } = render(<NewQuoteScreen onBack={jest.fn()} onCreated={jest.fn()} />);
    await waitFor(() => expect(screen.getByLabelText('Tên trường 1')).toBeTruthy());
    fireEvent.click(screen.getByLabelText('Xoá trường Thông tin liên hệ'));
    fireEvent.click(screen.getByLabelText('Xoá trường Bảo hành'));
    fireEvent.click(await screen.findByText('chọn Công ty A'));
    fireEvent.change(screen.getByLabelText(/^Tên báo giá/), { target: { value: 'A' } });
    await act(async () => {
      fireEvent.click(button('Lưu'));
    });
    expect(mockApi.createQuote).toHaveBeenCalledWith(expect.objectContaining({ extraFields: [] }));
    unmount();

    mockApi.getMyQuoteSavedFields.mockRejectedValue(new Error('lỗi'));
    mockApi.createQuote.mockClear();
    render(<NewQuoteScreen onBack={jest.fn()} onCreated={jest.fn()} />);
    fireEvent.click(await screen.findByText('chọn Công ty A'));
    fireEvent.change(screen.getByLabelText(/^Tên báo giá/), { target: { value: 'B' } });
    await act(async () => {
      fireEvent.click(button('Lưu'));
    });
    expect(mockApi.createQuote.mock.calls.at(-1)?.[0]).not.toHaveProperty('extraFields');
  });

  it('tick "Lưu dùng lại" lưu tên, kiểu, giá trị hiện tại của hàng; bỏ tick thì gỡ; chỉ hàng được tick mới lưu', async () => {
    mockApi.getMyQuoteSavedFields.mockResolvedValue({ fields: [], updatedAt: null });
    mockApi.saveMyQuoteSavedFields.mockImplementation(async (body: { fields: unknown[] }) => ({ fields: body.fields, updatedAt: 'x' }));
    renderEditor(fixtureDetail(fixtureVersion({ form: { ...fixtureVersion().form, extraFields: [{ id: 'aaaa1111', label: 'Bảo hành', type: 'TEXT', value: '12 tháng' }, { id: 'bbbb2222', label: 'Giao hàng', type: 'TEXT', value: 'Tại kho' }] } })));
    const block = await openDetails();
    const tick1 = () => within(block).getByLabelText('Lưu dùng lại trường 1') as HTMLInputElement;
    await waitFor(() => expect(tick1().disabled).toBe(false));
    expect(tick1().checked).toBe(false);
    fireEvent.click(tick1());
    await waitFor(() => expect(mockApi.saveMyQuoteSavedFields).toHaveBeenCalledWith({ fields: [{ label: 'Bảo hành', type: 'TEXT', value: '12 tháng' }] }));
    await waitFor(() => expect(tick1().checked).toBe(true));
    expect((within(block).getByLabelText('Lưu dùng lại trường 2') as HTMLInputElement).checked).toBe(false);
    // Tick hàng thứ hai: thêm vào cuối; sửa giá trị ở báo giá không tự đổi bản đã lưu.
    fireEvent.change(within(block).getByLabelText('Giá trị 1'), { target: { value: '24 tháng' } });
    expect(mockApi.saveMyQuoteSavedFields).toHaveBeenCalledTimes(1);
    fireEvent.click(within(block).getByLabelText('Lưu dùng lại trường 2'));
    await waitFor(() =>
      expect(mockApi.saveMyQuoteSavedFields).toHaveBeenLastCalledWith({
        fields: [
          { label: 'Bảo hành', type: 'TEXT', value: '12 tháng' },
          { label: 'Giao hàng', type: 'TEXT', value: 'Tại kho' },
        ],
      }),
    );
    // Bỏ tick hàng 1: gỡ khỏi danh sách đã lưu.
    await waitFor(() => expect(tick1().checked).toBe(true));
    fireEvent.click(tick1());
    await waitFor(() => expect(mockApi.saveMyQuoteSavedFields).toHaveBeenLastCalledWith({ fields: [{ label: 'Giao hàng', type: 'TEXT', value: 'Tại kho' }] }));
    await waitFor(() => expect(tick1().checked).toBe(false));
    // Tick lại sau khi sửa: cập nhật giá trị mặc định.
    fireEvent.click(tick1());
    await waitFor(() =>
      expect(mockApi.saveMyQuoteSavedFields).toHaveBeenLastCalledWith({
        fields: [
          { label: 'Giao hàng', type: 'TEXT', value: 'Tại kho' },
          { label: 'Bảo hành', type: 'TEXT', value: '24 tháng' },
        ],
      }),
    );
  });

  it('không tick được khi chưa tải xong danh sách đã lưu hoặc tải lỗi', async () => {
    mockApi.getMyQuoteSavedFields.mockRejectedValue(new Error('lỗi'));
    renderEditor(fixtureDetail(fixtureVersion({ form: { ...fixtureVersion().form, extraFields: [{ id: 'aaaa1111', label: 'Bảo hành', type: 'TEXT', value: '12 tháng' }] } })));
    const block = await openDetails();
    expect((within(block).getByLabelText('Lưu dùng lại trường 1') as HTMLInputElement).disabled).toBe(true);
  });

  it('thêm trường nhanh trong khối thông tin báo giá rồi Lưu gửi extraFields theo thứ tự', async () => {
    mockApi.updateQuoteVersion.mockResolvedValue(fixtureDetail());
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    const block = screen.getByRole('region', { name: 'Cập nhật thông tin báo giá' });
    fireEvent.click(within(block).getByRole('button', { name: /Cập nhật thông tin báo giá/ }));
    fireEvent.click(within(block).getByRole('button', { name: /Thêm trường/ }));
    fireEvent.change(within(block).getByLabelText('Tên trường 1'), { target: { value: 'Bảo hành' } });
    fireEvent.change(within(block).getByLabelText('Giá trị 1'), { target: { value: '12 tháng' } });
    fireEvent.keyDown(within(block).getByLabelText('Giá trị 1'), { key: 'Enter', ctrlKey: true });
    fireEvent.change(within(block).getByLabelText('Tên trường 2'), { target: { value: 'Giao hàng' } });
    fireEvent.change(within(block).getByLabelText('Giá trị 2'), { target: { value: 'Tại kho' } });
    fireEvent.click(button('Lưu'));
    await waitFor(() =>
      expect(mockApi.updateQuoteVersion).toHaveBeenCalledWith(
        'q1',
        1,
        expect.objectContaining({
          extraFields: [
            { label: 'Bảo hành', type: 'TEXT', value: '12 tháng' },
            { label: 'Giao hàng', type: 'TEXT', value: 'Tại kho' },
          ],
        }),
      ),
    );
  });

  it('người chỉ xem không thấy nút thêm trường', async () => {
    mockCrm = { ...mockCrm, capabilities: READER };
    renderEditor(fixtureDetail(fixtureVersion({ form: { ...fixtureVersion().form, extraFields: [{ id: 'aaaa1111', label: 'Bảo hành', type: 'TEXT', value: '12 tháng' }] } })));
    await screen.findByText('Thông tin chung');
    const block = screen.getByRole('region', { name: 'Cập nhật thông tin báo giá' });
    fireEvent.click(within(block).getByRole('button', { name: /Cập nhật thông tin báo giá/ }));
    expect(within(block).queryByRole('button', { name: /Thêm trường/ })).toBeNull();
    expect(within(block).getByText('12 tháng')).toBeTruthy();
  });
});

describe('Cột thêm nhanh và dòng tự do trong bảng dòng hàng', () => {
  const COLUMN: QuoteLineColumn = { id: 'abcd1234', label: 'Bảo hành', type: 'TEXT', visible: true };
  const withColumns = (lines = [fixtureLine({ extraValues: { abcd1234: '12 tháng' } })], columns: QuoteLineColumn[] = [COLUMN], patch: Partial<QuoteVersion> = {}) =>
    fixtureVersion({ lines, form: { ...fixtureVersion().form, lineColumns: columns }, ...patch });
  const table = () => screen.getByRole('region', { name: 'Dòng báo giá' }) as HTMLElement;

  it('cột thêm nhanh hiện trong bảng, ô nhập được ngay: rời ô là lưu theo id dòng, id cột, với revision mới nhất', async () => {
    const saved = withColumns();
    mockApi.updateQuoteVersion.mockResolvedValue(fixtureDetail(withColumns([fixtureLine({ extraValues: { abcd1234: '24 tháng' } })], [COLUMN], { revision: 4 })));
    renderEditor(fixtureDetail(saved));
    await screen.findByText('Thông tin chung');
    const cell = screen.getByLabelText('Dòng 1, cột Bảo hành') as HTMLInputElement;
    expect(cell.value).toBe('12 tháng');
    fireEvent.change(cell, { target: { value: '24 tháng' } });
    fireEvent.blur(cell);
    await waitFor(() => expect(mockApi.updateQuoteVersion).toHaveBeenCalledWith('q1', 1, { revision: 3, lineCells: { l1: { abcd1234: '24 tháng' } } }));
    await waitFor(() => expect((screen.getByLabelText('Dòng 1, cột Bảo hành') as HTMLInputElement).value).toBe('24 tháng'));
    // Xoá ô: gửi null; không đổi thì không gọi API.
    mockApi.updateQuoteVersion.mockClear();
    fireEvent.blur(screen.getByLabelText('Dòng 1, cột Bảo hành'));
    expect(mockApi.updateQuoteVersion).not.toHaveBeenCalled();
  });

  it('cột số, tiền: gõ định dạng 10.000, gửi số; số sai không gửi', async () => {
    const money = { id: 'efgh5678', label: 'Phí lắp', type: 'MONEY' as const, visible: true };
    mockApi.updateQuoteVersion.mockResolvedValue(fixtureDetail(withColumns([fixtureLine()], [money], { revision: 4 })));
    renderEditor(fixtureDetail(withColumns([fixtureLine()], [money])));
    await screen.findByText('Thông tin chung');
    const cell = screen.getByLabelText('Dòng 1, cột Phí lắp') as HTMLInputElement;
    fireEvent.change(cell, { target: { value: '1500000' } });
    expect(cell.value).toBe('1.500.000');
    fireEvent.blur(cell);
    await waitFor(() => expect(mockApi.updateQuoteVersion).toHaveBeenCalledWith('q1', 1, { revision: 3, lineCells: { l1: { efgh5678: 1_500_000 } } }));
  });

  it('cột bị ẩn không hiện trong bảng và không có ô nhập', async () => {
    renderEditor(fixtureDetail(withColumns([fixtureLine({ extraValues: { abcd1234: 'x' } })], [{ ...COLUMN, visible: false }])));
    await screen.findByText('Thông tin chung');
    expect(screen.queryByLabelText('Dòng 1, cột Bảo hành')).toBeNull();
    expect(within(table()).queryByText('Bảo hành')).toBeNull();
  });

  const openColumns = async () => {
    await screen.findByText('Thông tin chung');
    fireEvent.click(screen.getByRole('button', { name: /^Cột/ }));
    return screen.findByRole('group', { name: 'Cột của bảng dòng hàng' });
  };
  const DEFAULT_ORDER = ['std:lineNo', 'std:material', 'std:quantity', 'std:stock', 'std:listPrice', 'std:priceSource', 'std:policies', 'std:discount', 'std:unitPrice', 'std:lineAmount', 'std:vat', 'std:cost', 'std:margin'];
  const withOrder = (columns: QuoteLineColumn[], order: string[], patch: Partial<QuoteVersion> = {}, hidden: string[] = []) =>
    fixtureDetail(fixtureVersion({ lines: [fixtureLine()], form: { ...fixtureVersion().form, lineColumns: columns, lineColumnOrder: order, hiddenLineColumns: hidden }, ...patch }));

  it('hộp Cột: MỘT danh sách mọi cột (cột chuẩn và cột thêm nhanh) theo thứ tự hiển thị; STT, Mặt hàng, Số lượng không tắt được; không còn nhóm "Cột có sẵn" riêng', async () => {
    renderEditor(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234']));
    const panel = await openColumns();
    expect(within(panel).queryByText('Cột có sẵn')).toBeNull();
    expect(within(panel).queryByRole('combobox')).toBeNull();
    expect(within(panel).getAllByRole('listitem')).toHaveLength(14);
    for (const name of ['STT', 'Mặt hàng', 'Số lượng']) expect((within(panel).getByLabelText(`Hiện cột ${name}`) as HTMLInputElement).disabled).toBe(true);
    expect((within(panel).getByLabelText('Hiện cột VAT') as HTMLInputElement).disabled).toBe(false);
    expect((within(panel).getByLabelText('Tên cột Bảo hành') as HTMLInputElement).value).toBe('Bảo hành');
    expect(within(panel).getByLabelText('Kéo cột Bảo hành để đổi vị trí')).toBeTruthy();
  });

  it('hộp Cột: bật/tắt tức thì (cột chuẩn vào hiddenLineColumns, cột thêm nhanh vào visible); báo giá đã tắt cột thì ô bỏ tick', async () => {
    mockApi.updateQuoteVersion.mockResolvedValue(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234'], { revision: 4 }));
    renderEditor(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234'], {}, ['listPrice']));
    const panel = await openColumns();
    expect((within(panel).getByLabelText('Hiện cột Đơn giá gốc') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(within(panel).getByLabelText('Hiện cột VAT'));
    await waitFor(() => expect(mockApi.updateQuoteVersion).toHaveBeenLastCalledWith('q1', 1, { revision: 3, hiddenLineColumns: ['listPrice', 'vat'] }));
    fireEvent.click(within(panel).getByLabelText('Hiện cột Bảo hành'));
    await waitFor(() =>
      expect(mockApi.updateQuoteVersion).toHaveBeenLastCalledWith('q1', 1, { revision: 4, lineColumns: [{ id: 'abcd1234', label: 'Bảo hành', type: 'TEXT', visible: false }] }),
    );
  });

  it('hộp Cột: không có quyền xem giá vốn thì không có hàng Giá vốn ước tính, Biên (vẫn giữ trong thứ tự)', async () => {
    renderEditor(withOrder([], DEFAULT_ORDER, { costHidden: true }));
    const panel = await openColumns();
    expect(within(panel).getAllByRole('listitem')).toHaveLength(11);
    expect(within(panel).queryByLabelText('Hiện cột Giá vốn ước tính')).toBeNull();
    expect(within(panel).queryByLabelText('Hiện cột Biên')).toBeNull();
  });

  it('hộp Cột: ↑ ↓ đổi vị trí (kể cả cột chuẩn), lưu thứ tự đầy đủ tức thì; hàng đầu không lên, hàng cuối không xuống', async () => {
    mockApi.updateQuoteVersion.mockResolvedValue(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234'], { revision: 4 }));
    renderEditor(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234']));
    const panel = await openColumns();
    expect((within(panel).getByLabelText('Đưa cột STT lên') as HTMLButtonElement).disabled).toBe(true);
    expect((within(panel).getByLabelText('Đưa cột Bảo hành xuống') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(panel).getByLabelText('Đưa cột Bảo hành lên'));
    await waitFor(() =>
      expect(mockApi.updateQuoteVersion).toHaveBeenLastCalledWith('q1', 1, { revision: 3, lineColumnOrder: [...DEFAULT_ORDER.slice(0, 12), 'abcd1234', 'std:margin'] }),
    );
    fireEvent.click(within(panel).getByLabelText('Đưa cột Mặt hàng xuống'));
    await waitFor(() =>
      expect(mockApi.updateQuoteVersion).toHaveBeenLastCalledWith('q1', 1, { revision: 4, lineColumnOrder: ['std:lineNo', 'std:quantity', 'std:material', ...DEFAULT_ORDER.slice(3), 'abcd1234'] }),
    );
  });

  it('hộp Cột: kéo tay nắm ⋮⋮ thả lên một hàng thì đứng ngay trước hàng đó; thả vào vùng cuối thì xuống cuối', async () => {
    mockApi.updateQuoteVersion.mockResolvedValue(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234'], { revision: 4 }));
    renderEditor(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234']));
    const panel = await openColumns();
    const grip = within(panel).getByLabelText('Kéo cột Bảo hành để đổi vị trí');
    fireEvent.dragStart(grip, { dataTransfer: { setData: jest.fn(), effectAllowed: '' } });
    fireEvent.drop(within(panel).getByLabelText('Hiện cột Đơn giá gốc').closest('[role=listitem]') as HTMLElement);
    await waitFor(() =>
      expect(mockApi.updateQuoteVersion).toHaveBeenLastCalledWith('q1', 1, { revision: 3, lineColumnOrder: [...DEFAULT_ORDER.slice(0, 4), 'abcd1234', ...DEFAULT_ORDER.slice(4)] }),
    );
    fireEvent.dragStart(within(panel).getByLabelText('Kéo cột STT để đổi vị trí'), { dataTransfer: { setData: jest.fn(), effectAllowed: '' } });
    fireEvent.drop(within(panel).getByText('Thả vào đây để đưa xuống cuối'));
    await waitFor(() =>
      expect(mockApi.updateQuoteVersion).toHaveBeenLastCalledWith('q1', 1, { revision: 4, lineColumnOrder: [...DEFAULT_ORDER.slice(1), 'abcd1234', 'std:lineNo'] }),
    );
  });

  it('hộp Cột: thêm cột chỉ cần tên; mặc định chèn cuối bảng, hoặc sau hàng đang chọn, hoặc sau cột chọn ở ô "Chèn sau"', async () => {
    mockApi.updateQuoteVersion.mockResolvedValue(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234'], { revision: 4 }));
    renderEditor(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234']));
    const panel = await openColumns();
    // Mặc định: cuối bảng.
    fireEvent.click(within(panel).getByRole('button', { name: /Thêm cột/ }));
    expect(afterColumnValue(panel)).toBe('__end');
    fireEvent.change(within(panel).getByLabelText('Tên cột mới'), { target: { value: '  Giá nhập ' } });
    fireEvent.keyDown(within(panel).getByLabelText('Tên cột mới'), { key: 'Enter' });
    await waitFor(() => expect(mockApi.updateQuoteVersion).toHaveBeenCalledTimes(1));
    const first = mockApi.updateQuoteVersion.mock.calls[0][2];
    expect(first.lineColumns).toEqual([{ id: 'abcd1234', label: 'Bảo hành', type: 'TEXT', visible: true }, { id: expect.stringMatching(/^[a-z0-9]{10}$/), label: 'Giá nhập', type: 'TEXT', visible: true }]);
    expect(first.lineColumnOrder).toEqual([...DEFAULT_ORDER, 'abcd1234', first.lineColumns[1].id]);
    // Chọn ở ô "Chèn sau": sau Mặt hàng.
    fireEvent.click(within(panel).getByRole('button', { name: 'chọn Mặt hàng' }));
    fireEvent.change(within(panel).getByLabelText('Tên cột mới'), { target: { value: 'Ghi chú' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Thêm' }));
    await waitFor(() => expect(mockApi.updateQuoteVersion).toHaveBeenCalledTimes(2));
    const second = mockApi.updateQuoteVersion.mock.calls[1][2];
    expect(second.lineColumnOrder.slice(0, 4)).toEqual(['std:lineNo', 'std:material', second.lineColumns[1].id, 'std:quantity']);
  });

  it('hộp Cột: bấm một hàng để chọn rồi "Thêm cột" thì chèn sau hàng đó', async () => {
    mockApi.updateQuoteVersion.mockResolvedValue(withOrder([], DEFAULT_ORDER, { revision: 4 }));
    renderEditor(withOrder([], DEFAULT_ORDER));
    const panel = await openColumns();
    fireEvent.mouseDown(within(panel).getByLabelText('Hiện cột Thành tiền').closest('[role=listitem]') as HTMLElement);
    fireEvent.click(within(panel).getByRole('button', { name: /Thêm cột/ }));
    expect(afterColumnValue(panel)).toBe('std:lineAmount');
    fireEvent.change(within(panel).getByLabelText('Tên cột mới'), { target: { value: 'Bảo hành' } });
    fireEvent.keyDown(within(panel).getByLabelText('Tên cột mới'), { key: 'Enter' });
    await waitFor(() => expect(mockApi.updateQuoteVersion).toHaveBeenCalled());
    const order = mockApi.updateQuoteVersion.mock.calls[0][2].lineColumnOrder as string[];
    expect(order.indexOf('std:lineAmount') + 1).toBe(order.findIndex((token) => !token.startsWith('std:')));
  });

  it('hộp Cột: tên trùng cột có sẵn hoặc trùng nhau bị chặn ngay, không gọi API; đổi tên lưu khi rời ô', async () => {
    mockApi.updateQuoteVersion.mockResolvedValue(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234'], { revision: 4 }));
    renderEditor(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234']));
    const panel = await openColumns();
    fireEvent.click(within(panel).getByRole('button', { name: /Thêm cột/ }));
    fireEvent.change(within(panel).getByLabelText('Tên cột mới'), { target: { value: 'Đơn giá' } });
    fireEvent.keyDown(within(panel).getByLabelText('Tên cột mới'), { key: 'Enter' });
    fireEvent.change(within(panel).getByLabelText('Tên cột mới'), { target: { value: ' bảo  HÀNH ' } });
    fireEvent.keyDown(within(panel).getByLabelText('Tên cột mới'), { key: 'Enter' });
    expect(mockApi.updateQuoteVersion).not.toHaveBeenCalled();
    const name = within(panel).getByLabelText('Tên cột Bảo hành');
    fireEvent.change(name, { target: { value: 'Thời hạn BH' } });
    fireEvent.blur(name);
    await waitFor(() =>
      expect(mockApi.updateQuoteVersion).toHaveBeenLastCalledWith('q1', 1, { revision: 3, lineColumns: [{ id: 'abcd1234', label: 'Thời hạn BH', type: 'TEXT', visible: true }] }),
    );
  });

  it('hộp Cột: tick "Lưu dùng lại" lưu bố cục (thứ tự, cột tắt, cột đã tick) theo tài khoản; bỏ tick thì gỡ cột khỏi bố cục', async () => {
    mockApi.getMyQuoteSavedLayout.mockResolvedValue({ items: [], updatedAt: null });
    renderEditor(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234'], {}, ['vat']));
    const panel = await openColumns();
    expect(within(panel).getAllByText('Lưu dùng lại')).toHaveLength(1);
    await waitFor(() => expect((within(panel).getByLabelText('Lưu dùng lại cột Bảo hành') as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(within(panel).getByLabelText('Lưu dùng lại cột Bảo hành'));
    await waitFor(() => expect(mockApi.saveMyQuoteSavedLayout).toHaveBeenCalled());
    const items = mockApi.saveMyQuoteSavedLayout.mock.calls[0][0].items;
    expect(items).toHaveLength(14);
    expect(items[0]).toEqual({ kind: 'std', key: 'lineNo', visible: true });
    expect(items.find((item: { key?: string }) => item.key === 'vat')).toEqual({ kind: 'std', key: 'vat', visible: false });
    expect(items.at(-1)).toEqual({ kind: 'col', label: 'Bảo hành', type: 'TEXT', visible: true });
    await waitFor(() => expect((within(panel).getByLabelText('Lưu dùng lại cột Bảo hành') as HTMLInputElement).checked).toBe(true));
    fireEvent.click(within(panel).getByLabelText('Lưu dùng lại cột Bảo hành'));
    await waitFor(() => expect(mockApi.saveMyQuoteSavedLayout.mock.calls.at(-1)?.[0].items.some((item: { kind: string }) => item.kind === 'col')).toBe(false));
  });

  it('hộp Cột: "Lưu làm mặc định của tôi" lưu bố cục hiện tại; "Bỏ bố cục đã lưu" gửi rỗng; "Khôi phục mặc định" về thứ tự gốc, hiện hết', async () => {
    mockApi.getMyQuoteSavedLayout.mockResolvedValue({ items: [{ kind: 'std', key: 'vat', visible: false }], updatedAt: null });
    mockApi.updateQuoteVersion.mockResolvedValue(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234'], { revision: 4 }));
    renderEditor(withOrder([{ ...COLUMN, visible: false }], ['abcd1234', ...DEFAULT_ORDER], {}, ['vat']));
    const panel = await openColumns();
    const save = await within(panel).findByRole('button', { name: 'Lưu làm mặc định của tôi' });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(mockApi.saveMyQuoteSavedLayout).toHaveBeenCalledTimes(1));
    expect(mockApi.saveMyQuoteSavedLayout.mock.calls[0][0].items.map((item: { key?: string }) => item.key)).toEqual(DEFAULT_ORDER.map((token) => token.slice(4)));
    fireEvent.click(await within(panel).findByRole('button', { name: 'Bỏ bố cục đã lưu' }));
    await waitFor(() => expect(mockApi.saveMyQuoteSavedLayout).toHaveBeenLastCalledWith({ items: [] }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Khôi phục mặc định' }));
    await waitFor(() =>
      expect(mockApi.updateQuoteVersion).toHaveBeenLastCalledWith('q1', 1, {
        revision: 3,
        hiddenLineColumns: [],
        lineColumnOrder: null,
        lineColumns: [{ id: 'abcd1234', label: 'Bảo hành', type: 'TEXT', visible: true }],
      }),
    );
  });

  it('bảng dòng hàng vẽ cột theo thứ tự của báo giá (cột thêm nhanh xen giữa cột chuẩn)', async () => {
    renderEditor(withOrder([COLUMN], ['std:lineNo', 'abcd1234', 'std:material', 'std:quantity', 'std:stock', 'std:listPrice', 'std:priceSource', 'std:policies', 'std:discount', 'std:unitPrice', 'std:lineAmount', 'std:vat', 'std:cost', 'std:margin']));
    await screen.findByText('Thông tin chung');
    const row = screen.getAllByRole('row', { name: /^Dòng 1:/ })[0];
    const cells = Array.from(row.querySelectorAll('td'));
    expect(cells[0].textContent).toBe('1');
    expect(cells[1].querySelector('textarea, input')).toBeTruthy();
    expect(cells[2].textContent).toContain('Máy bơm');
  });

  it('hộp Cột đóng khi bấm ra ngoài hoặc Esc, không hỏi gì; tên cột đang gõ dở được lưu nốt trước khi đóng', async () => {
    mockApi.updateQuoteVersion.mockResolvedValue(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234'], { revision: 4 }));
    renderEditor(withOrder([COLUMN], [...DEFAULT_ORDER, 'abcd1234']));
    let panel = await openColumns();
    fireEvent.click(within(panel).getByRole('button', { name: /Thêm cột/ }));
    fireEvent.change(within(panel).getByLabelText('Tên cột mới'), { target: { value: 'Dở dang' } });
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Cột của bảng dòng hàng' })).toBeNull());
    await waitFor(() =>
      expect(mockApi.updateQuoteVersion).toHaveBeenCalledWith('q1', 1, expect.objectContaining({ lineColumns: expect.arrayContaining([expect.objectContaining({ label: 'Dở dang', type: 'TEXT', visible: true })]) })),
    );
    // Bấm trong hộp thì không đóng; Esc thì đóng.
    panel = await openColumns();
    fireEvent.mouseDown(within(panel).getByText('Cột của bảng dòng hàng'));
    expect(screen.queryByRole('group', { name: 'Cột của bảng dòng hàng' })).not.toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Cột của bảng dòng hàng' })).toBeNull());
  });

  it('nút Dòng tự do: gõ tên, ĐVT, số lượng, đơn giá, thuế rồi Thêm gửi addQuoteLine; tick Nhớ lưu gợi ý của người dùng', async () => {
    const free = fixtureLine({ id: 'l2', lineNo: 2, materialId: '00000000-0000-4000-8000-000000000001', materialCode: '', materialName: 'Công lắp đặt', materialKind: 'SERVICE', estUnitCost: null, margin: null });
    mockApi.addQuoteLine.mockResolvedValue(fixtureDetail(fixtureVersion({ revision: 4, lines: [fixtureLine(), free] })));
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    fireEvent.click(screen.getByRole('button', { name: 'Dòng tự do' }));
    const row = await screen.findByRole('group', { name: 'Thêm dòng tự do' });
    fireEvent.click(within(row).getByRole('button', { name: 'Thêm' }));
    expect(await within(row).findByText('Vui lòng nhập tên hàng hoá, dịch vụ.')).toBeTruthy();
    expect(mockApi.addQuoteLine).not.toHaveBeenCalled();
    fireEvent.change(row.querySelector('[data-free="name"]') as HTMLInputElement, { target: { value: '  Công lắp đặt ' } });
    fireEvent.change(row.querySelector('[data-free="unit"]') as HTMLInputElement, { target: { value: 'Gói' } });
    fireEvent.change(row.querySelector('[data-free="quantity"]') as HTMLInputElement, { target: { value: '2' } });
    fireEvent.change(row.querySelector('[data-free="price"]') as HTMLInputElement, { target: { value: '1500000' } });
    fireEvent.change(row.querySelector('[data-free="vat"]') as HTMLInputElement, { target: { value: '8' } });
    fireEvent.click(within(row).getByLabelText('Nhớ'));
    fireEvent.click(within(row).getByRole('button', { name: 'Thêm' }));
    await waitFor(() =>
      expect(mockApi.addQuoteLine).toHaveBeenCalledWith('q1', 1, {
        revision: 3,
        freeName: 'Công lắp đặt',
        unit: 'Gói',
        quantity: 2,
        overrideUnitPrice: 1_500_000,
        overrideVatRate: 8,
      }),
    );
    await waitFor(() =>
      expect(mockApi.saveMyQuoteSavedItems).toHaveBeenCalledWith({ items: [{ name: 'Công lắp đặt', unit: 'Gói', unitPrice: 1_500_000, vatRate: 8 }] }),
    );
    // Dòng tự do hiện thẻ "Dòng tự do", giá vốn "Không có", biên không báo thiếu giá vốn.
    const freeRow = await screen.findByRole('row', { name: 'Dòng 2: Công lắp đặt' });
    expect(within(freeRow).getByText('Dòng tự do')).toBeTruthy();
    // Chính sách đã áp và giá vốn đều "Không có"; biên không báo thiếu giá vốn.
    expect(within(freeRow).getAllByText('Không có')).toHaveLength(2);
    expect(within(freeRow).queryByText('Chưa có giá vốn')).toBeNull();
  });

  it('gõ tên đã nhớ thì tự điền ĐVT, đơn giá, thuế; lỗi từ server hiện ngay trong khung, không mất dữ liệu đã gõ', async () => {
    mockApi.getMyQuoteSavedItems.mockResolvedValue({ items: [{ name: 'Công lắp đặt', unit: 'Gói', unitPrice: 2_000_000, vatRate: 8 }], updatedAt: null });
    mockApi.addQuoteLine.mockRejectedValue({ message: 'Vui lòng nhập đơn giá cho dòng tự do.', code: 'PRICE_REQUIRED' });
    renderEditor(fixtureDetail());
    await screen.findByText('Thông tin chung');
    fireEvent.click(screen.getByRole('button', { name: 'Dòng tự do' }));
    const row = await screen.findByRole('group', { name: 'Thêm dòng tự do' });
    await waitFor(() => expect(row.querySelector('datalist option')).toBeTruthy());
    fireEvent.change(row.querySelector('[data-free="name"]') as HTMLInputElement, { target: { value: 'công lắp đặt' } });
    expect((row.querySelector('[data-free="unit"]') as HTMLInputElement).value).toBe('Gói');
    expect((row.querySelector('[data-free="price"]') as HTMLInputElement).value).toBe('2.000.000');
    expect((row.querySelector('[data-free="vat"]') as HTMLInputElement).value).toBe('8');
    fireEvent.click(within(row).getByRole('button', { name: 'Thêm' }));
    expect(await within(row).findByText('Vui lòng nhập đơn giá cho dòng tự do.')).toBeTruthy();
    expect((row.querySelector('[data-free="name"]') as HTMLInputElement).value).toBe('công lắp đặt');
  });

  it('sửa dòng tự do: hộp sửa có tên, ĐVT, số lượng, đơn giá, thuế (không ghi đè giá); gửi freeName', async () => {
    const free = fixtureLine({
      id: 'l2',
      lineNo: 2,
      materialId: '00000000-0000-4000-8000-000000000001',
      materialCode: '',
      materialName: 'Công lắp đặt',
      materialKind: 'SERVICE',
      unit: 'Gói',
      priceSource: 'MANUAL',
      overrideUnitPrice: 1_500_000,
      estUnitCost: null,
      margin: null,
    });
    mockApi.updateQuoteLine.mockResolvedValue(fixtureDetail(fixtureVersion({ revision: 4, lines: [free] })));
    renderEditor(fixtureDetail(fixtureVersion({ lines: [free] })));
    await screen.findByText('Thông tin chung');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa dòng 2' }));
    const dialog = await screen.findByRole('dialog', { name: /dòng tự do/ });
    expect(within(dialog).queryByText('Ghi đè giá')).toBeNull();
    fireEvent.change(within(dialog).getByDisplayValue('Công lắp đặt'), { target: { value: 'Công lắp đặt tại chỗ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    await waitFor(() =>
      expect(mockApi.updateQuoteLine).toHaveBeenCalledWith(
        'q1',
        1,
        'l2',
        expect.objectContaining({ revision: 3, materialId: free.materialId, freeName: 'Công lắp đặt tại chỗ', overrideUnitPrice: 1_500_000, overrideDiscountPercent: null }),
      ),
    );
  });

  it('báo giá không còn Nháp hoặc người chỉ xem: không có nút Cột, Dòng tự do; ô cột chỉ là chữ', async () => {
    renderEditor(fixtureDetail(withColumns([fixtureLine({ extraValues: { abcd1234: '12 tháng' } })], [COLUMN], { status: 'SENT', versionNo: 2 })));
    await screen.findByText('Thông tin chung');
    expect(screen.queryByRole('button', { name: /^Cột/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Dòng tự do' })).toBeNull();
    expect(screen.queryByLabelText('Dòng 1, cột Bảo hành')).toBeNull();
    expect(within(table()).getByText('12 tháng')).toBeTruthy();
  });

  it('dòng tự do: không còn ghi chú dài dưới tổng tiền', async () => {
    const free = fixtureLine({ id: 'l2', lineNo: 2, materialId: '00000000-0000-4000-8000-000000000001', materialCode: '', materialKind: 'SERVICE', estUnitCost: null, margin: null });
    renderEditor(fixtureDetail(fixtureVersion({ lines: [fixtureLine(), free] })));
    await screen.findByText('Thông tin chung');
    expect(screen.queryByText(/dòng tự do không có giá vốn/)).toBeNull();
  });
});

describe('Kéo thả đổi vị trí dòng hàng trên màn báo giá', () => {
  const A = fixtureLine({ id: 'l1', lineNo: 1, materialName: 'Máy bơm' });
  const B = fixtureLine({ id: 'l2', lineNo: 2, materialName: 'Van một chiều' });
  const handle = (lineNo: number) => screen.findByRole('button', { name: `Đổi vị trí dòng ${lineNo}` });
  const names = () => screen.getAllByRole('row', { name: /^Dòng \d+:/ }).map((row) => row.getAttribute('aria-label')?.replace(/^(Dòng \d+:).*?(Máy bơm|Van một chiều)$/, '$1 $2'));

  it('UI-03: hiện thứ tự mới ngay, gửi lineSequence kèm revision, lưu xong theo dữ liệu máy chủ', async () => {
    let resolve: (value: QuoteDetail) => void = () => undefined;
    mockApi.updateQuoteVersion.mockReturnValueOnce(new Promise<QuoteDetail>((done) => (resolve = done)));
    renderEditor(fixtureDetail(fixtureVersion({ lines: [A, B] })));
    fireEvent.keyDown(await handle(1), { key: 'ArrowDown' });
    expect(names()).toEqual(['Dòng 1: Van một chiều', 'Dòng 2: Máy bơm']);
    expect((await handle(1)).getAttribute('aria-disabled')).toBe('true');
    await waitFor(() => expect(mockApi.updateQuoteVersion).toHaveBeenCalledWith('q1', 1, { revision: 3, lineSequence: ['l2', 'l1'] }));
    await act(async () => resolve(fixtureDetail(fixtureVersion({ revision: 4, lines: [{ ...B, lineNo: 1 }, { ...A, lineNo: 2 }] }))));
    expect(names()).toEqual(['Dòng 1: Van một chiều', 'Dòng 2: Máy bơm']);
    expect((await handle(1)).getAttribute('aria-disabled')).toBe('false');
  });

  it('UI-07: lưu lỗi thì báo và về thứ tự cũ', async () => {
    mockApi.updateQuoteVersion.mockRejectedValueOnce({ status: 409, code: 'STALE_VERSION', message: 'Báo giá vừa được người khác sửa.' });
    renderEditor(fixtureDetail(fixtureVersion({ lines: [A, B] })));
    fireEvent.keyDown(await handle(2), { key: 'ArrowUp' });
    expect(names()).toEqual(['Dòng 1: Van một chiều', 'Dòng 2: Máy bơm']);
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled());
    expect(names()).toEqual(['Dòng 1: Máy bơm', 'Dòng 2: Van một chiều']);
  });
});

describe('Người đang đến lượt duyệt ngoài phạm vi dữ liệu', () => {
  it('xem để duyệt, không mở bản ghi khác; duyệt xong hết lượt thì về danh sách, không báo không tìm thấy', async () => {
    mockCrm = { ...mockCrm, currentUserId: 'u9' };
    const detail: QuoteDetail = {
      ...fixtureDetail(fixtureVersion({ status: 'PENDING', lines: [fixtureLine()] }), { status: 'PENDING' }),
      readOnly: true,
      approverOnly: true,
      awaitingMyApproval: { subject: 'QUOTE', mode: 'PROCEDURE', procedureInstanceId: 'inst-1', procedureInstanceCode: 'HS-1' },
    };
    mockApi.getQuote.mockReset().mockResolvedValueOnce(detail).mockRejectedValue({ statusCode: 404, message: 'Không tìm thấy báo giá.' });
    mockApi.getProcedureDecisionOptions.mockResolvedValue({ canApprove: true, canReject: true, stepId: 's1', roleStage: 'A', blocker: null });
    mockApi.decideProcedure.mockResolvedValue({ status: 'completed', currentStepId: null, currentRoleStage: null });
    const onBack = jest.fn();
    render(<QuoteEditor quoteId={detail.id} onBack={onBack} onOpenCustomer={jest.fn()} onOpenOpportunity={jest.fn()} />);
    expect(await screen.findByText('Chỉ xem để duyệt')).toBeTruthy();
    expect(screen.queryByRole('button', { name: detail.customerName })).toBeNull();
    expect(screen.queryByRole('tab', { name: /Liên quan|Tài liệu/ })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /Duyệt báo giá/ }));
    agree();
    await waitFor(() => expect(onBack).toHaveBeenCalled());
    expect(mockToast.success).toHaveBeenCalledWith('Đã duyệt báo giá.');
    expect(mockToast.success).not.toHaveBeenCalledWith(QUOTE_APPROVER_LEFT_TEXT);
    expect(screen.queryByText('Không tìm thấy báo giá.')).toBeNull();
  });
});
