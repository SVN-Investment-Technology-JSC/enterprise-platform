import type { MaintenanceProcedureCatalogEntry, MaintenanceSchedule } from '@enterprise-platform/contracts-maintenance';
import {
  DEFAULT_FREQUENCY_OPTIONS,
  addCycle,
  buildSchedulePatch,
  describeCycle,
  firstDueOnOrAfter,
  describeScheduleDue,
  describeStatus,
  dueAfterSkip,
  dueSortValue,
  formatScheduleStart,
  normalizeDayISO,
  makeFrequencyLookup,
  needsProcedureRepick,
  procedureHealth,
  todayLocalISO,
  upcomingDueDates,
  usageByFrequency,
  validateScheduleDraft,
} from './schedule-rules';

const schedule = (overrides: Partial<MaintenanceSchedule> = {}): MaintenanceSchedule => ({
  id: 's1',
  code: 'SCH-1',
  title: 'Bảo trì WTG-01',
  assetCode: 'WTG-01',
  frequency: 'month',
  priority: 'Normal',
  status: 'active',
  startDate: '2026-11-01',
  timezone: 'Asia/Ho_Chi_Minh',
  nextDueAt: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...overrides,
});

const entry = (definitionId: string, status: 'published' | 'archived'): MaintenanceProcedureCatalogEntry => ({
  definitionId,
  code: definitionId.toUpperCase(),
  name: `Quy trình ${definitionId}`,
  versionNumber: 1,
  status,
  synchronizedAt: '2026-11-01T00:00:00.000Z',
});

describe('ngày', () => {
  it('hôm nay theo giờ máy, không lùi một ngày như UTC', () => {
    // 02:00 sáng 29/11 giờ máy: toISOString() ở UTC+7 sẽ ra 28/11.
    expect(todayLocalISO(new Date(2026, 10, 29, 2, 0, 0))).toBe('2026-11-29');
  });

  it('đọc mọi dạng ngày máy chủ có thể trả về và hiện đúng dd/MM/yyyy', () => {
    expect(normalizeDayISO('2026-11-28')).toBe('2026-11-28');
    // Chuỗi thô "Sat Nov 28" (lỗi cũ ở cột ngày bắt đầu): suy ra năm gần nhất không muộn hơn hạn kế tiếp.
    expect(normalizeDayISO('Sat Nov 28', new Date(2026, 11, 5))).toBe('2026-11-28');
    expect(normalizeDayISO('Sat Nov 28', new Date(2027, 0, 5))).toBe('2026-11-28');
    expect(normalizeDayISO('Sat Nov 28 2026 00:00:00 GMT+0700 (Indochina Time)')).toBe('2026-11-28');
    expect(normalizeDayISO('2026-11-27T17:00:00.000Z', new Date(2026, 11, 5))).toBe(todayLocalISO(new Date('2026-11-27T17:00:00.000Z')));
    expect(normalizeDayISO('không phải ngày')).toBeUndefined();
    expect(normalizeDayISO(undefined)).toBeUndefined();
    const base = { nextDueAt: '2026-12-28T00:00:00.000Z' };
    expect(formatScheduleStart({ ...base, startDate: '2026-11-28' })).toBe('28/11/2026');
    expect(formatScheduleStart({ ...base, startDate: 'Sat Nov 28' })).toBe('28/11/2026');
    expect(formatScheduleStart({ ...base, startDate: 'rác' })).toBe('—');
  });

  it('cộng chu kỳ theo cùng cách máy chủ tính', () => {
    const iso = (date: Date) => date.toISOString().slice(0, 10);
    expect(iso(addCycle(new Date('2026-11-29T00:00:00Z'), 'week', 2))).toBe('2026-12-13');
    expect(iso(addCycle(new Date('2026-11-15T00:00:00Z'), 'month', 3))).toBe('2027-02-15');
    // Tháng ngắn lấy ngày cuối tháng, không tràn sang tháng sau.
    expect(iso(addCycle(new Date('2026-11-29T00:00:00Z'), 'month', 3))).toBe('2027-02-28');
    expect(iso(addCycle(new Date('2026-11-29T00:00:00Z'), 'year', 1))).toBe('2027-11-29');
    expect(upcomingDueDates('2026-11-29', 'month', 1, 3)).toEqual(['2026-11-29', '2026-12-29', '2027-01-29']);
    expect(upcomingDueDates('', 'month', 1)).toEqual([]);
  });

  it('giữ ngày neo: 31/01 → 28/02 → 31/03 → 30/04', () => {
    expect(upcomingDueDates('2027-01-31', 'month', 1, 5)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
    expect(upcomingDueDates('2027-01-30', 'month', 1, 3)).toEqual(['2027-01-30', '2027-02-28', '2027-03-30']);
    // Quý: 30/11 + 3 tháng = 28/02, rồi 30/05.
    expect(upcomingDueDates('2026-11-30', 'month', 3, 3)).toEqual(['2026-11-30', '2027-02-28', '2027-05-30']);
    // Ngày neo truyền riêng: đang ở 28/02 nhưng neo là 31 thì kỳ sau là 31/03.
    expect(addCycle(new Date('2027-02-28T00:00:00Z'), 'month', 1, 31).toISOString().slice(0, 10)).toBe('2027-03-31');
    expect(addCycle(new Date('2027-02-28T00:00:00Z'), 'month', 1).toISOString().slice(0, 10)).toBe('2027-03-28');
    // Cuối năm sang năm sau.
    expect(addCycle(new Date('2026-12-31T00:00:00Z'), 'month', 2).toISOString().slice(0, 10)).toBe('2027-02-28');
  });

  it('29/02: năm thường lùi về 28/02, năm nhuận lại là 29/02', () => {
    expect(upcomingDueDates('2028-02-29', 'year', 1, 5)).toEqual(['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29']);
    expect(upcomingDueDates('2028-02-29', 'week', 1, 2)).toEqual(['2028-02-29', '2028-03-07']);
    expect(upcomingDueDates('2026-11-30', 'day', 1, 2)).toEqual(['2026-11-30', '2026-12-01']);
  });

  it('khớp máy chủ (next-due.spec): giờ Việt Nam, ngày neo ngoài 1..31, count sai, tuần/ngày bỏ qua neo', () => {
    const vn = (date: Date) => new Date(date.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
    const midnight = (iso: string) => new Date(Date.parse(`${iso}T00:00:00.000Z`) - 7 * 3_600_000);
    const walk = (start: string, unit: 'day' | 'week' | 'month' | 'year', count: number, steps: number, anchor?: number) => {
      const out: string[] = [];
      let due = midnight(start);
      for (let i = 0; i < steps; i += 1) {
        due = addCycle(due, unit, count, anchor);
        out.push(vn(due));
      }
      return out;
    };
    expect(walk('2026-01-31', 'month', 1, 5, 31)).toEqual(['2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30']);
    expect(walk('2028-01-31', 'month', 1, 2, 31)).toEqual(['2028-02-29', '2028-03-31']);
    expect(vn(addCycle(midnight('2026-02-28'), 'month', 1))).toBe('2026-03-28');
    expect(vn(addCycle(midnight('2026-02-28'), 'month', 1, 31))).toBe('2026-03-31');
    expect(walk('2026-11-30', 'month', 3, 2, 30)).toEqual(['2027-02-28', '2027-05-30']);
    expect(walk('2026-11-15', 'month', 2, 2, 15)).toEqual(['2027-01-15', '2027-03-15']);
    expect(vn(addCycle(midnight('2026-12-31'), 'month', 1, 31))).toBe('2027-01-31');
    expect(walk('2024-02-29', 'year', 1, 4, 29)).toEqual(['2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29']);
    expect(walk('2026-03-15', 'year', 2, 1, 15)).toEqual(['2028-03-15']);
    expect(walk('2026-01-28', 'week', 1, 2, 31)).toEqual(['2026-02-04', '2026-02-11']);
    expect(walk('2026-02-27', 'day', 3, 2)).toEqual(['2026-03-02', '2026-03-05']);
    expect(walk('2026-12-30', 'week', 2, 1)).toEqual(['2027-01-13']);
    expect(vn(addCycle(midnight('2026-01-10'), 'month', 0, 10))).toBe('2026-02-10');
    expect(vn(addCycle(midnight('2026-01-10'), 'week', Number.NaN))).toBe('2026-01-17');
    expect(vn(addCycle(midnight('2026-01-20'), 'month', 1, 0))).toBe('2026-02-20');
    expect(vn(addCycle(midnight('2026-01-20'), 'month', 1, 40))).toBe('2026-02-20');
    // Hạn 00:00 giờ Việt Nam (17:00 UTC hôm trước) và hạn lưu 07:00 giờ Việt Nam (nửa đêm UTC) đều không lệch ngày.
    expect(addCycle(new Date('2026-01-30T17:00:00.000Z'), 'month', 1, 31).toISOString()).toBe('2026-02-27T17:00:00.000Z');
    expect(addCycle(new Date('2026-01-31T00:00:00.000Z'), 'month', 1, 31).toISOString()).toBe('2026-02-28T00:00:00.000Z');
  });

  it('ngày bắt đầu quá khứ khớp firstDueDate của máy chủ', () => {
    expect(firstDueOnOrAfter('2026-10-05', 'week', 1, '2026-11-29')).toBe('2026-11-30');
    expect(firstDueOnOrAfter('2026-10-05', 'week', 1, '2026-11-30')).toBe('2026-11-30');
    expect(firstDueOnOrAfter('2026-10-05', 'week', 2, '2026-12-01')).toBe('2026-12-14');
    expect(firstDueOnOrAfter('2026-11-20', 'day', 3, '2026-11-29')).toBe('2026-11-29');
    expect(firstDueOnOrAfter('2026-11-20', 'day', 3, '2026-11-30')).toBe('2026-12-02');
    expect(firstDueOnOrAfter('2026-01-31', 'month', 1, '2026-11-29')).toBe('2026-11-30');
    expect(firstDueOnOrAfter('2026-01-31', 'month', 1, '2026-12-01')).toBe('2026-12-31');
    expect(firstDueOnOrAfter('2026-01-15', 'month', 1, '2026-11-29')).toBe('2026-12-15');
    expect(firstDueOnOrAfter('2026-01-15', 'month', 1, '2026-11-15')).toBe('2026-11-15');
    expect(firstDueOnOrAfter('2026-01-31', 'month', 3, '2026-11-29')).toBe('2027-01-31');
    expect(firstDueOnOrAfter('2026-02-10', 'month', 3, '2026-11-29')).toBe('2027-02-10');
    expect(firstDueOnOrAfter('2024-02-29', 'year', 1, '2026-11-29')).toBe('2027-02-28');
    expect(firstDueOnOrAfter('2024-02-29', 'year', 1, '2028-01-01')).toBe('2028-02-29');
    expect(firstDueOnOrAfter('2000-06-01', 'year', 1, '2026-11-29')).toBe('2027-06-01');
    expect(firstDueOnOrAfter('2027-01-05', 'month', 1, '2026-11-29')).toBe('2027-01-05');
  });

  it('mốc đầu tiên không sớm hơn hôm nay: bỏ qua các kỳ đã qua', () => {
    expect(firstDueOnOrAfter('2026-11-29', 'month', 1, '2026-11-29')).toBe('2026-11-29');
    expect(firstDueOnOrAfter('2026-08-31', 'month', 1, '2026-11-29')).toBe('2026-11-30');
    expect(firstDueOnOrAfter('2026-09-05', 'week', 1, '2026-11-29')).toBe('2026-12-05');
    expect(firstDueOnOrAfter('2030-01-01', 'month', 1, '2026-11-29')).toBe('2030-01-01');
    expect(firstDueOnOrAfter('rác', 'month', 1, '2026-11-29')).toBeUndefined();
  });
});

describe('tần suất bằng lời', () => {
  it('mỗi 1 kỳ thì bỏ số; nhiều kỳ thì nêu số', () => {
    expect(describeCycle('week', 1)).toBe('Mỗi tuần');
    expect(describeCycle('month', 3)).toBe('Mỗi 3 tháng');
  });

  it('tra được cả tần suất đã tắt và mã không còn trong danh mục', () => {
    const lookup = makeFrequencyLookup([
      { code: 'khan', label: 'Khẩn', intervalUnit: 'day', intervalCount: 2, sortOrder: 1, isActive: false },
    ]);
    expect(lookup('khan')).toMatchObject({ label: 'Khẩn', cycle: 'Mỗi 2 ngày', active: false, known: true });
    expect(lookup('quarter')).toMatchObject({ label: 'Quý', cycle: 'Mỗi 3 tháng', known: true });
    expect(lookup('khong-co')).toMatchObject({ label: 'khong-co', cycle: '', known: false });
    expect(DEFAULT_FREQUENCY_OPTIONS).toHaveLength(5);
  });
});

describe('hạn tiếp theo bằng lời', () => {
  const now = new Date(2026, 10, 29, 9, 0, 0);
  const due = (offsetDays: number) => new Date(2026, 10, 29 + offsetDays, 8, 0, 0).toISOString();

  it('đếm ngày từ hôm nay và tô màu theo mức gấp', () => {
    expect(describeScheduleDue(schedule({ nextDueAt: due(0) }), now)).toMatchObject({ text: 'Hôm nay', tone: 'soon' });
    expect(describeScheduleDue(schedule({ nextDueAt: due(1) }), now).text).toBe('Ngày mai');
    expect(describeScheduleDue(schedule({ nextDueAt: due(5) }), now)).toMatchObject({ text: 'Còn 5 ngày', tone: 'soon' });
    expect(describeScheduleDue(schedule({ nextDueAt: due(20) }), now)).toMatchObject({ text: 'Còn 20 ngày', tone: 'normal' });
    expect(describeScheduleDue(schedule({ nextDueAt: due(-3) }), now)).toMatchObject({ text: 'Đã đến hạn từ 3 ngày trước', tone: 'late' });
    expect(describeScheduleDue(schedule({ nextDueAt: due(5) }), now).detail).toBe('04/12/2026');
  });

  it('lịch không chạy thì chưa tính hạn (máy chủ tính lại khi chạy lại) và xếp cuối khi sắp xếp', () => {
    const paused = schedule({ status: 'paused' });
    expect(describeScheduleDue(paused, now)).toMatchObject({ text: 'Chưa tính hạn', tone: 'muted' });
    expect(dueSortValue(paused)).toBeUndefined();
    expect(dueSortValue(schedule())).toBe(Date.parse('2026-12-01T00:00:00.000Z'));
  });

  it('bỏ qua kỳ tới dời đúng một chu kỳ từ hạn hiện tại', () => {
    const next = dueAfterSkip(schedule({ nextDueAt: '2026-12-01T00:00:00.000Z' }), 'month', 3);
    expect(next?.toISOString().slice(0, 10)).toBe('2027-03-01');
    expect(dueAfterSkip(schedule({ nextDueAt: undefined }), 'month', 1)).toBeUndefined();
  });
});

describe('quy trình của lịch', () => {
  const catalog = [entry('a', 'published'), entry('b', 'archived')];

  it('phân biệt không gắn, dùng được, đã ngừng dùng, không còn trong danh mục, module tắt', () => {
    expect(procedureHealth(schedule(), catalog)).toBe('none');
    expect(procedureHealth(schedule({ procedureDefinitionId: 'a' }), catalog)).toBe('ok');
    expect(procedureHealth(schedule({ procedureDefinitionId: 'b' }), catalog)).toBe('archived');
    expect(procedureHealth(schedule({ procedureDefinitionId: 'x' }), catalog)).toBe('missing');
    expect(procedureHealth(schedule({ procedureDefinitionId: 'a', status: 'paused', pausedReason: 'PROCEDURE_ENTITLEMENT_DISABLED' }), catalog)).toBe('module_off');
    expect(needsProcedureRepick('archived')).toBe(true);
    expect(needsProcedureRepick('missing')).toBe(true);
    expect(needsProcedureRepick('module_off')).toBe(false);
  });

  it('lịch tự dừng vì quy trình đã công bố lại thì nói được chạy lại', () => {
    const resumed = schedule({ procedureDefinitionId: 'a', status: 'paused', pausedReason: 'PROCEDURE_DEFINITION_UNAVAILABLE' });
    expect(describeStatus(resumed, 'ok').note).toContain('bạn có thể chạy lại');
    expect(describeStatus(schedule({ status: 'paused', pausedReason: 'MANUAL' }), 'none').note).toContain('thủ công');
    expect(describeStatus(schedule({ status: 'draft' }), 'none').label).toBe('Bản nháp');
    expect(describeStatus(schedule(), 'none').tone).toBe('running');
  });

  it('lịch tự dừng vì thiết bị bị Kho thanh lý nói rõ lý do; thiết bị khôi phục thì nhắc bật lại bằng tay', () => {
    const disposed = describeStatus(schedule({ status: 'paused', pausedReason: 'ASSET_DISPOSED' }), 'none');
    expect(disposed).toMatchObject({ label: 'Tạm dừng', tone: 'paused' });
    expect(disposed.note).toContain('Thiết bị đã thanh lý');
    const restored = describeStatus(schedule({ status: 'paused', pausedReason: 'ASSET_RESTORED' }), 'none');
    expect(restored.note).toContain('đã được khôi phục');
    expect(restored.note).toContain('Chạy lại');
  });
});

describe('kiểm biểu mẫu tạo lịch', () => {
  const catalog = [entry('a', 'published'), entry('b', 'archived')];
  const context = {
    assetCodes: new Set(['WTG-01', 'GEN-07']),
    activeFrequencies: new Set(['month', 'quarter']),
    frequencyLabel: (code: string) => (code === 'month' ? 'Tháng' : code),
    schedules: [schedule({ status: 'paused' })],
    procedureCatalog: catalog,
  };
  const draft = { assetCode: 'GEN-07', frequency: 'month', startDate: '2026-11-29', procedureDefinitionId: '' };

  it('hợp lệ thì không có lỗi', () => {
    expect(validateScheduleDraft(draft, context)).toEqual({});
    expect(validateScheduleDraft({ ...draft, procedureDefinitionId: 'a' }, context)).toEqual({});
  });

  it('báo thiếu thiết bị, thiết bị lạ, tần suất không chọn được, thiếu ngày', () => {
    expect(validateScheduleDraft({ ...draft, assetCode: '' }, context).asset).toBe('Chọn thiết bị cần bảo trì.');
    expect(validateScheduleDraft({ ...draft, assetCode: 'ABC' }, context).asset).toContain('Không có thiết bị mã “ABC”');
    expect(validateScheduleDraft({ ...draft, frequency: 'year' }, context).frequency).toBe('Chọn tần suất bảo trì.');
    expect(validateScheduleDraft({ ...draft, startDate: '' }, context).startDate).toBe('Chọn ngày bắt đầu.');
  });

  it('chặn lịch trùng thiết bị và tần suất, nói rõ phải làm gì với lịch đã có', () => {
    const paused = validateScheduleDraft({ ...draft, assetCode: 'WTG-01' }, context).frequency;
    expect(paused).toContain('đang tạm dừng');
    expect(paused).toContain('Chạy lại');
    const active = validateScheduleDraft({ ...draft, assetCode: 'WTG-01' }, { ...context, schedules: [schedule()] }).frequency;
    expect(active).toContain('đang chạy');
    const nháp = validateScheduleDraft({ ...draft, assetCode: 'WTG-01' }, { ...context, schedules: [schedule({ status: 'draft' })] }).frequency;
    expect(nháp).toContain('bản nháp');
  });

  it('không cho gắn quy trình đã ngừng dùng hoặc không còn trong danh mục', () => {
    expect(validateScheduleDraft({ ...draft, procedureDefinitionId: 'b' }, context).procedure).toContain('đã ngừng dùng');
    expect(validateScheduleDraft({ ...draft, procedureDefinitionId: 'x' }, context).procedure).toContain('không còn trong danh mục');
  });
});

describe('yêu cầu sửa lịch', () => {
  const members = (id: string) => (id === 'u1' ? 'Nguyễn Văn A' : undefined);
  const base = schedule({ procedureDefinitionId: 'a', assigneeId: 'u0', assigneeName: 'Cũ', priority: 'Low', status: 'paused' });
  const same = { priority: 'Low' as const, procedureDefinitionId: 'a', assigneeId: 'u0', resume: false };

  it('chỉ gửi phần đổi: không đổi gì thì yêu cầu rỗng', () => {
    expect(buildSchedulePatch(base, same, members)).toEqual({});
  });

  it('đổi quy trình và chạy lại đi chung một yêu cầu', () => {
    expect(buildSchedulePatch(base, { ...same, procedureDefinitionId: 'z', resume: true }, members)).toEqual({
      procedureDefinitionId: 'z',
      status: 'active',
    });
  });

  it('bỏ quy trình và bỏ người phụ trách gửi null; đổi người gửi kèm tên', () => {
    expect(buildSchedulePatch(base, { ...same, procedureDefinitionId: '', assigneeId: '' }, members)).toEqual({
      procedureDefinitionId: null,
      assigneeId: null,
      assigneeName: null,
    });
    expect(buildSchedulePatch(base, { ...same, assigneeId: 'u1', priority: 'High' }, members)).toEqual({
      priority: 'High',
      assigneeId: 'u1',
      assigneeName: 'Nguyễn Văn A',
    });
  });

  it('lịch đang chạy thì không gửi trạng thái dù đòi chạy lại', () => {
    expect(buildSchedulePatch(schedule({ procedureDefinitionId: 'a' }), { priority: 'Normal', procedureDefinitionId: 'a', assigneeId: '', resume: true }, members)).toEqual({});
  });
});

describe('đếm lịch theo tần suất', () => {
  it('cộng mọi trạng thái', () => {
    const usage = usageByFrequency([schedule(), schedule({ id: 's2', status: 'paused' }), schedule({ id: 's3', frequency: 'week' })]);
    expect(usage.get('month')).toBe(2);
    expect(usage.get('week')).toBe(1);
    expect(usage.get('year')).toBeUndefined();
  });
});
