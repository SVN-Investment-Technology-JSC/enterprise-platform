import {
  AmisApiError,
  amisTimestamp,
  balanceEntry,
  catalogEntry,
  dataRows,
  needsFullRefresh,
  nextCursor,
  normalizeName,
  parseEnvelope,
  reconcile,
  summarize,
  syncDue,
  tokenFromData,
  validOrgCompanyCode,
} from './amis.js';

describe('AMIS: đọc phản hồi MISA', () => {
  it('nhận Success dạng bool hoặc chuỗi, Data dạng mảng hoặc chuỗi JSON', () => {
    const a = parseEnvelope({ Success: true, Data: [{ stock_id: 's1' }] });
    const b = parseEnvelope({ Success: 'true', Data: '[{"stock_id":"s2"}]', CustomData: '2026-12-28 10:00:00' });
    expect(a?.success).toBe(true);
    expect(dataRows(a?.data)).toEqual([{ stock_id: 's1' }]);
    expect(dataRows(b?.data)).toEqual([{ stock_id: 's2' }]);
    expect(parseEnvelope({ Success: false, ErrorCode: 'InvalidToken' })).toMatchObject({ success: false, errorCode: 'InvalidToken' });
    expect(parseEnvelope('html')).toBeUndefined();
  });

  it('token: lấy access_token và hạn; thiếu hạn thì coi như 23 giờ', () => {
    const now = new Date('2026-12-28T00:00:00Z');
    expect(tokenFromData({ access_token: 'tok', expired_time: '2026-12-29T00:00:00Z' }, now)).toEqual({ token: 'tok', expiresAt: new Date('2026-12-29T00:00:00Z') });
    expect(tokenFromData('{"access_token":"tok2"}', now)?.expiresAt).toEqual(new Date('2026-12-28T23:00:00Z'));
    expect(tokenFromData({}, now)).toBeUndefined();
  });

  it('mốc last_sync_time: lấy từ CustomData nếu hợp lệ, không thì giờ bắt đầu trừ 5 phút theo giờ Việt Nam', () => {
    const start = new Date('2026-12-28T03:10:00Z');
    expect(amisTimestamp(start)).toBe('2026-12-28 10:10:00');
    expect(nextCursor('2026-12-28 09:00:00', start)).toBe('2026-12-28 09:00:00');
    expect(nextCursor({ last_sync_time: '2026-12-28 09:30:01' }, start)).toBe('2026-12-28 09:30:01');
    expect(nextCursor('không phải ngày', start)).toBe('2026-12-28 10:05:00');
  });

  it('phân loại lỗi: lỗi cấu hình không tự thử lại, lỗi token thì xin lại', () => {
    expect(new AmisApiError('AppIDDisconnect', 200).isConfigError).toBe(true);
    expect(new AmisApiError('ExpiredToken', 200).isTokenError).toBe(true);
    expect(new AmisApiError('AMIS_NETWORK', 0).isConfigError).toBe(false);
    // Câu lỗi là câu của ERP, không lặp lại nội dung MISA gửi về.
    expect(new AmisApiError('InvalidParam', 400).message).toBe('MISA báo tham số không hợp lệ.');
  });
});

describe('AMIS: ánh xạ danh mục và tồn kho', () => {
  it('vật tư không lưu giá mua; đối tượng chỉ là nhân viên bị bỏ', () => {
    const item = catalogEntry('item', { inventory_item_id: 'i1', inventory_item_code: 'VT01', inventory_item_name: 'Ống thép', unit_name: 'Cây', unit_price: 99000, inactive: false });
    expect(item).toMatchObject({ amisId: 'i1', code: 'VT01', unitName: 'Cây' });
    expect(JSON.stringify(item)).not.toContain('99000');
    expect(catalogEntry('account_object', { account_object_id: 'e1', account_object_code: 'NV01', is_employee: true, agreement_salary: 20000000 })).toBeUndefined();
    expect(catalogEntry('account_object', { account_object_id: 'v1', account_object_code: 'NCC01', account_object_name: 'A', is_vendor: true })).toMatchObject({ extra: { isVendor: true } });
    expect(catalogEntry('stock', { stock_code: 'K1' })).toBeUndefined();
  });

  it('tồn kho: khoá (kho, hàng, lô), số lượng mặc định 0, hạn dùng về YYYY-MM-DD', () => {
    expect(balanceEntry({ stock_id: 's', inventory_item_id: 'i', quantity_balance: '12.5', expiry_date: '2027-01-31T00:00:00' })).toMatchObject({
      stockId: 's', itemId: 'i', lotNo: '', quantity: 12.5, expiryDate: '2027-01-31',
    });
    expect(balanceEntry({ stock_id: 's' })).toBeUndefined();
  });
});

describe('AMIS: đối chiếu mã ERP ↔ AMIS', () => {
  it('trùng mã không phân biệt hoa thường/khoảng trắng; tên so bỏ dấu; chia 4 nhóm', () => {
    const rows = reconcile(
      'item',
      [
        { code: 'VT01', name: 'Ống thép mạ kẽm', unit: 'Cây' },
        { code: ' vt02 ', name: 'Van bi', unit: 'Cái' },
        { code: 'VT03', name: 'Chỉ có ERP', unit: 'Cái' },
      ],
      [
        { code: 'vt01', name: 'ONG THEP MA KEM', unit: 'cây' },
        { code: 'VT02', name: 'Van cổng', unit: 'Bộ' },
        { code: 'VT09', name: 'Chỉ có AMIS', unit: 'Cái' },
      ],
    );
    const byCode = Object.fromEntries(rows.map((row) => [row.code.trim().toUpperCase(), row]));
    expect(byCode.VT01).toMatchObject({ state: 'matched', unitDiffers: false });
    expect(byCode.VT02).toMatchObject({ state: 'name_differs', unitDiffers: true });
    expect(byCode.VT03.state).toBe('erp_only');
    expect(byCode.VT09.state).toBe('amis_only');
    expect(summarize(rows)).toEqual({ matched: 1, name_differs: 1, erp_only: 1, amis_only: 1 });
  });

  it('đơn vị tính chỉ so theo tên', () => {
    expect(reconcile('unit', [{ code: 'Cái', name: 'Cái' }], [{ code: 'cái', name: 'cái' }])[0].state).toBe('matched');
    expect(normalizeName('  Đồng   hồ ')).toBe('dong ho');
  });
});

describe('AMIS: cấu hình và lịch', () => {
  it('mã công ty', () => {
    expect(validOrgCompanyCode('posotec')).toBe(true);
    expect(validOrgCompanyCode('poso tec')).toBe(false);
    expect(validOrgCompanyCode('p')).toBe(false);
  });

  it('lấy toàn bộ mỗi 24 giờ, đến hạn theo chu kỳ', () => {
    const now = new Date('2026-12-28T12:00:00Z');
    expect(needsFullRefresh(null, now)).toBe(true);
    expect(needsFullRefresh(new Date('2026-12-28T00:00:00Z'), now)).toBe(false);
    expect(needsFullRefresh(new Date('2026-12-27T11:00:00Z'), now)).toBe(true);
    expect(syncDue(new Date('2026-12-28T11:50:00Z'), 15, now)).toBe(false);
    expect(syncDue(new Date('2026-12-28T11:44:00Z'), 15, now)).toBe(true);
  });
});
