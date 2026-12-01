import { BadRequestException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { CorrectionPunch } from '../domain/correction-punches.js';
import { assertOpenDate, resolvePolicy, shiftForDate } from './hrm-time.js';

/** Bản ghi công của ngày giải trình (nếu có): giờ vào / ra đã chấm, dùng để ghép với mốc mới và chụp lại vào đơn. */
export interface CorrectionAttendance {
  readonly id: string;
  readonly check_in_at: Date | string | null;
  readonly check_out_at: Date | string | null;
}

/**
 * Kiểm tra mốc giờ của đơn giải trình công theo đúng quy tắc khi tạo đơn: ngày công chưa khoá, mỗi mốc nằm trong ngày
 * công và cửa sổ ca, ghép với giờ còn lại đã chấm trong ngày thì giờ vào phải trước giờ ra. Dùng chung cho tạo đơn và
 * sửa / gửi lại đơn. Trả bản ghi công của ngày (nếu có). Gọi trong giao dịch đã khoá nhân viên.
 */
export async function assertCorrectionPunches(
  db: PoolClient,
  tenantId: string,
  employeeId: string,
  requestDate: string,
  punches: readonly CorrectionPunch[],
): Promise<CorrectionAttendance | undefined> {
  await assertOpenDate(db, tenantId, requestDate);
  const policy = await resolvePolicy(db, tenantId, 'ATTENDANCE', requestDate, employeeId);
  const timezone = String(policy?.config_json.timezone || 'Asia/Ho_Chi_Minh');
  const shift = await shiftForDate(db, tenantId, employeeId, requestDate, timezone);
  const bounds = await db.query(
    `SELECT ($1::date::timestamp AT TIME ZONE $2) AS start, (($1::date+1)::timestamp AT TIME ZONE $2) AS end`,
    [requestDate, timezone],
  );
  const start = shift
    ? Date.parse(shift.window.start) - shift.before * 60000
    : new Date(bounds.rows[0].start).getTime();
  const end = shift
    ? Date.parse(shift.window.end) + shift.after * 60000
    : new Date(bounds.rows[0].end).getTime();
  if (punches.some((p) => Date.parse(p.at) < start || Date.parse(p.at) > end))
    throw new BadRequestException('Giờ giải trình phải thuộc ngày công và cửa sổ ca đã chọn');
  const att = await db.query(
    `SELECT id,check_in_at,check_out_at FROM hrm_schema.attendances WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3`,
    [tenantId, employeeId, requestDate],
  );
  const attendance = att.rows[0] as CorrectionAttendance | undefined;
  // Mốc mới ghép với mốc còn lại trong ngày (loại kia) phải cho giờ vào trước giờ ra.
  const keptIn = punches.some((p) => p.kind === 'IN') ? null : (attendance?.check_in_at ?? null);
  const keptOut = punches.some((p) => p.kind === 'OUT') ? null : (attendance?.check_out_at ?? null);
  const inAt = punches.find((p) => p.kind === 'IN')?.at ?? keptIn;
  const outAt = punches.find((p) => p.kind === 'OUT')?.at ?? keptOut;
  if (inAt && outAt && Date.parse(String(outAt)) <= Date.parse(String(inAt)))
    throw new BadRequestException('Giờ ra phải sau giờ vào (kể cả giờ vào / ra đã chấm trong ngày)');
  return attendance;
}
