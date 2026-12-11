import type { FinanceActor } from '../domain/finance.access.js';
import { conflict, forbidden, invalid, notFound } from '../domain/finance.error.js';
import { num, type Db } from './finance.database.js';
import { addEvent, type ResolvedWorkspaceLinks, type Row } from './vouchers.store.js';

/**
 * Sau khi phiếu đã duyệt, ghi sổ: hai việc bổ sung KHÔNG đụng tới sổ cái (số tiền, tài khoản, ngày hạch toán giữ nguyên).
 * Mỗi lần sửa tăng `revision` và ghi một dòng lịch sử (action UPDATED, ghi chú nêu giá trị cũ và mới).
 */

const MAX_CONTENT = 500;
const MAX_LINE = 500;

async function lockApproved(db: Db, tenantId: string, id: string): Promise<Row> {
  const row = (await db.query(`SELECT * FROM finance_schema.vouchers WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, id])).rows[0] as Row | undefined;
  if (!row) throw notFound('phiếu');
  if (row.approval_mode === 'INHERITED') throw conflict('FINANCE_VOUCHER_SOURCED', 'Phiếu tạo từ hồ sơ quy trình do hồ sơ quản lý; không sửa ở đây.');
  if (row.status !== 'APPROVED') throw conflict('FINANCE_VOUCHER_STATE', 'Chỉ làm được với phiếu đã duyệt, ghi sổ.');
  return row;
}

function checkRevision(current: Row, revision: number | undefined) {
  if (revision !== undefined && revision !== num(current.revision))
    throw conflict('FINANCE_REVISION_CONFLICT', 'Phiếu đã được thay đổi bởi lần lưu khác; tải lại trước khi sửa.');
}

const labelOf = (code: unknown, name: unknown): string => (code ? `${String(code)} - ${String(name ?? '')}` : 'chưa có');

/**
 * Liên kết (đổi) dự án hạch toán nội bộ của phiếu đã duyệt. Chỉ phiếu thu, chi (chuyển tiền không có hạch toán). Dự án mới do
 * nơi gọi tra cứu ở Workspace (`links.allocation`), không nhận mã tên từ client.
 */
export async function linkProjectAfterApproval(
  db: Db,
  tenantId: string,
  actor: FinanceActor,
  id: string,
  links: ResolvedWorkspaceLinks,
  revision: number | undefined,
  note: string | undefined,
): Promise<void> {
  const current = await lockApproved(db, tenantId, id);
  if (current.kind === 'TRANSFER') throw invalid('Lệnh chuyển tiền không có hạch toán dự án.');
  const next = links.allocation;
  if (!next) throw invalid('Cần chọn dự án.');
  checkRevision(current, revision);
  if (current.alloc_project_id === next.projectId) throw invalid('Phiếu đã liên kết với dự án này.');
  const before = labelOf(current.alloc_project_code, current.alloc_project_name);
  await db.query(
    `UPDATE finance_schema.vouchers
        SET alloc_type='PROJECT', alloc_project_id=$3, alloc_project_code=$4, alloc_project_name=$5,
            alloc_work_item_id=NULL, alloc_work_item_code=NULL, alloc_work_item_title=NULL,
            revision=revision+1, updated_at=now()
      WHERE tenant_id=$1 AND id=$2`,
    [tenantId, id, next.projectId, next.projectCode, next.projectName],
  );
  const reason = note?.trim() ? ` Ghi chú: ${note.trim()}` : '';
  await addEvent(db, tenantId, id, 'UPDATED', actor, `Liên kết dự án: ${before} → ${labelOf(next.projectCode, next.projectName)}.${reason}`.slice(0, 1000));
}

export interface EditApprovedInput {
  content?: string;
  lines?: { id: string; description: string }[];
  revision?: number;
  note?: string;
}

/**
 * Chỉnh sửa nội dung, diễn giải của phiếu đã duyệt (số tiền, số lượng, tài khoản, ngày không đổi). Chỉ NGƯỜI ĐÃ DUYỆT phiếu
 * được sửa. Chỉ ghi và ghi lịch sử khi có thay đổi thật.
 */
export async function editApprovedVoucher(db: Db, tenantId: string, actor: FinanceActor, id: string, input: EditApprovedInput): Promise<void> {
  const current = await lockApproved(db, tenantId, id);
  if (current.decided_by !== actor.userId) throw forbidden('Chỉ người đã duyệt phiếu này được chỉnh sửa sau khi duyệt.');
  checkRevision(current, input.revision);

  const changes: string[] = [];
  let content = String(current.content);
  if (input.content !== undefined) {
    const next = input.content.trim();
    if (!next) throw invalid('Nội dung không được để trống.');
    if (next.length > MAX_CONTENT) throw invalid(`Nội dung tối đa ${MAX_CONTENT} ký tự.`);
    if (next !== content) {
      changes.push(`Nội dung: "${content}" → "${next}"`);
      content = next;
    }
  }

  const stored = (await db.query(`SELECT id, line_no, description FROM finance_schema.voucher_lines WHERE voucher_id=$1 ORDER BY line_no`, [id])).rows as Row[];
  const byId = new Map(stored.map((line) => [String(line.id), line]));
  const lineUpdates: { id: string; description: string }[] = [];
  for (const edit of input.lines ?? []) {
    const line = byId.get(String(edit.id));
    if (!line) throw invalid('Dòng chi tiết không thuộc phiếu này.');
    const next = String(edit.description ?? '').trim();
    if (!next) throw invalid(`Diễn giải dòng ${String(line.line_no)} không được để trống.`);
    if (next.length > MAX_LINE) throw invalid(`Diễn giải tối đa ${MAX_LINE} ký tự.`);
    if (next !== String(line.description)) {
      changes.push(`Diễn giải dòng ${String(line.line_no)}: "${String(line.description)}" → "${next}"`);
      lineUpdates.push({ id: String(line.id), description: next });
    }
  }
  if (changes.length === 0) throw invalid('Không có gì thay đổi.');

  for (const update of lineUpdates)
    await db.query(`UPDATE finance_schema.voucher_lines SET description=$2 WHERE voucher_id=$1 AND id=$3`, [id, update.description, update.id]);
  await db.query(`UPDATE finance_schema.vouchers SET content=$3, revision=revision+1, updated_at=now() WHERE tenant_id=$1 AND id=$2`, [tenantId, id, content]);
  const reason = input.note?.trim() ? ` Lý do: ${input.note.trim()}` : '';
  await addEvent(db, tenantId, id, 'UPDATED', actor, `Sửa sau duyệt. ${changes.join('; ')}.${reason}`.slice(0, 1000));
}
