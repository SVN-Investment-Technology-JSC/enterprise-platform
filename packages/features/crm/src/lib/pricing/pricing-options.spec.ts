import { mergeOptions } from './pricing-options';
import { ruleFromDraft } from './discount-policies-page';

jest.mock('../crm-api', () => ({}));

describe('mergeOptions', () => {
  it('gộp, bỏ trùng theo value, giữ thứ tự đầu tiên', () => {
    expect(
      mergeOptions(
        [
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
        ],
        [
          { value: 'b', label: 'B cũ' },
          { value: 'c', label: 'C' },
        ],
      ),
    ).toEqual([
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B' },
      { value: 'c', label: 'C' },
    ]);
  });
});

describe('ruleFromDraft (tiêu chí chính sách chiết khấu)', () => {
  const draft = { criterion: 'QUANTITY' as const, minQty: '1.25', maxQty: '', percent: '7.5', refId: '', refText: '  ', fromDate: '', toDate: '' };

  it('số lượng dạng chuẩn của ô số (1.25 là một phẩy hai lăm), trống là null', () => {
    expect(ruleFromDraft(draft)).toEqual({ criterion: 'QUANTITY', minQty: 1.25, maxQty: null, percent: 7.5, refId: null, refText: null, fromDate: null, toDate: null });
    expect(ruleFromDraft({ ...draft, minQty: '1.250' }).minQty).toBe(1.25);
  });

  it('sai thì NaN để server báo lỗi', () => {
    expect(ruleFromDraft({ ...draft, percent: 'abc' }).percent).toBeNaN();
  });
});
