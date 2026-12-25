'use client';

import type { ReportExportFormat, ReportSection } from '@enterprise-platform/contracts-workspace';
import { FileSpreadsheet, FileText, FileType, ListChecks } from 'lucide-react';
import { useState } from 'react';
import { ReportFieldPicker } from './report-center/report-field-picker';

type Busy = 'sections' | ReportExportFormat;

const FORMATS = [
  { format: 'xlsx', label: 'Xuất Excel', Icon: FileSpreadsheet },
  { format: 'pdf', label: 'Xuất PDF', Icon: FileText },
  { format: 'docx', label: 'Xuất Word', Icon: FileType },
] as const;

/** Nút Chọn nội dung và các nút xuất của báo cáo chuẩn, báo cáo riêng; cùng hộp chọn và cách đặt tên với Trung tâm báo cáo. */
export function ReportExportActions({
  hidden,
  onHidden,
  loadSections,
  onExport,
  onError,
  disabled,
  canExport,
  className,
}: {
  readonly hidden: ReadonlySet<string>;
  readonly onHidden: (hidden: ReadonlySet<string>) => void;
  /** Các phần, trường của báo cáo theo bộ lọc đang chọn; gọi khi mở hộp chọn. */
  readonly loadSections: () => Promise<readonly ReportSection[]>;
  readonly onExport: (format: ReportExportFormat) => Promise<void>;
  /** `undefined` là xoá lỗi cũ. */
  readonly onError: (message: string | undefined) => void;
  readonly disabled: boolean;
  /** Quyền `workspace.report.export`; server vẫn kiểm lại. */
  readonly canExport: boolean;
  readonly className?: string;
}) {
  const [busy, setBusy] = useState<Busy>();
  const [sections, setSections] = useState<readonly ReportSection[]>();

  const run = async (step: Busy, work: () => Promise<void>, fallback: string) => {
    setBusy(step);
    onError(undefined);
    try {
      await work();
    } catch (cause) {
      onError((cause as { message?: string } | null)?.message ?? fallback);
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <>
      <button
        type="button"
        className={className}
        disabled={disabled || busy !== undefined}
        onClick={() => void run('sections', async () => setSections(await loadSections()), 'Không tải được danh sách nội dung.')}
      >
        <ListChecks size={14} /> Chọn nội dung{hidden.size > 0 ? ` (đã bỏ ${hidden.size})` : ''}
      </button>
      {canExport
        ? FORMATS.map(({ format, label, Icon }) => (
            <button
              key={format}
              type="button"
              className={className}
              disabled={disabled || busy !== undefined}
              onClick={() => void run(format, () => onExport(format), 'Không xuất được tệp.')}
            >
              <Icon size={14} /> {busy === format ? 'Đang xuất…' : label}
            </button>
          ))
        : null}
      {sections ? (
        <ReportFieldPicker
          sections={sections}
          hidden={hidden}
          onClose={() => setSections(undefined)}
          onApply={(next) => {
            onHidden(next);
            setSections(undefined);
          }}
        />
      ) : null}
    </>
  );
}
