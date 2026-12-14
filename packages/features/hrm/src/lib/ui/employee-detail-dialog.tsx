'use client';

import { useState, useEffect, useMemo, type ReactNode } from 'react';
import Link from 'next/link';
import {
  Briefcase,
  CreditCard,
  HeartHandshake,
  Loader2,
  Lock,
  PencilLine,
  Save,
  User,
  X,
} from 'lucide-react';
import type {
  HrmEmployeeProfile,
  HrmJobDescriptionItem,
} from '@enterprise-platform/contracts-hrm';
import {
  employeeCompleteness,
  employeeInitials,
  sensitiveDisplay,
  SENSITIVE_HINT,
} from '../hrm-employee-view';
import { Badge } from './badge';
import { Button } from './button';
import { Input } from './input';
import { CurrentManagerLine } from './current-manager-line';
import { employmentLabels } from './hrm-lifecycle-actions';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from './sheet';
import { HrmContractPanel } from './hrm-contract-panel';
import { HrmCustodyPanel } from './hrm-custody-panel';
import { HrmFamilyPanel } from './hrm-family-panel';
import { HrmProfileDocumentsPanel } from './hrm-profile-documents-panel';
import { EmployeeSalaryRecord } from './employee-salary-record';
import type { HrmStagedChange } from './hrm-staged-change';
import {
  SearchableSelect,
  type SearchableSelectOption,
} from '@enterprise-platform/shared-ui';
import { hrmFetch } from '../hrm-api';
import {
  quickAssignPosition,
  useAppointmentContext,
} from '../hrm-personnel-decisions-api';
import { toast } from './toast';
import { useCloseGuard } from './use-close-guard';
import { useHrmPermissions } from '../hrm-permissions';
import { useEmployeeCareerEvents } from '../hrm-career-api';
import { CareerTimeline } from './career-timeline';

function formatVnDate(val?: string | null): string {
  if (!val) return '----';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(val));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(val).slice(0, 10);
}

/** Hiển thị trường nhạy cảm: "Ẩn" kèm gợi ý khi thiếu quyền, nhãn trống khi chưa nhập. */
function Sensitive({
  value,
  canSee,
  emptyLabel,
}: {
  value: string | null | undefined;
  canSee: boolean;
  emptyLabel?: string;
}) {
  const view = sensitiveDisplay(value, canSee, emptyLabel);
  return (
    <span
      title={view.hidden ? (view.title ?? SENSITIVE_HINT) : undefined}
      className={view.hidden ? 'italic text-slate-400' : undefined}
    >
      {view.text}
    </span>
  );
}

function Row({
  label,
  children,
  mono = false,
  isEditing = false,
  editControl,
  isCoreOwned = false,
  isSensitiveHidden = false,
}: {
  label: string;
  children: ReactNode;
  mono?: boolean;
  isEditing?: boolean;
  editControl?: ReactNode;
  isCoreOwned?: boolean;
  isSensitiveHidden?: boolean;
}) {
  if (isEditing) {
    // Trường thuộc Core: không còn editControl thì chỉ đọc (vd. Ngày gia nhập, Quản lý trực tiếp);
    // có editControl (vd. Chức danh) thì vẫn sửa được nhưng giữ huy hiệu "Core" vì thay đổi đi qua
    // cổng nội bộ sang Core, không ghi thẳng vào hồ sơ HRM.
    if (isCoreOwned && !editControl) {
      return (
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 py-1.5 last:border-b-0">
          <dt className="shrink-0 text-[14px] text-slate-400 flex items-center gap-1">
            {label}
            <Lock className="size-3 text-slate-400" aria-label="Quản lý tại Core" />
          </dt>
          <dd className="min-w-0 text-right text-[14px] font-semibold text-slate-500 flex items-center justify-end gap-1.5">
            {children}
            <span className="text-[14px] font-normal text-slate-500 bg-slate-100 px-1 py-0.2 rounded border border-slate-200">
              Core
            </span>
          </dd>
        </div>
      );
    }
    if (isSensitiveHidden) {
      return (
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 py-1.5 last:border-b-0">
          <dt className="shrink-0 text-[14px] text-slate-400">{label}</dt>
          <dd className="min-w-0 text-right text-[14px] text-slate-400 italic">
            Ẩn (Không có quyền)
          </dd>
        </div>
      );
    }
    return (
      <div className="space-y-1 border-b border-blue-100/70 py-2 last:border-b-0">
        <label className="flex items-center justify-between text-[14px] font-medium text-slate-700">
          <span className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-blue-600 animate-pulse" />
            {label}
          </span>
          <span className="flex items-center gap-1">
            {isCoreOwned && (
              <span
                className="flex items-center gap-0.5 text-[14px] font-normal text-slate-500 bg-slate-100 px-1 py-0.2 rounded border border-slate-200"
                title="Lưu sẽ gửi sang Core qua quyết định nhân sự, không ghi thẳng hồ sơ HRM"
              >
                <Lock className="size-2.5" aria-hidden="true" />
                Core
              </span>
            )}
            <span className="text-[14px] text-blue-600 font-semibold bg-blue-50 px-1.5 py-0.2 rounded border border-blue-200/60">
              Chỉnh sửa trực tiếp
            </span>
          </span>
        </label>
        <div>{editControl}</div>
      </div>
    );
  }

  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-slate-100 py-1.5 last:border-b-0">
      <dt className="shrink-0 text-[14px] text-slate-500">{label}</dt>
      <dd
        className={`min-w-0 text-right text-[14px] font-semibold text-slate-900 ${mono ? 'font-mono' : ''
          }`}
      >
        {children}
      </dd>
    </div>
  );
}

function Block({
  icon: Icon,
  title,
  children,
  isEditing = false,
}: {
  icon: typeof User;
  title: string;
  children: ReactNode;
  isEditing?: boolean;
}) {
  return (
    <section
      aria-label={title}
      className={`rounded-xl border bg-white p-3.5 transition-all shadow-2xs ${isEditing
          ? 'border-blue-200 ring-1 ring-blue-500/15'
          : 'border-slate-200 hover:border-slate-300'
        }`}
    >
      <h3 className="mb-2 flex items-center justify-between text-[14px] font-bold text-slate-900 border-b border-slate-100 pb-1.5">
        <span className="flex items-center gap-1.5">
          <Icon className="size-3.5 text-blue-600" aria-hidden="true" />
          {title}
        </span>
        {isEditing && (
          <span className="text-[14px] text-blue-600 font-normal">
            Trực tiếp trên Drawer
          </span>
        )}
      </h3>
      <dl>{children}</dl>
    </section>
  );
}

const MARITAL: Record<string, string> = {
  MARRIED: 'Đã kết hôn',
  DIVORCED: 'Ly hôn',
  SINGLE: 'Độc thân',
};

function maritalLabel(value: string | null | undefined): string {
  const text = value?.trim();
  if (!text) return '----';
  return MARITAL[text] ?? text;
}

type DetailTab = 'documents' | 'family' | 'contracts' | 'custody' | 'career' | 'salary';

const GENDER_OPTIONS: SearchableSelectOption[] = [
  { value: 'MALE', label: 'Nam' },
  { value: 'FEMALE', label: 'Nữ' },
  { value: 'OTHER', label: 'Khác' },
];

const MARITAL_OPTIONS: SearchableSelectOption[] = [
  { value: 'SINGLE', label: 'Độc thân' },
  { value: 'MARRIED', label: 'Đã kết hôn' },
  { value: 'DIVORCED', label: 'Ly hôn' },
  { value: 'Khác', label: 'Khác' },
];

const EMPLOYMENT_STATUS_OPTIONS: SearchableSelectOption[] = [
  { value: 'PROBATION', label: employmentLabels['PROBATION'] || 'Thử việc' },
  { value: 'OFFICIAL', label: employmentLabels['OFFICIAL'] || 'Chính thức' },
  { value: 'ON_LEAVE', label: employmentLabels['ON_LEAVE'] || 'Tạm nghỉ' },
];

interface EmployeeEditForm {
  phone: string;
  personalEmail: string;
  dateOfBirth: string;
  gender: string;
  maritalStatus: string;
  nationality: string;
  ethnicity: string;
  religion: string;
  placeOfBirth: string;
  hometown: string;
  permanentAddress: string;
  currentAddress: string;
  officialDate: string;
  employmentStatus: string;
  emergencyContactName: string;
  emergencyContactRelationship: string;
  emergencyContactPhone: string;
  identityCardNumber: string;
  identityCardIssuedDate: string;
  identityCardIssuedPlace: string;
  taxCode: string;
  socialInsuranceNumber: string;
  bankAccountNumber: string;
  bankName: string;
  bankBranch: string;
  note: string;
}

const toEditState = (emp: HrmEmployeeProfile | null): EmployeeEditForm => ({
  phone: emp?.phone || '',
  personalEmail: emp?.personalEmail || '',
  dateOfBirth: emp?.dateOfBirth ? String(emp.dateOfBirth).slice(0, 10) : '',
  gender: emp?.gender || '',
  maritalStatus: emp?.maritalStatus || '',
  nationality: emp?.nationality || 'Việt Nam',
  ethnicity: emp?.ethnicity || 'Kinh',
  religion: emp?.religion || '',
  placeOfBirth: emp?.placeOfBirth || '',
  hometown: emp?.hometown || '',
  permanentAddress: emp?.permanentAddress || '',
  currentAddress: emp?.currentAddress || '',
  officialDate: emp?.officialDate ? String(emp.officialDate).slice(0, 10) : '',
  employmentStatus: emp?.employmentStatus || 'OFFICIAL',
  emergencyContactName: emp?.emergencyContactName || '',
  emergencyContactRelationship: emp?.emergencyContactRelationship || '',
  emergencyContactPhone: emp?.emergencyContactPhone || '',
  identityCardNumber: emp?.identityCardNumber || '',
  identityCardIssuedDate: emp?.identityCardIssuedDate
    ? String(emp.identityCardIssuedDate).slice(0, 10)
    : '',
  identityCardIssuedPlace: emp?.identityCardIssuedPlace || '',
  taxCode: emp?.taxCode || '',
  socialInsuranceNumber: emp?.socialInsuranceNumber || '',
  bankAccountNumber: emp?.bankAccountNumber || '',
  bankName: emp?.bankName || '',
  bankBranch: emp?.bankBranch || '',
  note: emp?.note || '',
});

/**
 * Ngăn kéo (Drawer) Hồ sơ nhân sự: trượt từ cạnh phải (580px - 720px), hiển thị toàn diện hồ sơ,
 * hỗ trợ chỉnh sửa trực tiếp (inline edit) ngay trên Drawer với hiệu ứng highlight trực quan,
 * tích hợp lưu thay đổi qua PATCH /employees/:id/profile.
 */
export function EmployeeDetailDialog({
  employee,
  open,
  onOpenChange,
  canSensitive,
  actions,
  onDependentsChanged,
  onContractsChanged,
  onEmployeeUpdated,
}: {
  employee: HrmEmployeeProfile | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canSensitive: boolean;
  /** Các nút thao tác nghiệp vụ ở chân Drawer (Tạo quyết định, Ngừng, Liên kết tài khoản...). */
  actions?: ReactNode;
  onDependentsChanged: (
    rows: NonNullable<HrmEmployeeProfile['dependents']>,
  ) => void;
  onContractsChanged: (
    rows: NonNullable<HrmEmployeeProfile['contracts']>,
  ) => void;
  onEmployeeUpdated?: (updated: HrmEmployeeProfile) => void;
}) {
  const { can } = useHrmPermissions();
  const canManage = can('hrm.employee.manage');
  // Gán chức danh đi qua quyết định nhân sự áp dụng ngay (xem quickAssignPosition): cần cả quyền lập lẫn
  // quyền duyệt bổ nhiệm, vì thao tác có hiệu lực tương đương một quyết định đã duyệt.
  const canAssignPosition =
    can('hrm.appointment.manage') && can('hrm.appointment.approve');
  const [tab, setTab] = useState<DetailTab>('documents');
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  // Thay đổi ở các tab Giấy tờ / Người phụ thuộc / Hợp đồng: chỉ ghi lên server khi bấm "Lưu thay đổi".
  const [staged, setStaged] = useState<HrmStagedChange[]>([]);
  const [panelsKey, setPanelsKey] = useState(0);
  const stageFor =
    (tabId: NonNullable<HrmStagedChange['tab']>) =>
    (change: HrmStagedChange) =>
      setStaged((prev) => [...prev, { ...change, tab: tabId }]);
  const stagedContractCodes = staged.flatMap((c) =>
    c.contractCode ? [c.contractCode] : [],
  );
  const [editForm, setEditForm] = useState<EmployeeEditForm>(() =>
    toEditState(employee),
  );
  const [positions, setPositions] = useState<HrmJobDescriptionItem[]>([]);
  const [positionNodeId, setPositionNodeId] = useState('');
  const [positionReason, setPositionReason] = useState('');
  const [positionMode, setPositionMode] = useState<'REPLACE' | 'CONCURRENT'>('REPLACE');

  // Khởi tạo lại form edit khi đổi nhân viên hoặc đóng/mở drawer
  const empId = employee?.employeeId;
  const appointmentCtx = useAppointmentContext(
    canAssignPosition && open ? empId : null,
  );
  const currentPositionNodeId = appointmentCtx.data?.positionNodeId ?? '';

  // Danh mục chức danh (node trên sơ đồ tổ chức) để chọn khi gán nhanh; chỉ tải khi có quyền.
  useEffect(() => {
    if (!canAssignPosition || !open) return;
    let active = true;
    hrmFetch<{ data: HrmJobDescriptionItem[] }>('/positions')
      .then((res) => {
        if (active) setPositions(res.data ?? []);
      })
      .catch(() => {
        if (active) setPositions([]);
      });
    return () => {
      active = false;
    };
  }, [canAssignPosition, open]);

  useEffect(() => {
    setEditForm(toEditState(employee));
    setPositionReason('');
    setStaged([]);
    setIsEditing(false);
  }, [empId, open]);

  // Đồng bộ chức danh đang chọn theo hiện trạng ở Core; bỏ qua lúc đang sửa để không ghi đè lựa chọn dở dang.
  useEffect(() => {
    if (!isEditing) setPositionNodeId(currentPositionNodeId);
  }, [currentPositionNodeId, isEditing]);

  const completeness = employee
    ? employeeCompleteness(employee, canSensitive)
    : 0;
  const active = employee
    ? !['RESIGNED', 'TERMINATED'].includes(employee.employmentStatus)
    : false;
  const dependents = employee?.dependents ?? [];
  const contracts = employee?.contracts ?? [];
  // Quá trình công tác: toàn công ty (hrm.career.read) hoặc nhân viên thuộc cấp (hrm.career.read.unit). Chỉ có quyền
  // theo đơn vị thì hỏi máy chủ ngay khi mở để biết nhân viên có thuộc phạm vi không (máy chủ trả 403 nếu không).
  const canCareerAll = can('hrm.career.read');
  const canCareerUnit = can('hrm.career.read.unit');
  const career = useEmployeeCareerEvents(
    empId,
    open && (tab === 'career' || (!canCareerAll && canCareerUnit)),
  );
  const showCareerTab = canCareerAll || (canCareerUnit && career.loaded && !career.forbidden);
  useEffect(() => {
    if (tab === 'career' && !showCareerTab && !career.loading) setTab('documents');
  }, [tab, showCareerTab, career.loading]);
  // Tab Lương (Hồ sơ lương nhân viên): người xem mức lương hoặc bảng lương; phạm vi do máy chủ kiểm.
  const canSalary =
    can('hrm.salary.read') || can('hrm.salary.read.unit') || can('hrm.payroll.read') || can('hrm.payroll.read.unit');
  const tabs: [DetailTab, string][] = [
    ['documents', 'Ảnh và giấy tờ'],
    ['family', `Người phụ thuộc (${dependents.length})`],
    ['contracts', `Hợp đồng (${contracts.length})`],
    ['custody', 'Vật tư'],
    ...(showCareerTab ? ([['career', 'Quá trình công tác']] as [DetailTab, string][]) : []),
    ...(canSalary ? [['salary', 'Lương'] as [DetailTab, string]] : []),
  ];

  const handleStartEdit = () => {
    setEditForm(toEditState(employee));
    setPositionNodeId(currentPositionNodeId);
    setPositionReason('');
    setStaged([]);
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    setEditForm(toEditState(employee));
    setPositionNodeId(currentPositionNodeId);
    setPositionReason('');
    setStaged([]);
    setIsEditing(false);
  };

  const handleFieldChange = (key: keyof EmployeeEditForm, value: string) => {
    setEditForm((prev) => ({ ...prev, [key]: value }));
  };

  const positionChanged = Boolean(
    canAssignPosition && positionNodeId && positionNodeId !== currentPositionNodeId,
  );

  const positionOptions = useMemo<SearchableSelectOption[]>(
    () =>
      positions
        .filter((p) => p.active)
        .map((p) => ({
          value: p.positionId,
          label: p.positionName,
          badge: p.positionCode,
          description: p.unit?.name,
        })),
    [positions],
  );

  // Nạp lại dữ liệu các tab sau khi áp thay đổi chờ lưu.
  const reloadTabs = async () => {
    if (!employee) return;
    try {
      const res = await hrmFetch<{
        data: NonNullable<HrmEmployeeProfile['dependents']>;
      }>(`/employees/${employee.employeeId}/dependents`);
      onDependentsChanged(res.data);
    } catch {
      // Tab Người phụ thuộc giữ dữ liệu cũ; lần mở lại sẽ nạp mới.
    }
    setPanelsKey((k) => k + 1);
  };

  const handleSaveEdit = async () => {
    if (!employee) return;
    if (positionChanged && !positionReason.trim()) {
      toast.error({
        title: 'Thiếu lý do gán chức danh',
        description: 'Nhập lý do trước khi lưu.',
      });
      return;
    }
    setIsSaving(true);
    try {
      const payload: Record<string, unknown> = {
        ...Object.fromEntries(
          Object.entries(editForm).map(([k, v]) => [
            k,
            typeof v === 'string' ? v.trim() || null : v,
          ]),
        ),
        expectedUpdatedAt: employee.updatedAt,
      };

      // Bảo vệ trường nhạy cảm nếu không có quyền
      if (!canSensitive) {
        delete payload['identityCardNumber'];
        delete payload['identityCardIssuedDate'];
        delete payload['identityCardIssuedPlace'];
        delete payload['taxCode'];
        delete payload['socialInsuranceNumber'];
        delete payload['bankAccountNumber'];
        delete payload['bankName'];
        delete payload['bankBranch'];
      }

      let latest = (
        await hrmFetch<{ data: HrmEmployeeProfile }>(
          `/employees/${employee.employeeId}/profile`,
          { method: 'PATCH', body: JSON.stringify(payload) },
        )
      ).data;

      // Chức danh ghi qua quyết định nhân sự (Core), không nằm trong PATCH /profile ở trên.
      if (positionChanged) {
        try {
          await quickAssignPosition(employee.employeeId, {
            toPositionNodeId: positionNodeId,
            reason: positionReason.trim(),
            mode: positionMode,
          });
          appointmentCtx.reload();
          latest = (
            await hrmFetch<{ data: HrmEmployeeProfile }>(
              `/employees/${employee.employeeId}/profile`,
            )
          ).data;
        } catch (err) {
          toast.error({
            title: 'Đã lưu hồ sơ, nhưng gán chức danh thất bại',
            description: err instanceof Error ? err.message : undefined,
          });
          if (onEmployeeUpdated) onEmployeeUpdated(latest);
          return; // giữ chế độ sửa để thử lại riêng phần chức danh
        }
      }

      // Áp các thay đổi ở tab theo thứ tự đã làm; lỗi thì giữ phần còn lại để thử lại.
      if (staged.length > 0) {
        let applied = 0;
        try {
          for (const change of staged) {
            await change.run();
            applied += 1;
          }
        } catch (err) {
          const message =
            err instanceof Error ? err.message : 'Không áp dụng được';
          const failed = staged[applied];
          toast.error({
            title: `Đã lưu hồ sơ, nhưng chưa áp dụng được: ${failed.label}`,
            description: message,
          });
          // Giữ lại mục lỗi (kèm lý do) cùng các mục chưa chạy, đưa người dùng về tab có lỗi.
          setStaged(
            staged
              .slice(applied)
              .map((c, i) => (i === 0 ? { ...c, error: message } : c)),
          );
          if (failed.tab) setTab(failed.tab);
          if (applied > 0) await reloadTabs();
          if (onEmployeeUpdated) onEmployeeUpdated(latest);
          return;
        }
        setStaged([]);
        await reloadTabs();
      }

      toast.success(
        positionChanged
          ? 'Đã cập nhật hồ sơ và gán chức danh'
          : 'Đã cập nhật hồ sơ thành công',
      );
      setIsEditing(false);
      if (onEmployeeUpdated) {
        onEmployeeUpdated(latest);
      }
    } catch (err) {
      toast.error({
        title: 'Không cập nhật được hồ sơ',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setIsSaving(false);
    }
  };

  // Chưa lưu: chỉ tính phần đang sửa (form, chức danh, lý do, thay đổi chờ ở các tab).
  const editDirty =
    isEditing &&
    JSON.stringify([editForm, positionNodeId, positionReason, staged.length]) !==
      JSON.stringify([toEditState(employee), currentPositionNodeId, '', 0]);
  // X: đóng cả ngăn kéo; Hủy / Esc khi đang sửa: về chế độ xem. Cả hai hỏi xác nhận khi đã đổi.
  const closeGuard = useCloseGuard({
    dirty: editDirty && open,
    busy: isSaving,
    onClose: () => {
      handleCancelEdit();
      onOpenChange(false);
    },
  });
  const cancelGuard = useCloseGuard({
    dirty: editDirty && open,
    busy: isSaving,
    onClose: handleCancelEdit,
  });

  const editableInputClass =
    'h-8 border-blue-300 bg-blue-50/20 ring-2 ring-blue-500/15 focus:border-blue-600 focus:bg-white focus:ring-2 focus:ring-blue-500/35 text-[14px] rounded-lg transition-all shadow-2xs';

  return (
    <Sheet
      open={open}
      disablePointerDismissal
      onOpenChange={(next) => {
        if (next) {
          onOpenChange(true);
          return;
        }
        if (isSaving) return;
        // Esc hai tầng: đang xem -> đóng; đang sửa -> về chế độ xem (hỏi nếu đã đổi).
        if (isEditing) cancelGuard.requestClose();
        else onOpenChange(false);
      }}
    >
      <SheetContent
        showCloseButton={false}
        className="flex h-full w-full max-w-[720px] sm:w-[720px] flex-col gap-0 overflow-hidden bg-white p-0 shadow-2xl border-l border-slate-200 [&_button]:text-[14px] [&_.ant-table-wrapper_.ant-table]:text-[14px] [&_.ant-table-wrapper_.ant-table-cell]:text-[14px]"
      >
        {employee && (
          <>
            {/* Header Drawer */}
            <SheetHeader className="flex shrink-0 flex-col gap-3 border-b border-slate-200 bg-slate-50/90 p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-[#091426] text-base font-bold text-white shadow-xs">
                    {employeeInitials(employee)}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <SheetTitle className="truncate text-base font-bold text-slate-900">
                        {employee.fullName || 'Hồ sơ nhân sự'}
                      </SheetTitle>
                      <Badge
                        className={`border text-[14px] font-bold ${active
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                            : 'border-rose-200 bg-rose-50 text-rose-700'
                          }`}
                      >
                        {employmentLabels[employee.employmentStatus] ??
                          employee.employmentStatus}
                      </Badge>
                      <Badge
                        variant="outline"
                        className="bg-white font-mono text-[14px] text-slate-700 border-slate-300"
                      >
                        {employee.employeeCode}
                      </Badge>
                    </div>
                    <SheetDescription className="truncate mt-0.5 text-[14px] text-slate-500">
                      {employee.position || 'Chưa phân chức danh'} •{' '}
                      {employee.department || 'Chưa phân phòng ban'}
                    </SheetDescription>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-label="Đóng"
                    onClick={closeGuard.requestClose}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 transition-colors"
                  >
                    <X className="size-4" />
                  </button>
                </div>
              </div>

              {/* Mức hoàn thiện và badge thông báo có thể chỉnh sửa */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-200/60 text-[14px]">
                <div className="w-48 sm:w-56">
                  <div className="mb-1 flex items-center justify-between text-[14px] text-slate-500">
                    <span>Hồ sơ hoàn thiện</span>
                    <span className="font-mono font-bold text-slate-800">
                      {completeness}%
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label="Mức hoàn thiện hồ sơ"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={completeness}
                    className="h-1.5 overflow-hidden rounded-full bg-slate-200"
                  >
                    <div
                      className={`h-full transition-all duration-300 ${completeness === 100
                          ? 'bg-emerald-500'
                          : completeness >= 70
                            ? 'bg-blue-500'
                            : 'bg-amber-500'
                        }`}
                      style={{ width: `${completeness}%` }}
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {isEditing ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-[14px] font-bold text-amber-800 border border-amber-300 shadow-2xs animate-pulse">
                      <PencilLine className="size-3 text-amber-600" />
                      Đang ở chế độ chỉnh sửa
                    </span>
                  ) : null}
                </div>
              </div>
            </SheetHeader>

            {/* Nội dung scroll bên trong Drawer */}
            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4 sm:p-5 text-[14px]">
              {/* Highlight Banner khi chế độ sửa đang bật */}
              {isEditing && (
                <div className="rounded-xl border border-blue-300 bg-gradient-to-r from-blue-50 via-sky-50 to-indigo-50 p-3.5 shadow-sm ring-2 ring-blue-500/25">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white shadow-xs">
                        <PencilLine className="size-4.5" />
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-[15px] text-blue-950">
                          Chế độ chỉnh sửa trực tiếp đang bật
                        </span>
                        <Badge className="bg-blue-600 text-white text-[14px] px-1.5 py-0.5 font-bold">
                          Đang sửa
                        </Badge>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isSaving}
                        onClick={cancelGuard.requestClose}
                        className="h-8 border-slate-300 bg-white px-3 text-[14px] text-slate-700 hover:bg-slate-100"
                      >
                        Hủy
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={isSaving}
                        onClick={handleSaveEdit}
                        className="h-8 gap-1.5 bg-blue-600 px-3.5 text-[14px] font-semibold text-white hover:bg-blue-700 shadow-xs"
                      >
                        {isSaving ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Save className="size-3.5" />
                        )}
                        Lưu thay đổi
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {/* Khối 1: Thông tin cá nhân */}
              <Block icon={User} title="Thông tin cá nhân" isEditing={isEditing}>
                <Row
                  label="Số điện thoại"
                  isEditing={isEditing}
                  editControl={
                    <Input
                      value={editForm.phone}
                      onChange={(e) => handleFieldChange('phone', e.target.value)}
                      placeholder="Nhập số điện thoại"
                      className={editableInputClass}
                    />
                  }
                >
                  {employee.phone || '----'}
                </Row>
                <Row
                  label="Email cá nhân"
                  mono
                  isEditing={isEditing}
                  editControl={
                    <Input
                      value={editForm.personalEmail}
                      onChange={(e) =>
                        handleFieldChange('personalEmail', e.target.value)
                      }
                      placeholder="email@canhan.com"
                      className={`${editableInputClass} font-mono`}
                    />
                  }
                >
                  {employee.personalEmail || employee.email || '----'}
                </Row>
                <Row
                  label="Ngày sinh"
                  isEditing={isEditing}
                  editControl={
                    <Input
                      type="date"
                      value={editForm.dateOfBirth}
                      onChange={(e) =>
                        handleFieldChange('dateOfBirth', e.target.value)
                      }
                      className={`${editableInputClass} font-mono`}
                    />
                  }
                >
                  {formatVnDate(employee.dateOfBirth)}
                </Row>
                <Row
                  label="Giới tính"
                  isEditing={isEditing}
                  editControl={
                    <SearchableSelect
                      options={GENDER_OPTIONS}
                      value={editForm.gender}
                      onChange={(val) => handleFieldChange('gender', val)}
                      placeholder="Chọn giới tính"
                      clearable={false}
                    />
                  }
                >
                  {employee.gender === 'FEMALE'
                    ? 'Nữ'
                    : employee.gender === 'MALE'
                      ? 'Nam'
                      : employee.gender || '----'}
                </Row>
                <Row
                  label="CCCD / Hộ chiếu"
                  mono
                  isEditing={isEditing}
                  isSensitiveHidden={!canSensitive}
                  editControl={
                    <Input
                      value={editForm.identityCardNumber}
                      onChange={(e) =>
                        handleFieldChange('identityCardNumber', e.target.value)
                      }
                      placeholder="Số CCCD / Hộ chiếu"
                      className={`${editableInputClass} font-mono`}
                    />
                  }
                >
                  <Sensitive
                    value={employee.identityCardNumber}
                    canSee={canSensitive}
                  />
                </Row>
                <Row
                  label="Hôn nhân"
                  isEditing={isEditing}
                  editControl={
                    <SearchableSelect
                      options={MARITAL_OPTIONS}
                      value={editForm.maritalStatus}
                      onChange={(val) => handleFieldChange('maritalStatus', val)}
                      placeholder="Tình trạng hôn nhân"
                      clearable={false}
                    />
                  }
                >
                  {maritalLabel(employee.maritalStatus)}
                </Row>
                <Row
                  label="Quốc tịch"
                  isEditing={isEditing}
                  editControl={
                    <Input
                      value={editForm.nationality}
                      onChange={(e) =>
                        handleFieldChange('nationality', e.target.value)
                      }
                      placeholder="Việt Nam"
                      className={editableInputClass}
                    />
                  }
                >
                  {employee.nationality || 'Việt Nam'}
                </Row>
                <Row
                  label="Dân tộc"
                  isEditing={isEditing}
                  editControl={
                    <Input
                      value={editForm.ethnicity}
                      onChange={(e) =>
                        handleFieldChange('ethnicity', e.target.value)
                      }
                      placeholder="Kinh"
                      className={editableInputClass}
                    />
                  }
                >
                  {employee.ethnicity || 'Kinh'}
                </Row>
                <Row
                  label="Nơi sinh"
                  isEditing={isEditing}
                  editControl={
                    <Input
                      value={editForm.placeOfBirth}
                      onChange={(e) =>
                        handleFieldChange('placeOfBirth', e.target.value)
                      }
                      placeholder="Nơi sinh"
                      className={editableInputClass}
                    />
                  }
                >
                  {employee.placeOfBirth || '----'}
                </Row>
                <Row
                  label="Quê quán"
                  isEditing={isEditing}
                  editControl={
                    <Input
                      value={editForm.hometown}
                      onChange={(e) =>
                        handleFieldChange('hometown', e.target.value)
                      }
                      placeholder="Quê quán"
                      className={editableInputClass}
                    />
                  }
                >
                  {employee.hometown || '----'}
                </Row>
                <Row
                  label="Thường trú"
                  isEditing={isEditing}
                  editControl={
                    <Input
                      value={editForm.permanentAddress}
                      onChange={(e) =>
                        handleFieldChange('permanentAddress', e.target.value)
                      }
                      placeholder="Địa chỉ thường trú"
                      className={editableInputClass}
                    />
                  }
                >
                  {employee.permanentAddress || '----'}
                </Row>
                <Row
                  label="Địa chỉ hiện tại"
                  isEditing={isEditing}
                  editControl={
                    <Input
                      value={editForm.currentAddress}
                      onChange={(e) =>
                        handleFieldChange('currentAddress', e.target.value)
                      }
                      placeholder="Địa chỉ tạm trú / liên hệ"
                      className={editableInputClass}
                    />
                  }
                >
                  {employee.currentAddress || '----'}
                </Row>
              </Block>

              {/* Khối 2: Quan hệ lao động */}
              <Block
                icon={Briefcase}
                title="Quan hệ lao động"
                isEditing={isEditing}
              >
                <Row
                  label="Chức danh"
                  isEditing={isEditing}
                  isCoreOwned={true}
                  editControl={
                    canAssignPosition ? (
                      <div className="space-y-1.5">
                        <SearchableSelect
                          options={positionOptions}
                          value={positionNodeId}
                          onChange={(val) => setPositionNodeId(val)}
                          placeholder={
                            appointmentCtx.loading
                              ? 'Đang tải...'
                              : 'Chọn chức danh'
                          }
                          clearable={false}
                        />
                        {positionChanged && (
                          <div role="radiogroup" aria-label="Hình thức gán chức danh" className="grid grid-cols-2 gap-1.5">
                            {(
                              [
                                ['REPLACE', 'Thay thế', 'Kết thúc chức danh chính hiện tại'],
                                ['CONCURRENT', 'Kiêm nhiệm', 'Giữ chức danh cũ, thêm chức danh mới'],
                              ] as const
                            ).map(([value, title, hint]) => (
                              <button
                                key={value}
                                type="button"
                                role="radio"
                                aria-checked={positionMode === value}
                                onClick={() => setPositionMode(value)}
                                className={`rounded-md border px-2 py-1.5 text-left transition-colors ${
                                  positionMode === value
                                    ? 'border-blue-600 bg-blue-50 text-blue-800'
                                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                                }`}
                              >
                                <span className="block text-[14px] font-bold">{title}</span>
                                <span className="block text-[12px] leading-tight">{hint}</span>
                              </button>
                            ))}
                          </div>
                        )}
                        {positionChanged && (
                          <Input
                            value={positionReason}
                            onChange={(e) => setPositionReason(e.target.value)}
                            placeholder="Lý do đổi chức danh (bắt buộc)"
                            className={editableInputClass}
                          />
                        )}
                        {positionChanged && (
                          <p className="text-[14px] text-amber-700">
                            Có hiệu lực ngay khi lưu, không qua người duyệt khác.
                          </p>
                        )}
                      </div>
                    ) : undefined
                  }
                >
                  {employee.position || 'Chưa phân chức danh'}
                </Row>
                <Row
                  label="Ngày gia nhập"
                  mono
                  isEditing={isEditing}
                  isCoreOwned={true}
                >
                  {employee.joinDate ? formatVnDate(String(employee.joinDate)) : '----'}
                </Row>
                <Row
                  label="Ngày chính thức"
                  mono
                  isEditing={isEditing}
                  editControl={
                    <Input
                      type="date"
                      value={editForm.officialDate}
                      onChange={(e) =>
                        handleFieldChange('officialDate', e.target.value)
                      }
                      className={`${editableInputClass} font-mono`}
                    />
                  }
                >
                  {employee.officialDate
                    ? formatVnDate(String(employee.officialDate))
                    : 'Đang thử việc'}
                </Row>
                <Row
                  label="Trạng thái làm việc"
                  isEditing={isEditing}
                  editControl={
                    <SearchableSelect
                      options={EMPLOYMENT_STATUS_OPTIONS}
                      value={editForm.employmentStatus}
                      onChange={(val) =>
                        handleFieldChange('employmentStatus', val)
                      }
                      placeholder="Trạng thái"
                      clearable={false}
                    />
                  }
                >
                  <Badge
                    className={`border text-[14px] font-bold ${active
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                        : 'border-rose-200 bg-rose-50 text-rose-700'
                      }`}
                  >
                    {employmentLabels[employee.employmentStatus] ??
                      employee.employmentStatus}
                  </Badge>
                </Row>
                <Row
                  label="Quản lý trực tiếp"
                  isEditing={isEditing}
                  isCoreOwned={true}
                >
                  <CurrentManagerLine
                    employeeId={open ? employee.employeeId : null}
                  />
                </Row>
              </Block>

              {/* Khối 3: Liên hệ khẩn cấp */}
              <Block
                icon={HeartHandshake}
                title="Liên hệ khẩn cấp"
                isEditing={isEditing}
              >
                <Row
                  label="Người liên hệ"
                  isEditing={isEditing}
                  editControl={
                    <Input
                      value={editForm.emergencyContactName}
                      onChange={(e) =>
                        handleFieldChange('emergencyContactName', e.target.value)
                      }
                      placeholder="Họ tên người liên hệ"
                      className={editableInputClass}
                    />
                  }
                >
                  {employee.emergencyContactName || 'Chưa thiết lập'}
                </Row>
                <Row
                  label="Mối quan hệ"
                  isEditing={isEditing}
                  editControl={
                    <Input
                      value={editForm.emergencyContactRelationship}
                      onChange={(e) =>
                        handleFieldChange(
                          'emergencyContactRelationship',
                          e.target.value,
                        )
                      }
                      placeholder="Bố/Mẹ/Vợ/Chồng..."
                      className={editableInputClass}
                    />
                  }
                >
                  {employee.emergencyContactRelationship || '----'}
                </Row>
                <Row
                  label="Số điện thoại"
                  mono
                  isEditing={isEditing}
                  editControl={
                    <Input
                      value={editForm.emergencyContactPhone}
                      onChange={(e) =>
                        handleFieldChange('emergencyContactPhone', e.target.value)
                      }
                      placeholder="Số điện thoại khẩn cấp"
                      className={`${editableInputClass} font-mono`}
                    />
                  }
                >
                  {employee.emergencyContactPhone || '----'}
                </Row>
              </Block>

              {/* Khối 4: Tài chính nhân sự & thuế */}
              <Block
                icon={CreditCard}
                title="Tài chính nhân sự & thuế"
                isEditing={isEditing}
              >
                <Row
                  label="Mã số thuế TNCN"
                  mono
                  isEditing={isEditing}
                  isSensitiveHidden={!canSensitive}
                  editControl={
                    <Input
                      value={editForm.taxCode}
                      onChange={(e) =>
                        handleFieldChange('taxCode', e.target.value)
                      }
                      placeholder="Mã số thuế"
                      className={`${editableInputClass} font-mono`}
                    />
                  }
                >
                  <Sensitive value={employee.taxCode} canSee={canSensitive} />
                </Row>
                <Row
                  label="Số sổ BHXH"
                  mono
                  isEditing={isEditing}
                  isSensitiveHidden={!canSensitive}
                  editControl={
                    <Input
                      value={editForm.socialInsuranceNumber}
                      onChange={(e) =>
                        handleFieldChange(
                          'socialInsuranceNumber',
                          e.target.value,
                        )
                      }
                      placeholder="Số sổ BHXH"
                      className={`${editableInputClass} font-mono`}
                    />
                  }
                >
                  <Sensitive
                    value={employee.socialInsuranceNumber}
                    canSee={canSensitive}
                  />
                </Row>
                <Row
                  label="Tài khoản nhận lương"
                  mono
                  isEditing={isEditing}
                  isSensitiveHidden={!canSensitive}
                  editControl={
                    <Input
                      value={editForm.bankAccountNumber}
                      onChange={(e) =>
                        handleFieldChange('bankAccountNumber', e.target.value)
                      }
                      placeholder="Số tài khoản ngân hàng"
                      className={`${editableInputClass} font-mono`}
                    />
                  }
                >
                  <Sensitive
                    value={employee.bankAccountNumber}
                    canSee={canSensitive}
                    emptyLabel="Chưa liên kết"
                  />
                </Row>
                <Row
                  label="Ngân hàng"
                  isEditing={isEditing}
                  isSensitiveHidden={!canSensitive}
                  editControl={
                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        value={editForm.bankName}
                        onChange={(e) =>
                          handleFieldChange('bankName', e.target.value)
                        }
                        placeholder="Tên ngân hàng"
                        className={editableInputClass}
                      />
                      <Input
                        value={editForm.bankBranch}
                        onChange={(e) =>
                          handleFieldChange('bankBranch', e.target.value)
                        }
                        placeholder="Chi nhánh"
                        className={editableInputClass}
                      />
                    </div>
                  }
                >
                  <Sensitive
                    value={
                      employee.bankName
                        ? `${employee.bankName} ${employee.bankBranch || ''
                          }`.trim()
                        : null
                    }
                    canSee={canSensitive}
                    emptyLabel="----"
                  />
                </Row>
                <Row label="Người thân đã khai báo">
                  {dependents.length} người (HR xác minh giảm trừ riêng)
                </Row>
              </Block>

              {/* Các tab giấy tờ, người phụ thuộc, hợp đồng */}
              <div className="rounded-xl border border-slate-200 bg-white shadow-2xs">
                <div
                  role="tablist"
                  aria-label="Hồ sơ chi tiết"
                  className="flex gap-1 border-b border-slate-200 px-3 bg-slate-50/50"
                >
                  {tabs.map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={tab === id}
                      onClick={() => setTab(id)}
                      className={`-mb-px border-b-2 px-3 py-2 text-sm transition ${tab === id
                          ? 'border-blue-600 font-semibold text-blue-700 bg-white'
                          : 'border-transparent font-medium text-slate-500 hover:text-slate-800'
                        }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="p-3.5" data-testid={`employee-tab-${tab}`}>
                  {staged.length > 0 && (
                    <div
                      className={`mb-3 rounded-lg border p-3 text-[14px] ${
                        staged.some((c) => c.error)
                          ? 'border-rose-300 bg-rose-50 text-rose-900'
                          : 'border-amber-300 bg-amber-50 text-amber-900'
                      }`}
                      data-testid="employee-staged-changes"
                    >
                      <p className="font-semibold">
                        {staged.length} thay đổi chờ lưu (chưa ghi vào hồ sơ)
                      </p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-5">
                        {staged.map((change, index) => (
                          <li key={index} className="flex items-center justify-between gap-2">
                            <span>
                              {change.label}
                              {change.error && (
                                <span
                                  role="alert"
                                  className="block font-semibold text-rose-700"
                                >
                                  Lỗi: {change.error}. Bấm "Bỏ" rồi thêm lại với thông tin đúng.
                                </span>
                              )}
                            </span>
                            <button
                              type="button"
                              className="shrink-0 text-[14px] font-semibold text-amber-800 underline"
                              onClick={() =>
                                setStaged((prev) => prev.filter((_, i) => i !== index))
                              }
                            >
                              Bỏ
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {tab === 'documents' && (
                    <HrmProfileDocumentsPanel
                      key={`documents-${panelsKey}`}
                      employeeId={employee.employeeId}
                      mode="hr"
                      readOnly={!isEditing}
                      onStage={stageFor('documents')}
                    />
                  )}
                  {tab === 'family' && (
                    <HrmFamilyPanel
                      employeeId={employee.employeeId}
                      rows={dependents}
                      onChanged={onDependentsChanged}
                      readOnly={!isEditing}
                      onStage={stageFor('family')}
                    />
                  )}
                  {tab === 'contracts' && (
                    <HrmContractPanel
                      key={`contracts-${panelsKey}`}
                      employeeId={employee.employeeId}
                      rows={contracts}
                      onChanged={onContractsChanged}
                      readOnly={!isEditing}
                      onStage={stageFor('contracts')}
                      stagedCodes={stagedContractCodes}
                    />
                  )}
                  {tab === 'career' && showCareerTab && (
                    <div data-testid="employee-career">
                      {career.loading ? (
                        <p className="flex items-center gap-2 text-[14px] text-slate-500">
                          <Loader2 className="size-4 animate-spin" aria-hidden /> Đang tải quá trình công tác...
                        </p>
                      ) : career.error ? (
                        <p role="alert" className="text-[14px] text-rose-600">
                          {career.error}
                        </p>
                      ) : career.events.length === 0 ? (
                        <p className="text-[14px] text-slate-500">
                          Chưa có quyết định hay hợp đồng nào được ghi nhận.
                        </p>
                      ) : (
                        <CareerTimeline events={career.events} />
                      )}
                    </div>
                  )}
                  {tab === 'salary' && canSalary && (
                    <div className="space-y-3">
                      <EmployeeSalaryRecord employeeId={employee.employeeId} employeeName={employee.fullName || 'Nhân viên'} />
                      <Link
                        href={`/employees?view=salaries&employee=${employee.employeeId}`}
                        className="inline-flex h-8 items-center rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-semibold text-blue-700 hover:bg-slate-50"
                      >
                        {can('hrm.salary.manage') ? 'Đổi lương ở mục Tiền lương' : 'Mở trong mục Tiền lương'}
                      </Link>
                    </div>
                  )}
                  {tab === 'custody' && (
                    <HrmCustodyPanel
                      key={`custody-${panelsKey}`}
                      employeeId={employee.employeeId}
                      readOnly={!isEditing}
                      onStage={stageFor('custody')}
                      stagedCustody={staged.flatMap((c) => (c.custody ? [c.custody] : []))}
                    />
                  )}
                </div>
              </div>
            </div>

            {/* Chân Drawer */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                {isEditing ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      disabled={isSaving}
                      onClick={handleSaveEdit}
                      className="h-8 gap-1.5 bg-blue-600 px-3.5 text-[14px] font-semibold text-white hover:bg-blue-700 shadow-xs"
                    >
                      {isSaving ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Save className="size-3.5" />
                      )}
                      Lưu thay đổi
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isSaving}
                      onClick={handleCancelEdit}
                      className="h-8 border-slate-300 text-[14px] text-slate-700 hover:bg-slate-100"
                    >
                      Hủy
                    </Button>
                  </>
                ) : (
                  <>
                    {canManage && active && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={handleStartEdit}
                        className="h-8 gap-1.5 border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100 font-semibold shadow-xs"
                      >
                        <PencilLine className="size-3.5" />
                        Sửa hồ sơ
                      </Button>
                    )}
                    {actions}
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </SheetContent>
      {closeGuard.confirm}
      {cancelGuard.confirm}
    </Sheet>
  );
}

export const EmployeeDetailDrawer = EmployeeDetailDialog;