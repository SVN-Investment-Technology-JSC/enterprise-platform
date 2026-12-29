import type { IncomingMessage, ServerResponse } from 'http';
import { SALES_ORGANIZATION_INVALID_CODE } from '@enterprise-platform/contracts-crm';
import type { NestExpressApplication } from '@nestjs/platform-express';

/** Giới hạn thân JSON của mọi route: giữ đúng mặc định của Nest (body-parser) như trước phase 3. */
export const CRM_DEFAULT_JSON_LIMIT = '100kb';
/**
 * Riêng lưu bố cục in của mẫu báo giá (bố cục tối đa 1 MB, có ảnh) và tạo, sửa tổ chức báo giá (logo tối đa 300 KB),
 * chừa phần thân bọc ngoài.
 */
export const CRM_LAYOUT_JSON_LIMIT = '2mb';
/**
 * Route mang đến 1000 dòng (thay đổi hàng loạt, thêm dòng theo lô của báo giá; tạo, sửa hợp đồng). Trường hợp xấu nhất
 * hợp lệ, chữ 3 byte mỗi ký tự:
 * - hợp đồng: mỗi dòng ghi chú 1000 ký tự (3000 byte), đơn vị và mã kho 2 x 50 ký tự (300 byte), id, số và khoá khoảng
 *   300 byte, tức khoảng 3,6 KB x 1000 dòng = 3,6 MB, thêm phần đầu dưới 20 KB;
 * - thêm dòng theo lô: tên 300, đơn vị 50, hai ô thiết bị 500 ký tự (4050 byte) và khoá, khoảng 4,3 MB;
 * - thay đổi hàng loạt: tối đa 2000 dòng, khoảng 4,5 MB.
 *
 * Đơn bán không có ghi chú dòng: mỗi dòng khoảng 550 byte, 1000 dòng khoảng 0,55 MB nên dùng mức 2 MB.
 */
export const CRM_BULK_JSON_LIMIT = '5mb';

const LAYOUT_ROUTE = /^\/api\/crm\/v1\/quote-templates\/[^/?#]+\/layout\/?$/;
const SALES_ORGANIZATIONS_ROUTE = /^\/api\/crm\/v1\/sales-organizations\/?$/;
const SALES_ORGANIZATION_ROUTE = /^\/api\/crm\/v1\/sales-organizations\/[^/?#]+\/?$/;
const QUOTE_LINES_BATCH_ROUTE = /^\/api\/crm\/v1\/quotes\/[^/?#]+\/versions\/\d+\/lines\/batch\/?$/;
const CONTRACTS_ROUTE = /^\/api\/crm\/v1\/contracts\/?$/;
const CONTRACT_ROUTE = /^\/api\/crm\/v1\/contracts\/[^/?#]+\/?$/;
const ORDERS_ROUTE = /^\/api\/crm\/v1\/orders\/?$/;
const ORDER_ROUTE = /^\/api\/crm\/v1\/orders\/[^/?#]+\/?$/;

const pathOf = (request: IncomingMessage): string => (request.url ?? '').split('?')[0];

/** `PUT /api/crm/v1/quote-templates/:id/layout`. */
export function isQuoteLayoutUpload(request: IncomingMessage): boolean {
  return request.method === 'PUT' && LAYOUT_ROUTE.test(pathOf(request));
}

/** `POST /api/crm/v1/sales-organizations`, `PATCH /api/crm/v1/sales-organizations/:id` (thân có logo). */
export function isSalesOrganizationUpload(request: IncomingMessage): boolean {
  const path = pathOf(request);
  return (
    (request.method === 'POST' && SALES_ORGANIZATIONS_ROUTE.test(path)) ||
    (request.method === 'PATCH' && SALES_ORGANIZATION_ROUTE.test(path))
  );
}

function isQuoteChanges(request: IncomingMessage): boolean {
  return request.method === 'POST' && /^\/api\/crm\/v1\/quotes\/[^/?#]+\/versions\/\d+\/changes\/?$/.test(pathOf(request));
}

function isQuoteExcelUpload(request: IncomingMessage): boolean {
  return request.method === 'PUT' && /^\/api\/crm\/v1\/quote-excel-templates\/?$/.test(pathOf(request));
}

function isQuoteLinesBatch(request: IncomingMessage): boolean {
  return request.method === 'POST' && QUOTE_LINES_BATCH_ROUTE.test(pathOf(request));
}

/** `POST /api/crm/v1/contracts`, `PATCH /api/crm/v1/contracts/:id`. */
function isContractSave(request: IncomingMessage): boolean {
  const path = pathOf(request);
  return (request.method === 'POST' && CONTRACTS_ROUTE.test(path)) || (request.method === 'PATCH' && CONTRACT_ROUTE.test(path));
}

/** `POST /api/crm/v1/orders`, `PATCH /api/crm/v1/orders/:id`. */
function isOrderSave(request: IncomingMessage): boolean {
  const path = pathOf(request);
  return (request.method === 'POST' && ORDERS_ROUTE.test(path)) || (request.method === 'PATCH' && ORDER_ROUTE.test(path));
}

/** Route được nhận thân JSON tới 5 MB. */
export function isBulkJsonUpload(request: IncomingMessage): boolean {
  return isQuoteChanges(request) || isQuoteLinesBatch(request) || isContractSave(request);
}

/** Route được nhận thân JSON tới 2 MB. */
export function isLargeJsonUpload(request: IncomingMessage): boolean {
  return isQuoteExcelUpload(request) ||
    isOrderSave(request) || isQuoteLayoutUpload(request) || isSalesOrganizationUpload(request);
}

/** Câu trả về khi thân của route được nới vẫn vượt mức. */
function tooLargeBody(request: IncomingMessage): { readonly code: string; readonly message: string } {
  if (isQuoteChanges(request)) {
    return { code: 'QUOTE_CHANGES_TOO_LARGE', message: 'Dữ liệu thay đổi vượt 5 MB. Hãy giảm số dòng hoặc độ dài nội dung.' };
  }
  if (isQuoteLinesBatch(request)) {
    return { code: 'QUOTE_LINES_TOO_LARGE', message: 'Dữ liệu dòng thêm vượt 5 MB. Hãy thêm ít dòng hơn mỗi lần.' };
  }
  if (isContractSave(request)) {
    return { code: 'CONTRACT_TOO_LARGE', message: 'Dữ liệu hợp đồng vượt 5 MB. Hãy rút ngắn ghi chú hoặc giảm số dòng.' };
  }
  if (isOrderSave(request)) {
    return { code: 'ORDER_TOO_LARGE', message: 'Dữ liệu đơn bán vượt 2 MB. Hãy giảm số dòng hoặc độ dài nội dung.' };
  }
  if (isQuoteExcelUpload(request)) {
    return { code: 'EXCEL_TEMPLATE_TOO_LARGE', message: 'Cấu hình mẫu Excel quá lớn. Hãy giảm số mẫu hoặc vùng tiêu đề.' };
  }
  if (isQuoteLayoutUpload(request)) {
    return { code: 'LAYOUT_TOO_LARGE', message: 'Bố cục quá lớn (tối đa 2 MB). Hãy giảm kích thước ảnh hoặc bớt khối rồi lưu lại.' };
  }
  return {
    code: SALES_ORGANIZATION_INVALID_CODE,
    message: 'Dữ liệu tổ chức quá lớn (tối đa 2 MB). Hãy dùng logo nhỏ hơn 300 KB rồi lưu lại.',
  };
}

/** Cùng loại nội dung mà parser JSON mặc định nhận (`application/json`, có hoặc không có `charset`). */
function isJsonRequest(request: IncomingMessage): boolean {
  return /^application\/json\s*(;|$)/i.test(String(request.headers['content-type'] ?? '').trim());
}

interface BodyParserError {
  readonly type?: string;
  readonly status?: number;
}

/**
 * Parser thân request của CRM API, thay cho parser mặc định của Nest (tạo app với `bodyParser: false`).
 *
 * Các route nhiều dòng (5 MB) và các route lưu bố cục, mẫu Excel, tổ chức báo giá, đơn bán (2 MB) được parser riêng đọc
 * trước; các route khác giữ 100 KB như cũ (parser sau bỏ qua request đã đọc xong thân). Thân các route này vượt mức trả
 * 413 kèm câu tiếng Việt thay cho trang lỗi chung.
 */
export function configureCrmBodyParsers(app: NestExpressApplication): void {
  app.useBodyParser('json', {
    limit: CRM_BULK_JSON_LIMIT,
    type: (request: IncomingMessage) => isBulkJsonUpload(request) && isJsonRequest(request),
  });
  app.useBodyParser('json', {
    limit: CRM_LAYOUT_JSON_LIMIT,
    type: (request: IncomingMessage) => isLargeJsonUpload(request) && isJsonRequest(request),
  });
  app.useBodyParser('json', { limit: CRM_DEFAULT_JSON_LIMIT });
  app.useBodyParser('urlencoded', { extended: true });
  app.use((error: BodyParserError, request: IncomingMessage, response: ServerResponse, next: (error?: unknown) => void) => {
    if (error?.type !== 'entity.too.large' || !(isBulkJsonUpload(request) || isLargeJsonUpload(request))) return next(error);
    response.statusCode = 413;
    response.setHeader('content-type', 'application/json; charset=utf-8');
    response.end(JSON.stringify({ statusCode: 413, ...tooLargeBody(request) }));
  });
}
