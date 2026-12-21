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
  readonly indicators: readonly TestinghubVolumeIndicator[];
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

/** Mã băm phần nội dung phiếu ghi vào báo giá; phiếu đổi mà mã băm như cũ thì không ghi lại. */
export function inboundDetailHash(detail: TestinghubVolumeDetail): string {
  const content = {
    status: detail.status,
    customer: detail.customerName,
    address: detail.customerAddress,
    scope: detail.scopeName,
    received: detail.receivedDate,
    note: detail.note,
    discount: detail.discountPercent,
    owner: detail.createdByEmail,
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
