/**
 * Đoạn ngày để tính lương theo chính sách (quy tắc thuần, không đọc DB).
 *
 * Kỳ được chia thành các đoạn ngày liên tiếp mà trong mỗi đoạn KHÔNG đổi: tập dòng chính sách đã gộp (cùng chức vụ,
 * đơn vị, nguồn phân công) và hồ sơ lương hiệu lực. Ví dụ đổi lương từ 16/12: đoạn 01–15/12 theo mức cũ, 16–31/12 theo
 * mức mới (không dùng một mức cho cả tháng). Số liệu công của từng đoạn cộng từ các ngày đã khoá trong đoạn.
 *
 * Thiếu cấu hình thì báo, không tự đoán: ngày có ca mà thiếu/trùng hồ sơ lương, ngày có ca mà không có khoản chính sách
 * nào, hoặc hai phân công cùng mức cùng khai một khoản đều thành lỗi nêu rõ ngày.
 */
import type { PaySegmentFacts } from './pay-policy-compiler.js';
import {
  eachDate,
  splitPaySegments,
  type EmployeePaySegmentValue,
  type PaySegment,
  type ResolvedPayLine,
} from './pay-policy.js';
import { mealDayFraction, otDayKind, type PayrollTimesheetDay } from './payroll-timesheet-facts.js';

export interface SalaryProfileFact {
  readonly id: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly baseSalary: number;
  readonly currency: string;
  readonly salaryType: string;
}

export interface PolicyPaySegment {
  readonly from: string;
  readonly to: string;
  readonly lines: readonly ResolvedPayLine[];
  readonly excluded: readonly ResolvedPayLine[];
  readonly positionName: string | null;
  readonly unitName: string | null;
  readonly salaryProfileId: string | null;
  readonly facts: PaySegmentFacts;
}

export type PolicySegmentIssueCode = 'MISSING_SALARY_PROFILE' | 'MISSING_POLICY' | 'POLICY_CONFLICT' | 'POLICY_INVALID';

export interface PolicySegmentIssue {
  readonly code: PolicySegmentIssueCode;
  readonly message: string;
}

export interface PolicySegmentsResult {
  readonly segments: readonly PolicyPaySegment[];
  readonly issues: readonly PolicySegmentIssue[];
  /** Lương tháng bình quân theo phút theo ca (như BASE_SALARY của công thức cũ). */
  readonly weightedSalary: number;
  /** Lương theo công (như PRORATED_BASE_PAY của công thức cũ). */
  readonly proratedSalary: number;
  /** Hồ sơ lương đã dùng (theo thứ tự ngày). */
  readonly salaryProfileIds: readonly string[];
}

const vnDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Gộp danh sách ngày thành chuỗi ngắn "01/12/2026, 03/12/2026 và 4 ngày khác". */
function listDates(dates: readonly string[]): string {
  const shown = dates.slice(0, 3).map(vnDate).join(', ');
  return dates.length > 3 ? `${shown} và ${dates.length - 3} ngày khác` : shown;
}

const coversDate = (p: SalaryProfileFact, date: string) =>
  p.effectiveFrom <= date && (p.effectiveTo === null || p.effectiveTo >= date);

/**
 * Chia kỳ `from..to` theo đoạn chính sách (`resolveEmployeePaySegments`) và hồ sơ lương hiệu lực từng ngày.
 * `standardMinutes`: công chuẩn kỳ (phút) để tính lương theo công giống công thức cũ.
 */
export function buildPolicyPaySegments(input: {
  readonly from: string;
  readonly to: string;
  readonly policySegments: readonly PaySegment<EmployeePaySegmentValue>[];
  readonly profiles: readonly SalaryProfileFact[];
  readonly days: readonly PayrollTimesheetDay[];
  readonly standardMinutes: number;
}): PolicySegmentsResult {
  const { from, to } = input;
  const issues: PolicySegmentIssue[] = [];
  const dayByDate = new Map(input.days.map((d) => [d.date, d]));
  const dates = eachDate(from, to);
  const scheduledTotal = input.days.reduce((n, d) => n + Math.max(0, Number(d.scheduledMinutes || 0)), 0);

  const policyIndexOf = (date: string) =>
    input.policySegments.findIndex((segment) => segment.from <= date && segment.to >= date);

  // Hồ sơ lương từng ngày: ngày có ca phải có đúng một hồ sơ (như công thức cũ); ngày không ca lấy hồ sơ duy nhất nếu có,
  // không có thì đi theo ngày bên cạnh để không sinh đoạn rỗng.
  const missing: string[] = [];
  const duplicate: string[] = [];
  const currencies = new Set<string>();
  const profileOf = new Map<string, SalaryProfileFact | null>();
  let weightedSalary = 0;
  let proratedSalary = 0;
  for (const date of dates) {
    const day = dayByDate.get(date);
    const covering = input.profiles.filter((p) => coversDate(p, date));
    const scheduled = Number(day?.scheduledMinutes || 0) > 0;
    if (scheduled) {
      if (covering.length === 0) missing.push(date);
      else if (covering.length > 1) duplicate.push(date);
      else {
        const profile = covering[0];
        if (profile.currency !== 'VND') currencies.add(profile.currency);
        weightedSalary += scheduledTotal ? (profile.baseSalary * Number(day!.scheduledMinutes)) / scheduledTotal : 0;
        proratedSalary += input.standardMinutes
          ? (profile.baseSalary * Number(day!.paidMinutes || 0)) / input.standardMinutes
          : 0;
      }
    }
    profileOf.set(date, covering.length === 1 ? covering[0] : null);
  }
  if (missing.length) issues.push({ code: 'MISSING_SALARY_PROFILE', message: `Thiếu hồ sơ lương ngày ${listDates(missing)}` });
  if (duplicate.length)
    issues.push({ code: 'MISSING_SALARY_PROFILE', message: `Trùng hồ sơ lương ngày ${listDates(duplicate)}` });
  if (currencies.size)
    issues.push({
      code: 'POLICY_INVALID',
      message: `Hồ sơ lương dùng tiền tệ ${[...currencies].join(', ')}; kỳ tính hiện tại yêu cầu VND, cần tách kỳ theo tiền tệ`,
    });
  // Ngày không ca không có hồ sơ: theo hồ sơ ngày trước (hoặc ngày sau nếu là đầu kỳ).
  let carry: SalaryProfileFact | null = null;
  for (const date of dates) {
    if (profileOf.get(date)) carry = profileOf.get(date)!;
    else if (!Number(dayByDate.get(date)?.scheduledMinutes || 0)) profileOf.set(date, carry);
  }
  carry = null;
  for (const date of [...dates].reverse()) {
    if (profileOf.get(date)) carry = profileOf.get(date)!;
    else if (!Number(dayByDate.get(date)?.scheduledMinutes || 0)) profileOf.set(date, carry);
  }

  // Chính sách: ngày có ca mà không có khoản nào, và xung đột cùng mức.
  const noPolicy: string[] = [];
  const conflicts = new Set<string>();
  for (const date of dates) {
    const index = policyIndexOf(date);
    const value = index >= 0 ? input.policySegments[index].value : null;
    if (Number(dayByDate.get(date)?.scheduledMinutes || 0) > 0 && (!value || !value.lines.length)) noPolicy.push(date);
  }
  for (const segment of input.policySegments) for (const conflict of segment.value.conflicts) conflicts.add(conflict);
  const anyLines = input.policySegments.some((segment) => segment.value.lines.length > 0);
  if (!anyLines)
    issues.push({ code: 'MISSING_POLICY', message: 'Không có chính sách lương hiệu lực trong kỳ' });
  else if (noPolicy.length)
    issues.push({ code: 'MISSING_POLICY', message: `Không có chính sách lương hiệu lực ngày ${listDates(noPolicy)}` });
  for (const conflict of conflicts) issues.push({ code: 'POLICY_CONFLICT', message: conflict });

  const split = splitPaySegments(
    dates.map((date) => {
      const index = policyIndexOf(date);
      const profile = profileOf.get(date) ?? null;
      return { date, key: `${index}|${profile?.id ?? ''}`, value: { index, profile } };
    }),
  );
  const segments: PolicyPaySegment[] = split.map((segment) => {
    const policy = segment.value.index >= 0 ? input.policySegments[segment.value.index].value : null;
    const inSegment = input.days.filter((d) => d.date >= segment.from && d.date <= segment.to);
    const sum = (pick: (d: PayrollTimesheetDay) => number) => round2(inSegment.reduce((n, d) => n + Number(pick(d) || 0), 0));
    return {
      from: segment.from,
      to: segment.to,
      lines: policy?.lines ?? [],
      excluded: policy?.excluded ?? [],
      positionName: policy?.positionName ?? null,
      unitName: policy?.unitName ?? null,
      salaryProfileId: segment.value.profile?.id ?? null,
      facts: {
        paidMinutes: sum((d) => d.paidMinutes),
        workdayUnits: sum((d) => d.workdayUnits),
        scheduledMinutes: sum((d) => d.scheduledMinutes),
        workedMinutes: sum((d) => d.workedMinutes),
        weightedOtMinutes: sum((d) => d.weightedOtMinutes),
        baseSalary: Number(segment.value.profile?.baseSalary ?? 0),
        otMinutes: sum((d) => d.otMinutes),
        otWeekdayMinutes: sum((d) => (otDayKind(d.status, d.kind) === 'WEEKDAY' ? d.otMinutes : 0)),
        otRestdayMinutes: sum((d) => (otDayKind(d.status, d.kind) === 'REST' ? d.otMinutes : 0)),
        otHolidayMinutes: sum((d) => (otDayKind(d.status, d.kind) === 'HOLIDAY' ? d.otMinutes : 0)),
        mealDays: sum((d) => mealDayFraction(d)),
      },
    };
  });
  return {
    segments,
    issues,
    weightedSalary: round2(weightedSalary),
    proratedSalary: round2(proratedSalary),
    salaryProfileIds: [...new Set(segments.map((s) => s.salaryProfileId).filter((id): id is string => Boolean(id)))],
  };
}
