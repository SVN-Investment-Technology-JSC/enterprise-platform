import {
  loadNotificationRouting,
  notificationKeyOf,
  routingFromSetting,
} from './inventory-notification-routing.js';
import {
  documentPendingApprovalEvent,
  issueRequestCreatedEvent,
  returnRequestCreatedEvent,
  stocktakePendingEvent,
} from './inventory-notification-events.js';
import { writeInventoryOutbox } from './postgres-inventory-store.js';

const POSITION = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const DOC = '33333333-3333-4333-8333-333333333333';
const setting = { routes: { ISSUE_REQUEST_CREATED: { positionIds: [POSITION], userIds: [USER] } } };

describe('người nhận thông báo của Kho', () => {
  it('ánh xạ sự kiện sang loại thông báo; sự kiện khác (ghi sổ, huỷ) không cấu hình người nhận', () => {
    expect(notificationKeyOf('inventory.issue-request.created')).toBe('ISSUE_REQUEST_CREATED');
    expect(notificationKeyOf('inventory.stock.low')).toBe('STOCK_LOW');
    expect(notificationKeyOf('inventory.stock.issued')).toBeUndefined();
  });

  it('đổi cài đặt thành recipientUserIds và assignments chức danh; thiếu/hỏng thì rỗng', () => {
    expect(routingFromSetting(setting, 'ISSUE_REQUEST_CREATED')).toEqual({
      recipientUserIds: [USER],
      assignments: [{ subjectType: 'position', subjectId: POSITION, role: 'S' }],
    });
    expect(routingFromSetting(setting, 'STOCK_LOW')).toEqual({ recipientUserIds: [], assignments: [] });
    expect(routingFromSetting(null, 'STOCK_LOW')).toEqual({ recipientUserIds: [], assignments: [] });
    expect(routingFromSetting({ routes: { STOCK_LOW: { userIds: ['x'] } } }, 'STOCK_LOW').recipientUserIds).toEqual([]);
  });

  it('đọc cài đặt từ bảng cấu hình của Kho', async () => {
    const query = jest.fn(async () => ({ rows: [{ value: setting }] }));
    await expect(loadNotificationRouting({ query }, 'ISSUE_REQUEST_CREATED')).resolves.toMatchObject({ recipientUserIds: [USER] });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('inventory_schema.module_settings'), ['notifications.recipients']);
  });

  it('ghi outbox kèm người nhận đã cấu hình; chưa cấu hình thì rỗng', async () => {
    const written: unknown[][] = [];
    const client = {
      query: jest.fn(async (sql: string, values?: unknown[]) => {
        if (sql.includes('module_settings')) return { rows: [{ value: setting }] };
        written.push(values ?? []);
        return { rows: [] };
      }),
    };
    const base = { documentId: DOC, documentCode: 'PXK-1', docType: 'ISSUE_SALES', warehouseCode: 'K1' };
    await writeInventoryOutbox(client as never, 't1', issueRequestCreatedEvent(base));
    await writeInventoryOutbox(client as never, 't1', returnRequestCreatedEvent(base));
    const first = JSON.parse(String(written[0][5])).payload;
    const second = JSON.parse(String(written[1][5])).payload;
    expect(first).toMatchObject({ recipientUserIds: [USER], assignments: [{ subjectType: 'position', subjectId: POSITION }] });
    expect(second).toMatchObject({ recipientUserIds: [], assignments: [] });
  });

  it('sự kiện không thuộc loại cấu hình không bị thêm người nhận và không đọc cài đặt', async () => {
    const client = { query: jest.fn(async () => ({ rows: [] })) };
    await writeInventoryOutbox(client as never, 't1', { type: 'inventory.stock.issued', aggregateType: 'x', aggregateId: 'a', payload: { a: 1 } });
    expect(client.query).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String((client.query.mock.calls as unknown[][])[0][1] ? ((client.query.mock.calls as unknown[][])[0][1] as unknown[])[5] : '{}')).payload).toEqual({ a: 1 });
  });

  it('nội dung sự kiện: mở thẳng chứng từ/đợt kiểm kê, tiếng Việt', () => {
    const base = { documentId: DOC, documentCode: 'PXK-1', docType: 'ISSUE_SALES', warehouseCode: 'K1', actorUserId: USER };
    expect(issueRequestCreatedEvent(base)).toMatchObject({
      type: 'inventory.issue-request.created',
      payload: { deepLink: `/modules/inventory#stock/movements/${DOC}`, summary: expect.stringContaining('yêu cầu xuất bán mới PXK-1') },
    });
    expect(documentPendingApprovalEvent(base).payload['summary']).toBe('Chứng từ PXK-1 (kho K1) đang chờ duyệt.');
    expect(returnRequestCreatedEvent({ ...base, docType: 'RECEIPT_SALES_RETURN' }).type).toBe('inventory.return-request.created');
    expect(stocktakePendingEvent({ sessionId: 's1', sessionCode: 'KK-1', varianceLines: 3 })).toMatchObject({
      type: 'inventory.stocktake.pending',
      payload: { summary: 'Đợt kiểm kê KK-1 đã gửi duyệt, có 3 dòng chênh lệch.', deepLink: '/modules/inventory#stock/stocktakes' },
    });
  });
});
