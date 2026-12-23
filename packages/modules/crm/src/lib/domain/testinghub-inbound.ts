import { createHash } from 'node:crypto';
import type { QuoteStatus } from '@enterprise-platform/contracts-crm';

/**
 * Phiếu khối lượng lập bên Testinghub sang ERP thành báo giá: nội dung phiếu (đã phẳng cây Nhà máy › Cấp áp › Thiết bị),
 * trạng thái báo giá tương ứng, mã băm nội dung, chuẩn hoá tên khách để khớp khách CRM.
 */

export interface TestinghubVolumeIndicator {
  readonly priceCode: string | null;
  /** Tên hạng mục thí nghiệm (để báo lỗi dễ hiểu khi chỉ tiêu chưa có mã giá). */
  readonly categoryName: string;
  readonly quantity: number;
  /** Rỗng: chỉ tiêu chưa có đơn giá. */
  readonly unitPrice: number | null;
}

export interface TestinghubVolumeDevice {
  readonly plantName: string;
  readonly voltageKv: number | null;
  readonly deviceName: string;
  /** Loại thiết bị ("Máy biến áp"), dùng đặt tên dịch vụ tạo mới ở Kho. */
  readonly deviceType?: string | null;
  readonly indicators: readonly TestinghubVolumeIndicator[];
}

/** Dịch vụ tạo mới ở Kho cho một mã giá chưa có. */
export interface InboundService {
  readonly code: string;
  readonly name: string;
  readonly unit: string;
  readonly description: string;
}

export interface TestinghubVolumeDetail {
  readonly id: string;
  readonly rootId: string | null;
  readonly versionNo: number;
  /** `draft`, `confirmed`, `cancelled`. */
  readonly status: string;
  readonly code: string | null;
  readonly externalRef: string | null;
  readonly customerName: string;
  readonly customerAddress: string | null;
  readonly scopeName: string;
  readonly receivedDate: string | null;
  readonly note: string | null;
  readonly discountPercent: number;
  readonly createdByEmail: string | null;
  readonly createdByName: string | null;
  readonly devices: readonly TestinghubVolumeDevice[];
}

/** Trạng thái báo giá ERP theo trạng thái phiếu: nháp → Nháp, đã chốt → Khách chấp nhận, đã huỷ → Khách từ chối. */
export function inboundQuoteStatus(status: string): Extract<QuoteStatus, 'DRAFT' | 'ACCEPTED' | 'DECLINED'> {
  if (status === 'confirmed') return 'ACCEPTED';
  if (status === 'cancelled' || status === 'deleted') return 'DECLINED';
  return 'DRAFT';
}

/** Mã băm nội dung phiếu ghi vào báo giá (không gồm trạng thái); như cũ thì không ghi lại dòng, tổng. */
export function inboundDetailHash(detail: TestinghubVolumeDetail): string {
  const content = {
    customer: normalizePartyName(detail.customerName),
    scope: detail.scopeName,
    received: detail.receivedDate,
    note: detail.note,
    discount: detail.discountPercent,
    devices: detail.devices.map((device) => [
      device.plantName,
      device.voltageKv,
      device.deviceName,
      device.indicators.map((indicator) => [indicator.priceCode, indicator.quantity, indicator.unitPrice]),
    ]),
  };
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

/** Tên chuẩn hoá để so khách: bỏ dấu, đ → d, chữ thường, gộp khoảng trắng. */
export function normalizePartyName(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Chỉ tiêu của phiếu chưa ghi được thành dòng báo giá: chưa có mã giá, chưa có đơn giá. */
export function inboundIndicatorProblems(detail: TestinghubVolumeDetail): string[] {
  const problems: string[] = [];
  for (const device of detail.devices) {
    for (const indicator of device.indicators) {
      const where = `${device.plantName} › ${device.deviceName}: ${indicator.priceCode ?? indicator.categoryName}`;
      if (!indicator.priceCode?.trim()) problems.push(`${where} chưa có mã giá`);
      else if (indicator.unitPrice === null) problems.push(`${where} chưa có đơn giá`);
    }
  }
  return problems;
}

/** Mã giá dùng trong phiếu (in hoa, không trùng). */
export function inboundPriceCodes(detail: TestinghubVolumeDetail): string[] {
  const codes = new Set<string>();
  for (const device of detail.devices) for (const indicator of device.indicators) if (indicator.priceCode?.trim()) codes.add(indicator.priceCode.trim().toUpperCase());
  return [...codes];
}

/** Phiếu không gửi đơn vị tính; số lượng là số thiết bị nên lấy đơn vị chung, sửa lại được ở Kho. */
const INBOUND_SERVICE_UNIT = 'Cái';

/**
 * Dịch vụ cần tạo ở Kho cho các mã `codes` (in hoa) của phiếu: tên là hạng mục thí nghiệm kèm loại thiết bị, bỏ dấu (*)
 * cuối tên hạng mục.
 */
export function inboundServices(detail: TestinghubVolumeDetail, codes: readonly string[]): InboundService[] {
  const names = new Map<string, string>();
  for (const device of detail.devices) {
    for (const indicator of device.indicators) {
      const code = indicator.priceCode?.trim().toUpperCase();
      if (!code || names.has(code)) continue;
      const category = indicator.categoryName.replace(/\s*\(\*\)\s*$/, '').trim();
      names.set(code, [category, device.deviceType?.trim()].filter(Boolean).join(' - ') || code);
    }
  }
  return codes.map((code) => ({
    code,
    name: (names.get(code) ?? code).slice(0, 255),
    unit: INBOUND_SERVICE_UNIT,
    description: `Từ Testinghub, phiếu khối lượng #${detail.id}`,
  }));
}
