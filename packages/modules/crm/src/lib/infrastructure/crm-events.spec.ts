import { CRM_INTEGRATION_BINDINGS, isCrmRelevantEvent, ModuleNotReadyError, requireReady } from './crm-events.js';

describe('sự kiện thuộc phần Bán hàng (không được ack mất khi chưa sẵn sàng)', () => {
  it('nhận ra loại và nguồn mà Bán hàng xử lý', () => {
    expect(isCrmRelevantEvent('inventory.stock.issued', { sourceType: 'crm_delivery' })).toBe(true);
    expect(isCrmRelevantEvent('inventory.stock.returned', { sourceType: 'crm_warranty' })).toBe(true);
    expect(isCrmRelevantEvent('inventory.stock-document.cancelled', { sourceType: 'crm_delivery' })).toBe(true);
    expect(isCrmRelevantEvent('inventory.reservation.expired', { sourceType: 'crm_order' })).toBe(true);
    expect(isCrmRelevantEvent('inventory.reservation.released', { sourceType: 'crm_contract' })).toBe(true);
    expect(isCrmRelevantEvent('procedure.instance.completed', { sourceType: 'crm_quote' })).toBe(true);
    expect(isCrmRelevantEvent('procedure.instance.reversed', { sourceType: 'crm_quote' })).toBe(true);
  });

  it('nguồn khác hoặc loại lạ thì bỏ qua như cũ', () => {
    expect(isCrmRelevantEvent('inventory.stock.issued', { sourceType: 'maintenance' })).toBe(false);
    expect(isCrmRelevantEvent('inventory.stock.issued', null)).toBe(false);
    expect(isCrmRelevantEvent('procedure.instance.completed', { sourceType: 'hrm_leave' })).toBe(false);
    expect(isCrmRelevantEvent('inventory.something.else', { sourceType: 'crm_delivery' })).toBe(false);
  });

  it('mọi loại sự kiện Kho trong binding đều được phân loại', () => {
    for (const type of CRM_INTEGRATION_BINDINGS.filter((item) => item.startsWith('inventory.')))
      expect(isCrmRelevantEvent(type, { sourceType: type.includes('reservation') ? 'crm_order' : 'crm_delivery' })).toBe(true);
  });

  it('requireReady ném ModuleNotReadyError thay vì trả êm', () => {
    expect(() => requireReady(true, 't1', 'inventory.stock.issued', 'đơn bán')).not.toThrow();
    expect(() => requireReady(false, 't1', 'inventory.stock.issued', 'đơn bán')).toThrow(ModuleNotReadyError);
  });
});
