import type { QuoteVolumeReading, QuoteVolumeReadingEntry, QuoteVolumeReadingInput } from '@enterprise-platform/contracts-crm';
import type { TestinghubQuoteLine } from './testinghub-volume.js';

/**
 * Khối lượng Trợ lý đọc từ tệp đính kèm báo giá: ghép dần từng phần, rồi gộp với cột Thiết bị của báo giá thành đề xuất gửi
 * Testinghub. Kết quả đọc đi qua trình duyệt nên coi là dữ liệu người dùng nhập: cắt độ dài, số lượng ở đây.
 */
export interface VolumeDevice {
  readonly name: string;
  /** Ký hiệu vận hành, cách nhau bằng dấu phẩy. */
  readonly sign: string | null;
  readonly voltageKv: number | null;
  /** Rỗng: tài liệu không ghi. */
  readonly quantity: number | null;
  readonly deviceType: string | null;
  /** Phép thử, chức năng bảo vệ như tài liệu ghi. */
  readonly tests: readonly string[];
}

export interface VolumePlant {
  /** Rỗng: tài liệu không ghi tên nhà máy. */
  readonly name: string;
  readonly devices: readonly VolumeDevice[];
}

export interface VolumeReadingState {
  readonly projectName: string | null;
  readonly currentPlant: string | null;
  readonly plants: readonly VolumePlant[];
}

export const EMPTY_VOLUME: VolumeReadingState = { projectName: null, currentPlant: null, plants: [] };

const NAME_MAX = 500;
const TYPE_MAX = 255;
const TESTS_MAX = 60;
const VOLTAGE_MAX = 10_000;
const QUANTITY_MAX = 100_000;
/** Thiết bị giữ lại mỗi tệp, và gửi sang Testinghub cho một báo giá. */
export const VOLUME_DEVICES_MAX = 1_000;
/** Tên nhà máy đã gặp gửi kèm lượt đọc sau. */
const PLANTS_SENT_MAX = 40;

const clean = (value: unknown, max = NAME_MAX): string =>
  typeof value === 'string' ? value.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, max).trim() : '';

/** Để so tên: bỏ dấu, chữ thường, chỉ còn chữ và số. */
export const volumeKey = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** "22kV", "0,4 kV", "400V", "110/22kV" (lấy số đầu) → kV; không đọc được thì rỗng. */
export function parseVoltage(text: string): number | null {
  const match = /(\d+(?:[.,]\d+)?)(?:\s*\/\s*\d+(?:[.,]\d+)?)*\s*(k?v)?/i.exec(text);
  if (!match) return null;
  const value = Number(match[1].replace(',', '.')) / (match[2]?.toLowerCase() === 'v' ? 1000 : 1);
  return value > 0 && value <= VOLTAGE_MAX ? value : null;
}

function parseQuantity(text: string): number | null {
  const value = Number(/\d+/.exec(text.replace(/(\d)[.,](?=\d{3}\b)/g, '$1'))?.[0]);
  return Number.isInteger(value) && value >= 1 && value <= QUANTITY_MAX ? value : null;
}

const list = (text: string, separator: RegExp, max: number): string[] => [
  ...new Set(
    text
      .split(separator)
      .map((item) => clean(item))
      .filter(Boolean),
  ),
].slice(0, max);

/** Mã định mức (EA.33010), không phải ký hiệu vận hành. */
const NORM_CODE = /^[A-Z]{1,3}\.\d{4,}$/;
/** Mã chức năng rơ le theo ANSI: 50/51, 67N, 87T, FR… */
const RELAY_CODE = /^(?:F?\d{2}(?:[A-Z]{1,3}\d?)?|F[LR]|BCU)(?:\/(?:\d{2}(?:[A-Z]{1,3}\d?)?|F[LR]|BCU))*$/;
const RELAY = /^(?:.* )?(?:ro le|role|relay)(?: |$)/;

function toDevice(entry: QuoteVolumeReadingEntry): VolumeDevice | null {
  // Tên không có nguyên văn trong tài liệu là thứ mô hình tự viết ra: bỏ. Tệp đọc bằng ảnh thì không có gì để đối chiếu.
  if (entry?.found === false) return null;
  const fields = entry?.fields ?? {};
  const name = clean(fields['name']);
  if (!name) return null;
  const tests = list(clean(fields['tests'], 5000), /[;\n]/, TESTS_MAX);
  // Bên Testinghub mỗi ký hiệu thành một thử nghiệm, nên mã chức năng của rơ le phải nằm ở phép thử, không ở ký hiệu.
  const relay = RELAY.test(volumeKey(name));
  const codes: string[] = [];
  const signs = list(clean(fields['sign']), /[,;]/, 100).filter((sign) => {
    if (NORM_CODE.test(sign) || tests.includes(sign)) return false;
    if (!relay || !RELAY_CODE.test(sign)) return true;
    codes.push(sign);
    return false;
  });
  return {
    name,
    sign: signs.join(', ').slice(0, NAME_MAX) || null,
    voltageKv: parseVoltage(clean(fields['voltage'], 50)),
    quantity: parseQuantity(clean(fields['quantity'], 50)),
    deviceType: clean(fields['deviceType'], TYPE_MAX) || null,
    tests: [...tests, ...codes].slice(0, TESTS_MAX),
  };
}

/** Tiêu đề nhóm Trợ lý hay lấy nhầm làm nhà máy: "II. Phần thiết bị điện nhất thứ", "Thí nghiệm nhị thứ phía 110kV", "Ngăn 271". */
const GROUP_HEADING =
  /^(?:(?:[a-z]|[ivx]+|\d+) )?(?:(?:phan|cac|thi nghiem|he thong|thiet bi|dien) )*(?:nhat thu|nhi thu)(?: phia)?(?: \d+(?: \d+)? ?kv)?$/;
/** So chữ có dấu: bỏ dấu thì "Ngân Sơn" thành ngăn lộ. */
const isGroupHeading = (name: string) => GROUP_HEADING.test(volumeKey(name)) || /^ngăn\s/iu.test(name);

const deviceTotal = (plants: readonly VolumePlant[]): number => plants.reduce((sum, plant) => sum + plant.devices.length, 0);

/** Thêm một phần vừa đọc: thiết bị đứng ngoài nhà máy thuộc nhà máy ở cuối phần trước, nhà máy trùng tên thì gộp. */
export function appendReading(state: VolumeReadingState, reading: Pick<QuoteVolumeReading, 'fields' | 'sections'>): VolumeReadingState {
  const plants = state.plants.map((plant) => ({ name: plant.name, devices: [...plant.devices] }));
  let current = state.currentPlant ?? '';
  let left = VOLUME_DEVICES_MAX - deviceTotal(plants);
  const add = (entries: readonly QuoteVolumeReadingEntry[]) => {
    const devices = entries.map(toDevice).filter((device): device is VolumeDevice => device !== null).slice(0, Math.max(left, 0));
    if (!devices.length) return;
    left -= devices.length;
    const known = plants.find((plant) => volumeKey(plant.name) === volumeKey(current));
    if (known) known.devices.push(...devices);
    else plants.push({ name: current, devices });
  };
  const entries = Array.isArray(reading.sections?.['devices']) ? reading.sections['devices'] : [];
  for (const entry of entries) {
    if (entry?.kind !== 'plant') {
      add([entry]);
      continue;
    }
    const name = clean(entry.fields?.['name']);
    // Tiêu đề nhóm thì thiết bị vẫn thuộc nhà máy đang đọc; chưa có nhà máy nào thì lấy tên dự án lúc gửi.
    if (name && !isGroupHeading(name)) current = name;
    add(Array.isArray(entry.children) ? entry.children : []);
  }
  return {
    projectName: state.projectName ?? (clean(reading.fields?.['projectName']) || null),
    currentPlant: current || null,
    plants,
  };
}

/** Điều gửi kèm lượt đọc phần `part`. */
export function readingInput(state: VolumeReadingState, part: number, deviceTypes: readonly string[]): QuoteVolumeReadingInput {
  const previousPlants = state.plants.map((plant) => plant.name).filter(Boolean).slice(-PLANTS_SENT_MAX);
  return {
    part,
    params: {
      deviceTypes,
      ...(previousPlants.length ? { previousPlants } : {}),
      ...(state.currentPlant ? { currentPlant: state.currentPlant } : {}),
    },
  };
}

export const volumeCounts = (state: Pick<VolumeReadingState, 'plants'>) => ({
  plantCount: state.plants.filter((plant) => plant.devices.length).length,
  deviceCount: deviceTotal(state.plants),
});

/** Đề xuất trong thân `POST /integrations/erp/volume-lists` của Testinghub. */
export interface TestinghubProposalDevice {
  readonly name: string;
  readonly sign: string | null;
  readonly voltage_kv: number | null;
  readonly quantity: number;
  readonly device_type: string | null;
  readonly tests: readonly string[];
  readonly note: string | null;
}

export interface TestinghubProposal {
  readonly files: readonly string[];
  readonly plants: readonly { readonly name: string; readonly devices: readonly TestinghubProposalDevice[] }[];
}

export interface VolumeFileContent extends Pick<VolumeReadingState, 'projectName' | 'plants'> {
  readonly fileName: string;
}

interface QuotedDevice {
  readonly plant: string;
  readonly name: string;
  readonly voltageKv: number | null;
  quantity: number;
  readonly services: string[];
}

/** Thiết bị ở cột Thiết bị của báo giá: mỗi thiết bị một dòng dù có nhiều dịch vụ, số lượng là số lớn nhất. */
function quotedDevices(lines: readonly TestinghubQuoteLine[]): QuotedDevice[] {
  const devices = new Map<string, QuotedDevice>();
  for (const line of lines) {
    const name = clean(line.deviceName);
    if (!name) continue;
    const plant = clean(line.plantName);
    const key = [volumeKey(plant), line.voltageKv ?? '', volumeKey(name)].join('|');
    const quantity = Math.min(Math.max(Math.round(line.quantity), 1), QUANTITY_MAX);
    const known = devices.get(key);
    if (known) known.quantity = Math.max(known.quantity, quantity);
    else devices.set(key, { plant, name, voltageKv: line.voltageKv, quantity, services: [] });
    devices.get(key)?.services.push(clean(line.materialName));
  }
  return [...devices.values()];
}

const kv = (value: number) => `${String(value).replace('.', ',')} kV`;

/**
 * Gộp các tệp đã đọc với cột Thiết bị của báo giá. Cùng một thiết bị (trùng tên hoặc ký hiệu, cùng nhà máy) thì số lượng, cấp điện
 * áp theo báo giá và ghi chú chỗ tệp ghi khác; thiết bị chỉ có ở báo giá thì thêm vào. Không có thiết bị nào thì rỗng.
 */
export function buildTestinghubProposal(input: {
  readonly lines: readonly TestinghubQuoteLine[];
  readonly files: readonly VolumeFileContent[];
  readonly scopeName: string;
}): TestinghubProposal | null {
  const quoted = quotedDevices(input.lines);
  const namedPlants = [...new Set(quoted.map((device) => device.plant).filter(Boolean))];
  const fallback = (projectName: string | null) => (namedPlants.length === 1 ? namedPlants[0] : projectName || clean(input.scopeName) || 'Nhà máy');

  const plants: { name: string; devices: TestinghubProposalDevice[] }[] = [];
  const plantOf = (name: string) => {
    const known = plants.find((plant) => volumeKey(plant.name) === volumeKey(name));
    if (known) return known;
    const made = { name, devices: [] as TestinghubProposalDevice[] };
    plants.push(made);
    return made;
  };
  for (const file of input.files) {
    for (const plant of file.plants) {
      if (!plant.devices.length) continue;
      plantOf(plant.name || fallback(file.projectName)).devices.push(
        ...plant.devices.map((device) => ({
          name: device.name,
          sign: device.sign,
          voltage_kv: device.voltageKv,
          quantity: device.quantity ?? 1,
          device_type: device.deviceType,
          tests: device.tests,
          note: null,
        })),
      );
    }
  }

  const taken = new Set<TestinghubProposalDevice>();
  for (const device of quoted) {
    const key = volumeKey(device.name);
    const same = (candidate: TestinghubProposalDevice) =>
      !taken.has(candidate) && (volumeKey(candidate.name) === key || volumeKey(candidate.sign ?? '') === key || volumeKey(`${candidate.name} ${candidate.sign ?? ''}`) === key);
    const plant = plants.find((item) => (!device.plant || volumeKey(item.name) === volumeKey(device.plant)) && item.devices.some(same));
    const found = plant?.devices.find(same);
    if (!plant || !found) {
      const made: TestinghubProposalDevice = {
        name: device.name,
        sign: null,
        voltage_kv: device.voltageKv,
        quantity: device.quantity,
        device_type: null,
        tests: [...new Set(device.services.filter(Boolean))].slice(0, TESTS_MAX),
        note: null,
      };
      plantOf(device.plant || (plants.length === 1 ? plants[0].name : fallback(input.files[0]?.projectName ?? null))).devices.push(made);
      taken.add(made);
      continue;
    }
    const notes = [
      found.quantity !== device.quantity ? `Tệp ghi số lượng ${found.quantity}` : '',
      device.voltageKv !== null && found.voltage_kv !== null && found.voltage_kv !== device.voltageKv ? `Tệp ghi ${kv(found.voltage_kv)}` : '',
    ].filter(Boolean);
    const merged = { ...found, quantity: device.quantity, voltage_kv: device.voltageKv ?? found.voltage_kv, note: notes.join('; ') || null };
    plant.devices[plant.devices.indexOf(found)] = merged;
    taken.add(merged);
  }

  let left = VOLUME_DEVICES_MAX;
  const kept = plants
    .map((plant) => {
      const devices = plant.devices.slice(0, left);
      left -= devices.length;
      return { name: plant.name, devices };
    })
    .filter((plant) => plant.devices.length);
  return kept.length ? { files: input.files.map((file) => clean(file.fileName, 255)).filter(Boolean), plants: kept } : null;
}
