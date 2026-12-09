'use client';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ChevronDown, Clock, History, Layers, Plane, ShieldCheck, SlidersHorizontal, type LucideIcon } from 'lucide-react';
import { hrmFetch, hrmEmployeeOptions } from '../hrm-api';
import { toast } from '../ui/toast';
import { Button } from '../ui/button';
import { HrmActionDialog, type HrmAction } from '../ui/hrm-action-dialog';
import { PageTitle } from '../ui/page-title';
import { ConfigHistoryDrawer } from '../ui/config-history-drawer';
import { InfoNote } from '../ui/settings-kit';
import { PayrollOtDialog } from '../ui/payroll-ot-dialog';
import { PayrollInputsPanel } from '../ui/payroll-inputs-panel';
import { PayrollSodCard } from '../ui/payroll-sod-card';
import { TripAllowancePanel } from '../ui/trip-allowance-panel';
import { SalaryGradesPanel } from '../ui/salary-grades-panel';
import { FormulaTab } from '../ui/payroll-settings/formula-tab';
import { FormulaEditorDialog, type FormulaEditorMode } from '../ui/payroll-settings/formula-editor-dialog';
import { parameters, type Version } from '../ui/payroll-settings/types';
import { useHrmPermissions } from '../hrm-permissions';
import { PAYROLL_SETUP_SECTIONS, type PayrollSetupSectionId } from '../hrm-navigation';

const SECTION_META: Record<PayrollSetupSectionId, { icon: LucideIcon; description: string }> = {
  grades: { icon: Layers, description: 'Khung lương theo ngạch và bậc; chọn nhanh khi đổi lương cho nhân viên.' },
  'trip-allowance': { icon: Plane, description: 'Mức phụ cấp đi công tác theo ngày, khu vực.' },
  overtime: { icon: Clock, description: 'Hệ số làm thêm ngày thường, ngày nghỉ, ngày lễ, ca đêm và giới hạn giờ, theo mốc hiệu lực.' },
  sod: {
    icon: ShieldCheck,
    description: 'Bắt buộc duyệt trước khi chốt; người tính, người duyệt, người chốt và người phát hành là những người khác nhau.',
  },
  advanced: {
    icon: SlidersHorizontal,
    description:
      'Chỉ dùng khi cần công thức tính riêng hoặc tham số riêng cho từng người. Phần lớn doanh nghiệp không cần sửa phần này.',
  },
};

/** Mã hành động nhật ký của các chức năng trong màn này (hrm-audit-trail, hrm-salary, hrm-trip-allowance, payroll-sod). */
const HISTORY_PREFIXES = [
  'PAYROLL_CONFIGURATION_',
  'PAYROLL_INPUT_',
  'PAYROLL_SOD_',
  'SALARY_',
  'TRIP_ALLOWANCE_',
  'POLICY_VERSION_',
] as const;

/** Mục mở theo liên kết `?section=<id>` (liên kết cũ từ Cấu hình → Lương chuyển về đây). */
function requestedSection(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('section');
}

/**
 * Tiền lương → Thiết lập: những gì cấu hình một lần rồi ít khi sửa, gom trên một trang theo từng mục thu gọn được: ngạch bậc,
 * công tác phí, hệ số tăng ca, tách nhiệm vụ. Công thức tự gõ và tham số riêng nằm ở mục "Nâng cao", luôn thu gọn khi mở trang.
 * Dùng lại nguyên các thành phần cũ; mỗi mục chỉ tải dữ liệu khi được mở.
 */
export default function PayrollSetupScreen() {
  const { can, any } = useHrmPermissions();
  const canConfigure = can('hrm.payroll.configure');
  const sections = PAYROLL_SETUP_SECTIONS.filter((s) => any(s.permissions));
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [ready, setReady] = useState(false);
  const [versions, setVersions] = useState<Version[]>([]);
  const [employees, setEmployees] = useState<{ value: string; label: string }[]>([]);
  const [error, setError] = useState('');
  const [action, setAction] = useState<HrmAction | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [editor, setEditor] = useState<FormulaEditorMode | null>(null);
  const [otDialog, setOtDialog] = useState<{ base?: Version; editing: boolean } | null>(null);

  // Mở sẵn mục được chỉ định (liên kết cũ) hoặc mục đầu tiên không phải "Nâng cao".
  const firstId = sections.find((s) => s.id !== 'advanced')?.id ?? '';
  const sectionKey = sections.map((s) => s.id).join(',');
  useEffect(() => {
    if (ready || !sectionKey) return;
    const wanted = requestedSection();
    const target = wanted && sectionKey.split(',').includes(wanted) ? wanted : firstId;
    if (target) setOpen(new Set([target]));
    setReady(true);
    if (wanted && target === wanted)
      requestAnimationFrame(() => document.getElementById(`payroll-setup-${wanted}`)?.scrollIntoView?.({ block: 'start' }));
  }, [ready, sectionKey, firstId]);

  const needVersions = canConfigure && (open.has('overtime') || open.has('advanced'));
  const load = useCallback(async () => {
    const [v, e] = await Promise.all([hrmFetch<{ data: Version[] }>('/payroll-configuration'), hrmEmployeeOptions()]);
    setVersions(v.data);
    setEmployees(e);
  }, []);

  useEffect(() => {
    // Công thức, quy định OT và tham số nhân viên cần hrm.payroll.configure; chỉ tải khi mở mục dùng tới.
    if (!needVersions) return;
    void load().catch((e) => setError(e.message));
  }, [load, needVersions]);

  /**
   * Ghi xong là thành công: hộp thoại đóng ngay, danh sách tải lại riêng để lỗi tải lại
   * không giữ hộp thoại mở (bấm lưu lần nữa sẽ tạo trùng phiên bản).
   */
  async function save(path: string, body: unknown, method = 'POST') {
    await hrmFetch(path, { method, body: JSON.stringify(body) });
    toast.success('Đã lưu thay đổi');
    void load().catch((e) =>
      setError(`Đã lưu nhưng không tải lại được danh sách: ${e instanceof Error ? e.message : 'lỗi không xác định'}`),
    );
  }

  function editVersion(v: Version, clone = false) {
    setError('');
    setEditor({ kind: clone ? 'clone' : 'edit', version: v });
  }

  function endVersion(v: Version, remove = false) {
    setAction({
      title: remove ? 'Xóa phiên bản chưa sử dụng' : 'Kết thúc hiệu lực phiên bản',
      confirmTitle: remove ? 'Xóa phiên bản chưa được sử dụng?' : 'Kết thúc hiệu lực theo ngày đã chọn?',
      description: remove
        ? 'Chỉ xóa được phiên bản mới nhất, chưa có hiệu lực và chưa được kỳ lương tham chiếu. Phiên bản liền trước sẽ được mở lại.'
        : 'Phiên bản đã được tính lương hoặc tham chiếu nghiệp vụ được giữ lại để đối soát.',
      fields: [
        ...(!remove ? [{ key: 'effectiveTo', label: 'Ngày hiệu lực cuối', type: 'date' as const }] : []),
        { key: 'reason', label: 'Lý do' },
      ],
      submit: (values) =>
        save(
          `/payroll-configuration/${v.id}${remove ? '' : '/deactivate'}`,
          { ...values, expectedUpdatedAt: v.updated_at },
          remove ? 'DELETE' : 'POST',
        ),
    });
  }

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const formulaProps = {
    versions,
    canManage: canConfigure,
    onNewFormula: () => {
      setError('');
      setEditor({ kind: 'new' });
    },
    onEditFormula: editVersion,
    onEditOt: (v?: Version, clone = false) => setOtDialog({ base: v, editing: !!v && !clone }),
    onEnd: endVersion,
  };

  const content: Record<PayrollSetupSectionId, () => ReactNode> = {
    grades: () => <SalaryGradesPanel />,
    'trip-allowance': () => <TripAllowancePanel />,
    overtime: () => <FormulaTab {...formulaProps} only="OT" />,
    sod: () => <PayrollSodCard />,
    advanced: () => (
      <div className="space-y-4">
        <InfoNote tone="amber">
          Công thức tự gõ áp dụng cho toàn công ty và mọi kỳ lương mới. Sửa sai có thể làm sai lương của tất cả nhân viên; hãy
          tạo phiên bản mới có ngày hiệu lực và chạy thử trước khi áp dụng.
        </InfoNote>
        <FormulaTab {...formulaProps} only="PAYROLL" />
        <PayrollInputsPanel employees={employees} parse={parameters} />
      </div>
    ),
  };

  return (
    <div className="@container mx-auto flex max-w-[1400px] flex-col gap-3">
      <PageTitle
        withTabs
        title="Thiết lập lương"
        description="Cấu hình một lần, ít khi sửa. Bấm vào từng mục để mở."
        actions={
          can('hrm.audit.read') ? (
            <Button type="button" variant="outline" onClick={() => setHistoryOpen(true)} className="h-9 gap-1.5 px-3 text-xs font-semibold">
              <History className="size-4" />
              Lịch sử thay đổi
            </Button>
          ) : null
        }
      />

      {error ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}

      {sections.length === 0 ? (
        <div role="alert" className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
          Bạn không có quyền xem thiết lập lương.
        </div>
      ) : (
        <div className="space-y-2">
          {sections.map((section) => {
            const meta = SECTION_META[section.id];
            const Icon = meta.icon;
            const expanded = open.has(section.id);
            return (
              <section
                key={section.id}
                id={`payroll-setup-${section.id}`}
                aria-label={section.label}
                className={`scroll-mt-4 rounded-xl border bg-white ${section.id === 'advanced' ? 'border-dashed border-slate-300' : 'border-slate-200'}`}
              >
                <h2>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={`payroll-setup-${section.id}-body`}
                    onClick={() => toggle(section.id)}
                    className="flex w-full items-start gap-3 rounded-xl px-4 py-3 text-left hover:bg-slate-50"
                  >
                    <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-blue-600" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-bold text-slate-900">{section.label}</span>
                      <span className="block text-[12.5px] font-normal text-slate-500">{meta.description}</span>
                    </span>
                    <ChevronDown
                      aria-hidden="true"
                      className={`mt-1 size-4 shrink-0 text-slate-400 transition-transform ${expanded ? 'rotate-180' : ''}`}
                    />
                  </button>
                </h2>
                {expanded ? (
                  <div id={`payroll-setup-${section.id}-body`} className="border-t border-slate-100 p-3 sm:p-4">
                    {content[section.id]()}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      )}

      {editor && <FormulaEditorDialog mode={editor} onSubmit={(path, body, method) => save(path, body, method)} onClose={() => setEditor(null)} />}

      {otDialog && (
        <PayrollOtDialog
          base={otDialog.base}
          editing={otDialog.editing}
          onSubmit={(path, body, method) => save(path, body, method)}
          onClose={() => setOtDialog(null)}
        />
      )}

      {action && <HrmActionDialog action={action} onClose={() => setAction(null)} />}

      {can('hrm.audit.read') ? (
        <ConfigHistoryDrawer
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          title="Lịch sử thay đổi thiết lập lương"
          actionPrefixes={HISTORY_PREFIXES}
        />
      ) : null}
    </div>
  );
}
