import type {
  ExtrasFailure,
  ExtrasResult,
  ProjectExtrasReader,
  ProjectExtrasViewer,
  ProjectMaterialIssue,
  ProjectVoucherSummary,
} from '../application/report-center/report-center.port.js';

/** Trần thời gian cho một lần gọi module khác: chậm thì báo cáo bỏ phần đó, không treo cả báo cáo. */
const TIMEOUT_MS = 5000;
/** Số dự án tối đa đọc thu chi cho một báo cáo (mỗi dự án một lượt gọi Tài chính). */
export const MAX_VOUCHER_PROJECTS = 60;
const VOUCHER_CONCURRENCY = 6;
/** Kho: tối đa chừng này trang × 200 chứng từ xuất dự án khi đọc. */
const MAX_ISSUE_PAGES = 5;
const ISSUE_PAGE_SIZE = 200;

interface FinanceVoucherList {
  items?: { kind?: string; code?: string; voucherDate?: string; postingDate?: string; content?: string; status?: string; totalAmount?: number; link?: string }[];
  totals?: { received?: number; paid?: number; pendingReceived?: number; pendingPaid?: number };
}

interface InventoryPage {
  items?: {
    code?: string;
    status?: string;
    warehouseCode?: string;
    documentDate?: string;
    sourceType?: string;
    sourceId?: string;
    lines?: { materialCode?: string; materialName?: string; unit?: string; quantity?: number; costAmount?: number; direction?: string }[];
  }[];
  total?: number;
}

class Failure extends Error {
  constructor(readonly kind: ExtrasFailure) {
    super(kind);
  }
}

/**
 * Đọc thu chi (module Tài chính) và vật tư xuất kho (module Kho) của dự án qua API công khai của chính các module đó, **dưới danh
 * nghĩa người xem** (chuyển tiếp access token của họ). Mỗi module tự quyết người xem có được xem không (Tài chính còn hỏi ngược
 * Workspace xem người này có quyền tài chính dự án không), nên Workspace không tự nới quyền. Lỗi, tắt module, thiếu quyền hay chậm
 * đều chỉ làm báo cáo thiếu phần đó kèm lý do, không bao giờ làm hỏng cả báo cáo.
 */
export class HttpProjectExtrasReader implements ProjectExtrasReader {
  constructor(
    private readonly financeApiUrl: string = process.env['FINANCE_API_URL'] ?? 'http://localhost:3341/api/finance',
    private readonly inventoryApiUrl: string = process.env['INVENTORY_API_URL'] ?? 'http://localhost:3336/api/inventory',
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async vouchers(viewer: ProjectExtrasViewer, projectIds: readonly string[]): Promise<ExtrasResult<ProjectVoucherSummary>> {
    const byProject = new Map<string, ProjectVoucherSummary>();
    if (projectIds.length === 0) return { byProject };
    const wanted = projectIds.slice(0, MAX_VOUCHER_PROJECTS);
    const skipped = Math.max(0, projectIds.length - wanted.length);
    let failure: ExtrasFailure | undefined;
    let cursor = 0;
    const worker = async () => {
      while (cursor < wanted.length && !failure) {
        const projectId = wanted[cursor++] as string;
        try {
          const body = await this.get<FinanceVoucherList>(`${this.financeApiUrl}/v1/projects/${encodeURIComponent(projectId)}/vouchers`, viewer);
          byProject.set(projectId, toVoucherSummary(body));
        } catch (error) {
          // Tài chính tắt / người xem không có quyền: dừng sớm vì mọi dự án khác cũng sẽ bị từ chối như vậy.
          failure = error instanceof Failure ? error.kind : 'unreachable';
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(VOUCHER_CONCURRENCY, wanted.length) }, worker));
    return { byProject, ...(failure ? { failure } : {}), ...(skipped > 0 ? { skipped } : {}) };
  }

  async materialIssues(viewer: ProjectExtrasViewer, projectIds: readonly string[]): Promise<ExtrasResult<readonly ProjectMaterialIssue[]>> {
    const byProject = new Map<string, ProjectMaterialIssue[]>();
    if (projectIds.length === 0) return { byProject };
    const wanted = new Set(projectIds.map((id) => id.toLowerCase()));
    try {
      for (let page = 0; page < MAX_ISSUE_PAGES; page++) {
        const query = new URLSearchParams({ docType: 'ISSUE_PROJECT', sourceType: 'project', limit: String(ISSUE_PAGE_SIZE), offset: String(page * ISSUE_PAGE_SIZE) });
        const body = await this.get<InventoryPage>(`${this.inventoryApiUrl}/v1/stock-documents?${query}`, viewer);
        for (const document of body.items ?? []) {
          const projectId = (document.sourceId ?? '').toLowerCase();
          if (!wanted.has(projectId) || document.status === 'CANCELLED' || document.status === 'REJECTED' || document.status === 'DRAFT') continue;
          const issue: ProjectMaterialIssue = {
            code: document.code ?? '',
            date: (document.documentDate ?? '').slice(0, 10),
            status: document.status ?? '',
            warehouse: document.warehouseCode ?? '',
            lines: (document.lines ?? []).map((line) => ({
              materialCode: line.materialCode ?? '',
              materialName: line.materialName ?? '',
              unit: line.unit ?? '',
              quantity: Number(line.quantity ?? 0),
              amount: line.costAmount === undefined || line.costAmount === null ? null : Number(line.costAmount),
            })),
          };
          const list = byProject.get(projectId);
          if (list) list.push(issue);
          else byProject.set(projectId, [issue]);
        }
        if ((page + 1) * ISSUE_PAGE_SIZE >= Number(body.total ?? 0)) break;
      }
    } catch (error) {
      return { byProject: new Map(), failure: error instanceof Failure ? error.kind : 'unreachable' };
    }
    return { byProject };
  }

  private async get<T>(url: string, viewer: ProjectExtrasViewer): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: { authorization: `Bearer ${viewer.accessToken}`, 'x-tenant-id': viewer.tenantId },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
    } catch {
      throw new Failure('unreachable');
    }
    if (response.status === 401 || response.status === 403) throw new Failure('forbidden');
    if (response.status === 404 || response.status === 409) throw new Failure('unavailable');
    if (!response.ok) throw new Failure('unreachable');
    try {
      return (await response.json()) as T;
    } catch {
      throw new Failure('unreachable');
    }
  }
}

function toVoucherSummary(body: FinanceVoucherList): ProjectVoucherSummary {
  return {
    received: Number(body.totals?.received ?? 0),
    paid: Number(body.totals?.paid ?? 0),
    pendingReceived: Number(body.totals?.pendingReceived ?? 0),
    pendingPaid: Number(body.totals?.pendingPaid ?? 0),
    vouchers: (body.items ?? [])
      .filter((item) => item.link !== 'RELATED')
      .map((item) => ({
        kind: item.kind === 'RECEIPT' ? ('RECEIPT' as const) : ('PAYMENT' as const),
        code: item.code ?? '',
        date: (item.postingDate ?? item.voucherDate ?? '').slice(0, 10),
        content: item.content ?? '',
        status: item.status ?? '',
        amount: Number(item.totalAmount ?? 0),
      })),
  };
}
