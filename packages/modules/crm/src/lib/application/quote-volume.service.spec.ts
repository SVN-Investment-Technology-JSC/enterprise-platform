import { CRM_NO_CAPABILITIES, type QuoteVolumeReading } from '@enterprise-platform/contracts-crm';
import type { CrmActor } from './crm-actor.js';
import type { QuoteVolumeDocument, QuoteVolumeReadingRecord, QuoteVolumeStore } from './quote-volume-store.port.js';
import { QuoteVolumeService } from './quote-volume.service.js';

const QUOTE = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const actor = (extra: Partial<CrmActor> = {}): CrmActor => ({ ...CRM_NO_CAPABILITIES, tenantId: 't', userId: 'u', displayName: 'U', canWriteQuote: true, ...extra });

class MemoryStore implements QuoteVolumeStore {
  types: readonly string[] | null = ['Máy cắt'];
  docs: QuoteVolumeDocument[] = [{ documentId: DOC, fileName: 'Khối lượng.XLSX', versionNo: 1, audience: 'customer', reading: null }];
  deviceTypes = async () => this.types;
  documents = async () => this.docs;
  async update(_tenant: string, target: { documentId: string; versionNo: number }, change: (current: QuoteVolumeReadingRecord) => QuoteVolumeReadingRecord | null) {
    const index = this.docs.findIndex((doc) => doc.documentId === target.documentId && doc.versionNo === target.versionNo);
    if (index < 0) return false;
    const empty = { versionNo: target.versionNo, parts: null, nextPart: 1, skipped: null, ignored: false, projectName: null, currentPlant: null, plants: [] };
    const next = change(this.docs[index].reading ?? empty);
    if (next) this.docs[index] = { ...this.docs[index], reading: next };
    return true;
  }
}

const reading = (part: number, parts: number, names: string[]): QuoteVolumeReading => ({
  status: 'ready',
  key: 'crm.quote-volume.outline',
  ref: 'x',
  generatedAt: '2026-12-29T00:00:00Z',
  source: 'text',
  chars: 1,
  pages: 0,
  readPages: 0,
  part,
  parts,
  fields: {},
  sections: { devices: [{ kind: 'plant', fields: { name: 'NM A' }, children: names.map((name) => ({ kind: 'device', fields: { name }, found: true })) }] },
  warnings: [],
});

describe('QuoteVolumeService', () => {
  let store: MemoryStore;
  let visible = true;
  let service: QuoteVolumeService;
  beforeEach(() => {
    store = new MemoryStore();
    visible = true;
    service = new QuoteVolumeService(store, { quoteVisible: async () => visible }, { resolve: async () => ({}) as never });
  });
  const only = async () => (await service.files(actor(), QUOTE)).files[0];

  it('đọc từng phần: tiến độ, lượt tiếp theo, xong thì hết lượt', async () => {
    expect(await only()).toMatchObject({ status: 'PENDING', readParts: 0, parts: null, next: { part: 1, params: { deviceTypes: ['Máy cắt'] } } });
    const first = await service.savePart(actor(), QUOTE, DOC, { versionNo: 1, part: 1, reading: reading(1, 2, ['MC1']) });
    expect(first.files[0]).toMatchObject({ status: 'PENDING', readParts: 1, parts: 2, deviceCount: 1, next: { part: 2, params: { previousPlants: ['NM A'], currentPlant: 'NM A' } } });
    // Gửi lại phần đã có: không ghi lần hai.
    await service.savePart(actor(), QUOTE, DOC, { versionNo: 1, part: 1, reading: reading(1, 2, ['MC1']) });
    const done = await service.savePart(actor(), QUOTE, DOC, { versionNo: 1, part: 2, reading: reading(2, 2, ['MC2']) });
    expect(done.files[0]).toMatchObject({ status: 'READY', readParts: 2, plantCount: 1, deviceCount: 2 });
    expect(done.files[0].next).toBeUndefined();
  });

  it('đọc xong mà không có thiết bị là EMPTY; Trợ lý không đọc được thì ghi lý do', async () => {
    expect((await service.savePart(actor(), QUOTE, DOC, { versionNo: 1, part: 1, reading: reading(1, 1, []) })).files[0].status).toBe('EMPTY');
    store = new MemoryStore();
    service = new QuoteVolumeService(store, { quoteVisible: async () => true }, { resolve: async () => ({}) as never });
    expect((await service.savePart(actor(), QUOTE, DOC, { versionNo: 1, part: 1, reading: { status: 'skipped', reason: 'long' } })).files[0].status).toBe('UNREADABLE');
  });

  it('bỏ qua rồi dùng lại; đang bỏ qua thì phần gửi tới không ghi', async () => {
    expect((await service.setIgnored(actor(), QUOTE, DOC, { versionNo: 1, ignored: true })).files[0].status).toBe('IGNORED');
    await service.savePart(actor(), QUOTE, DOC, { versionNo: 1, part: 1, reading: reading(1, 1, ['MC1']) });
    expect((await service.setIgnored(actor(), QUOTE, DOC, { versionNo: 1, ignored: false })).files[0]).toMatchObject({ status: 'PENDING', readParts: 0 });
  });

  it('chỉ tệp Trợ lý đọc được; tài liệu nội bộ cần quyền xem nội bộ', async () => {
    store.docs = [
      { ...store.docs[0], fileName: 'ảnh.zip' },
      { ...store.docs[0], audience: 'internal' },
    ];
    expect((await service.files(actor(), QUOTE)).files).toEqual([]);
    expect((await service.files(actor({ canManage: true, isTenantAdmin: true, canReadInternalDocument: true } as Partial<CrmActor>), QUOTE)).files).toHaveLength(1);
  });

  it('báo giá không gửi sang Testinghub: không đọc, không ghi', async () => {
    store.types = null;
    expect(await service.files(actor(), QUOTE)).toEqual({ enabled: false, files: [] });
    await expect(service.savePart(actor(), QUOTE, DOC, { versionNo: 1, part: 1, reading: reading(1, 1, ['a']) })).rejects.toMatchObject({ code: 'QUOTE_VOLUME_CLOSED' });
  });

  it('quyền: ngoài phạm vi là 404, không có quyền sửa báo giá thì không ghi', async () => {
    await expect(service.setIgnored(actor({ canWriteQuote: false }), QUOTE, DOC, { versionNo: 1, ignored: true })).rejects.toMatchObject({ statusCode: 403 });
    visible = false;
    await expect(service.files(actor(), QUOTE)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.files(actor(), 'x')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('tệp đã thay phiên bản hoặc thân hỏng', async () => {
    await expect(service.savePart(actor(), QUOTE, DOC, { versionNo: 2, part: 1, reading: reading(1, 1, ['a']) })).rejects.toMatchObject({ code: 'QUOTE_VOLUME_FILE_CHANGED' });
    for (const bad of [undefined, {}, { versionNo: 1, part: 0, reading: reading(1, 1, []) }, { versionNo: 1, part: 2, reading: reading(2, 1, []) }, { versionNo: 1, part: 1, reading: reading(2, 2, []) }, { versionNo: 1, part: 1, reading: { status: 'skipped', reason: 'la' } }, { versionNo: 1, part: 1, reading: { status: 'pending' } }]) {
      await expect(service.savePart(actor(), QUOTE, DOC, bad as never)).rejects.toMatchObject({ code: 'INVALID_VOLUME_READING' });
    }
  });
});
