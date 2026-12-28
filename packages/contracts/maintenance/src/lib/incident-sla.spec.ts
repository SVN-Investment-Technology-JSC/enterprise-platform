import {
  compareMaintenancePriority,
  DEFAULT_MAINTENANCE_INCIDENT_SLA,
  formatSlaMinutes,
  formatSlaTarget,
  incidentSlaDue,
  isMaintenancePriority,
  MAINTENANCE_PRIORITIES,
  MAINTENANCE_PRIORITY_LABEL,
  MAINTENANCE_SCHEDULE_PRIORITIES,
  normalizeIncidentSlaPolicy,
} from './contracts-maintenance.js';

describe('Mức ưu tiên Khẩn cấp (sự cố từ chat)', () => {
  it('bốn mức, gấp trước; lịch định kỳ không có Khẩn cấp', () => {
    expect(MAINTENANCE_PRIORITIES.map((p) => MAINTENANCE_PRIORITY_LABEL[p])).toEqual(['Khẩn cấp', 'Cao', 'Thường', 'Thấp']);
    expect(MAINTENANCE_SCHEDULE_PRIORITIES).not.toContain('Emergency');
    expect(isMaintenancePriority('Emergency')).toBe(true);
    expect(isMaintenancePriority('high')).toBe(false);
  });

  it('sắp xếp: Khẩn cấp trước Cao trước Thường trước Thấp; giá trị lạ xếp như Thường', () => {
    expect(['Low', 'Normal', 'Emergency', 'High'].sort(compareMaintenancePriority)).toEqual(['Emergency', 'High', 'Normal', 'Low']);
    expect(compareMaintenancePriority('???', 'Normal')).toBe(0);
  });
});

describe('SLA sự cố', () => {
  const at = new Date('2026-12-23T08:00:00.000Z');

  it('mặc định Khẩn cấp: phản hồi 30 phút, xử lý 4 giờ (chữ như mẫu)', () => {
    expect(formatSlaTarget(DEFAULT_MAINTENANCE_INCIDENT_SLA.byPriority.Emergency)).toBe('30 phút · Hạn xử lý 4 giờ');
    expect(incidentSlaDue(at, 'Emergency', DEFAULT_MAINTENANCE_INCIDENT_SLA)).toEqual({ responseDueAt: '2026-12-23T08:30:00.000Z', resolveDueAt: '2026-12-23T12:00:00.000Z' });
  });

  it('nhập tay ở form thắng cấu hình; hạn xử lý không sớm hơn hạn phản hồi', () => {
    expect(incidentSlaDue(at, 'High', DEFAULT_MAINTENANCE_INCIDENT_SLA, { responseMinutes: 15, resolveMinutes: 120 })).toEqual({ responseDueAt: '2026-12-23T08:15:00.000Z', resolveDueAt: '2026-12-23T10:00:00.000Z' });
    expect(incidentSlaDue(at, 'High', DEFAULT_MAINTENANCE_INCIDENT_SLA, { responseMinutes: 90, resolveMinutes: 30 })?.resolveDueAt).toBe('2026-12-23T09:30:00.000Z');
  });

  it('công ty tắt SLA: không tính hạn, trừ khi form nhập tay', () => {
    const off = { ...DEFAULT_MAINTENANCE_INCIDENT_SLA, enabled: false };
    expect(incidentSlaDue(at, 'Emergency', off)).toBeNull();
    expect(incidentSlaDue(at, 'Emergency', off, { resolveMinutes: 60 })?.resolveDueAt).toBe('2026-12-23T09:00:00.000Z');
  });

  it('chuẩn hoá cấu hình: mức thiếu/sai lấy mặc định, số âm hay quá trần bị bỏ, xử lý ≥ phản hồi', () => {
    const policy = normalizeIncidentSlaPolicy({ byPriority: { Emergency: { responseMinutes: 20, resolveMinutes: 10 }, High: { responseMinutes: -5, resolveMinutes: 'x' }, Low: { responseMinutes: 10_000_000 } } });
    expect(policy.enabled).toBe(true);
    expect(policy.byPriority.Emergency).toEqual({ responseMinutes: 20, resolveMinutes: 20 });
    expect(policy.byPriority.High).toEqual(DEFAULT_MAINTENANCE_INCIDENT_SLA.byPriority.High);
    expect(policy.byPriority.Low.responseMinutes).toBe(DEFAULT_MAINTENANCE_INCIDENT_SLA.byPriority.Low.responseMinutes);
    expect(normalizeIncidentSlaPolicy(null)).toEqual(DEFAULT_MAINTENANCE_INCIDENT_SLA);
  });

  it('chữ thời lượng', () => {
    expect(formatSlaMinutes(45)).toBe('45 phút');
    expect(formatSlaMinutes(90)).toBe('1 giờ 30 phút');
    expect(formatSlaMinutes(3 * 1440)).toBe('3 ngày');
  });
});
