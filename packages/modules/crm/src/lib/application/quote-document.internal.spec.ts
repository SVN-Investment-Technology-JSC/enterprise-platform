import { CRM_NO_CAPABILITIES, type CrmDocument } from '@enterprise-platform/contracts-crm';
import type { CrmActor } from './crm-actor.js';
import { QuoteDocumentService } from './quote-document.service.js';

const TENANT = 'tenant-1';
const QUOTE = '11111111-1111-4111-8111-111111111111';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const INTERNAL = '33333333-3333-4333-8333-333333333333';
const PUBLIC = '44444444-4444-4444-8444-444444444444';
const REF_INTERNAL = '55555555-5555-4555-8555-555555555555';
const REF_PUBLIC = '66666666-6666-4666-8666-666666666666';

const doc = (id: string, audience: CrmDocument['audience']): CrmDocument =>
  ({ id, entityType: 'customer', entityId: CUSTOMER, folderId: null, documentType: null, name: `Tài liệu ${audience}`, description: null, audience, currentVersionNo: 1, fileName: 'a.pdf', contentType: 'application/pdf', sizeBytes: 1, lockedByUserId: null, lockedAt: null, createdBy: 'u', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }) as CrmDocument;

const documents = [doc(INTERNAL, 'internal'), doc(PUBLIC, 'customer')];
const source = { entityType: 'customer', entityId: CUSTOMER, label: 'Khách A' };

function service() {
  const store = {
    quoteVisible: jest.fn(async () => true),
    visibleSources: jest.fn(async () => [source]),
    listReferences: jest.fn(async () => [
      { id: REF_INTERNAL, documentId: INTERNAL, createdAt: 'x', createdBy: 'u' },
      { id: REF_PUBLIC, documentId: PUBLIC, createdAt: 'x', createdBy: 'u' },
    ]),
    sourceOfDocument: jest.fn(async () => source),
    findReference: jest.fn(async (_t: string, _q: string, ref: string) => ({ id: ref, documentId: ref === REF_INTERNAL ? INTERNAL : PUBLIC })),
    addReference: jest.fn(async () => true),
  };
  const docs = {
    listDocuments: jest.fn(async () => documents),
    findDocument: jest.fn(async (_t: string, id: string) => documents.find((d) => d.id === id)),
    findDownloadVersion: jest.fn(async () => ({ objectKey: 'k', version: { fileName: 'a.pdf', contentType: 'application/pdf', versionNo: 1 } })),
  };
  const storage = { createDownloadUrl: jest.fn(async () => 'https://signed') };
  const scopes = { resolve: jest.fn(async () => ({ kind: 'all' })) };
  return new QuoteDocumentService(store as never, docs as never, storage as never, scopes as never);
}

const actor = (extra: Partial<CrmActor> = {}): CrmActor => ({ ...CRM_NO_CAPABILITIES, tenantId: TENANT, userId: 'u1', displayName: 'U', ...extra });

describe('tài liệu đính kèm báo giá và quyền xem tài liệu nội bộ', () => {
  it('người chỉ có crm.read: không thấy, không đính kèm, không tải tài liệu nội bộ', async () => {
    const svc = service();
    const reader = actor();
    expect((await svc.candidates(reader, QUOTE, {})).map((c) => c.document.id)).toEqual([PUBLIC]);
    expect((await svc.list(reader, QUOTE)).map((r) => r.document.id)).toEqual([PUBLIC]);
    await expect(svc.download(reader, QUOTE, REF_INTERNAL)).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.download(reader, QUOTE, REF_PUBLIC)).resolves.toMatchObject({ downloadUrl: 'https://signed' });
  });

  it('người có crm.document.internal.read (kể cả qua ghi tài liệu, quản lý) hoặc quản trị tenant thấy và tải đủ như trước', async () => {
    const svc = service();
    // `crm.document.write` và `crm.manage` bao hàm `crm.document.internal.read`: guard đã bật cờ này cho họ.
    for (const extra of [{ canReadInternalDocument: true }, { isTenantAdmin: true }]) {
      const who = actor(extra);
      expect((await svc.candidates(who, QUOTE, {})).map((c) => c.document.id).sort()).toEqual([INTERNAL, PUBLIC].sort());
      expect((await svc.list(who, QUOTE)).map((r) => r.document.id).sort()).toEqual([INTERNAL, PUBLIC].sort());
      await expect(svc.download(who, QUOTE, REF_INTERNAL)).resolves.toMatchObject({ fileName: 'a.pdf' });
    }
  });
});
