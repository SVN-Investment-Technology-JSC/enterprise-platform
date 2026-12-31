import {
  DEFAULT_CONNECT_CALL_SETTINGS,
  DEFAULT_CONNECT_CUSTOMER_CALL_PREFS,
  normalizeConnectCallSettings,
  normalizeConnectCustomerCallPrefs,
  type ConnectCallSettings,
  type ConnectCustomerCallPrefs,
} from '@enterprise-platform/contracts-connect';
import { schemaReady } from '@enterprise-platform/adapter-database';

/** Phần của `pg` cần ở đây (pool hoặc client trong giao dịch). */
export interface CallSettingsDb {
  query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
}

interface SettingsRow {
  group_calls_enabled: boolean;
  customer_add_people: boolean;
  group_call_max: number;
  customer_meetings_enabled: boolean;
  meeting_reminder_minutes: number;
  meeting_max_schedule_days: number;
  meeting_default_minutes: number;
  meeting_summary_card: boolean;
  crm_activity_enabled: boolean;
}

/** Bảng của migration core 0078 đã có chưa (api/worker mới chạy trước migration thì dùng mặc định, không báo lỗi). */
export async function goiHopTablesReady(db: CallSettingsDb): Promise<boolean> {
  return schemaReady(db, `SELECT to_regclass('connect_schema.call_settings') IS NOT NULL AS ready`);
}

/** Cài đặt gọi nhóm & họp online của công ty; chưa có bảng/dòng thì mặc định (trùng mặc định của migration). */
export async function readCallSettings(db: CallSettingsDb): Promise<ConnectCallSettings> {
  if (!(await goiHopTablesReady(db))) return DEFAULT_CONNECT_CALL_SETTINGS;
  const row = (await db.query<SettingsRow>(`SELECT * FROM connect_schema.call_settings WHERE id = 1`)).rows[0];
  if (!row) return DEFAULT_CONNECT_CALL_SETTINGS;
  return normalizeConnectCallSettings({
    groupCallsEnabled: row.group_calls_enabled,
    customerAddPeople: row.customer_add_people,
    groupCallMax: row.group_call_max,
    customerMeetingsEnabled: row.customer_meetings_enabled,
    meetingReminderMinutes: row.meeting_reminder_minutes,
    meetingMaxScheduleDays: row.meeting_max_schedule_days,
    meetingDefaultMinutes: row.meeting_default_minutes,
    meetingSummaryCard: row.meeting_summary_card,
    crmActivityEnabled: row.crm_activity_enabled,
  });
}

/** Ghi cài đặt (một phần): trường lạ bị bỏ, số bị kẹp vào giới hạn. Trả bản sau khi ghi. Chưa chạy migration 0078: 503 ở tầng gọi. */
export async function writeCallSettings(db: CallSettingsDb, patch: Partial<Record<keyof ConnectCallSettings, unknown>>, by: string): Promise<ConnectCallSettings> {
  const next = normalizeConnectCallSettings(patch, await readCallSettings(db));
  await db.query(
    `INSERT INTO connect_schema.call_settings (id, group_calls_enabled, customer_add_people, group_call_max, customer_meetings_enabled, meeting_reminder_minutes,
                                               meeting_max_schedule_days, meeting_default_minutes, meeting_summary_card, crm_activity_enabled, updated_by, updated_at)
     VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
     ON CONFLICT (id) DO UPDATE SET group_calls_enabled = EXCLUDED.group_calls_enabled, customer_add_people = EXCLUDED.customer_add_people,
       group_call_max = EXCLUDED.group_call_max, customer_meetings_enabled = EXCLUDED.customer_meetings_enabled,
       meeting_reminder_minutes = EXCLUDED.meeting_reminder_minutes, meeting_max_schedule_days = EXCLUDED.meeting_max_schedule_days,
       meeting_default_minutes = EXCLUDED.meeting_default_minutes, meeting_summary_card = EXCLUDED.meeting_summary_card,
       crm_activity_enabled = EXCLUDED.crm_activity_enabled, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [
      next.groupCallsEnabled, next.customerAddPeople, next.groupCallMax, next.customerMeetingsEnabled, next.meetingReminderMinutes,
      next.meetingMaxScheduleDays, next.meetingDefaultMinutes, next.meetingSummaryCard, next.crmActivityEnabled, by,
    ],
  );
  return next;
}

/** Thiết bị mặc định của một khách (chưa lưu / chưa có bảng: mặc định). */
export async function readCustomerCallPrefs(db: CallSettingsDb, customerId: string): Promise<ConnectCustomerCallPrefs> {
  if (!(await goiHopTablesReady(db))) return DEFAULT_CONNECT_CUSTOMER_CALL_PREFS;
  const row = (
    await db.query<{ mic_on: boolean; camera_on: boolean; speaker_on: boolean; noise_suppression: boolean; ring_enabled: boolean }>(
      `SELECT mic_on, camera_on, speaker_on, noise_suppression, ring_enabled FROM connect_schema.customer_call_prefs WHERE customer_id = $1`,
      [customerId],
    )
  ).rows[0];
  if (!row) return DEFAULT_CONNECT_CUSTOMER_CALL_PREFS;
  return normalizeConnectCustomerCallPrefs({ micOn: row.mic_on, cameraOn: row.camera_on, speakerOn: row.speaker_on, noiseSuppression: row.noise_suppression, ringEnabled: row.ring_enabled });
}

export async function writeCustomerCallPrefs(db: CallSettingsDb, customerId: string, patch: Partial<Record<keyof ConnectCustomerCallPrefs, unknown>>): Promise<ConnectCustomerCallPrefs> {
  const next = normalizeConnectCustomerCallPrefs(patch, await readCustomerCallPrefs(db, customerId));
  await db.query(
    `INSERT INTO connect_schema.customer_call_prefs (customer_id, mic_on, camera_on, speaker_on, noise_suppression, ring_enabled, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, now())
     ON CONFLICT (customer_id) DO UPDATE SET mic_on = EXCLUDED.mic_on, camera_on = EXCLUDED.camera_on, speaker_on = EXCLUDED.speaker_on,
       noise_suppression = EXCLUDED.noise_suppression, ring_enabled = EXCLUDED.ring_enabled, updated_at = now()`,
    [customerId, next.micOn, next.cameraOn, next.speakerOn, next.noiseSuppression, next.ringEnabled],
  );
  return next;
}
