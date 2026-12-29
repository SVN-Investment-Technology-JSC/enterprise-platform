import {
  QUOTE_VOLUME_FILE_PATTERN,
  type QuoteVolumeFile,
  type QuoteVolumeFiles,
  type SaveQuoteVolumePartRequest,
  type SetQuoteVolumeIgnoredRequest,
} from '@enterprise-platform/contracts-crm';
import { CrmConflictError, CrmForbiddenError, CrmNotFoundError, CrmValidationError } from '../domain/crm.error.js';
import { isUuid } from '../domain/fields.js';
import { appendReading, readingInput, volumeCounts } from '../domain/quote-volume.js';
import type { CrmActor } from './crm-actor.js';
import type { CrmDataScopeService } from './data-scope.js';
import { canReadInternalDocument } from './document.service.js';
import type { QuoteDocumentStore } from './quote-document-store.port.js';
import type { QuoteVolumeDocument, QuoteVolumeReadingRecord, QuoteVolumeStore } from './quote-volume-store.port.js';

const QUOTE_NOT_FOUND = 'Không tìm thấy báo giá.';
const DISABLED: QuoteVolumeFiles = { enabled: false, files: [] };
/** Khớp trần của Trợ lý (90.000 ký tự, mỗi phần từ 1.000). */
const PARTS_MAX = 200;
const SKIP_REASONS: ReadonlySet<string> = new Set(['type', 'size', 'long', 'private', 'empty']);

/**
 * Khối lượng thí nghiệm Trợ lý đọc từ tệp đính kèm báo giá. Máy chủ không gọi Trợ lý: màn báo giá hỏi bằng phiên của người dùng
 * theo `next` rồi gửi từng phần về; ở đây giữ tiến độ, ghép dần, và job đồng bộ gửi sang Testinghub.
 *
 * Xem: ai đọc được báo giá, trừ tài liệu nội bộ thì cần `crm.document.internal.read`. Ghi: `crm.quote.write`.
 */
export class QuoteVolumeService {
  constructor(
    private readonly store: QuoteVolumeStore,
    private readonly quotes: Pick<QuoteDocumentStore, 'quoteVisible'>,
    private readonly scopes: Pick<CrmDataScopeService, 'resolve'>,
  ) {}

  async files(actor: CrmActor, quoteId: string): Promise<QuoteVolumeFiles> {
    await this.requireQuote(actor, quoteId);
    const deviceTypes = await this.store.deviceTypes(actor.tenantId, quoteId);
    if (!deviceTypes) return DISABLED;
    const documents = await this.store.documents(actor.tenantId, quoteId);
    return {
      enabled: true,
      files: documents
        .filter((document) => QUOTE_VOLUME_FILE_PATTERN.test(document.fileName))
        .filter((document) => document.audience !== 'internal' || canReadInternalDocument(actor))
        .map((document) => toFile(document, deviceTypes)),
    };
  }

  async savePart(actor: CrmActor, quoteId: string, documentId: string, body: SaveQuoteVolumePartRequest): Promise<QuoteVolumeFiles> {
    await this.requireWritable(actor, quoteId);
    const { versionNo, part, reading } = body ?? {};
    if (!positive(versionNo) || !positive(part) || !reading || typeof reading !== 'object') throw invalid();
    if (reading.status === 'skipped') {
      if (!SKIP_REASONS.has(reading.reason)) throw invalid();
      await this.update(actor, quoteId, documentId, versionNo, (current) =>
        part === current.nextPart ? { ...current, skipped: reading.reason } : null,
      );
      return this.files(actor, quoteId);
    }
    const parts = reading.parts ?? 1;
    if (reading.status !== 'ready' || !positive(parts) || parts > PARTS_MAX || part > parts || (reading.part ?? 1) !== part) throw invalid();
    await this.update(actor, quoteId, documentId, versionNo, (current) => {
      // Hai người cùng mở báo giá: phần đã có người gửi thì thôi.
      if (part !== current.nextPart || current.skipped || current.ignored) return null;
      return { ...current, ...appendReading(current, reading), parts, nextPart: part + 1 };
    });
    return this.files(actor, quoteId);
  }

  /** Bỏ qua một tệp (không đọc, không gửi sang) hoặc dùng lại. */
  async setIgnored(actor: CrmActor, quoteId: string, documentId: string, body: SetQuoteVolumeIgnoredRequest): Promise<QuoteVolumeFiles> {
    await this.requireWritable(actor, quoteId);
    if (!positive(body?.versionNo) || typeof body.ignored !== 'boolean') throw invalid();
    await this.update(actor, quoteId, documentId, body.versionNo, (current) =>
      current.ignored === body.ignored ? null : { ...current, ignored: body.ignored },
    );
    return this.files(actor, quoteId);
  }

  private async requireQuote(actor: CrmActor, quoteId: string): Promise<void> {
    if (!isUuid(quoteId)) throw new CrmNotFoundError(QUOTE_NOT_FOUND);
    if (!(await this.quotes.quoteVisible(actor.tenantId, await this.scopes.resolve(actor), quoteId))) throw new CrmNotFoundError(QUOTE_NOT_FOUND);
  }

  private async requireWritable(actor: CrmActor, quoteId: string): Promise<void> {
    if (!actor.canWriteQuote) throw new CrmForbiddenError('Bạn không có quyền sửa báo giá.');
    await this.requireQuote(actor, quoteId);
    if (!(await this.store.deviceTypes(actor.tenantId, quoteId))) {
      throw new CrmConflictError('QUOTE_VOLUME_CLOSED', 'Báo giá này không gửi khối lượng sang Testinghub.');
    }
  }

  private async update(
    actor: CrmActor,
    quoteId: string,
    documentId: string,
    versionNo: number,
    change: (current: QuoteVolumeReadingRecord) => QuoteVolumeReadingRecord | null,
  ): Promise<void> {
    const target = { quoteId, documentId, versionNo, actorId: actor.userId };
    if (!isUuid(documentId) || !(await this.store.update(actor.tenantId, target, change))) {
      throw new CrmConflictError('QUOTE_VOLUME_FILE_CHANGED', 'Tệp đã được thay hoặc xoá.');
    }
  }
}

const positive = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1;
const invalid = () => new CrmValidationError('INVALID_VOLUME_READING', 'Kết quả đọc tệp không hợp lệ.');

export const isVolumeRead = (reading: Pick<QuoteVolumeReadingRecord, 'parts' | 'nextPart'>): boolean =>
  reading.parts !== null && reading.nextPart > reading.parts;

function toFile(document: QuoteVolumeDocument, deviceTypes: readonly string[]): QuoteVolumeFile {
  const { documentId, fileName, versionNo, reading } = document;
  const counts = volumeCounts(reading ?? { plants: [] });
  const base = { documentId, fileName, versionNo, readParts: (reading?.nextPart ?? 1) - 1, parts: reading?.parts ?? null, ...counts };
  if (reading?.ignored) return { ...base, status: 'IGNORED' };
  if (reading?.skipped) return { ...base, status: reading.skipped === 'empty' ? 'EMPTY' : 'UNREADABLE' };
  if (reading && isVolumeRead(reading)) return { ...base, status: counts.deviceCount ? 'READY' : 'EMPTY' };
  const state = reading ?? { projectName: null, currentPlant: null, plants: [] };
  return { ...base, status: 'PENDING', next: readingInput(state, reading?.nextPart ?? 1, deviceTypes) };
}
