import {
  approvalsCompleteOf,
  type ProcedureInstanceReader,
  type ProcedureInstanceState,
  type ProcedureIssueOrder,
  type ProcedurePurchaseOrder,
} from '../application/procedure-instance-reader.port.js';
import { InventoryError } from '../domain/inventory.error.js';

const unavailable = (message = 'Quy trình đang không khả dụng. Vui lòng thử lại sau.') =>
  new InventoryError('PROCEDURE_UNAVAILABLE', message, 503);

/**
 * Hỏi Quy trình trạng thái hồ sơ (`POST /v1/internal/instances/status`) và danh sách
 * đơn vật tư xuất kho (`GET /v1/internal/material-orders`) bằng token dịch vụ
 * (`x-service-token`, `x-tenant-id`), cùng mẫu với Bán hàng
 * (`crm/.../http-procedure-client.ts`). Không đọc `procedure_schema`.
 */
export class HttpProcedureInstanceReader implements ProcedureInstanceReader {
  constructor(
    private readonly baseUrl: string = process.env['PROCEDURE_API_URL'] ?? 'http://localhost:3334/api/procedure',
    private readonly token: () => string | undefined = () => process.env['INTERNAL_SERVICE_TOKEN'],
  ) {}

  async instanceState(tenantId: string, instanceId: string): Promise<ProcedureInstanceState | null> {
    const token = this.token();
    if (!token) throw unavailable('Chưa cấu hình INTERNAL_SERVICE_TOKEN để hỏi Quy trình.');
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl.replace(/\/$/, '')}/v1/internal/instances/status`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', 'x-tenant-id': tenantId, 'x-service-token': token },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ ids: [instanceId] }),
      });
    } catch {
      throw unavailable();
    }
    if (!response.ok) throw unavailable(`Quy trình trả mã ${response.status} khi kiểm hồ sơ.`);
    const body = (await response.json().catch(() => null)) as unknown;
    if (!Array.isArray(body)) throw unavailable('Quy trình trả dữ liệu hồ sơ không hợp lệ.');
    const entry = body.find(
      (item: { instanceId?: unknown }) => item && typeof item === 'object' && item.instanceId === instanceId,
    ) as { instanceId: string; instanceCode?: unknown; status?: unknown; approvalSummary?: unknown } | undefined;
    if (!entry) return null;
    const status = typeof entry.status === 'string' ? entry.status : '';
    const summary =
      entry.approvalSummary && typeof entry.approvalSummary === 'object'
        ? (entry.approvalSummary as { approvedCount?: unknown; requiredCount?: unknown })
        : undefined;
    return {
      instanceId: entry.instanceId,
      instanceCode: typeof entry.instanceCode === 'string' ? entry.instanceCode : null,
      status,
      approvalsComplete: approvalsCompleteOf(status, summary),
    };
  }

  async listIssueOrders(tenantId: string): Promise<ProcedureIssueOrder[]> {
    return (await this.listOrders(tenantId, 'issue')).filter(isIssueOrder);
  }

  async listPurchaseOrders(tenantId: string): Promise<ProcedurePurchaseOrder[]> {
    return (await this.listOrders(tenantId, 'purchase'))
      .filter(isIssueOrder)
      .map((order) => ({
        ...order,
        approvalsComplete: (order as { approvalsComplete?: unknown }).approvalsComplete === true,
      }));
  }

  private async listOrders(tenantId: string, kind: 'issue' | 'purchase'): Promise<unknown[]> {
    const token = this.token();
    if (!token) throw unavailable('Chưa cấu hình INTERNAL_SERVICE_TOKEN để hỏi Quy trình.');
    let response: Response;
    try {
      const query = kind === 'purchase' ? '?kind=purchase' : '';
      response = await fetch(`${this.baseUrl.replace(/\/$/, '')}/v1/internal/material-orders${query}`, {
        method: 'GET',
        redirect: 'error',
        headers: { 'x-tenant-id': tenantId, 'x-service-token': token },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw unavailable();
    }
    const what = kind === 'purchase' ? 'hồ sơ mua' : 'yêu cầu cấp vật tư';
    if (!response.ok) throw unavailable(`Quy trình trả mã ${response.status} khi đọc ${what}.`);
    const body = (await response.json().catch(() => null)) as { items?: unknown } | null;
    if (!body || !Array.isArray(body.items)) throw unavailable(`Quy trình trả danh sách ${what} không hợp lệ.`);
    return body.items;
  }
}

function isIssueOrder(value: unknown): value is ProcedureIssueOrder {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item['orderCode'] === 'string' &&
    typeof item['parentInstanceId'] === 'string' &&
    typeof item['parentCode'] === 'string' &&
    Array.isArray(item['lines'])
  );
}
