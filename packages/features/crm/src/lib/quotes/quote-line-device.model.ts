/**
 * Ô Thiết bị của dòng báo giá (nhà máy, cấp điện áp kV, ký hiệu thiết bị): giá trị chữ của ô nhập và kiểm trước khi gửi.
 * Dòng có thiết bị sang Testinghub thành chỉ tiêu của thiết bị đó, nên nhà máy và thiết bị phải có cả hai hoặc bỏ trống
 * cả hai.
 */
import type { QuoteLine } from '@enterprise-platform/contracts-crm';
import { parseNumber } from '../pricing/pricing.model';

export interface DeviceTexts {
  readonly plant: string;
  readonly voltage: string;
  readonly device: string;
}

export interface LineDeviceValue {
  readonly plantName: string | null;
  readonly voltageKv: number | null;
  readonly deviceName: string | null;
}

export const EMPTY_DEVICE_TEXTS: DeviceTexts = { plant: '', voltage: '', device: '' };

/** Giá trị ban đầu của ô từ dòng đã lưu. */
export function deviceTextsOf(line: Pick<QuoteLine, 'plantName' | 'voltageKv' | 'deviceName'> | undefined): DeviceTexts {
  if (!line) return EMPTY_DEVICE_TEXTS;
  return {
    plant: line.plantName ?? '',
    voltage: line.voltageKv === null || line.voltageKv === undefined ? '' : String(line.voltageKv),
    device: line.deviceName ?? '',
  };
}

export const isDeviceTextsEmpty = (texts: DeviceTexts) => !texts.plant.trim() && !texts.voltage.trim() && !texts.device.trim();

export const sameDeviceTexts = (a: DeviceTexts, b: DeviceTexts) => a.plant === b.plant && a.voltage === b.voltage && a.device === b.device;

/** Kiểm ô Thiết bị: rỗng cả ba là dòng không gắn thiết bị; có thì phải đủ nhà máy và thiết bị, cấp áp là số không âm. */
export function parseDeviceTexts(texts: DeviceTexts): { ok: true; value: LineDeviceValue } | { ok: false; error: string } {
  const plant = texts.plant.trim();
  const device = texts.device.trim();
  const voltageText = texts.voltage.trim();
  if (!plant && !device && !voltageText) return { ok: true, value: { plantName: null, voltageKv: null, deviceName: null } };
  if (!plant || !device) return { ok: false, error: 'Nhập cả nhà máy và thiết bị, hoặc bỏ trống cả ba ô thiết bị.' };
  const voltage = voltageText ? parseNumber(voltageText) : null;
  if (voltage === undefined || (voltage !== null && voltage < 0)) return { ok: false, error: 'Cấp áp phải là số kV không âm.' };
  return { ok: true, value: { plantName: plant, voltageKv: voltage, deviceName: device } };
}
