import type { ProcedureProgressReader, ProcedureProgressSnapshot } from '../application/procedure-progress.port.js';

/** Thời gian chờ tối đa; mở chi tiết phiếu không được treo vì Quy trình chậm. */
const TIMEOUT_MS = 8_000;

/**
 * Đọc tiến độ hồ sơ qua API nội bộ của Quy trình bằng service token (không đọc DB của Quy trình). Mọi lỗi (mạng, hết giờ,
 * Quy trình tắt, 4xx/5xx, thiếu token) đều thành `null` để bên gọi rơi về bản chiếu đã lưu.
 */
export class HttpProcedureProgressReader implements ProcedureProgressReader {
  constructor(
    private readonly baseUrl: string = process.env['PROCEDURE_API_URL'] || 'http://localhost:3334/api/procedure',
    private readonly token: () => string | undefined = () => process.env['INTERNAL_SERVICE_TOKEN'],
  ) {}

  async read(tenantId: string, instanceId: string): Promise<ProcedureProgressSnapshot | null> {
    const token = this.token();
    if (!token) return null;
    try {
      const response = await fetch(
        `${this.baseUrl.replace(/\/$/, '')}/v1/internal/instances/${encodeURIComponent(instanceId)}/progress`,
        {
          headers: { 'x-tenant-id': tenantId, 'x-service-token': token },
          redirect: 'error',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
      );
      if (!response.ok) return null;
      const body: unknown = await response.json();
      return body && typeof body === 'object' ? (body as ProcedureProgressSnapshot) : null;
    } catch {
      return null;
    }
  }
}
