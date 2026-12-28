import {
  omitReportFields,
  parseHiddenFields,
  REPORT_EXPORT_FORMATS,
  type ReportBlock,
  type ReportCell,
  type ReportDocument,
  type ReportExportFormat,
} from '@enterprise-platform/contracts-workspace';
import { ReportForbiddenError, WorkspaceValidationError } from '../../domain/workspace.error.js';
import { recordWorkspaceAudit } from '../workspace-audit.js';
import type { WorkspaceActor } from '../workspace.application.js';
import type { WorkspaceStore } from '../workspace-store.port.js';
import type { ReportRenderers } from './report-center.port.js';

export interface ReportFile {
  readonly body: Buffer;
  readonly contentType: string;
  readonly fileName: string;
}

const CONTENT_TYPES: Readonly<Record<ReportExportFormat, string>> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  csv: 'text/csv; charset=utf-8',
};

/** Tên tệp chỉ gồm chữ không dấu, số, gạch dưới, gạch ngang, chấm. */
export function safeFileName(name: string): string {
  const cleaned = name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^A-Za-z0-9._-]+/g, '');
  return cleaned.slice(0, 120) || 'BaoCao';
}

/**
 * Đường xuất tệp chung của mọi báo cáo: kiểm quyền xuất, bỏ nội dung không chọn, dựng tệp, ghi nhật ký. `compose` dựng tài liệu (và tự
 * kiểm quyền xem); chỉ được gọi khi quyền xuất và định dạng đã hợp lệ.
 */
export async function exportReportFile(
  deps: { readonly store: WorkspaceStore; readonly renderers: ReportRenderers },
  actor: WorkspaceActor,
  request: { readonly entityId: string; readonly format: string; readonly params: { readonly hide?: string } },
  compose: (format: ReportExportFormat) => Promise<ReportDocument>,
): Promise<ReportFile> {
  // Xuất tệp là quyền riêng với xem trên màn hình (`workspace.report.export`); cờ vắng (lời gọi nội bộ, test) không chặn.
  if (!actor.isTenantAdmin && actor.canExportReports === false) {
    throw new ReportForbiddenError('Bạn không có quyền xuất tệp báo cáo.');
  }
  const format = REPORT_EXPORT_FORMATS.find((candidate) => candidate === request.format);
  if (!format) throw new WorkspaceValidationError('Định dạng xuất phải là xlsx, pdf, docx hoặc csv.');
  const document = omitReportFields(await compose(format), parseHiddenFields(request.params.hide));
  if (document.blocks.length === 0) throw new WorkspaceValidationError('Hãy chọn ít nhất một nội dung để xuất.');
  const body = await deps.renderers[format](document);
  await recordWorkspaceAudit(deps.store, actor.tenantId, {
    actorUserId: actor.userId,
    action: 'report.export',
    entityType: 'report',
    entityId: request.entityId,
    summary: { format, params: request.params },
  });
  return { body, contentType: CONTENT_TYPES[format], fileName: `${safeFileName(document.fileName)}.${format}` };
}

/* ------------------------------------------------------------------ gọn cho bản giấy */

/** Số dòng tối đa của một bảng dài trên PDF, Word. */
export const PAPER_ROW_LIMIT = 100;
/** Một ô cao hơn trang giấy thì tràn trang: giới hạn số ký tự và số dòng chữ của ô. */
const PAPER_CELL_CHARS = 900;
const PAPER_CELL_LINES = 20;

function shorten(cell: ReportCell): ReportCell {
  if (typeof cell !== 'string') return cell;
  const lines = cell.split('\n');
  const text = lines.slice(0, PAPER_CELL_LINES).join('\n').slice(0, PAPER_CELL_CHARS);
  return text.length < cell.length ? `${text.trimEnd()}…` : cell;
}

/** Bảng cho bản giấy: tối đa `PAPER_ROW_LIMIT` dòng, ô chữ quá dài bị rút gọn; cả hai đều ghi chú dưới bảng. */
export function paperBlock(block: ReportBlock): ReportBlock {
  if (block.type !== 'table') return block;
  let shortened = false;
  const rows = block.rows.slice(0, PAPER_ROW_LIMIT).map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, cell]) => {
        const next = shorten(cell);
        if (next !== cell && block.columns.some((column) => column.key === key)) shortened = true;
        return [key, next];
      }),
    ),
  );
  const notes = [
    block.note,
    rows.length < block.rows.length ? `Chỉ hiện ${rows.length} dòng đầu trong ${block.rows.length} dòng.` : undefined,
    shortened ? 'Ô chữ quá dài đã được rút gọn.' : undefined,
  ];
  if (!notes[1] && !notes[2]) return block;
  return { ...block, rows, note: [...notes, 'Xuất Excel để có đủ.'].filter(Boolean).join(' ') };
}
