import { createHash } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  STOCK_DOCUMENT_STATUSES,
  STOCK_DOCUMENT_TYPES,
  type CreateStockDocumentRequest,
  type InternalCancelIssueRequest,
  type InternalIssueRequest,
  type InternalIssueRequestStatus,
  type InternalIssueReturnRequest,
  type InternalReturnReceiptRequest,
  type InternalStockDocumentRequest,
  type InternalStockDocumentResult,
  type InventoryStockEventLine,
  type PostedStockDocument,
  type RejectStockDocumentRequest,
  type StockDocument,
  type StockDocumentLineInput,
  type StockDocumentListQuery,
  type StockDocumentPage,
  type StockDocumentType,
  approvalModeFor,
  approverRouteFor,
  type UpdateStockDocumentRequest,
} from '@enterprise-platform/contracts-inventory';
import { InventoryError, StockDocumentNotFoundError } from '../domain/inventory.error.js';
import { remainingReturnLines } from '../domain/sales-return-policy.js';
import {
  assertSerialsUniqueAcrossLines,
  normalizeLineSerials,
  normalizeLotInput,
  normalizeLotNo,
} from '../domain/traceability-policy.js';
import {
  assertEditable,
  assertNotSelfApproval,
  assertNotSelfReversal,
  assertReversible,
  assertTransition,
  isIssueType,
  resolveLineDirection,
} from '../domain/stock-document-policy.js';
import type { InventoryActor } from './inventory.application.js';
import { INVENTORY_STORE, type InventoryStore } from './inventory-store.port.js';
import { INVENTORY_ORGANIZATION, type InventoryOrganizationPort } from './organization.port.js';
import { INVENTORY_SETTINGS_DEFAULTS, normalizeInventorySetting } from './inventory-settings.js';
import type { SupplierPolicy } from '../domain/supplier-catalog.js';
import { hasSupplier, loadSupplierPolicy } from './supplier-policy.js';
import {
  STOCK_DOCUMENT_STORE,
  type StockDocumentLineDraft,
  type StockDocumentStore,
} from './stock-document-store.port.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LINES = 500;

/**
 * Chứng từ kho: lập, sửa nháp, gửi duyệt, duyệt, từ chối, ghi sổ, huỷ, đảo.
 *
 * Quy tắc trạng thái nằm ở `stock-document-policy`; service chỉ kiểm quyền,
 * chuẩn hoá input rồi giao cho store chạy quyết định trên bản ghi đã khoá.
 */
@Injectable()
export class StockDocumentService {
  constructor(
    @Inject(STOCK_DOCUMENT_STORE) private readonly documents: StockDocumentStore,
    @Inject(INVENTORY_STORE) private readonly inventory: InventoryStore,
    /** Sơ đồ tổ chức để kiểm người duyệt cố định theo chức danh; thiếu thì không kiểm được nên khai báo chức danh bị từ chối. */
    @Optional() @Inject(INVENTORY_ORGANIZATION) private readonly organization?: InventoryOrganizationPort,
  ) {}

  async list(actor: InventoryActor, query: StockDocumentListQuery): Promise<StockDocumentPage> {
    if (query.docType && !STOCK_DOCUMENT_TYPES.includes(query.docType)) {
      throw new InventoryError('VALIDATION', 'Loại chứng từ không hợp lệ.');
    }
    if (query.docTypes?.some((docType) => !STOCK_DOCUMENT_TYPES.includes(docType))) {
      throw new InventoryError('VALIDATION', 'Loại chứng từ không hợp lệ.');
    }
    if (query.status && !STOCK_DOCUMENT_STATUSES.includes(query.status)) {
      throw new InventoryError('VALIDATION', 'Trạng thái chứng từ không hợp lệ.');
    }
    for (const date of [query.fromDate, query.toDate]) {
      if (date && !DATE_PATTERN.test(date)) {
        throw new InventoryError('VALIDATION', 'Ngày lọc phải có dạng YYYY-MM-DD.');
      }
    }
    if (query.fromDate && query.toDate && query.fromDate > query.toDate) {
      throw new InventoryError('VALIDATION', 'Từ ngày phải trước hoặc bằng đến ngày.');
    }
    return this.documents.list(actor.tenantId, {
      ...query,
      docTypes: query.docTypes?.length ? query.docTypes : undefined,
      sourceType: query.sourceType?.trim() || undefined,
    });
  }

  async get(actor: InventoryActor, key: string): Promise<StockDocument> {
    const document = await this.documents.get(actor.tenantId, key);
    if (!document) throw new StockDocumentNotFoundError(key);
    return document;
  }

  async create(actor: InventoryActor, input: CreateStockDocumentRequest): Promise<StockDocument> {
    requireStockWriter(actor);
    const docType = input?.docType;
    if (!docType || !STOCK_DOCUMENT_TYPES.includes(docType)) {
      throw new InventoryError('VALIDATION', 'Loại chứng từ không hợp lệ.');
    }
    const warehouseCode = requireCode(input.warehouseCode, 'Kho không được để trống.');
    const targetWarehouseCode = input.targetWarehouseCode?.trim() || undefined;
    requireTarget(docType, warehouseCode, targetWarehouseCode);
    const sourceId = input.sourceId?.trim() || undefined;
    if (sourceId && !UUID_PATTERN.test(sourceId)) {
      throw new InventoryError('VALIDATION', 'Mã chứng từ nguồn không hợp lệ.');
    }
    return this.documents.create(actor.tenantId, {
      docType,
      warehouseCode,
      targetWarehouseCode,
      sourceType: input.sourceType?.trim() || undefined,
      sourceId,
      idempotencyKey: input.idempotencyKey?.trim() || undefined,
      documentDate: normalizeDate(input.documentDate),
      note: input.note?.trim() || undefined,
      createdBy: actor.userId,
      lines: await this.withSupplierPolicy(actor.tenantId, normalizeLines(docType, input.lines)),
    });
  }

  async update(
    actor: InventoryActor,
    key: string,
    input: UpdateStockDocumentRequest,
  ): Promise<StockDocument> {
    requireStockWriter(actor);
    // Kiểm nhà cung cấp của lô cần đọc cấu hình (bất đồng bộ), nên làm trước callback đồng bộ của `change`.
    const supplierPolicy = input?.lines ? await this.supplierPolicyForLines(actor.tenantId, input.lines) : undefined;
    const result = await this.documents.change(actor.tenantId, key, (current) => {
      assertEditable(current);
      const warehouseCode = input?.warehouseCode?.trim() || undefined;
      const targetWarehouseCode =
        input?.targetWarehouseCode !== undefined
          ? input.targetWarehouseCode.trim()
          : undefined;
      requireTarget(
        current.docType,
        warehouseCode ?? current.warehouseCode,
        targetWarehouseCode !== undefined
          ? targetWarehouseCode || undefined
          : current.targetWarehouseCode,
      );
      return {
        kind: 'update',
        patch: {
          warehouseCode,
          targetWarehouseCode,
          documentDate: normalizeDate(input?.documentDate),
          note: input?.note !== undefined ? input.note.trim() : undefined,
          lines: input?.lines
            ? applySupplierPolicy(normalizeLines(current.docType, input.lines), supplierPolicy)
            : undefined,
        },
      };
    });
    return result.document;
  }

  async submit(actor: InventoryActor, key: string): Promise<StockDocument> {
    requireStockWriter(actor);
    const approvalWaivedFor = await this.approvalWaivedFor(actor.tenantId);
    const result = await this.documents.change(
      actor.tenantId,
      key,
      (current) => {
        // Tenant không áp dụng duyệt cho nhóm này: gửi duyệt cũng là ghi sổ luôn, không có bước Chờ duyệt.
        if (approvalWaivedFor(current.docType)) {
          assertTransition(current, 'POSTED', true);
          return { kind: 'post', actorId: actor.userId };
        }
        assertTransition(current, 'PENDING');
        return { kind: 'transition', to: 'PENDING', actorId: actor.userId };
      },
      { approvalWaivedFor },
    );
    return result.document;
  }

  async approve(actor: InventoryActor, key: string): Promise<StockDocument> {
    requireApprover(actor);
    await this.assertAssignedApprover(actor, key);
    const allowSelfApproval = await this.allowSelfApproval(actor.tenantId);
    const result = await this.documents.change(actor.tenantId, key, (current) => {
      assertTransition(current, 'APPROVED');
      assertNotSelfApproval(current, actor.userId, allowSelfApproval);
      return { kind: 'transition', to: 'APPROVED', actorId: actor.userId };
    });
    return result.document;
  }

  async reject(
    actor: InventoryActor,
    key: string,
    input: RejectStockDocumentRequest,
  ): Promise<StockDocument> {
    requireApprover(actor);
    const reason = input?.reason?.trim();
    if (!reason) throw new InventoryError('VALIDATION', 'Phải ghi lý do từ chối.');
    const result = await this.documents.change(actor.tenantId, key, (current) => {
      assertTransition(current, 'REJECTED');
      return { kind: 'transition', to: 'REJECTED', actorId: actor.userId, reason };
    });
    return result.document;
  }

  async post(actor: InventoryActor, key: string): Promise<PostedStockDocument> {
    requireStockWriter(actor);
    const approvalWaivedFor = await this.approvalWaivedFor(actor.tenantId);
    return this.documents.change(
      actor.tenantId,
      key,
      (current) => {
        assertTransition(current, 'POSTED', approvalWaivedFor(current.docType));
        return { kind: 'post', actorId: actor.userId };
      },
      { approvalWaivedFor },
    );
  }

  async cancel(actor: InventoryActor, key: string): Promise<StockDocument> {
    requireStockWriter(actor);
    const result = await this.documents.change(actor.tenantId, key, (current) => {
      assertTransition(current, 'CANCELLED');
      return { kind: 'transition', to: 'CANCELLED', actorId: actor.userId };
    });
    return result.document;
  }

  /**
   * Sửa sai chứng từ đã ghi sổ: chứng từ đảo tham chiếu gốc, ghi sổ ngay; gốc giữ
   * nguyên. Đảo là quyết định của người duyệt (ISS-BE-006, Q2 = a): cần quyền duyệt
   * và quyền đảo chứng từ kho. Người đảo phải khác người lập chứng từ gốc, trừ khi cài đặt cho tự duyệt.
   */
  async reverse(actor: InventoryActor, key: string): Promise<PostedStockDocument> {
    requireApprover(actor);
    if (actor.canReverseDocuments !== true) {
      throw new InventoryError('FORBIDDEN', 'Bạn không có quyền đảo chứng từ kho.', 403);
    }
    const allowSelfApproval = await this.allowSelfApproval(actor.tenantId);
    return this.documents.reverse(actor.tenantId, key, actor.userId, (original) => {
      assertReversible(original);
      assertNotSelfReversal(original, actor.userId, allowSelfApproval);
    });
  }

  /**
   * Yêu cầu xuất từ đợt giao hàng hoặc bảo hành (T1-25): chứng từ NHÁP, dòng gắn
   * giữ hàng, nguồn là đơn bán hoặc yêu cầu bảo hành. Thủ kho chọn serial, lô rồi
   * ghi sổ. Cùng khoá cùng nội dung trả chứng từ đã tạo (trạng thái hiện tại),
   * khác nội dung thì 409.
   */
  async createIssueRequest(
    actor: InventoryActor,
    input: InternalIssueRequest,
  ): Promise<InternalStockDocumentResult> {
    requireStockWriter(actor);
    const docType = input?.docType ?? 'ISSUE_SALES';
    if (docType !== 'ISSUE_SALES' && docType !== 'ISSUE_WARRANTY') {
      throw new InventoryError('VALIDATION', 'Yêu cầu xuất chỉ nhận loại xuất bán hoặc xuất bảo hành.');
    }
    const header = normalizeInternalHeader(input);
    const lines = normalizeLines(
      docType,
      (input.lines ?? []).map((line) => ({
        materialCode: line?.materialCode,
        quantity: line?.quantity,
        reservationId: line?.reservationId,
        serials: line?.serials,
        lot: line?.lotNo ? { lotNo: line.lotNo } : undefined,
        note: line?.note,
      })),
    );
    const requestHash = internalRequestHash([docType, header, lines]);
    const document = await this.documents.create(actor.tenantId, {
      docType,
      ...header,
      requestHash,
      createdBy: actor.userId,
      lines,
    });
    return internalResult(document);
  }

  /**
   * Phân hệ nguồn huỷ yêu cầu xuất nó đã tạo (đơn bán huỷ, người bán rút yêu cầu): chứng từ xuất đúng nguồn mà Kho chưa
   * ghi sổ (Nháp, Chờ duyệt, Đã duyệt, Từ chối). Giữ hàng ở Kho chỉ bị trừ lúc ghi sổ nên huỷ không phải nhả gì. Đã
   * huỷ thì trả lại như cũ (gọi lại an toàn); đã ghi sổ thì 409 `ISSUE_REQUEST_POSTED` để bên gọi nhập trả. Huỷ phát
   * `inventory.stock-document.cancelled` (kèm trạng thái trước khi huỷ) trong cùng transaction (store).
   */
  async cancelIssueRequest(
    actor: InventoryActor,
    key: string,
    input: InternalCancelIssueRequest,
  ): Promise<InternalStockDocumentResult> {
    requireStockWriter(actor);
    const sourceType = input?.sourceType?.trim();
    const sourceId = input?.sourceId?.trim().toLowerCase();
    if (!sourceType || !sourceId || !UUID_PATTERN.test(sourceId)) {
      throw new InventoryError('VALIDATION', 'Thiếu nguồn của yêu cầu xuất (sourceType, sourceId).');
    }
    const reason = input.reason?.trim().slice(0, 500) || undefined;
    const requested = input.actorUserId?.trim();
    const actorUserId = requested && UUID_PATTERN.test(requested) ? requested.toLowerCase() : null;
    const check = (document: StockDocument) => {
      if (!isIssueType(document.docType) || document.sourceType !== sourceType || document.sourceId?.toLowerCase() !== sourceId) {
        throw new StockDocumentNotFoundError(key);
      }
    };
    const existing = await this.documents.get(actor.tenantId, key);
    if (!existing) throw new StockDocumentNotFoundError(key);
    check(existing);
    if (existing.status === 'CANCELLED') return internalResult(existing);
    try {
      const result = await this.documents.change(actor.tenantId, existing.id, (current) => {
        check(current);
        assertIssueRequestCancellable(current);
        return {
          kind: 'transition',
          to: 'CANCELLED',
          actorId: actorUserId ?? actor.userId,
          reason,
          eventActorId: actorUserId,
          bySource: true,
        };
      });
      return internalResult(result.document);
    } catch (error) {
      // Hai lời gọi huỷ cùng lúc: lời gọi sau thấy chứng từ đã huỷ dưới khoá thì trả lại kết quả đã huỷ.
      if (error instanceof InventoryError && error.code === 'ISSUE_REQUEST_ALREADY_CANCELLED') {
        const reloaded = await this.documents.get(actor.tenantId, existing.id);
        if (reloaded) return internalResult(reloaded);
      }
      throw error;
    }
  }

  /** Chứng từ của các nguồn để phân hệ nguồn đối soát (tối đa 100 nguồn mỗi lần). */
  async issueRequestStatuses(
    actor: InventoryActor,
    query: { readonly sourceType?: unknown; readonly sourceIds?: unknown },
  ): Promise<InternalIssueRequestStatus[]> {
    const sourceType = typeof query?.sourceType === 'string' ? query.sourceType.trim() : '';
    if (!sourceType) throw new InventoryError('VALIDATION', 'Thiếu loại nguồn (sourceType).');
    const raw = Array.isArray(query?.sourceIds) ? query.sourceIds.join(',') : String(query?.sourceIds ?? '');
    const sourceIds = [...new Set(raw.split(',').map((value) => value.trim().toLowerCase()).filter((value) => UUID_PATTERN.test(value)))];
    if (sourceIds.length > 100) throw new InventoryError('VALIDATION', 'Mỗi lần hỏi tối đa 100 nguồn.');
    if (!sourceIds.length) return [];
    const documents = await this.documents.listBySources(actor.tenantId, sourceType, sourceIds);
    // Phiếu nhập trả: chứng từ xuất gốc là chứng từ (cùng nguồn) chứa dòng mà phiếu tham chiếu.
    const documentOfLine = new Map<string, string>();
    for (const document of documents) for (const line of document.lines) documentOfLine.set(line.id, document.id);
    const returnsOf = (document: StockDocument): string | null => {
      if (document.docType !== 'RECEIPT_SALES_RETURN') return null;
      const sourceLineId = document.lines.find((line) => line.sourceLineId)?.sourceLineId;
      return sourceLineId ? (documentOfLine.get(sourceLineId) ?? null) : null;
    };
    return documents.map((document) => ({
      documentId: document.id,
      documentCode: document.code,
      docType: document.docType,
      status: document.status,
      sourceType: document.sourceType ?? null,
      sourceId: document.sourceId ?? null,
      warehouseCode: document.warehouseCode,
      reversesDocumentId: document.reversesDocumentId ?? null,
      returnsDocumentId: returnsOf(document),
      postedAt: document.postedAt ?? null,
      cancelledAt: document.cancelledAt ?? null,
      actorUserId: (document.status === 'CANCELLED' ? document.cancelledBy : document.postedBy) ?? null,
      lines: document.status === 'POSTED' ? stockEventLines(document) : [],
    }));
  }

  /**
   * Phân hệ nguồn yêu cầu nhập trả phần còn lại của một chứng từ xuất đã ghi sổ (đơn bán huỷ sau khi đã xuất): phiếu
   * nhập trả hàng bán NHÁP cùng kho, cùng nguồn; mỗi dòng tham chiếu dòng xuất gốc (giá vốn lấy theo dòng gốc), số
   * lượng và serial chưa trả, lô gốc. Hàng nhận về giữ chất lượng như lúc xuất (Đạt). Thủ kho sửa số lượng, kho nhận
   * rồi ghi sổ như phiếu nhập trả thường, không qua duyệt. Cùng khoá cùng nội dung trả phiếu đã tạo; khác nội dung 409.
   */
  async createIssueReturn(
    actor: InventoryActor,
    key: string,
    input: InternalIssueReturnRequest,
  ): Promise<InternalStockDocumentResult> {
    requireStockWriter(actor);
    const idempotencyKey = input?.idempotencyKey?.trim();
    if (!idempotencyKey) throw new InventoryError('VALIDATION', 'Thiếu khoá chống lặp (idempotencyKey).');
    if (idempotencyKey.length > 200) throw new InventoryError('VALIDATION', 'Khoá chống lặp dài tối đa 200 ký tự.');
    const sourceType = input.sourceType?.trim();
    const sourceId = input.sourceId?.trim().toLowerCase();
    if (!sourceType || !sourceId || !UUID_PATTERN.test(sourceId)) {
      throw new InventoryError('VALIDATION', 'Thiếu nguồn của chứng từ xuất (sourceType, sourceId).');
    }
    const reason = input.reason?.trim().slice(0, 500) || null;
    const requested = input.actorUserId?.trim();
    const actorUserId = requested && UUID_PATTERN.test(requested) ? requested.toLowerCase() : null;
    const documentDate = normalizeDate(input.documentDate ?? undefined);
    const requestHash = internalRequestHash(['ISSUE_RETURN', key.trim().toLowerCase(), sourceType, sourceId, documentDate ?? null, reason]);
    const document = await this.documents.createReturnDraft(
      actor.tenantId,
      key,
      { idempotencyKey, requestHash },
      (original, context) => {
        if (!isIssueType(original.docType) || original.sourceType !== sourceType || original.sourceId?.toLowerCase() !== sourceId) {
          throw new StockDocumentNotFoundError(key);
        }
        if (original.status !== 'POSTED') {
          throw new InventoryError(
            'ISSUE_REQUEST_NOT_POSTED',
            `Chứng từ ${original.code} chưa ghi sổ xuất; huỷ yêu cầu xuất thay vì nhập trả.`,
            409,
          );
        }
        if (original.reversesDocumentId) {
          throw new InventoryError('NOTHING_TO_RETURN', `Chứng từ ${original.code} là chứng từ đảo, không nhập trả theo nó được.`, 409);
        }
        if (context.reversedByCode) {
          throw new InventoryError(
            'STOCK_DOCUMENT_ALREADY_REVERSED',
            `Chứng từ ${original.code} đã được đảo bằng chứng từ ${context.reversedByCode}; hàng đã về kho, không cần nhập trả.`,
            409,
          );
        }
        const lines = remainingReturnLines(original.lines, context.returned);
        if (!lines.length) {
          throw new InventoryError(
            'NOTHING_TO_RETURN',
            `Chứng từ ${original.code} đã có phiếu nhập trả cho toàn bộ số đã xuất.`,
            409,
          );
        }
        const note = [`Nhập trả theo chứng từ ${original.code}`, reason].filter(Boolean).join(': ');
        return {
          docType: 'RECEIPT_SALES_RETURN',
          warehouseCode: original.warehouseCode,
          sourceType: original.sourceType,
          sourceId: original.sourceId,
          idempotencyKey,
          requestHash,
          documentDate,
          note: note.slice(0, 1000),
          createdBy: actorUserId ?? actor.userId,
          lines: lines.map((line) => ({
            materialCode: line.materialCode,
            quantity: line.quantity,
            direction: 'IN' as const,
            unitCost: 0,
            serials: line.serials.length ? line.serials : undefined,
            lot: !line.serials.length && line.lotNo ? { lotNo: line.lotNo } : undefined,
            sourceLineId: line.sourceLineId,
            note: `Dòng ${line.lineNo} của ${original.code}`,
          })),
        };
      },
    );
    return internalResult(document);
  }

  /**
   * Nhập trả hàng bán vào kho cách ly (T1-26): tạo và ghi sổ ngay chứng từ
   * RECEIPT_SALES_RETURN. Hàng nhận về Chờ kiểm định, không tính khả dụng:
   * serial nhận trạng thái Chờ kiểm định; dòng không serial vào một lô mới riêng
   * của lần trả (`TH-...`, chép hạn dùng của lô gốc nếu có) ở trạng thái Chờ kiểm
   * định, để người kiểm định đổi trạng thái bằng API chất lượng lô sẵn có.
   */
  async receiveReturn(
    actor: InventoryActor,
    input: InternalReturnReceiptRequest,
  ): Promise<InternalStockDocumentResult> {
    requireStockWriter(actor);
    const header = normalizeInternalHeader(input);
    const rawLines = (input.lines ?? []).map((line) => {
      const sourceLineId = line?.sourceLineId?.trim() || undefined;
      return {
        materialCode: line?.materialCode,
        quantity: line?.quantity,
        serials: line?.serials,
        sourceLineId,
        note: line?.note,
        originalLotNo: line?.lotNo ? normalizeLotNo(line.lotNo) : undefined,
      };
    });
    const normalized = normalizeLines('RECEIPT_SALES_RETURN', rawLines);
    const requestHash = internalRequestHash([
      'RECEIPT_SALES_RETURN',
      header,
      normalized,
      rawLines.map((line) => line.originalLotNo ?? null),
    ]);
    const lines = normalized.map((line, index) => {
      if (line.serials?.length) return line;
      const originalLotNo = rawLines[index].originalLotNo;
      return {
        ...line,
        lot: { lotNo: `TH-${requestHash.slice(0, 10).toUpperCase()}-${index + 1}` },
        newLotQuality: 'PENDING_INSPECTION' as const,
        copyLotFrom: originalLotNo,
      };
    });
    const posted = await this.documents.createAndPost(
      actor.tenantId,
      {
        docType: 'RECEIPT_SALES_RETURN',
        ...header,
        requestHash,
        createdBy: actor.userId,
        lines,
      },
      actor.userId,
      { inboundQuality: 'PENDING_INSPECTION' },
    );
    return internalResult(posted.document);
  }

  /**
   * Chứng từ kho do dịch vụ khác yêu cầu (bảo hành của Bán hàng): điều chuyển
   * thì tạo và ghi sổ ngay (nguồn đã duyệt, mục 5.6); xuất khác thì tạo rồi gửi
   * duyệt, người duyệt chứng từ kho duyệt và ghi sổ trên màn Kho. Cùng khoá cùng
   * nội dung trả chứng từ đã tạo (trạng thái hiện tại), khác nội dung thì 409.
   */
  async createInternalDocument(
    actor: InventoryActor,
    input: InternalStockDocumentRequest,
  ): Promise<InternalStockDocumentResult> {
    requireStockWriter(actor);
    const docType = input?.docType;
    if (docType !== 'TRANSFER' && docType !== 'ISSUE_OTHER') {
      throw new InventoryError('VALIDATION', 'Chứng từ nội bộ chỉ nhận loại điều chuyển hoặc xuất khác.');
    }
    const header = normalizeInternalHeader(input);
    const targetWarehouseCode = input.targetWarehouseCode?.trim() || undefined;
    requireTarget(docType, header.warehouseCode, targetWarehouseCode);
    if (docType !== 'TRANSFER' && targetWarehouseCode) {
      throw new InventoryError('VALIDATION', 'Chỉ chứng từ điều chuyển mới có kho đến.');
    }
    const lines = normalizeLines(
      docType,
      (input.lines ?? []).map((line) => ({
        materialCode: line?.materialCode,
        quantity: line?.quantity,
        serials: line?.serials,
        lot: line?.lotNo ? { lotNo: line.lotNo } : undefined,
        note: line?.note,
      })),
    );
    const requestHash = internalRequestHash([docType, header, targetWarehouseCode ?? null, lines]);
    const document = { docType, ...header, targetWarehouseCode, requestHash, createdBy: actor.userId, lines };
    if (docType === 'TRANSFER') {
      const posted = await this.documents.createAndPost(actor.tenantId, document, actor.userId);
      return internalResult(posted.document);
    }
    const created = await this.documents.create(actor.tenantId, document);
    if (created.status !== 'DRAFT') return internalResult(created);
    const submitted = await this.documents.change(actor.tenantId, created.id, (current) => {
      assertTransition(current, 'PENDING');
      return { kind: 'transition', to: 'PENDING', actorId: actor.userId };
    });
    return internalResult(submitted.document);
  }

  /** Đọc quy tắc nhà cung cấp chỉ khi có dòng nhập nào khai nhà cung cấp cho lô. */
  private async supplierPolicyForLines(
    tenantId: string,
    lines: readonly StockDocumentLineInput[],
  ): Promise<SupplierPolicy | undefined> {
    if (!lines.some((line) => hasSupplier(line?.lot?.supplier))) return undefined;
    return loadSupplierPolicy(this.inventory.settings, tenantId);
  }

  /**
   * Dòng chứng từ đã chuẩn hoá như khi lập chứng từ (số lượng, chiều, đơn giá, lô, serial) và đã áp luật nhà cung cấp
   * của lô: cho luồng tạo chứng từ ngoài service này (nhập mua theo hồ sơ Quy trình) dùng cùng một luật.
   */
  async prepareLines(
    tenantId: string,
    docType: StockDocumentType,
    lines: readonly StockDocumentLineInput[],
  ): Promise<StockDocumentLineDraft[]> {
    return this.withSupplierPolicy(tenantId, normalizeLines(docType, lines));
  }

  private async withSupplierPolicy(
    tenantId: string,
    lines: StockDocumentLineDraft[],
  ): Promise<StockDocumentLineDraft[]> {
    if (!lines.some((line) => hasSupplier(line.lot?.supplier))) return lines;
    return applySupplierPolicy(lines, await loadSupplierPolicy(this.inventory.settings, tenantId));
  }

  /**
   * Người duyệt cố định (cài đặt `documents.approval.approvers`): chỉ người đang giữ chức danh được chỉ định hoặc chức danh
   * dự phòng được duyệt, như cấu hình duyệt trực tiếp của HRM. Người có quyền quản lý Kho duyệt được mọi chứng từ
   * (như `hrm.manage` bên HRM). Không đọc được sơ đồ tổ chức thì từ chối (503), không cho qua.
   */
  private async assertAssignedApprover(actor: InventoryActor, key: string): Promise<void> {
    if (actor.canManage) return;
    const stored = await this.inventory.settings.get(actor.tenantId, 'documents.approval');
    if (!stored) return;
    const policy = normalizeInventorySetting('documents.approval', stored.value);
    if (Object.keys(policy.approvers).length === 0) return;
    const document = await this.documents.get(actor.tenantId, key);
    if (!document) return; // không có chứng từ thì lỗi 404 do bước đổi trạng thái báo.
    const route = approverRouteFor(policy, document.docType);
    if (!route) return;
    if (!this.organization) {
      throw new InventoryError('ORGANIZATION_UNAVAILABLE', 'Chưa kết nối sơ đồ tổ chức để xác định người duyệt.', 503);
    }
    const held = await this.organization.heldPositionIds(actor.tenantId, actor.userId);
    const allowed = [route.positionId, route.fallbackPositionId].filter((id): id is string => Boolean(id));
    if (!allowed.some((id) => held.includes(id))) {
      throw new InventoryError(
        'APPROVER_NOT_ASSIGNED',
        'Chứng từ này chỉ người giữ chức danh được chỉ định mới duyệt được.',
        403,
      );
    }
  }

  /** Loại chứng từ nào tenant không áp dụng bước duyệt (cài đặt `documents.approval`). Mặc định không loại nào (ISS-BE-006). */
  private async approvalWaivedFor(tenantId: string): Promise<(docType: StockDocumentType) => boolean> {
    const stored = await this.inventory.settings.get(tenantId, 'documents.approval');
    const value = stored
      ? normalizeInventorySetting('documents.approval', stored.value)
      : INVENTORY_SETTINGS_DEFAULTS['documents.approval'];
    return (docType) => approvalModeFor(value, docType) === 'NOT_APPLICABLE';
  }

  private async allowSelfApproval(tenantId: string): Promise<boolean> {
    const stored = await this.inventory.settings.get(tenantId, 'documents.approval');
    const value = stored
      ? normalizeInventorySetting('documents.approval', stored.value)
      : INVENTORY_SETTINGS_DEFAULTS['documents.approval'];
    return value.allowSelfApproval;
  }
}

/**
 * Yêu cầu xuất huỷ được từ phân hệ nguồn: mọi trạng thái chưa ghi sổ (Nháp, Chờ duyệt, Đã duyệt, Từ chối). Từ chối →
 * Huỷ không có trong sơ đồ của màn Kho nhưng nguồn tự rút yêu cầu thì được.
 */
const SOURCE_CANCELLABLE_STATUSES: ReadonlySet<StockDocument['status']> = new Set(['DRAFT', 'PENDING', 'APPROVED', 'REJECTED']);

function assertIssueRequestCancellable(document: Pick<StockDocument, 'code' | 'status'>): void {
  if (SOURCE_CANCELLABLE_STATUSES.has(document.status)) return;
  if (document.status === 'CANCELLED') {
    throw new InventoryError('ISSUE_REQUEST_ALREADY_CANCELLED', `Chứng từ ${document.code} đã huỷ.`, 409);
  }
  throw new InventoryError(
    'ISSUE_REQUEST_POSTED',
    `Kho đã ghi sổ xuất chứng từ ${document.code}; không huỷ được yêu cầu xuất, cần nhập trả.`,
    409,
  );
}

/**
 * Đổi nhà cung cấp của lô trên từng dòng thành tên chuẩn của danh mục; ngoài danh mục (khi đang chặn) thì lỗi
 * kèm số dòng. Không có quy tắc (không dòng nào khai nhà cung cấp) thì giữ nguyên.
 */
function applySupplierPolicy(
  lines: StockDocumentLineDraft[],
  policy: SupplierPolicy | undefined,
): StockDocumentLineDraft[] {
  if (!policy) return lines;
  return lines.map((line, index) => {
    const supplier = line.lot?.supplier;
    if (!line.lot || !hasSupplier(supplier)) return line;
    return { ...line, lot: { ...line.lot, supplier: policy.resolve(supplier, `Dòng ${index + 1}: `) } };
  });
}

function requireStockWriter(actor: InventoryActor): void {
  if (!(actor.canWriteTransactions ?? actor.canManage)) {
    throw new InventoryError('ACCESS_DENIED', 'Bạn không có quyền ghi phát sinh tồn kho.', 403);
  }
}

function requireApprover(actor: InventoryActor): void {
  if (!(actor.canApproveDocuments ?? actor.canManage)) {
    throw new InventoryError('ACCESS_DENIED', 'Bạn không có quyền duyệt chứng từ kho.', 403);
  }
}

function requireCode(value: string | undefined, message: string): string {
  const code = value?.trim();
  if (!code) throw new InventoryError('VALIDATION', message);
  return code;
}

function requireTarget(
  docType: StockDocumentType,
  warehouseCode: string,
  targetWarehouseCode: string | undefined,
): void {
  if (docType !== 'TRANSFER') return;
  if (!targetWarehouseCode) {
    throw new InventoryError('VALIDATION', 'Chứng từ điều chuyển phải có kho đến.');
  }
  if (targetWarehouseCode === warehouseCode) {
    throw new InventoryError('VALIDATION', 'Kho nguồn và kho đích phải khác nhau.');
  }
}

function normalizeDate(value: string | undefined): string | undefined {
  const date = value?.trim();
  if (!date) return undefined;
  if (!DATE_PATTERN.test(date) || Number.isNaN(Date.parse(date))) {
    throw new InventoryError('VALIDATION', 'Ngày chứng từ phải có dạng YYYY-MM-DD.');
  }
  return date;
}

/** Phần đầu chung của hai API nội bộ: khoá chống lặp, kho, nguồn bắt buộc. */
function normalizeInternalHeader(input: {
  readonly idempotencyKey?: string;
  readonly warehouseCode?: string;
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly documentDate?: string;
  readonly note?: string;
}) {
  const idempotencyKey = input?.idempotencyKey?.trim();
  if (!idempotencyKey) throw new InventoryError('VALIDATION', 'Thiếu khoá chống lặp (idempotencyKey).');
  if (idempotencyKey.length > 200) {
    throw new InventoryError('VALIDATION', 'Khoá chống lặp dài tối đa 200 ký tự.');
  }
  const sourceType = input.sourceType?.trim();
  if (!sourceType) throw new InventoryError('VALIDATION', 'Thiếu loại chứng từ nguồn (sourceType).');
  const sourceId = input.sourceId?.trim();
  if (!sourceId || !UUID_PATTERN.test(sourceId)) {
    throw new InventoryError('VALIDATION', 'Mã chứng từ nguồn không hợp lệ.');
  }
  return {
    idempotencyKey,
    warehouseCode: requireCode(input.warehouseCode, 'Kho không được để trống.'),
    sourceType,
    sourceId,
    documentDate: normalizeDate(input.documentDate),
    note: input.note?.trim() || undefined,
  };
}

/** Dòng của chứng từ đã ghi sổ theo hình dạng của `inventory.stock.issued` (giá vốn đã chốt lúc ghi sổ). */
function stockEventLines(document: StockDocument): InventoryStockEventLine[] {
  return document.lines.map((line) => ({
    lineId: line.id,
    lineNo: line.lineNo,
    materialId: line.materialId,
    materialCode: line.materialCode,
    direction: line.direction,
    quantity: line.quantity,
    unitCost: line.unitCost,
    costAmount: line.costAmount ?? 0,
    lotId: line.lotId ?? null,
    lotNo: line.lotNo ?? null,
    serials: line.serials ?? [],
    reservationId: line.reservationId ?? null,
    sourceLineId: line.sourceLineId ?? null,
  }));
}

function internalRequestHash(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function internalResult(document: StockDocument): InternalStockDocumentResult {
  return {
    documentId: document.id,
    documentCode: document.code,
    docType: document.docType,
    status: document.status,
    document,
  };
}

function normalizeLines(
  docType: StockDocumentType,
  lines: readonly StockDocumentLineInput[] | undefined,
): StockDocumentLineDraft[] {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new InventoryError('VALIDATION', 'Chứng từ phải có ít nhất một dòng.');
  }
  if (lines.length > MAX_LINES) {
    throw new InventoryError('VALIDATION', `Chứng từ có tối đa ${MAX_LINES} dòng.`);
  }
  const normalized = lines.map((line, index) => {
    const lineNo = index + 1;
    const materialCode = requireCode(line?.materialCode, `Dòng ${lineNo}: thiếu mã vật tư.`);
    const quantity = Number(line.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new InventoryError('VALIDATION', `Dòng ${lineNo}: số lượng phải là số dương.`);
    }
    const unitCost = line.unitCost === undefined || line.unitCost === null ? 0 : Number(line.unitCost);
    if (!Number.isFinite(unitCost) || unitCost < 0) {
      throw new InventoryError('VALIDATION', `Dòng ${lineNo}: đơn giá không hợp lệ.`);
    }
    const reservationId = line.reservationId?.trim() || undefined;
    if (reservationId && !UUID_PATTERN.test(reservationId)) {
      throw new InventoryError('VALIDATION', `Dòng ${lineNo}: mã giữ hàng không hợp lệ.`);
    }
    if (reservationId && !isIssueType(docType)) {
      throw new InventoryError(
        'VALIDATION',
        `Dòng ${lineNo}: chỉ dòng của chứng từ xuất mới trừ vào giữ hàng.`,
      );
    }
    const direction = resolveLineDirection(docType, line.direction, lineNo);
    const serials = normalizeLineSerials(line.serials, quantity, lineNo);
    const lot = normalizeLotInput(line.lot, direction, lineNo);
    if (serials && lot) {
      throw new InventoryError(
        'VALIDATION',
        `Dòng ${lineNo}: một dòng chỉ ghi lô hoặc serial, không ghi cả hai.`,
      );
    }
    const sourceLineId = line.sourceLineId?.trim() || undefined;
    if (sourceLineId && !UUID_PATTERN.test(sourceLineId)) {
      throw new InventoryError('VALIDATION', `Dòng ${lineNo}: mã dòng xuất gốc không hợp lệ.`);
    }
    if (sourceLineId && docType !== 'RECEIPT_SALES_RETURN') {
      throw new InventoryError(
        'VALIDATION',
        `Dòng ${lineNo}: chỉ dòng nhập trả hàng bán mới tham chiếu dòng xuất gốc.`,
      );
    }
    return {
      materialCode,
      quantity,
      direction,
      unitCost,
      reservationId,
      serials,
      lot,
      sourceLineId,
      note: line.note?.trim() || undefined,
    };
  });
  assertSerialsUniqueAcrossLines(normalized);
  return normalized;
}
