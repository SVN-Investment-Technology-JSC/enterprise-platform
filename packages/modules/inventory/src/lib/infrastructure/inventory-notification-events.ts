export interface InventoryNotificationEvent {
  readonly type: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export function lowStockNotificationEvent(input: {
  readonly alertId: string;
  readonly materialId: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly available: number;
  readonly minimum: number;
}): InventoryNotificationEvent {
  return {
    type: 'inventory.stock.low',
    aggregateType: 'inventory-material',
    aggregateId: input.materialId,
    payload: {
      sourceId: input.alertId,
      sourceType: 'inventory_material',
      materialId: input.materialId,
      materialCode: input.materialCode,
      materialName: input.materialName,
      available: input.available,
      minimum: input.minimum,
      summary: `${input.materialName} (${input.materialCode}) còn ${input.available}, dưới mức tối thiểu ${input.minimum}.`,
      deepLink: `/inventory/materials/${input.materialId}`,
    },
  };
}

const DOCUMENT_LABEL: Readonly<Record<string, string>> = {
  ISSUE_SALES: 'xuất bán',
  ISSUE_WARRANTY: 'xuất bảo hành',
  RECEIPT_SALES_RETURN: 'nhập trả hàng bán',
};

interface DocumentEventInput {
  readonly documentId: string;
  readonly documentCode: string;
  readonly docType: string;
  readonly warehouseCode: string;
  readonly sourceType?: string | null;
  readonly sourceId?: string | null;
  readonly actorUserId?: string | null;
}

function documentPayload(input: DocumentEventInput, summary: string): Readonly<Record<string, unknown>> {
  return {
    documentId: input.documentId,
    documentCode: input.documentCode,
    docType: input.docType,
    warehouseCode: input.warehouseCode,
    sourceType: input.sourceType ?? null,
    sourceId: input.sourceId ?? null,
    actorUserId: input.actorUserId ?? null,
    summary,
    deepLink: `/modules/inventory#stock/movements/${input.documentId}`,
  };
}

/** Bán hàng/Bảo hành vừa gửi yêu cầu xuất: chứng từ xuất NHÁP mới, chờ thủ kho chọn serial/lô và ghi sổ. */
export function issueRequestCreatedEvent(input: DocumentEventInput): InventoryNotificationEvent {
  const label = DOCUMENT_LABEL[input.docType] ?? 'xuất';
  return {
    type: 'inventory.issue-request.created',
    aggregateType: 'inventory-stock-document',
    aggregateId: input.documentId,
    payload: documentPayload(input, `Có yêu cầu ${label} mới ${input.documentCode} (kho ${input.warehouseCode}) chờ thủ kho xử lý.`),
  };
}

/** Phiếu nhập trả hàng bán nháp (đơn bán huỷ sau khi đã xuất), chờ thủ kho ghi sổ khi hàng về. */
export function returnRequestCreatedEvent(input: DocumentEventInput): InventoryNotificationEvent {
  return {
    type: 'inventory.return-request.created',
    aggregateType: 'inventory-stock-document',
    aggregateId: input.documentId,
    payload: documentPayload(input, `Phiếu nhập trả hàng bán ${input.documentCode} (kho ${input.warehouseCode}) chờ thủ kho ghi sổ khi hàng về.`),
  };
}

/** Chứng từ vừa chuyển sang Chờ duyệt. */
export function documentPendingApprovalEvent(input: DocumentEventInput): InventoryNotificationEvent {
  return {
    type: 'inventory.document.pending-approval',
    aggregateType: 'inventory-stock-document',
    aggregateId: input.documentId,
    payload: documentPayload(input, `Chứng từ ${input.documentCode} (kho ${input.warehouseCode}) đang chờ duyệt.`),
  };
}

/** Đợt kiểm kê đã gửi duyệt; `varianceLines` là số dòng lệch (nếu biết). */
export function stocktakePendingEvent(input: {
  readonly sessionId: string;
  readonly sessionCode: string;
  readonly warehouseCode?: string | null;
  readonly varianceLines?: number | null;
  readonly actorUserId?: string | null;
}): InventoryNotificationEvent {
  const variance =
    typeof input.varianceLines === 'number' ? (input.varianceLines > 0 ? `, có ${input.varianceLines} dòng chênh lệch` : ', không chênh lệch') : '';
  return {
    type: 'inventory.stocktake.pending',
    aggregateType: 'inventory-stocktake',
    aggregateId: input.sessionId,
    payload: {
      sourceId: input.sessionId,
      sourceType: 'inventory_stocktake',
      sessionId: input.sessionId,
      sessionCode: input.sessionCode,
      warehouseCode: input.warehouseCode ?? null,
      varianceLines: input.varianceLines ?? null,
      actorUserId: input.actorUserId ?? null,
      summary: `Đợt kiểm kê ${input.sessionCode} đã gửi duyệt${variance}.`,
      deepLink: '/modules/inventory#stock/stocktakes',
    },
  };
}
