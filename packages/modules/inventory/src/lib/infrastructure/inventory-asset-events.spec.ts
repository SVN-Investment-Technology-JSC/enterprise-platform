import { INVENTORY_ASSET_STATUS_CHANGED } from '@enterprise-platform/contracts-integration';
import { assetStatusChangedEvent, effectiveAssetStatus } from './inventory-asset-events.js';

const base = { assetId: 'a1', assetCode: 'MBA-T1', assetName: 'Máy biến áp T1' };

describe('assetStatusChangedEvent', () => {
  it('trạng thái đổi: payload đủ trường theo hợp đồng', () => {
    const at = new Date('2026-11-29T01:02:03.000Z');
    const event = assetStatusChangedEvent({ ...base, previousStatus: 'Đang vận hành', status: 'DISPOSED', changedAt: at, actorUserId: 'u1' });
    expect(event).toEqual({
      type: INVENTORY_ASSET_STATUS_CHANGED,
      aggregateType: 'inventory-asset',
      aggregateId: 'a1',
      payload: {
        assetCode: 'MBA-T1',
        assetName: 'Máy biến áp T1',
        status: 'DISPOSED',
        previousStatus: 'OPERATING',
        changedAt: '2026-11-29T01:02:03.000Z',
        actorUserId: 'u1',
      },
    });
  });

  it('trạng thái chuẩn hoá không đổi thì không có sự kiện', () => {
    expect(assetStatusChangedEvent({ ...base, previousStatus: 'Đã thanh lý', status: 'DISPOSED' })).toBeUndefined();
    expect(assetStatusChangedEvent({ ...base, previousStatus: null, status: 'OPERATING' })).toBeUndefined();
  });

  it('thiết bị chưa có trạng thái được coi là đang vận hành', () => {
    expect(effectiveAssetStatus(null)).toBe('OPERATING');
    expect(effectiveAssetStatus('')).toBe('OPERATING');
    const event = assetStatusChangedEvent({ ...base, previousStatus: null, status: 'DISPOSED' });
    expect(event?.payload['previousStatus']).toBe('OPERATING');
    expect(event?.payload['actorUserId']).toBeNull();
  });
});
