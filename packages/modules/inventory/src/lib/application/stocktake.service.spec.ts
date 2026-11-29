import type {
  PostedStockDocument,
  SettingsEntry,
  StockDocument,
  StocktakeLine,
  StocktakeReservationShortfall,
  StocktakeSession,
} from '@enterprise-platform/contracts-inventory';
import type { InventoryActor } from './inventory.application.js';
import type { InventoryStore } from './inventory-store.port.js';
import type { NewStockDocumentInput, PostOptions, StockDocumentStore } from './stock-document-store.port.js';
import { StocktakeService } from './stocktake.service.js';
import type {
  StocktakePostOutcome,
  StocktakePostPlan,
  StocktakeStore,
  StocktakeTransition,
} from './stocktake-store.port.js';

/** Store kiểm kê giả trong bộ nhớ: chạy `check` trên bản ghi hiện có rồi mới đổi, như store thật làm sau khi khoá. */
class FakeStocktakeStore {
  readonly sessions = new Map<string, StocktakeSession>();
  readonly lineMap = new Map<string, StocktakeLine[]>();
  postCalls = 0;
  /** Lỗi mô phỏng ở bước đánh dấu đợt, sau khi chứng từ đã ghi sổ trong cùng giao dịch. */
  failAfterDocument?: Error;
  shortfalls: StocktakeReservationShortfall[] = [];
  documents!: FakeStockDocumentStore;

  async get(_tenantId: string, key: string): Promise<StocktakeSession | null> {
    return this.sessions.get(key) ?? null;
  }

  async lines(_tenantId: string, key: string): Promise<StocktakeLine[]> {
    return this.lineMap.get(key) ?? [];
  }

  async transition(
    _tenantId: string,
    key: string,
    change: StocktakeTransition,
    check: (current: StocktakeSession, lines: readonly StocktakeLine[]) => void,
  ): Promise<StocktakeSession> {
    const current = this.sessions.get(key);
    if (!current) throw new Error('not found');
    check(current, this.lineMap.get(key) ?? []);
    const next: StocktakeSession = {
      ...current,
      status: change.to,
      approvedBy: change.to === 'APPROVED' ? change.actorId : current.approvedBy,
      cancelReason: change.to === 'CANCELLED' ? change.reason : current.cancelReason,
    };
    this.sessions.set(key, next);
    return next;
  }

  /**
   * Giao dịch giả: chụp trạng thái đợt và chứng từ trước, lỗi ở bất kỳ bước nào (dựng chứng từ, ghi sổ, đánh dấu đợt)
   * thì khôi phục cả hai như ROLLBACK của store thật.
   */
  async postAtomically(_tenantId: string, key: string, plan: StocktakePostPlan): Promise<StocktakePostOutcome> {
    this.postCalls += 1;
    const current = this.sessions.get(key);
    if (!current) throw new Error('not found');
    if (current.status === 'POSTED') {
      return { session: current, replayed: true, reservationShortfalls: this.shortfalls };
    }
    plan.check(current);
    const snapshot = this.documents.snapshot();
    try {
      const input = plan.buildDocument(current, this.lineMap.get(key) ?? []);
      let document: StockDocument | undefined;
      if (input) {
        document = (await this.documents.createAndPost('tenant', input, plan.actorId, { origin: 'stocktake', physicalCount: true }))
          .document;
      }
      if (this.failAfterDocument) throw this.failAfterDocument;
      const next: StocktakeSession = {
        ...current,
        status: 'POSTED',
        documentId: document?.id,
        documentCode: document?.code,
      };
      this.sessions.set(key, next);
      return { session: next, document, replayed: false, reservationShortfalls: this.shortfalls };
    } catch (error) {
      this.documents.restore(snapshot);
      throw error;
    }
  }
}

/** Store chứng từ giả: ghi lại mỗi lần tạo và ghi sổ; `failWith` mô phỏng ghi sổ lỗi (âm tồn...). */
class FakeStockDocumentStore {
  readonly documents = new Map<string, StockDocument>();
  readonly byKey = new Map<string, StockDocument>();
  posted: NewStockDocumentInput[] = [];
  /** Tuỳ chọn ghi sổ của từng lần gọi, để kiểm kiểm kê ghi sổ theo tồn thực tế. */
  readonly options: PostOptions[] = [];
  failWith?: Error;

  async get(_tenantId: string, key: string): Promise<StockDocument | null> {
    return this.documents.get(key) ?? null;
  }

  snapshot() {
    return { documents: new Map(this.documents), byKey: new Map(this.byKey), posted: [...this.posted], options: [...this.options] };
  }

  restore(snapshot: ReturnType<FakeStockDocumentStore['snapshot']>): void {
    this.documents.clear();
    snapshot.documents.forEach((value, key) => this.documents.set(key, value));
    this.byKey.clear();
    snapshot.byKey.forEach((value, key) => this.byKey.set(key, value));
    this.posted = snapshot.posted;
    this.options.splice(0, this.options.length, ...snapshot.options);
  }

  /** Khoá chống lặp đã có chứng từ thì trả chứng từ cũ, như `insertDocument` của store thật. */
  async createAndPost(
    _tenantId: string,
    input: NewStockDocumentInput,
    _postedBy: string,
    options: PostOptions = {},
  ): Promise<PostedStockDocument> {
    if (this.failWith) throw this.failWith;
    const existing = input.idempotencyKey ? this.byKey.get(input.idempotencyKey) : undefined;
    if (existing) return { document: existing, transactions: [] };
    this.posted.push(input);
    this.options.push(options);
    const id = `doc-${this.posted.length}`;
    const document: StockDocument = {
      id,
      code: `DC-${id}`,
      docType: input.docType,
      status: 'POSTED',
      warehouseId: 'w1',
      warehouseCode: input.warehouseCode,
      documentDate: '2026-11-20',
      createdBy: input.createdBy,
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      lines: [],
    };
    this.documents.set(id, document);
    if (input.idempotencyKey) this.byKey.set(input.idempotencyKey, document);
    return { document, transactions: [] };
  }
}

function settingsStore(allowSelfApproval?: boolean): InventoryStore {
  const entry: SettingsEntry<unknown> | null =
    allowSelfApproval === undefined
      ? null
      : {
          key: 'documents.approval',
          value: { allowSelfApproval },
          version: 1,
          updatedAt: new Date(0).toISOString(),
        };
  return { settings: { get: async () => entry } } as unknown as InventoryStore;
}

const actor = (userId: string, rights: Partial<InventoryActor> = {}): InventoryActor => ({
  tenantId: 'tenant',
  userId,
  displayName: userId,
  canManage: false,
  canWriteTransactions: true,
  canCreateStocktake: false,
  canApproveStocktake: false,
  ...rights,
});

const clerk = actor('clerk', { canCreateStocktake: true });
const approver = actor('approver', { canApproveStocktake: true });
/** Vừa lập vừa có quyền duyệt (ví dụ ADMIN). */
const creatorApprover = actor('clerk', { canCreateStocktake: true, canApproveStocktake: true });

function session(patch: Partial<StocktakeSession> = {}): StocktakeSession {
  return {
    id: 'st-1',
    code: 'KK-2026-00001',
    title: 'Kiểm kê tháng 11',
    warehouseId: 'w1',
    warehouseCode: 'KHO-1',
    status: 'PENDING_APPROVAL',
    scopeType: 'ALL',
    totalItems: 2,
    countedItems: 2,
    differenceItems: 2,
    totalVarianceValue: 0,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    createdBy: 'clerk',
    submittedBy: 'clerk',
    ...patch,
  };
}

function line(patch: Partial<StocktakeLine>): StocktakeLine {
  const systemQuantity = patch.systemQuantity ?? 10;
  const actualQuantity = patch.actualQuantity ?? systemQuantity;
  const difference = actualQuantity - systemQuantity;
  return {
    id: `line-${patch.materialCode}`,
    sessionId: 'st-1',
    materialId: `m-${patch.materialCode}`,
    materialCode: 'VT-A',
    materialName: 'Vật tư',
    unit: 'Cái',
    systemQuantity,
    actualQuantity,
    difference,
    unitCost: 1000,
    status: difference === 0 ? 'MATCHED' : difference > 0 ? 'SURPLUS' : 'DEFICIT',
    reason: difference === 0 ? undefined : 'Đếm lại thấy lệch',
    ...patch,
  };
}

async function rejection(promise: Promise<unknown>): Promise<{ statusCode: number; code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { statusCode: number; code: string; message: string };
  }
  throw new Error('expected rejection');
}

describe('StocktakeService duyệt và ghi sổ', () => {
  let stocktakes: FakeStocktakeStore;
  let documents: FakeStockDocumentStore;

  const service = (allowSelfApproval?: boolean) =>
    new StocktakeService(
      stocktakes as unknown as StocktakeStore,
      documents as unknown as StockDocumentStore,
      settingsStore(allowSelfApproval),
    );

  beforeEach(() => {
    stocktakes = new FakeStocktakeStore();
    documents = new FakeStockDocumentStore();
    stocktakes.documents = documents;
    stocktakes.sessions.set('st-1', session());
    stocktakes.lineMap.set('st-1', [
      line({ materialCode: 'VT-A', systemQuantity: 10, actualQuantity: 12 }),
      line({ materialCode: 'VT-B', systemQuantity: 5, actualQuantity: 4 }),
    ]);
  });

  it('duyệt cần quyền duyệt kiểm kê; đợt giữ Chờ duyệt', async () => {
    const error = await rejection(service().approve(clerk, 'st-1'));
    expect(error).toMatchObject({ statusCode: 403, code: 'ACCESS_DENIED' });
    expect(error.message).toBe('Bạn không có quyền duyệt và ghi sổ kiểm kê kho.');
    expect(stocktakes.sessions.get('st-1')?.status).toBe('PENDING_APPROVAL');
  });

  it('chặn người lập hoặc gửi duyệt tự duyệt khi cấu hình mặc định', async () => {
    const error = await rejection(service().approve(creatorApprover, 'st-1'));
    expect(error).toMatchObject({ statusCode: 403, code: 'SELF_APPROVAL_FORBIDDEN' });
    expect(error.message).toContain('cần người khác duyệt');
    expect(stocktakes.sessions.get('st-1')?.status).toBe('PENDING_APPROVAL');

    // Chỉ người gửi duyệt là người duyệt cũng bị chặn.
    stocktakes.sessions.set('st-1', session({ createdBy: 'someone', submittedBy: 'clerk' }));
    expect(await rejection(service(false).approve(creatorApprover, 'st-1'))).toMatchObject({
      code: 'SELF_APPROVAL_FORBIDDEN',
    });
  });

  it('allowSelfApproval=true cho người lập tự duyệt', async () => {
    const approved = await service(true).approve(creatorApprover, 'st-1');
    expect(approved.status).toBe('APPROVED');
    expect(approved.approvedBy).toBe('clerk');
  });

  it('người khác có quyền thì duyệt được', async () => {
    const approved = await service().approve(approver, 'st-1');
    expect(approved.status).toBe('APPROVED');
  });

  it('ghi sổ cần quyền duyệt kiểm kê', async () => {
    stocktakes.sessions.set('st-1', session({ status: 'APPROVED' }));
    expect(await rejection(service().post(clerk, 'st-1'))).toMatchObject({ statusCode: 403 });
    expect(documents.posted).toHaveLength(0);
  });

  it('ghi sổ sinh một chứng từ ADJUSTMENT nguồn stocktake có khoá chống lặp', async () => {
    stocktakes.sessions.set('st-1', session({ status: 'APPROVED' }));
    const result = await service().post(approver, 'st-1');
    expect(result.session.status).toBe('POSTED');
    expect(result.document?.id).toBe('doc-1');
    expect(documents.posted).toHaveLength(1);
    expect(documents.posted[0]).toMatchObject({
      docType: 'ADJUSTMENT',
      sourceType: 'stocktake',
      sourceId: 'st-1',
      idempotencyKey: 'stocktake:st-1',
      warehouseCode: 'KHO-1',
    });
    expect(documents.posted[0].lines.map((l) => [l.materialCode, l.quantity, l.direction])).toEqual([
      ['VT-A', 2, 'IN'],
      ['VT-B', 1, 'OUT'],
    ]);
  });

  it('ghi sổ lần hai trả kết quả cũ, không tạo thêm chứng từ', async () => {
    stocktakes.sessions.set('st-1', session({ status: 'APPROVED' }));
    const first = await service().post(approver, 'st-1');
    const second = await service().post(approver, 'st-1');
    expect(documents.posted).toHaveLength(1);
    expect(stocktakes.postCalls).toBe(2);
    expect(second.session).toEqual(first.session);
    expect(second.document?.id).toBe(first.document?.id);
  });

  it('người ghi sổ sau trong lúc tranh chấp thấy đợt đã ghi sổ thì trả kết quả, không báo lỗi', async () => {
    // Người thứ hai đã ghi sổ xong khi người thứ nhất còn chờ khoá đợt: store trả đợt Đã ghi sổ kèm chứng từ.
    stocktakes.sessions.set('st-1', session({ status: 'APPROVED' }));
    const done = await service().post(approver, 'st-1');
    const result = await service().post(approver, 'st-1');
    expect(result.session.status).toBe('POSTED');
    expect(result.document?.id).toBe(done.document?.id);
    expect(documents.posted).toHaveLength(1);
  });

  it('ghi sổ theo tồn thực tế: chứng từ điều chỉnh khai origin stocktake và physicalCount', async () => {
    stocktakes.sessions.set('st-1', session({ status: 'APPROVED' }));
    await service().post(approver, 'st-1');
    expect(documents.options).toEqual([{ origin: 'stocktake', physicalCount: true }]);
  });

  it('giữ chỗ thiếu hàng sau điều chỉnh giảm: vẫn ghi sổ và trả cảnh báo cho giao diện', async () => {
    stocktakes.sessions.set('st-1', session({ status: 'APPROVED' }));
    const shortfall: StocktakeReservationShortfall = {
      materialCode: 'VT-B',
      materialName: 'Vật tư B',
      unit: 'Cái',
      warehouseCode: 'KHO-1',
      quantity: 4,
      reserved: 5,
      shortfall: 1,
      reservationCodes: ['GH-0001'],
    };
    stocktakes.shortfalls = [shortfall];
    const result = await service().post(approver, 'st-1');
    expect(result.session.status).toBe('POSTED');
    expect(result.reservationShortfalls).toEqual([shortfall]);
    // Không tự huỷ giữ chỗ: service chỉ gọi store kiểm kê và chứng từ, không có đường nào đụng giữ chỗ.
    expect(documents.posted).toHaveLength(1);

    // Gọi lại cùng đợt vẫn báo giữ chỗ còn thiếu.
    const again = await service().post(approver, 'st-1');
    expect(again.reservationShortfalls).toEqual([shortfall]);
  });

  it('không có giữ chỗ thiếu thì danh sách cảnh báo rỗng', async () => {
    stocktakes.sessions.set('st-1', session({ status: 'APPROVED' }));
    const result = await service().post(approver, 'st-1');
    expect(result.reservationShortfalls).toEqual([]);
  });

  it('đợt không chênh lệch: ghi sổ không sinh chứng từ', async () => {
    stocktakes.sessions.set('st-1', session({ status: 'APPROVED', differenceItems: 0 }));
    stocktakes.lineMap.set('st-1', [
      line({ materialCode: 'VT-A', systemQuantity: 10, actualQuantity: 10 }),
      line({ materialCode: 'VT-B', systemQuantity: 5, actualQuantity: 5 }),
    ]);
    const result = await service().post(approver, 'st-1');
    expect(result.session.status).toBe('POSTED');
    expect(result.session.documentId).toBeUndefined();
    expect(result.document).toBeUndefined();
    expect(documents.posted).toHaveLength(0);
  });

  it('một dòng không dựng được chứng từ thì không ghi dòng nào, đợt giữ Đã duyệt', async () => {
    stocktakes.sessions.set('st-1', session({ status: 'APPROVED' }));
    stocktakes.lineMap.set('st-1', [
      line({ materialCode: 'VT-A', systemQuantity: 10, actualQuantity: 12 }),
      // Hàng serial thiếu 1 nhưng không khai serial nào thiếu.
      line({ materialCode: 'VT-SR', systemQuantity: 3, actualQuantity: 2, isSerialized: true, serialAllocations: [] }),
    ]);
    const error = await rejection(service().post(approver, 'st-1'));
    expect(error).toMatchObject({ statusCode: 409, code: 'STOCKTAKE_SERIAL_MISMATCH' });
    expect(documents.posted).toHaveLength(0);
    expect(stocktakes.sessions.get('st-1')?.status).toBe('APPROVED');
  });

  it('ghi sổ chứng từ lỗi (ví dụ âm tồn thực tế) thì đợt giữ Đã duyệt, gọi lại được sau khi sửa', async () => {
    stocktakes.sessions.set('st-1', session({ status: 'APPROVED' }));
    documents.failWith = Object.assign(new Error('Tồn kho không đủ để xuất VT-B.'), { statusCode: 400 });
    await expect(service().post(approver, 'st-1')).rejects.toThrow('Tồn kho không đủ để xuất VT-B.');
    expect(documents.posted).toHaveLength(0);
    expect(stocktakes.sessions.get('st-1')?.status).toBe('APPROVED');

    documents.failWith = undefined;
    const retried = await service().post(approver, 'st-1');
    expect(retried.session.status).toBe('POSTED');
    expect(documents.posted).toHaveLength(1);
  });

  it('nguyên tử: lỗi ở bước đánh dấu đợt (sau khi chứng từ đã ghi sổ) rollback cả chứng từ', async () => {
    stocktakes.sessions.set('st-1', session({ status: 'APPROVED' }));
    stocktakes.failAfterDocument = new Error('mất kết nối khi đánh dấu đợt');
    await expect(service().post(approver, 'st-1')).rejects.toThrow('mất kết nối khi đánh dấu đợt');
    // Không chứng từ mồ côi, không khoá chống lặp còn sót, đợt vẫn Đã duyệt.
    expect(documents.posted).toHaveLength(0);
    expect(documents.documents.size).toBe(0);
    expect(documents.byKey.size).toBe(0);
    expect(stocktakes.sessions.get('st-1')?.status).toBe('APPROVED');

    // Gọi lại sau lỗi: đúng một chứng từ, đợt Đã ghi sổ gắn đúng chứng từ đó.
    stocktakes.failAfterDocument = undefined;
    const retried = await service().post(approver, 'st-1');
    expect(retried.session.status).toBe('POSTED');
    expect(documents.posted).toHaveLength(1);
    expect(retried.session.documentId).toBe(retried.document?.id);
  });

  it('lỗi ở mọi điểm giữa các bước đều phục hồi: không nhân đôi chứng từ, không bỏ sót đánh dấu', async () => {
    const failures: Array<() => void> = [
      () => { documents.failWith = new Error('lỗi khi ghi sổ chứng từ'); },
      () => { stocktakes.failAfterDocument = new Error('lỗi khi đánh dấu đợt'); },
    ];
    for (const inject of failures) {
      stocktakes.sessions.set('st-1', session({ status: 'APPROVED' }));
      documents.restore({ documents: new Map(), byKey: new Map(), posted: [], options: [] });
      inject();
      await expect(service().post(approver, 'st-1')).rejects.toThrow();
      expect(documents.posted).toHaveLength(0);
      expect(stocktakes.sessions.get('st-1')?.status).toBe('APPROVED');
      documents.failWith = undefined;
      stocktakes.failAfterDocument = undefined;
      // Thử lại hai lần liên tiếp (người dùng bấm lại): vẫn một chứng từ, một lần đánh dấu.
      const first = await service().post(approver, 'st-1');
      const second = await service().post(approver, 'st-1');
      expect(documents.posted).toHaveLength(1);
      expect(first.session.status).toBe('POSTED');
      expect(second.document?.id).toBe(first.document?.id);
    }
  });

  it('đợt còn dang dở do lỗi cũ (chứng từ đã ghi sổ theo khoá mà đợt chưa đánh dấu): gọi lại nhận chứng từ cũ, không tạo thêm', async () => {
    stocktakes.sessions.set('st-1', session({ status: 'APPROVED' }));
    // Trạng thái do đường hai giao dịch cũ để lại: chứng từ có khoá stocktake:st-1 đã POSTED.
    const legacy: StockDocument = {
      id: 'doc-legacy',
      code: 'PDC-LEGACY',
      docType: 'ADJUSTMENT',
      status: 'POSTED',
      warehouseId: 'w1',
      warehouseCode: 'KHO-1',
      documentDate: '2026-11-20',
      createdBy: 'approver',
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      lines: [],
    };
    documents.documents.set(legacy.id, legacy);
    documents.byKey.set('stocktake:st-1', legacy);
    const result = await service().post(approver, 'st-1');
    expect(result.session).toMatchObject({ status: 'POSTED', documentId: 'doc-legacy' });
    expect(result.document?.id).toBe('doc-legacy');
    expect(documents.posted).toHaveLength(0);
  });

  it('chưa duyệt thì không ghi sổ được', async () => {
    expect(await rejection(service().post(approver, 'st-1'))).toMatchObject({
      statusCode: 409,
      code: 'INVALID_STOCKTAKE_TRANSITION',
    });
    expect(documents.posted).toHaveLength(0);
  });

  it('huỷ đợt bắt buộc lý do và lưu đúng lý do', async () => {
    stocktakes.sessions.set('st-1', session({ status: 'DRAFT' }));
    expect(await rejection(service().cancel(clerk, 'st-1', '   '))).toMatchObject({
      statusCode: 400,
      message: 'Phải ghi lý do huỷ đợt kiểm kê.',
    });
    const cancelled = await service().cancel(clerk, 'st-1', '  Sai phạm vi kho ');
    expect(cancelled).toMatchObject({ status: 'CANCELLED', cancelReason: 'Sai phạm vi kho' });
  });
});
