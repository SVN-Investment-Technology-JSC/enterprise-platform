import { PROCEDURE_INVENTORY_SOURCE_TYPE } from '@enterprise-platform/contracts-procedure-engine';
import {
  InventoryReservationKeyConflictError,
  InventoryReservationShortageError,
  type InventoryTaskTemplateResolver,
} from '../application/inventory-task-template.port.js';

/** Calls the Inventory module's internal task-template endpoint over HTTP. */
export class HttpInventoryTaskTemplateResolver implements InventoryTaskTemplateResolver {
  constructor(
    private readonly inventoryApiUrl: string = process.env['INVENTORY_API_URL'] ??
      'http://localhost:3336/api/inventory',
  ) {}

  async resolveAssetTaskTemplate(
    tenantId: string,
    assetCode: string,
  ): Promise<Record<string, unknown>[] | null> {
    const response = await fetch(
      `${this.inventoryApiUrl}/v1/internal/assets/${encodeURIComponent(assetCode)}/task-template`,
      {
        headers: {
          'X-Tenant-ID': tenantId,
          'x-service-token': process.env['INTERNAL_SERVICE_TOKEN'] ?? '',
        },
      },
    );

    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`Inventory task-template trả về ${response.status}.`);
    }

    const body = (await response.json()) as { taskTemplate?: Record<string, unknown>[] | null };
    return body.taskTemplate ?? null;
  }

  async resolveMaterial(
    tenantId: string,
    materialCode: string,
  ): Promise<{ name: string; unit: string } | null> {
    const response = await this.get(tenantId, `materials/${encodeURIComponent(materialCode)}`);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Inventory materials trả về ${response.status}.`);
    const body = (await response.json()) as { name?: string; unit?: string };
    return { name: body.name ?? materialCode, unit: body.unit ?? '' };
  }

  async readAvailability(tenantId: string, materialCode: string): Promise<number> {
    const response = await this.get(
      tenantId,
      `materials/${encodeURIComponent(materialCode)}/availability`,
    );
    // Mã đã biến mất khỏi Kho sau khi quy trình công bố: coi như không còn hàng,
    // để bước bị chặn và người dùng nhìn thấy, thay vì lặng lẽ cho qua.
    if (response.status === 404) return 0;
    if (!response.ok) throw new Error(`Inventory availability trả về ${response.status}.`);
    const body = (await response.json()) as { available?: number };
    return typeof body.available === 'number' ? body.available : 0;
  }

  async readAvailabilityByWarehouse(
    tenantId: string,
    materialCode: string,
  ): Promise<{ warehouseCode: string; available: number }[]> {
    const response = await this.get(
      tenantId,
      `materials/${encodeURIComponent(materialCode)}/availability`,
    );
    if (!response.ok) return [];
    const body = (await response.json()) as {
      byWarehouse?: { warehouseCode: string; available: number }[];
    };
    return body.byWarehouse ?? [];
  }

  async reserveMaterials(
    tenantId: string,
    input: {
      idempotencyKey: string;
      instanceId: string;
      notes?: string;
      items: { materialCode: string; warehouseCode: string; quantityReserved: number }[];
    },
  ): Promise<{ reservationCode: string; status: string }> {
    const response = await this.post(tenantId, 'reservations', {
      idempotencyKey: input.idempotencyKey,
      sourceType: PROCEDURE_INVENTORY_SOURCE_TYPE,
      sourceId: input.instanceId,
      referenceType: PROCEDURE_INVENTORY_SOURCE_TYPE,
      referenceId: input.instanceId,
      notes: input.notes,
      items: input.items,
    });
    if (!response.ok) {
      const body = await this.errorBody(response);
      if (response.status === 409 && body.code === 'RESERVATION_INSUFFICIENT_STOCK') {
        throw new InventoryReservationShortageError(
          body.message ?? 'Kho không đủ tồn khả dụng để giữ vật tư.',
          Array.isArray(body.shortages) ? (body.shortages as never) : [],
        );
      }
      if (response.status === 409 && body.code === 'IDEMPOTENCY_KEY_CONFLICT') {
        throw new InventoryReservationKeyConflictError(body.message ?? 'Khoá giữ chỗ đã dùng cho nội dung khác.');
      }
      throw new Error(`Inventory reservations trả về ${response.status}${body.message ? `: ${body.message}` : ''}.`);
    }
    const body = (await response.json()) as { reservationCode?: unknown; status?: unknown };
    if (typeof body.reservationCode !== 'string' || !body.reservationCode) {
      throw new Error('Kho không trả về mã phiếu giữ chỗ.');
    }
    return { reservationCode: body.reservationCode, status: typeof body.status === 'string' ? body.status : 'RESERVED' };
  }

  async releaseReservation(tenantId: string, reservationCode: string): Promise<void> {
    const response = await this.post(
      tenantId,
      `reservations/${encodeURIComponent(reservationCode)}/release`,
      {},
    );
    if (response.ok) return;
    // Phiếu không còn (404, hoặc 400 INVALID_RESERVATION "không tìm thấy phiếu") thì mục tiêu — không giữ hàng nữa —
    // đã đạt; nếu cứ coi là lỗi thì mã sẽ nằm trong hàng đợi thử lại mãi.
    if (response.status === 404) return;
    const body = await this.errorBody(response);
    if (response.status === 400 && body.code === 'INVALID_RESERVATION') return;
    throw new Error(`Inventory release trả về ${response.status}${body.message ? `: ${body.message}` : ''}.`);
  }

  private async errorBody(response: Response): Promise<{ code?: string; message?: string; shortages?: unknown }> {
    try {
      const body = (await response.json()) as { code?: unknown; message?: unknown; shortages?: unknown };
      return {
        code: typeof body.code === 'string' ? body.code : undefined,
        message: typeof body.message === 'string' ? body.message : undefined,
        shortages: body.shortages,
      };
    } catch {
      return {};
    }
  }

  private post(tenantId: string, path: string, body: unknown): Promise<Response> {
    return fetch(`${this.inventoryApiUrl}/v1/internal/${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Tenant-ID': tenantId,
        'x-service-token': process.env['INTERNAL_SERVICE_TOKEN'] ?? '',
      },
      body: JSON.stringify(body),
    });
  }

  private get(tenantId: string, path: string): Promise<Response> {
    return fetch(`${this.inventoryApiUrl}/v1/internal/${path}`, {
      headers: {
        'X-Tenant-ID': tenantId,
        'x-service-token': process.env['INTERNAL_SERVICE_TOKEN'] ?? '',
      },
    });
  }
}
