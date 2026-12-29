import type { TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import { Controller, ForbiddenException, Inject, NotFoundException, Optional, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { RealtimeCalls, type ConnectCustomerCaller } from './realtime-calls';
import { RealtimeConnectCallsController } from './realtime-connect-calls.controller';
import { RealtimeConnect, type ConnectPartnerRoomRef } from './realtime-connect';
import type { RealtimeAuthClient } from './realtime-runtime';
import { REALTIME_AUTH_CLIENT } from './realtime-tokens';
import { RealtimeGateway, RealtimeOriginPolicy } from './realtime.gateway';

/** Danh sách phòng khách của một người dùng ERP được nhớ chừng này (mỗi nhịp tim 20 giây không phải hỏi api); thu hồi liên kết / bị khoá có hiệu lực trong ngần ấy. */
export const PARTNER_ROOMS_CACHE_MS = 20_000;
const TENANT_CODE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function notFound(): NotFoundException {
  return new NotFoundException('Không tìm thấy doanh nghiệp.');
}

/**
 * Cuộc gọi / phòng họp PHÍA KHÁCH qua cầu nối tài khoản ERP (docs/connect-tai-khoan-erp.md): người dùng ERP của công ty A là khách của doanh nghiệp B gọi, nghe, vào
 * phòng họp của B ngay trong ERP. Cùng mọi thao tác và phản hồi với `/api/connect/v1/calls` ({@link RealtimeConnectCallsController}), khác ở cách xác thực:
 *  - phiên ERP của chính người dùng (cookie `ep_access`, như `/api/realtime/v1/calls`; app gửi cookie đó trong header) — thẻ khách `cx1` không bao giờ dùng được ở đây;
 *  - doanh nghiệp B lấy theo mã trên đường dẫn và CHỈ dùng được khi người dùng ERP này đang là khách ở đó (api nội bộ `partner-rooms`: liên kết còn hiệu lực, hai công ty
 *    bật Connect, tài khoản khách đang hoạt động); không thì 404. Khách được dựng ở máy chủ: `{ tenantId: B, customerId: mã khách của mình ở B }`, client không chọn được;
 *  - mỗi phiên ERP (trình duyệt, trợ lý, app) là một "thiết bị" của khách (`erp:<phiên>`), nên nhận ở máy này thì các máy khác tắt chuông như khách thường;
 *  - Origin lạ thì 403 (như REST cuộc gọi nội bộ); app không gửi Origin thì cho qua;
 *  - LiveKit: địa chỉ của ERP (`LIVEKIT_URL`), không phải địa chỉ riêng của cổng khách.
 * Sự kiện realtime: socket ERP nhận `connect.partner.call` (bản bọc của `call.incoming` / `call.state` gửi tới khách đó), không nhận `call.*` gốc.
 */
@Controller('realtime/v1/connect-partner/:tenantCode/calls')
export class RealtimeConnectPartnerCallsController extends RealtimeConnectCallsController {
  private readonly roomCache = new Map<string, { readonly at: number; readonly rooms: readonly ConnectPartnerRoomRef[] }>();

  constructor(
    @Inject(REALTIME_AUTH_CLIENT) private readonly auth: RealtimeAuthClient,
    calls: RealtimeCalls,
    @Optional() @Inject(RealtimeConnect) connect?: RealtimeConnect | null,
    @Optional() @Inject(RealtimeGateway) gateway?: RealtimeGateway | null,
    @Optional() @Inject(RealtimeOriginPolicy) origins?: RealtimeOriginPolicy | null,
  ) {
    super(calls, connect, gateway, origins);
  }

  protected override async customer(request: Request): Promise<ConnectCustomerCaller> {
    const connect = this.connect;
    if (!connect?.directory.partnerRooms) throw new ServiceUnavailableException('Kênh khách chưa được bật.');
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin : '';
    if (origin && this.origins && !this.origins.allows(origin)) throw new ForbiddenException('Nguồn yêu cầu không được phép.');
    let principal: TenantUserPrincipal;
    try {
      principal = await this.auth.authenticate(request.headers.cookie);
    } catch {
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn.');
    }
    const raw = (request.params as Record<string, string | undefined> | undefined)?.['tenantCode'] ?? '';
    const code = raw.trim().toLowerCase();
    if (!TENANT_CODE.test(code) || code.length > 63) throw notFound();
    const room = (await this.rooms(principal)).find((r) => r.tenantCode === code);
    // Công ty của chính mình không bao giờ là "doanh nghiệp mình là khách" (api đã loại; kiểm lại ở đây cho chắc).
    if (!room || room.tenantId === principal.tenantId.toLowerCase()) throw notFound();
    return { tenantId: room.tenantId, customerId: room.customerId, sessionId: `erp:${principal.sessionId}` };
  }

  protected override roomUrl(fallback: string): string {
    return fallback;
  }

  private async rooms(principal: TenantUserPrincipal): Promise<readonly ConnectPartnerRoomRef[]> {
    const key = `${principal.tenantId}:${principal.userId}`.toLowerCase();
    const now = Date.now();
    const cached = this.roomCache.get(key);
    if (cached && now - cached.at < PARTNER_ROOMS_CACHE_MS) return cached.rooms;
    const rooms = (await this.connect?.directory.partnerRooms?.(principal.tenantId, principal.userId)) ?? [];
    if (this.roomCache.size > 5_000) {
      for (const [k, v] of this.roomCache) if (now - v.at >= PARTNER_ROOMS_CACHE_MS) this.roomCache.delete(k);
    }
    // Rỗng (chưa là khách, hoặc api tạm lỗi) thì không nhớ: lần sau hỏi lại ngay.
    if (rooms.length > 0) this.roomCache.set(key, { at: now, rooms });
    else this.roomCache.delete(key);
    return rooms;
  }
}
