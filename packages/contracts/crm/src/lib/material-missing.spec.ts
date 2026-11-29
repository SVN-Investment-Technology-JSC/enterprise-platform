import {
  MATERIAL_MISSING_LABEL,
  contractMaterialMissingWarning,
  materialMissingMessage,
  missingMaterialLines,
  orderMaterialMissingWarning,
} from './material-missing.js';

describe('vật tư không còn trong Kho', () => {
  it('chọn đúng các dòng bị đánh dấu', () => {
    const lines = [{ id: 1 }, { id: 2, materialMissing: true }, { id: 3, materialMissing: false }];
    expect(missingMaterialLines(lines)).toEqual([{ id: 2, materialMissing: true }]);
  });

  it('lời cảnh báo đầu trang đúng nội dung', () => {
    expect(MATERIAL_MISSING_LABEL).toBe('Vật tư không còn trong Kho');
    expect(orderMaterialMissingWarning(3)).toBe(
      'Có 3 dòng dùng vật tư đã bị xoá khỏi Kho. Đơn này không thể giữ hàng hoặc xuất kho cho các dòng đó. Chọn vật tư thay thế hoặc xoá dòng.',
    );
    expect(contractMaterialMissingWarning(1)).toContain('Đơn bán lập từ hợp đồng này không thể giữ hàng hoặc xuất kho');
  });

  it('lỗi giữ hàng, xuất kho nói tên mã và hướng xử lý theo việc đơn sửa được hay không', () => {
    const lines = [{ lineNo: 2, materialCode: '22222' }, { lineNo: 4, materialCode: 'DV-TT-0010' }];
    expect(materialMissingMessage('DH2600001', lines, 'reserve', true)).toBe(
      'Không thể giữ hàng cho đơn DH2600001: dòng 2 (22222), dòng 4 (DV-TT-0010) dùng vật tư đã bị xoá khỏi Kho. Chọn vật tư thay thế hoặc xoá dòng ở đơn Nháp rồi thử lại.',
    );
    expect(materialMissingMessage('DH2600002', lines.slice(0, 1), 'issue', false)).toContain('yêu cầu xuất kho cho đơn DH2600002');
    expect(materialMissingMessage('DH2600002', lines.slice(0, 1), 'issue', false)).toContain('huỷ đơn rồi lập đơn mới');
  });
});
