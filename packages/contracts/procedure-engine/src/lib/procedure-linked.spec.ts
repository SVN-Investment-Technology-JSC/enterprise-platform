import type { ProcedureAttributeDefinition } from './procedure-flow.types.js';
import { effectiveLinkedOptions, planLinkedAttributeCopy } from './procedure-linked.js';

const attr = (code: string, type: ProcedureAttributeDefinition['type']): ProcedureAttributeDefinition => ({
  id: code,
  code,
  name: code,
  type,
  required: false,
});

describe('effectiveLinkedOptions', () => {
  it('dữ liệu cũ = Hệ thống, không chép; kế thừa người khởi tạo thì mặc định chép trùng mã', () => {
    expect(effectiveLinkedOptions(undefined)).toEqual({ initiator: 'system', copyMatchingAttributes: false, attributeMap: [] });
    expect(effectiveLinkedOptions({ initiator: 'parent_initiator' }).copyMatchingAttributes).toBe(true);
    expect(effectiveLinkedOptions({ initiator: 'parent_initiator', copyMatchingAttributes: false }).copyMatchingAttributes).toBe(
      false,
    );
  });
});

describe('planLinkedAttributeCopy', () => {
  const source = [attr('so_tien', 'money'), attr('noi_dung', 'text'), attr('ngay', 'date'), attr('tep', 'file')];
  const target = [attr('so_tien', 'money'), attr('so_tien_tam_ung', 'money'), attr('noi_dung', 'text'), attr('ngay', 'text'), attr('tep', 'file')];

  it('liệt kê cặp sẽ chép, cặp bỏ qua (khác kiểu, tệp) và mã đã chọn "Không chép"', () => {
    const plan = planLinkedAttributeCopy(source, target, {
      initiator: 'parent_initiator',
      attributeMap: [
        { from: 'so_tien', to: null },
        { from: 'so_tien', to: 'so_tien_tam_ung' },
        { from: 'noi_dung', to: 'khong_co' },
      ],
    });
    expect(plan.pairs.map((pair) => `${pair.from.code}>${pair.to.code}:${pair.auto ? 'auto' : 'map'}`)).toEqual([
      'so_tien>so_tien_tam_ung:map',
      'noi_dung>noi_dung:auto',
    ]);
    expect(plan.skipped.map((item) => `${item.from}>${item.to}:${item.reason}`)).toEqual([
      'noi_dung>khong_co:missing_target',
      'ngay>ngay:type_mismatch',
      'tep>tep:file',
    ]);
    expect(plan.excluded).toEqual(['so_tien']);
  });

  it('tắt chép trùng mã thì chỉ còn các dòng ánh xạ', () => {
    const plan = planLinkedAttributeCopy(source, target, {
      initiator: 'parent_initiator',
      copyMatchingAttributes: false,
      attributeMap: [{ from: 'so_tien', to: 'so_tien_tam_ung' }],
    });
    expect(plan.pairs.map((pair) => pair.to.code)).toEqual(['so_tien_tam_ung']);
    expect(plan.skipped).toEqual([]);
  });
});
