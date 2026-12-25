import { PROJECT_PROPOSAL_ERRORS } from '@enterprise-platform/contracts-workspace';
import type {
  CrmContractRecord,
  CrmContractSource,
  CrmDocumentContent,
  CrmViewer,
} from '../application/project-proposal.port.js';
import type { CrmContractFacts } from '../domain/project-proposal.rules.js';
import { WorkspaceError } from '../domain/workspace.error.js';

type Fetcher = typeof fetch;

const CONTRACT_TIMEOUT_MS = 10_000;
const CONTENT_TIMEOUT_MS = 30_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;

/** Nhãn tiếng Việt cho mã của Kinh doanh (chỉ để mô hình đọc; mã lạ thì để nguyên). */
const CONTRACT_TYPE_LABELS: Readonly<Record<string, string>> = {
  SALE: 'Hợp đồng mua bán',
  FRAMEWORK: 'Hợp đồng khung',
  PRINCIPLE: 'Hợp đồng nguyên tắc',
};
const PAYMENT_CONDITION_LABELS: Readonly<Record<string, string>> = {
  DATE: 'Theo ngày',
  SIGN: 'Khi ký hợp đồng',
  DELIVERY: 'Khi giao hàng',
  FULL_DELIVERY: 'Khi giao đủ hàng',
  ACCEPTANCE: 'Khi nghiệm thu',
};

/**
 * Đọc hợp đồng và tệp hợp đồng ở Kinh doanh qua API công khai của Kinh doanh, dưới danh nghĩa người dùng (Bearer): Kinh
 * doanh tự kiểm `crm.read`, phạm vi dữ liệu và quyền xem tài liệu nội bộ. Không dùng service token, không đọc schema của
 * Kinh doanh. Không tin dữ liệu trả về: đọc từng trường theo kiểu.
 */
export class HttpCrmContractSource implements CrmContractSource {
  constructor(
    private readonly baseUrl: string = process.env['CRM_API_URL'] ?? 'http://localhost:3344/api/crm',
    private readonly fetcher: Fetcher = (input, init) => fetch(input, init),
  ) {}

  async contract(viewer: CrmViewer, contractId: string): Promise<CrmContractRecord> {
    if (!UUID_PATTERN.test(contractId)) throw contractNotFound();
    const response = await this.call(viewer, `/v1/contracts/${contractId}`, CONTRACT_TIMEOUT_MS, 'application/json');
    if (response.status === 404) throw contractNotFound();
    this.assertOk(response);
    let body: Record<string, unknown>;
    try {
      body = record(await response.json()) ?? {};
    } catch {
      throw unavailable();
    }
    const id = str(body['id']);
    const code = str(body['code']);
    if (!id || !code) throw unavailable();
    const facts: CrmContractFacts = {
      code,
      title: str(body['title']) ?? '',
      ...(CONTRACT_TYPE_LABELS[str(body['type']) ?? ''] ? { typeLabel: CONTRACT_TYPE_LABELS[str(body['type']) ?? ''] } : {}),
      customerName: str(body['customerName']) ?? '',
      ...optionalDate('validFrom', body['validFrom']),
      ...optionalDate('validTo', body['validTo']),
      ...optionalDate('signedDate', body['signedDate']),
      ...(num(body['warrantyMonths']) ? { warrantyMonths: num(body['warrantyMonths']) } : {}),
      ...(str(body['note']) ? { note: str(body['note']) } : {}),
      lines: list(body['lines']).flatMap((entry) => {
        const line = record(entry);
        const name = str(line?.['materialName']) ?? str(line?.['materialCode']);
        if (!line || !name) return [];
        return [
          {
            name,
            ...(num(line['quantity']) !== undefined ? { quantity: num(line['quantity']) } : {}),
            ...(str(line['unit']) ? { unit: str(line['unit']) } : {}),
            ...(str(line['note']) ? { note: str(line['note']) } : {}),
          },
        ];
      }),
      paymentTerms: list(body['paymentTerms']).flatMap((entry, index) => {
        const term = record(entry);
        if (!term || term['status'] === 'CANCELLED') return [];
        const condition = str(term['condition']) ?? '';
        return [
          {
            seq: num(term['seq']) ?? index + 1,
            name: str(term['name']) ?? `Đợt ${index + 1}`,
            conditionLabel: PAYMENT_CONDITION_LABELS[condition] ?? condition,
            ...(num(term['percent']) !== undefined ? { percent: num(term['percent']) } : {}),
            ...optionalDate('dueDate', term['dueDate']),
            ...(num(term['dueDays']) ? { dueDays: num(term['dueDays']) } : {}),
          },
        ];
      }),
    };
    const value = num(body['value']);
    return {
      id,
      code,
      title: facts.title,
      status: str(body['status']) ?? '',
      customerId: str(body['customerId']) ?? '',
      customerName: facts.customerName,
      ...optionalDate('validFrom', body['validFrom']),
      ...optionalDate('validTo', body['validTo']),
      ...optionalDate('signedDate', body['signedDate']),
      ...(value && value > 0 ? { value } : {}),
      facts,
    };
  }

  async documentContent(viewer: CrmViewer, documentId: string, maxBytes: number): Promise<CrmDocumentContent> {
    if (!UUID_PATTERN.test(documentId)) throw documentNotFound();
    const response = await this.call(
      viewer,
      `/v1/documents/${documentId}/content?maxBytes=${Math.max(1, Math.floor(maxBytes))}`,
      CONTENT_TIMEOUT_MS,
      '*/*',
    );
    if (response.status === 404) throw documentNotFound();
    if (response.status === 413) throw new WorkspaceError('CONTRACT_TOO_LARGE', PROJECT_PROPOSAL_ERRORS.CONTRACT_TOO_LARGE, 413);
    this.assertOk(response);
    let body: Uint8Array;
    try {
      body = new Uint8Array(await response.arrayBuffer());
    } catch {
      throw unavailable();
    }
    if (body.byteLength > maxBytes) throw new WorkspaceError('CONTRACT_TOO_LARGE', PROJECT_PROPOSAL_ERRORS.CONTRACT_TOO_LARGE, 413);
    return {
      body,
      fileName: fileNameOf(response.headers.get('content-disposition')) ?? 'hop-dong',
      entityType: response.headers.get('x-crm-entity-type') ?? '',
      entityId: response.headers.get('x-crm-entity-id') ?? '',
    };
  }

  private async call(viewer: CrmViewer, path: string, timeoutMs: number, accept: string): Promise<Response> {
    try {
      return await this.fetcher(`${this.baseUrl}${path}`, {
        headers: { authorization: `Bearer ${viewer.accessToken}`, 'x-tenant-id': viewer.tenantId, accept },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw unavailable();
    }
  }

  private assertOk(response: Response): void {
    if (response.ok) return;
    if (response.status === 401 || response.status === 403) {
      throw new WorkspaceError('CRM_FORBIDDEN', 'Bạn không có quyền xem hợp đồng hoặc tệp này ở phân hệ Kinh doanh.', 403);
    }
    throw unavailable();
  }
}

function contractNotFound(): WorkspaceError {
  return new WorkspaceError('CRM_CONTRACT_NOT_FOUND', 'Không tìm thấy hợp đồng ở phân hệ Kinh doanh.', 404);
}

function documentNotFound(): WorkspaceError {
  return new WorkspaceError('CRM_DOCUMENT_NOT_FOUND', 'Không tìm thấy tệp hợp đồng hoặc tệp chưa tải lên xong.', 404);
}

function unavailable(): WorkspaceError {
  return new WorkspaceError('CRM_UNAVAILABLE', PROJECT_PROPOSAL_ERRORS.CRM_UNAVAILABLE, 503);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function num(value: unknown): number | undefined {
  const parsed = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined;
}

function optionalDate<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  return typeof value === 'string' && DATE_PREFIX.test(value) ? ({ [key]: value.slice(0, 10) } as Record<K, string>) : {};
}

/** Tên tệp từ `content-disposition` (`filename*=UTF-8''...` trước, rồi `filename="..."`). */
export function fileNameOf(header: string | null): string | undefined {
  if (!header) return undefined;
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim());
    } catch {
      return undefined;
    }
  }
  const plain = /filename="([^"]+)"/i.exec(header);
  return plain?.[1];
}
