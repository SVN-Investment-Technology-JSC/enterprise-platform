import { BadRequestException, ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  HOLIDAY_SERIES_YEARS_AHEAD,
  NOT_REPEATABLE_MESSAGE,
  REPEATABLE_HOLIDAY_KINDS,
  holidayInstanceRange,
  missingSeriesYears,
  spanDaysOf,
  splitIsoDate,
} from '../domain/holiday-series.js';
import { isoDate } from './hrm-time.js';
import { requireDate, requireUuid } from './hrm-validation.js';
import {
  assertWorkScheduleReady,
  cancelHoliday,
  createHoliday,
  guard,
  updateHoliday,
  validateScope,
  type HolidayInput,
  type HolidayUpdateInput,
  type ScheduleScope,
} from './hrm-work-schedule.js';
import { workScheduleTableExists } from './hrm-shift-resolution.js';
import { schemaReady } from '@enterprise-platform/adapter-database';

type Db = Pick<PoolClient, 'query'>;

export interface HolidaySeriesInput extends Omit<HolidayInput, 'seriesId'> {
  /** Lặp lại hằng năm theo dương lịch: tạo series và sinh sẵn các năm tới. */
  repeatYearly?: boolean;
}

export interface HolidaySeriesSkippedYear {
  seriesId: string;
  name: string;
  year: number;
  reason: string;
}

export interface EnsureHolidaySeriesResult {
  created: { seriesId: string; year: number; holidayId: string }[];
  skipped: HolidaySeriesSkippedYear[];
}

export interface HolidaySeriesOptions {
  /** Ngày hôm nay (YYYY-MM-DD) theo giờ Việt Nam; mặc định lấy từ đồng hồ hệ thống. */
  today?: string;
  /** Chỉ xử lý một series. */
  seriesId?: string;
}

const SKIP_ACTION = 'WORK_HOLIDAY_SERIES_YEAR_SKIPPED';

export function vietnamToday(now = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
}

export async function holidaySeriesTableExists(db: Db): Promise<boolean> {
  return schemaReady(db, `SELECT to_regclass('hrm_schema.company_holiday_series') IS NOT NULL AS ok`);
}

async function assertSeriesReady(db: Db) {
  if (!(await holidaySeriesTableExists(db)))
    throw new ConflictException({
      code: 'HRM_HOLIDAY_SERIES_NOT_MIGRATED',
      message: 'Ngày lễ lặp hằng năm chưa được khởi tạo cho tenant này; cần chạy migration HRM 0093 trước.',
    });
}

function badInput(message: string): never {
  throw new BadRequestException({ code: 'HRM_INVALID_INPUT', message });
}

function reasonOf(error: unknown): string {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    if (typeof body === 'string') return body;
    const message = (body as { message?: unknown } | null)?.message;
    if (typeof message === 'string') return message;
    if (Array.isArray(message)) return message.join('; ');
  }
  return error instanceof Error ? error.message : String(error);
}

async function lockTenantSchedule(db: Db, tenantId: string) {
  // Cùng khoá với createHoliday/cancelHoliday (giữ lại được trong cùng transaction).
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`hrm:work-schedule:${tenantId}`]);
}

async function seriesAudit(db: Db, tenantId: string, actorId: string | null, action: string, seriesId: string, detail: unknown) {
  await db.query(
    'INSERT INTO hrm_schema.audit_log (tenant_id,actor_id,action,entity_id,detail) VALUES ($1,$2,$3,$4,$5)',
    [tenantId, actorId, action, seriesId, JSON.stringify(detail)],
  );
}

/**
 * Tạo ngày lễ. Không bật `repeatYearly` thì đúng như createHoliday. Bật thì tạo series rồi sinh các dòng
 * company_holidays của năm đó và các năm tới (đến hết năm hiện tại + 2) bằng chính createHoliday.
 * Năm đầu lỗi (vd trùng đơn đã duyệt) thì cả thao tác thất bại; các năm sau lỗi thì bỏ qua và trả về cảnh báo.
 */
export async function createHolidayWithRepeat(db: Db, tenantId: string, actorId: string, input: HolidaySeriesInput, opts: HolidaySeriesOptions = {}) {
  const { repeatYearly, ...base } = input;
  if (!repeatYearly) return createHoliday(db, tenantId, actorId, base);

  await assertWorkScheduleReady(db, tenantId);
  await assertSeriesReady(db);
  await lockTenantSchedule(db, tenantId);
  if (!REPEATABLE_HOLIDAY_KINDS.includes(base.kind)) badInput(NOT_REPEATABLE_MESSAGE);
  const name = String(base.name ?? '').trim();
  if (!name || name.length > 180) badInput('Tên ngày lễ cần từ 1 đến 180 ký tự');
  if (!['OFF', 'SHIFT'].includes(base.treatment)) badInput('Cách xử lý phải là nghỉ hoặc vẫn bố trí ca');
  const from = requireDate(base.fromDate, 'fromDate');
  const to = requireDate(base.toDate, 'toDate');
  const span = guard(() => spanDaysOf(from, to));
  if (span > 60) badInput('Một đợt lễ tối đa 60 ngày');
  const start = splitIsoDate(from);
  if (start.year < 2000 || start.year > 2100) badInput('Năm của ngày lễ lặp lại phải từ 2000 đến 2100');
  const scope = validateScope(base.scope as ScheduleScope);
  if (!['COMPANY', 'UNIT', 'EMPLOYEES'].includes(scope.type)) badInput('Phạm vi ngày lễ không hợp lệ');
  const shiftId = base.treatment === 'SHIFT' ? requireUuid(base.shiftId, 'shiftId') : null;
  const paid = base.paid !== false;
  const note = base.note ?? null;

  const series = await db.query(
    `INSERT INTO hrm_schema.company_holiday_series
       (tenant_id, name, kind, start_month, start_day, span_days, scope_type, scope, treatment, shift_id, paid, note, start_year, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [tenantId, name, base.kind, start.month, start.day, span, scope.type, JSON.stringify(scope), base.treatment, shiftId, paid, note, start.year, actorId],
  );
  const seriesId = series.rows[0].id as string;

  // Năm đầu tiên là đúng ngày người dùng nhập, đi qua createHoliday như ngày lễ thường (lỗi thì dừng cả thao tác).
  const first = await createHoliday(db, tenantId, actorId, { ...base, name, seriesId });

  const today = opts.today ?? vietnamToday();
  const throughYear = Math.max(start.year, Number(today.slice(0, 4)) + HOLIDAY_SERIES_YEARS_AHEAD);
  const ensured = await ensureHolidaySeriesInstances(db, tenantId, actorId, throughYear, { seriesId, today });
  await seriesAudit(db, tenantId, actorId, 'WORK_HOLIDAY_SERIES_CREATED', seriesId, {
    name,
    kind: base.kind,
    startMonth: start.month,
    startDay: start.day,
    spanDays: span,
    startYear: start.year,
    throughYear,
    createdYears: ensured.created.map((c) => c.year),
    skipped: ensured.skipped.map((s) => ({ year: s.year, reason: s.reason })),
  });
  return {
    ...first,
    seriesId,
    repeatYearly: true,
    repeatYears: [start.year, ...ensured.created.map((c) => c.year)],
    repeatSkipped: ensured.skipped.map((s) => ({ year: s.year, reason: s.reason })),
  };
}

/**
 * Sinh các năm còn thiếu của mọi ngày lễ lặp hằng năm đang bật, đến hết `throughYear`. Chịu chạy lại: một năm đã có
 * dòng company_holidays của series (kể cả dòng đã huỷ) thì không sinh lại. Năm đã qua (trước năm hiện tại) không sinh bù để
 * khỏi ghi đè lịch cũ. Năm lỗi (vd trùng đơn đã duyệt, kỳ công đã khoá) được bỏ qua và ghi nhật ký; lần chạy sau thử lại.
 */
export async function ensureHolidaySeriesInstances(
  db: Db,
  tenantId: string,
  actorId: string | null,
  throughYear: number,
  opts: HolidaySeriesOptions = {},
): Promise<EnsureHolidaySeriesResult> {
  const result: EnsureHolidaySeriesResult = { created: [], skipped: [] };
  if (!(await holidaySeriesTableExists(db)) || !(await workScheduleTableExists(db, tenantId))) return result;
  await lockTenantSchedule(db, tenantId);
  const currentYear = Number((opts.today ?? vietnamToday()).slice(0, 4));
  const list = await db.query(
    `SELECT * FROM hrm_schema.company_holiday_series
      WHERE tenant_id = $1 AND status = 'ACTIVE' AND ($2::uuid IS NULL OR id = $2::uuid) ORDER BY created_at, id`,
    [tenantId, opts.seriesId ?? null],
  );
  for (const s of list.rows) {
    const seriesId = s.id as string;
    const actor = actorId ?? (s.created_by as string | null);
    const have = await db.query(
      `SELECT DISTINCT EXTRACT(YEAR FROM from_date)::int AS y FROM hrm_schema.company_holidays WHERE tenant_id = $1 AND series_id = $2`,
      [tenantId, seriesId],
    );
    const years = missingSeriesYears(Math.max(Number(s.start_year), currentYear), throughYear, have.rows.map((r) => r.y as number));
    for (const year of years) {
      const skip = async (reason: string) => {
        result.skipped.push({ seriesId, name: s.name as string, year, reason });
        // Cùng một lý do của cùng năm chỉ ghi một lần, để tác vụ nền chạy hằng ngày không đầy nhật ký.
        const seen = await db.query(
          `SELECT 1 FROM hrm_schema.audit_log WHERE tenant_id = $1 AND action = $2 AND entity_id = $3 AND detail->>'year' = $4 AND detail->>'reason' = $5 LIMIT 1`,
          [tenantId, SKIP_ACTION, seriesId, String(year), reason],
        );
        if (!seen.rowCount) await seriesAudit(db, tenantId, actor, SKIP_ACTION, seriesId, { name: s.name, year, reason });
      };
      if (!actor) {
        await skip('Ngày lễ lặp lại chưa có người tạo để ghi nhận thao tác');
        continue;
      }
      let range: { fromDate: string; toDate: string };
      try {
        range = holidayInstanceRange(Number(s.start_month), Number(s.start_day), Number(s.span_days), year);
      } catch (error) {
        await skip(reasonOf(error));
        continue;
      }
      await db.query('SAVEPOINT hrm_holiday_series_year');
      try {
        const created = await createHoliday(db, tenantId, actor, {
          name: s.name as string,
          kind: s.kind,
          fromDate: range.fromDate,
          toDate: range.toDate,
          scope: s.scope,
          treatment: s.treatment,
          shiftId: (s.shift_id as string | null) ?? null,
          paid: s.paid as boolean,
          note: (s.note as string | null) ?? null,
          seriesId,
        });
        await db.query('RELEASE SAVEPOINT hrm_holiday_series_year');
        result.created.push({ seriesId, year, holidayId: created.id });
      } catch (error) {
        await db.query('ROLLBACK TO SAVEPOINT hrm_holiday_series_year');
        await db.query('RELEASE SAVEPOINT hrm_holiday_series_year');
        await skip(reasonOf(error));
      }
    }
  }
  return result;
}

/**
 * Dừng lặp: đặt series thành STOPPED và huỷ các dòng có ngày bắt đầu sau hôm nay (qua cancelHoliday). Giữ các năm đã
 * qua và năm đang diễn ra.
 */
export async function stopHolidaySeries(db: Db, tenantId: string, actorId: string, seriesId: string, opts: HolidaySeriesOptions = {}) {
  await assertWorkScheduleReady(db, tenantId);
  await assertSeriesReady(db);
  await lockTenantSchedule(db, tenantId);
  requireUuid(seriesId, 'id');
  const found = await db.query(`SELECT * FROM hrm_schema.company_holiday_series WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, seriesId]);
  const series = found.rows[0];
  if (!series) throw new NotFoundException('Không tìm thấy ngày lễ lặp hằng năm');
  if (series.status === 'STOPPED') throw new ConflictException('Ngày lễ này đã dừng lặp trước đó');
  const today = opts.today ?? vietnamToday();
  const future = await db.query(
    `SELECT id, from_date FROM hrm_schema.company_holidays
      WHERE tenant_id = $1 AND series_id = $2 AND status = 'ACTIVE' AND from_date > $3::date ORDER BY from_date`,
    [tenantId, seriesId, today],
  );
  const cancelled: { id: string; fromDate: string }[] = [];
  for (const row of future.rows) {
    await cancelHoliday(db, tenantId, actorId, row.id as string, `Dừng lặp hằng năm: ${series.name}`);
    cancelled.push({ id: row.id as string, fromDate: isoDate(row.from_date) });
  }
  await db.query(`UPDATE hrm_schema.company_holiday_series SET status = 'STOPPED', stopped_at = now(), updated_at = now() WHERE tenant_id = $1 AND id = $2`, [tenantId, seriesId]);
  await seriesAudit(db, tenantId, actorId, 'WORK_HOLIDAY_SERIES_STOPPED', seriesId, {
    name: series.name,
    cancelledCount: cancelled.length,
    cancelledFrom: cancelled.map((c) => c.fromDate),
  });
  return { id: seriesId, cancelledCount: cancelled.length, cancelled };
}

/**
 * Biến một ngày lễ tạo tay thành ngày lễ lặp hằng năm: sửa dòng (nếu có đổi), tạo series theo nội dung mới của dòng, gắn dòng vào
 * series rồi sinh các năm tới (đến hết năm hiện tại + 2) bằng đúng luồng tạo ngày lễ. Năm sau vướng đơn đã duyệt hoặc kỳ công
 * đã khoá thì bỏ qua kèm lý do; lỗi ở chính dòng này là lỗi cả thao tác.
 */
async function convertHolidayToSeries(db: Db, tenantId: string, actorId: string, holidayId: string, base: HolidayUpdateInput) {
  await assertWorkScheduleReady(db, tenantId);
  await assertSeriesReady(db);
  await lockTenantSchedule(db, tenantId);
  requireUuid(holidayId, 'id');
  const found = await db.query(`SELECT series_id, status FROM hrm_schema.company_holidays WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, holidayId]);
  const row = found.rows[0];
  if (!row) throw new NotFoundException('Không tìm thấy ngày lễ');
  if (row.status !== 'ACTIVE') throw new ConflictException('Ngày lễ đã huỷ nên không bật lặp hằng năm được');
  if (row.series_id) badInput('Ngày lễ này đã thuộc nhóm lặp hằng năm');
  if (!REPEATABLE_HOLIDAY_KINDS.includes(base.kind)) badInput(NOT_REPEATABLE_MESSAGE);

  const first = await updateHoliday(db, tenantId, actorId, holidayId, base);
  const from = requireDate(base.fromDate, 'fromDate');
  const to = requireDate(base.toDate, 'toDate');
  const start = splitIsoDate(from);
  if (start.year < 2000 || start.year > 2100) badInput('Năm của ngày lễ lặp lại phải từ 2000 đến 2100');
  const span = guard(() => spanDaysOf(from, to));
  const name = String(base.name).trim();
  const scope = validateScope(base.scope as ScheduleScope);
  const shiftId = base.treatment === 'SHIFT' ? requireUuid(base.shiftId, 'shiftId') : null;
  const paid = base.paid !== false;
  const note = base.note?.toString().trim() || null;
  const series = await db.query(
    `INSERT INTO hrm_schema.company_holiday_series
       (tenant_id, name, kind, start_month, start_day, span_days, scope_type, scope, treatment, shift_id, paid, note, start_year, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [tenantId, name, base.kind, start.month, start.day, span, scope.type, JSON.stringify(scope), base.treatment, shiftId, paid, note, start.year, actorId],
  );
  const seriesId = series.rows[0].id as string;
  await db.query(`UPDATE hrm_schema.company_holidays SET series_id = $3 WHERE tenant_id = $1 AND id = $2`, [tenantId, holidayId, seriesId]);

  const today = vietnamToday();
  const throughYear = Math.max(start.year, Number(today.slice(0, 4)) + HOLIDAY_SERIES_YEARS_AHEAD);
  const ensured = await ensureHolidaySeriesInstances(db, tenantId, actorId, throughYear, { seriesId, today });
  await seriesAudit(db, tenantId, actorId, 'WORK_HOLIDAY_SERIES_CREATED', seriesId, {
    name,
    kind: base.kind,
    startMonth: start.month,
    startDay: start.day,
    spanDays: span,
    startYear: start.year,
    throughYear,
    fromHolidayId: holidayId,
    createdYears: ensured.created.map((c) => c.year),
    skipped: ensured.skipped.map((s) => ({ year: s.year, reason: s.reason })),
  });
  return {
    ...first,
    seriesId,
    repeatYearly: true,
    repeatYears: [start.year, ...ensured.created.map((c) => c.year)],
    repeatSkipped: ensured.skipped.map((s) => ({ year: s.year, reason: s.reason })),
  };
}

export interface HolidaySeriesUpdateInput extends HolidayUpdateInput {
  /** Áp dụng nội dung mới cho các năm sau của ngày lễ lặp (chỉ khi dòng thuộc series đang lặp). */
  applyToFollowingYears?: boolean;
  /**
   * Chuyển ngày lễ tạo tay (chưa thuộc ngày lễ lặp) thành ngày lễ lặp hằng năm: sửa nội dung dòng này rồi tạo series từ chính
   * dòng này và sinh các năm tới như lúc tạo mới.
   */
  repeatYearly?: boolean;
}

/**
 * Sửa một ngày lễ. Mặc định chỉ sửa đúng dòng đó (một năm của series vẫn giữ series_id nên không bị sinh lại).
 * Bật `applyToFollowingYears` (series đang lặp, loại cho phép lặp) thì cập nhật luôn khuôn của series và các năm sau
 * đang áp dụng: năm nào vướng (kỳ công đã khoá, đơn đã duyệt...) được bỏ qua kèm lý do, năm đó giữ nguyên như cũ.
 * Năm được sửa trực tiếp thì lỗi là lỗi cả thao tác.
 */
export async function updateHolidayWithSeries(db: Db, tenantId: string, actorId: string, holidayId: string, input: HolidaySeriesUpdateInput) {
  const { applyToFollowingYears, repeatYearly, ...base } = input;
  if (repeatYearly) return convertHolidayToSeries(db, tenantId, actorId, holidayId, base);
  if (!applyToFollowingYears) return updateHoliday(db, tenantId, actorId, holidayId, base);

  await assertWorkScheduleReady(db, tenantId);
  await assertSeriesReady(db);
  await lockTenantSchedule(db, tenantId);
  requireUuid(holidayId, 'id');
  const found = await db.query(`SELECT series_id, status FROM hrm_schema.company_holidays WHERE tenant_id = $1 AND id = $2`, [tenantId, holidayId]);
  const row = found.rows[0];
  if (!row) throw new NotFoundException('Không tìm thấy ngày lễ');
  if (!row.series_id) badInput('Ngày lễ này không thuộc nhóm lặp hằng năm nên không có các năm sau để áp dụng');
  const seriesId = row.series_id as string;
  const seriesFound = await db.query(`SELECT * FROM hrm_schema.company_holiday_series WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, seriesId]);
  const series = seriesFound.rows[0];
  if (!series) throw new NotFoundException('Không tìm thấy ngày lễ lặp hằng năm');
  if (series.status !== 'ACTIVE')
    throw new ConflictException({ code: 'HRM_HOLIDAY_SERIES_STOPPED', message: 'Ngày lễ này đã dừng lặp nên không có các năm sau để áp dụng.' });
  if (!REPEATABLE_HOLIDAY_KINDS.includes(base.kind)) badInput(NOT_REPEATABLE_MESSAGE);

  const first = await updateHoliday(db, tenantId, actorId, holidayId, base);
  const from = requireDate(base.fromDate, 'fromDate');
  const to = requireDate(base.toDate, 'toDate');
  const start = splitIsoDate(from);
  const span = spanDaysOf(from, to);
  const name = String(base.name).trim();
  const scope = validateScope(base.scope as ScheduleScope);
  const shiftId = base.treatment === 'SHIFT' ? requireUuid(base.shiftId, 'shiftId') : null;
  const paid = base.paid !== false;
  const note = base.note?.toString().trim() || null;
  await db.query(
    `UPDATE hrm_schema.company_holiday_series
        SET name = $3, kind = $4, start_month = $5, start_day = $6, span_days = $7, scope_type = $8, scope = $9, treatment = $10,
            shift_id = $11, paid = $12, note = $13, updated_at = now()
      WHERE tenant_id = $1 AND id = $2`,
    [tenantId, seriesId, name, base.kind, start.month, start.day, span, scope.type, JSON.stringify(scope), base.treatment, shiftId, paid, note],
  );

  const following = await db.query(
    `SELECT id, EXTRACT(YEAR FROM from_date)::int AS y FROM hrm_schema.company_holidays
      WHERE tenant_id = $1 AND series_id = $2 AND status = 'ACTIVE' AND id <> $3 AND EXTRACT(YEAR FROM from_date) > $4 ORDER BY from_date`,
    [tenantId, seriesId, holidayId, start.year],
  );
  const updatedYears: number[] = [];
  const skipped: { year: number; reason: string }[] = [];
  for (const r of following.rows) {
    const year = r.y as number;
    try {
      const range = holidayInstanceRange(start.month, start.day, span, year);
      await db.query('SAVEPOINT hrm_holiday_series_edit_year');
      try {
        await updateHoliday(db, tenantId, actorId, r.id as string, {
          ...base,
          expectedUpdatedAt: null,
          fromDate: range.fromDate,
          toDate: range.toDate,
        });
        await db.query('RELEASE SAVEPOINT hrm_holiday_series_edit_year');
        updatedYears.push(year);
      } catch (error) {
        await db.query('ROLLBACK TO SAVEPOINT hrm_holiday_series_edit_year');
        await db.query('RELEASE SAVEPOINT hrm_holiday_series_edit_year');
        throw error;
      }
    } catch (error) {
      skipped.push({ year, reason: reasonOf(error) });
    }
  }
  await seriesAudit(db, tenantId, actorId, 'WORK_HOLIDAY_SERIES_UPDATED', seriesId, {
    name,
    kind: base.kind,
    startMonth: start.month,
    startDay: start.day,
    spanDays: span,
    editedHolidayId: holidayId,
    updatedYears,
    skipped,
  });
  return { ...first, seriesId, followingYears: updatedYears, followingSkipped: skipped };
}
