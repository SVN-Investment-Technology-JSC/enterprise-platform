import type { Pool } from 'pg';
import {
  calendarReminderSchedule,
  procedureSlaSchedules,
  resolveProcedureAssigneeUserIds,
  type NotificationScheduleCandidate,
} from '@enterprise-platform/module-notifications';
import { expandOccurrences, parseRecurrenceRule } from '@enterprise-platform/module-workspace';

interface DeadlineRow {
  id: string; title: string; due_at: Date;
  assignee_id?: string; created_by?: string; code?: string | null;
}
type DeadlineModule = 'maintenance' | 'crm' | 'correspondence';
/** Đối tượng có hạn của từng phân hệ: phần giữa của loại sự kiện và tên trường id trong payload. */
const DEADLINE_SUBJECTS: Readonly<Record<DeadlineModule, { subject: string; idField: string }>> = {
  maintenance: { subject: 'occurrence', idField: 'occurrenceId' },
  crm: { subject: 'activity', idField: 'activityId' },
  correspondence: { subject: 'letter', idField: 'letterId' },
};
/** Nhắc trước hạn mặc định của Bảo trì và Công văn. */
const DEFAULT_DUE_SOON_MINUTES = 24 * 60;
/** Nhắc hoạt động Bán hàng trước hạn mặc định, khi `crm_schema.settings` chưa có khoá `activity.reminder`. */
export const CRM_ACTIVITY_REMINDER_DEFAULT_MINUTES = 30;
/** Báo hợp đồng sắp hết hạn trước mặc định, khi `crm_schema.settings` chưa có khoá `contract.expiring` (CON-06). */
export const CRM_CONTRACT_EXPIRING_DEFAULT_DAYS = 30;
interface CrmContractRow { id: string; code: string; title: string; valid_to: string; owner_user_id: string; days_left: number }
interface CrmActivityRow {
  id: string; subject: string; due_at: Date; assignee_user_id: string;
  customer_id: string | null; opportunity_id: string | null;
}
interface DailyWorkRow {
  user_id: string; day: string; scheduled_for: Date; due_today: number; overdue: number; titles: string[];
}
interface CorrespondenceLetterRow {
  id: string; incoming_no: string; subject: string; due_at: Date; stage: string;
  step_user_ids: string[] | null; received_by: string; author_user_id: string | null;
  pending_unit_ids: string[] | null; pending_handler_ids: string[] | null;
}
interface CalendarRow {
  id: string; series_id: string; project_id?: string; title: string; start_at: Date; end_at: Date;
  timezone: string; recurrence_rule: string | null; recurrence_until: Date | null;
  recurrence_count: number | null; participant_user_ids: string[];
}
interface ProcedureSnapshot {
  id: string; title: string; currentStepId?: string;
  steps: { id: string; name?: string; slaDueAt?: string; currentRoleStage?: string;
    assignments: { subjectType: string; subjectId: string; role: string }[];
    resolutions?: { resolvedTo: { subjectType: string; subjectId: string } }[] }[];
}

export class PostgresNotificationScheduleSource {
  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly timezone = 'Asia/Ho_Chi_Minh',
    /** Sơ đồ tổ chức của tenant, để giải bước giao cho đơn vị/chức danh thành người nhận SLA. */
    private readonly organization?: () => Promise<unknown>,
  ) {}
  async candidates(now: Date): Promise<readonly NotificationScheduleCandidate[]> {
    const tables = await this.pool.query<{
      workspace: boolean; calendar: boolean; procedure: boolean; maintenance: boolean; inventory: boolean; crm: boolean;
      crm_contracts?: boolean; correspondence?: boolean;
    }>(`SELECT to_regclass('workspace_schema.standalone_tasks') IS NOT NULL AS workspace,
               to_regclass('workspace_schema.calendar_event_exceptions') IS NOT NULL AS calendar,
               to_regclass('procedure_schema.instances') IS NOT NULL AS procedure,
               to_regclass('maintenance_schema.occurrences') IS NOT NULL AS maintenance,
               to_regclass('inventory_schema.reservations') IS NOT NULL AS inventory,
               to_regclass('crm_schema.activities') IS NOT NULL AS crm,
               to_regclass('crm_schema.contract_payment_terms') IS NOT NULL AS crm_contracts,
               to_regclass('correspondence_schema.letters') IS NOT NULL AS correspondence`);
    const installed = tables.rows[0];
    const candidates: NotificationScheduleCandidate[] = [];
    /**
     * Hai lời nhắc cho một đối tượng có hạn: trước hạn `dueSoonMinutes` phút và đúng lúc hạn. Lịch được khử trùng
     * theo (khoá, người, thời điểm) nên dời hạn sinh lời nhắc mới theo hạn mới, lời nhắc cũ không gửi lại.
     */
    const deadlines = (
      module: DeadlineModule, row: DeadlineRow, users: readonly string[],
      dueSoonMinutes = DEFAULT_DUE_SOON_MINUTES, extra: Readonly<Record<string, unknown>> = {},
    ) => {
      const { subject, idField } = DEADLINE_SUBJECTS[module];
      for (const userId of [...new Set(users)]) {
        for (const kind of ['due-soon', 'overdue'] as const) {
          candidates.push({
            scheduleKey: `${module}:${subject}:${row.id}:${kind}`,
            eventType: `${module}.${subject}.${kind}`, aggregateType: `${module}-${subject}`,
            aggregateId: row.id, userId,
            scheduledFor: new Date(row.due_at.getTime() - (kind === 'due-soon' ? dueSoonMinutes * 60_000 : 0)).toISOString(),
            payload: { [idField]: row.id,
              title: row.title, ...(row.code ? { code: row.code } : {}), ...extra,
              dueAt: row.due_at.toISOString(), assigneeUserId: userId },
          });
        }
      }
    };
    if (installed.workspace) {
      // Mỗi người một tin mỗi sáng (7:30, không gửi bù sau 9:00), chỉ khi hôm nay có việc đến hạn hoặc có việc vừa quá hạn
      // hôm qua. Việc của một người tính như trang "Công việc của tôi": phụ trách hoặc cùng làm.
      const rows = await this.pool.query<DailyWorkRow>(
        `WITH day AS (SELECT ($1::timestamptz AT TIME ZONE $2)::date AS d),
              due AS (
                SELECT w.title, w.planned_end AS due_on, who.user_id
                  FROM workspace_schema.work_items w
                  JOIN workspace_schema.projects p ON p.id = w.project_id AND p.status <> 'cancelled' AND p.archived_at IS NULL AND p.deleted_at IS NULL
                 CROSS JOIN LATERAL (
                       SELECT w.assignee_user_id AS user_id
                        UNION
                       SELECT wp.user_id FROM workspace_schema.work_item_participants wp WHERE wp.work_item_id = w.id) who
                 WHERE w.status NOT IN ('done','cancelled') AND w.planned_end <= (SELECT d FROM day)
                UNION ALL
                SELECT t.title, t.due_date, who.user_id
                  FROM workspace_schema.standalone_tasks t
                 CROSS JOIN LATERAL (
                       SELECT t.assignee_user_id AS user_id
                        UNION
                       SELECT m.user_id FROM workspace_schema.standalone_task_members m WHERE m.task_id = t.id AND m.role = 'participant') who
                 WHERE t.status NOT IN ('done','cancelled') AND t.due_date <= (SELECT d FROM day))
         SELECT user_id, d::text AS day, (d + time '07:30') AT TIME ZONE $2 AS scheduled_for,
                count(*) FILTER (WHERE due_on = d)::int AS due_today,
                count(*) FILTER (WHERE due_on < d)::int AS overdue,
                (array_agg(title ORDER BY due_on DESC, title))[1:3] AS titles
           FROM due CROSS JOIN day
          WHERE user_id IS NOT NULL
            AND ($1::timestamptz AT TIME ZONE $2)::time BETWEEN time '07:30' AND time '09:00'
          GROUP BY user_id, d HAVING max(due_on) >= d - 1`, [now, this.timezone]);
      for (const row of rows.rows) candidates.push({
        scheduleKey: 'workspace:work-item:daily', eventType: 'workspace.work-item.daily',
        aggregateType: 'workspace-work-item', aggregateId: row.user_id, userId: row.user_id,
        scheduledFor: row.scheduled_for.toISOString(),
        payload: { assigneeUserId: row.user_id, day: row.day, dueToday: row.due_today, overdue: row.overdue, titles: row.titles },
      });
    }
    if (installed.calendar) {
      const events = await this.pool.query<CalendarRow>(
        `SELECT event.*, ARRAY(SELECT participant.user_id::text
                   FROM workspace_schema.calendar_event_participants participant
                  WHERE participant.event_id = event.id AND response_status <> 'declined') AS participant_user_ids
           FROM workspace_schema.calendar_events event
          WHERE event.status = 'scheduled' AND event.start_at <= $1::timestamptz + interval '15 minutes'
            AND (event.end_at >= $1 OR event.recurrence_until >= $1 OR event.recurrence_count IS NOT NULL)`, [now]);
      const exceptions = await this.pool.query<{ series_id: string; occurrence_date: string }>(
        `SELECT series_id, occurrence_date::text FROM workspace_schema.calendar_event_exceptions
          WHERE occurrence_date BETWEEN $1::date - 2 AND $1::date + 2`, [now]);
      const excluded = new Set(exceptions.rows.map((row) => `${row.series_id}:${row.occurrence_date}`));
      for (const event of events.rows) {
        const occurrences = expandOccurrences({ startAt: event.start_at, endAt: event.end_at,
          timezone: event.timezone, rule: event.recurrence_rule ? parseRecurrenceRule(event.recurrence_rule, Boolean(event.recurrence_until || event.recurrence_count)) : undefined,
          until: event.recurrence_until, count: event.recurrence_count }, now, new Date(now.getTime() + 15 * 60_000));
        for (const occurrence of occurrences) {
          if (occurrence.startAt < now || excluded.has(`${event.series_id}:${occurrence.occurrenceDate}`)) continue;
          for (const userId of event.participant_user_ids) {
            candidates.push(calendarReminderSchedule({ eventId: event.id, projectId: event.project_id, userId, title: event.title,
              startAt: occurrence.startAt.toISOString(), timezone: event.timezone }));
          }
        }
      }
    }
    if (installed.procedure) {
      let organizationOnce: Promise<unknown> | undefined;
      const instances = await this.pool.query<{ snapshot: ProcedureSnapshot }>(
        // Hồ sơ lịch sử chuyển từ 1Office (`PROCEDURE_HISTORY_SOURCE_TYPE`) chỉ để xem, kể cả hồ sơ còn đang xử lý bên
        // 1Office: không nhắc hạn trên ERP.
        `SELECT snapshot FROM procedure_schema.instances
          WHERE status = 'running' AND source_type IS DISTINCT FROM 'oneoffice_history'`);
      for (const { snapshot } of instances.rows) {
        const step = snapshot.steps.find((item) => item.id === snapshot.currentStepId);
        if (!step?.slaDueAt) continue;
        const current = step.assignments.filter((item) => !step.currentRoleStage || item.role === step.currentRoleStage);
        const orgAssignments = current.filter((item) => item.subjectType !== 'user' && item.role !== 'S');
        // Chỉ tải sơ đồ tổ chức khi có bước thật sự giao cho đơn vị/chức danh.
        let organizational: string[] = [];
        if (orgAssignments.length > 0 && this.organization) {
          try {
            organizational = resolveProcedureAssigneeUserIds(orgAssignments, await (organizationOnce ??= this.organization()));
          } catch {
            // Tenant Core chập chờn: bỏ qua người nhận theo đơn vị ở lần quét này, lần sau thử lại. Không được
            // làm hỏng nhắc hạn của các module khác; phát nhắc là idempotent theo khoá lịch. Lời hứa lỗi được giữ
            // trong lần quét này nên không gọi lại Tenant Core cho từng hồ sơ.
          }
        }
        const users = [...new Set([
          ...current.filter((item) => item.subjectType === 'user').map((item) => item.subjectId),
          ...(step.resolutions ?? []).filter((item) => item.resolvedTo.subjectType === 'user').map((item) => item.resolvedTo.subjectId),
          ...organizational,
        ])];
        candidates.push(...procedureSlaSchedules({ instanceId: snapshot.id, stepInstanceId: step.id, stepName: step.name,
          title: snapshot.title, dueAt: step.slaDueAt, recipientUserIds: users }));
      }
    }
    if (installed.maintenance) {
      const occurrences = await this.pool.query<DeadlineRow>(
        `SELECT occurrence.id, occurrence.code, COALESCE(occurrence.title, schedule.title, 'Bảo trì') AS title,
                occurrence.due_at, occurrence.assignee_id, occurrence.created_by
           FROM maintenance_schema.occurrences occurrence
           LEFT JOIN maintenance_schema.schedules schedule ON schedule.id = occurrence.schedule_id
          WHERE occurrence.status NOT IN ('completed','failed','blocked')
            AND occurrence.due_at BETWEEN $1::timestamptz - interval '90 days' AND $1::timestamptz + interval '1 day'`, [now]);
      for (const row of occurrences.rows) deadlines('maintenance', row, [row.assignee_id, row.created_by].filter((id): id is string => Boolean(id)));
    }
    if (installed.inventory) {
      const reservations = await this.pool.query<{ id: string; reservation_code: string; expires_at: Date; created_by: string }>(
        `SELECT id, reservation_code, expires_at, created_by FROM inventory_schema.reservations
          WHERE status IN ('PENDING','RESERVED','PARTIALLY_ISSUED')
            AND expires_at BETWEEN $1::timestamptz AND $1::timestamptz + interval '1 day'`, [now]);
      for (const row of reservations.rows) candidates.push({
        scheduleKey: `inventory:reservation:${row.id}:expiring`, eventType: 'inventory.reservation.expiring',
        aggregateType: 'inventory-reservation', aggregateId: row.id, userId: row.created_by,
        scheduledFor: new Date(row.expires_at.getTime() - 24 * 60 * 60_000).toISOString(),
        payload: { sourceId: row.id, sourceType: 'inventory_reservation', summary: `Giữ chỗ ${row.reservation_code} sắp hết hạn.` },
      });
    }
    if (installed.crm) {
      // Cấu hình nhắc trước hạn của tenant (`crm_schema.settings`, khoá `activity.reminder`); thiếu hay hỏng thì 30 phút.
      const setting = await this.pool.query<{ value: unknown }>(
        `SELECT value FROM crm_schema.settings WHERE key = 'activity.reminder'`);
      const leadMinutes = crmReminderMinutes(setting.rows[0]?.value);
      const activities = await this.pool.query<CrmActivityRow>(
        `SELECT id, subject, due_at, assignee_user_id, customer_id, opportunity_id
           FROM crm_schema.activities
          WHERE status = 'OPEN' AND due_at IS NOT NULL
            AND due_at BETWEEN $1::timestamptz - interval '90 days'
                           AND $1::timestamptz + make_interval(mins => $2::int)`, [now, leadMinutes]);
      for (const row of activities.rows) {
        deadlines('crm', { id: row.id, title: row.subject, due_at: row.due_at }, [row.assignee_user_id], leadMinutes, {
          ...(row.customer_id ? { customerId: row.customer_id } : {}),
          ...(row.opportunity_id ? { opportunityId: row.opportunity_id } : {}),
        });
      }
    }
    if (installed.crm_contracts) {
      // Hợp đồng Hiệu lực hết hạn trong N ngày tới (cấu hình `contract.expiring`, mặc định 30): báo người phụ trách
      // từ đầu ngày (giờ Việt Nam) còn đúng N ngày. Khoá lịch gồm ngày kết thúc nên gia hạn thì báo lại theo hạn mới.
      const setting = await this.pool.query<{ value: unknown }>(
        `SELECT value FROM crm_schema.settings WHERE key = 'contract.expiring'`);
      const days = crmContractExpiringDays(setting.rows[0]?.value);
      const contracts = await this.pool.query<CrmContractRow>(
        `SELECT id, code, title, valid_to::text AS valid_to, owner_user_id,
                (valid_to - ($1::timestamptz AT TIME ZONE $3)::date)::int AS days_left
           FROM crm_schema.contracts
          WHERE status = 'ACTIVE' AND valid_to IS NOT NULL
            AND valid_to BETWEEN ($1::timestamptz AT TIME ZONE $3)::date
                             AND ($1::timestamptz AT TIME ZONE $3)::date + $2::int`, [now, days, this.timezone]);
      for (const row of contracts.rows) {
        const notifyFrom = new Date(Date.parse(`${row.valid_to}T00:00:00+07:00`) - days * 24 * 60 * 60_000);
        candidates.push({
          scheduleKey: `crm:contract:${row.id}:expiring:${row.valid_to}`, eventType: 'crm.contract.expiring',
          aggregateType: 'crm-contract', aggregateId: row.id, userId: row.owner_user_id,
          scheduledFor: notifyFrom.toISOString(),
          payload: {
            contractId: row.id, contractCode: row.code, endDate: row.valid_to, ownerUserId: row.owner_user_id,
            daysLeft: row.days_left,
            summary: `Hợp đồng ${row.code} (${row.title}) hết hạn ngày ${row.valid_to.split('-').reverse().join('/')}, còn ${row.days_left} ngày.`,
            deepLink: `/modules/crm#contracts/${encodeURIComponent(row.id)}`,
          },
        });
      }
    }
    if (installed.correspondence) {
      // Hạn xử lý công văn (hết ngày `due_on`, giờ Việt Nam). Nhắc người đang phải làm ở bước hiện tại: người được giao
      // bước duyệt đang chạy (theo quy trình cấu hình); khi phòng ban đang xử lý thì người xử lý được phân công, phòng chưa
      // phân công thì người phụ trách phòng; người soạn khi công văn đi đang soạn; văn thư tiếp nhận ở các bước còn lại.
      const letters = await this.pool.query<CorrespondenceLetterRow>(
        `SELECT l.id, COALESCE(l.outgoing_no, l.incoming_no) AS incoming_no, l.subject, l.stage, l.received_by, l.author_user_id,
                (SELECT s.assignee_user_ids::text[] FROM correspondence_schema.letter_steps s
                  WHERE s.letter_id = l.id AND s.status = 'active') AS step_user_ids,
                -- Bước đang chạy (duyệt, phòng ban xử lý, văn thư kiểm tra) có số ngày riêng thì nhắc theo hạn của bước,
                -- không thì theo hạn của công văn.
                COALESCE(step.due_at, (l.due_on + 1)::timestamp AT TIME ZONE $2) AS due_at,
                ARRAY(SELECT a.unit_id::text FROM correspondence_schema.assignments a
                       WHERE a.letter_id = l.id AND a.status = 'pending' AND a.role <> 'info' AND a.handler_user_id IS NULL) AS pending_unit_ids,
                ARRAY(SELECT a.handler_user_id::text FROM correspondence_schema.assignments a
                       WHERE a.letter_id = l.id AND a.status = 'pending' AND a.role <> 'info' AND a.handler_user_id IS NOT NULL) AS pending_handler_ids
           FROM correspondence_schema.letters l
           LEFT JOIN LATERAL (
                SELECT s.activated_at + make_interval(days => s.due_days) AS due_at
                  FROM correspondence_schema.letter_steps s
                 WHERE s.letter_id = l.id AND s.status = 'active' AND s.due_days IS NOT NULL AND s.activated_at IS NOT NULL
           ) step ON l.stage IN ('reviewing', 'processing', 'checking')
          WHERE l.stage IN ('received','registered','directing','processing','reviewing','closing','drafting','checking','publishing')
            AND (l.due_on BETWEEN ($1::timestamptz AT TIME ZONE $2)::date - 90
                              AND ($1::timestamptz AT TIME ZONE $2)::date + 1
                 OR step.due_at BETWEEN $1::timestamptz - interval '90 days' AND $1::timestamptz + interval '1 day')`, [now, this.timezone]);
      let organizationOnce: Promise<unknown> | undefined;
      for (const row of letters.rows) {
        let users: string[] = [row.received_by];
        // Bước duyệt: người được giao; bước văn thư kiểm tra: người làm văn thư được chỉ định (nếu có).
        if ((row.stage === 'directing' || row.stage === 'reviewing' || row.stage === 'checking') && row.step_user_ids?.length) users = row.step_user_ids;
        if (row.stage === 'drafting' && row.author_user_id) users = [row.author_user_id];
        if (row.stage === 'processing') {
          const handlers = row.pending_handler_ids ?? [];
          let heads: string[] = [];
          if (row.pending_unit_ids?.length && this.organization) {
            try {
              heads = resolveProcedureAssigneeUserIds(
                row.pending_unit_ids.map((unitId) => ({ subjectType: 'organization_unit', subjectId: unitId, role: 'E' })),
                await (organizationOnce ??= this.organization()),
              );
            } catch {
              // Tenant Core chập chờn: lần quét này nhắc người khác, lần sau thử lại theo phòng ban.
            }
          }
          const resolved = [...new Set([...handlers, ...heads])];
          if (resolved.length > 0) users = resolved;
        }
        deadlines('correspondence', { id: row.id, title: row.subject, code: row.incoming_no, due_at: row.due_at }, users,
          DEFAULT_DUE_SOON_MINUTES, {});
      }
    }
    return candidates;
  }
}

/** Số ngày báo trước khi hợp đồng hết hạn từ giá trị cấu hình `{ days }`; không hợp lệ thì mặc định. */
export function crmContractExpiringDays(value: unknown): number {
  const days = Number((value as { days?: unknown } | null | undefined)?.days);
  return Number.isInteger(days) && days >= 1 && days <= 365 ? days : CRM_CONTRACT_EXPIRING_DEFAULT_DAYS;
}

/** Số phút nhắc trước hạn từ giá trị cấu hình `{ leadMinutes }`; không hợp lệ thì mặc định. */
export function crmReminderMinutes(value: unknown): number {
  const minutes = Number((value as { leadMinutes?: unknown } | null | undefined)?.leadMinutes);
  return Number.isInteger(minutes) && minutes >= 0 && minutes <= 7 * 24 * 60 ? minutes : CRM_ACTIVITY_REMINDER_DEFAULT_MINUTES;
}
