import {
  MAX_FREQUENCIES,
  toFrequencyCode,
  uniqueFrequencyCode,
  validateFrequencyDraft,
  validateFrequencyFields,
} from './frequency-validation';

const option = (overrides: Record<string, unknown> = {}) =>
  ({ code: 'week', label: 'Tuần', intervalUnit: 'week', intervalCount: 1, sortOrder: 1, isActive: true, ...overrides }) as never;

describe('validateFrequencyDraft', () => {
  it('hợp lệ thì không có lỗi', () => {
    expect(validateFrequencyDraft({ options: [option()] })).toEqual([]);
  });

  it('báo tên trống và số kỳ ngoài khoảng', () => {
    const errors = validateFrequencyDraft({
      options: [
        option({ code: 'a', label: ' ' }),
        option({ code: 'b', label: 'Lớn', intervalCount: 500 }),
        option({ code: 'c', label: 'Lẻ', intervalCount: 1.5 }),
      ],
    });
    expect(errors).toEqual([
      'Dòng 1: tên tần suất không được để trống.',
      '"Lớn": số kỳ phải là số nguyên từ 1 đến 120.',
      '"Lẻ": số kỳ phải là số nguyên từ 1 đến 120.',
    ]);
  });

  it('báo danh mục rỗng, mã trùng và quá 40 dòng như máy chủ', () => {
    expect(validateFrequencyDraft({ options: [] })).toEqual(['Danh mục tần suất phải có ít nhất một dòng.']);
    expect(validateFrequencyDraft({ options: [option(), option({ label: 'Tuần hai' })] })).toEqual([
      '"Tuần hai": mã "week" bị trùng.',
    ]);
    const many = Array.from({ length: MAX_FREQUENCIES + 1 }, (_, index) => option({ code: `c${index}`, label: `T${index}` }));
    expect(validateFrequencyDraft({ options: many })).toEqual([`Danh mục chỉ giữ tối đa ${MAX_FREQUENCIES} tần suất.`]);
  });
});

describe('validateFrequencyFields', () => {
  it('báo ngay dưới ô: tên trống, trùng tên (không phân biệt hoa thường), số kỳ sai', () => {
    expect(validateFrequencyFields({ label: '  ', count: 1 }, [])).toEqual({ label: 'Nhập tên tần suất.' });
    expect(validateFrequencyFields({ label: 'QUÝ', count: 1 }, ['Quý']).label).toContain('Đã có tần suất tên này');
    expect(validateFrequencyFields({ label: 'Hai tuần', count: 0 }, []).count).toContain('từ 1 đến 120');
    expect(validateFrequencyFields({ label: 'Hai tuần', count: 121 }, []).count).toContain('từ 1 đến 120');
    expect(validateFrequencyFields({ label: 'Hai tuần', count: 2 }, ['Tuần'])).toEqual({});
  });
});

describe('mã tần suất', () => {
  it('bỏ dấu và thay ký tự lạ bằng gạch nối', () => {
    expect(toFrequencyCode('Định kỳ 2 tuần')).toBe('dinh-ky-2-tuan');
    expect(toFrequencyCode('Đại tu!!!')).toBe('dai-tu');
  });

  it('thêm hậu tố khi mã đã có, và có mã dự phòng khi tên không còn chữ nào', () => {
    expect(uniqueFrequencyCode('Quý', new Set(['quy']))).toBe('quy-2');
    expect(uniqueFrequencyCode('Quý', new Set(['quy', 'quy-2']))).toBe('quy-3');
    expect(uniqueFrequencyCode('???', new Set())).toBe('tan-suat');
  });
});
