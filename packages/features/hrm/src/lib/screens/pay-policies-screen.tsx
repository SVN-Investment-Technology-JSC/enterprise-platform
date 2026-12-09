'use client';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, Layers, Plus, Sparkles, UserCog, Users, Wand2 } from 'lucide-react';
import {
  HRM_PAY_ITEM_CATEGORY_LABELS,
  HRM_PAY_POLICY_PRIORITY_NOTE,
  HRM_PAY_POLICY_SCOPE_LABELS,
  type HrmPayItem,
  type HrmPayPolicy,
  type HrmPayPolicyAssignment,
  type HrmPayPolicyScopeOptions,
  type HrmPayrollEmployeeGroup,
} from '@enterprise-platform/contracts-hrm';
import { Popconfirm, SearchableSelect } from '@enterprise-platform/shared-ui';
import { payPolicyApi } from '../hrm-pay-policy-api';
import { useHrmPermissions } from '../hrm-permissions';
import { currentMonth, sortAssignmentsByPriority, viDate } from '../pay-policy-form';
import { Button } from '../ui/button';
import { MonthStepper } from '../ui/month-stepper';
import { SortableTable, type SortableColumn } from '../ui/my-leave/sortable-table';
import { AssignmentDialog } from '../ui/pay-policy/assignment-dialog';
import { GroupDialog, PayItemDialog } from '../ui/pay-policy/catalog-dialogs';
import { PayPolicyPreviewView, usePayPolicyPreview } from '../ui/pay-policy/pay-policy-preview';
import { PolicyEditorDialog } from '../ui/pay-policy/policy-editor-dialog';
import { TemplateDialog } from '../ui/pay-policy/template-dialog';
import { EmptyPanel, InfoNote, SettingsSwitch, StatusPill } from '../ui/settings-kit';
import { toast } from '../ui/toast';

type DialogState =
  | { kind: 'template' }
  | { kind: 'policy'; policy: HrmPayPolicy | null }
  | { kind: 'assign'; assignment: HrmPayPolicyAssignment | null }
  | { kind: 'exception' }
  | { kind: 'item'; item: HrmPayItem | null }
  | { kind: 'group'; group: HrmPayrollEmployeeGroup | null }
  | null;

function Block({
  title,
  description,
  actions,
  children,
  collapsible = false,
  defaultOpen = true,
  testId,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  testId?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section aria-label={title} data-testid={testId} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        {collapsible ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="flex items-center gap-1.5 text-left text-[16px] font-bold text-slate-900"
          >
            <ChevronDown aria-hidden="true" className={`size-4 text-slate-500 transition-transform ${open ? '' : '-rotate-90'}`} />
            {title}
          </button>
        ) : (
          <h2 className="text-[16px] font-bold text-slate-900">{title}</h2>
        )}
        {actions && (!collapsible || open) ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {description && (!collapsible || open) ? <div className="text-[13px] text-slate-500">{description}</div> : null}
      {!collapsible || open ? children : null}
    </section>
  );
}

/**
 * Tiền lương → Chính sách lương. Người cấu hình làm một lần: chọn khoản và cách tính có sẵn, áp cho Toàn công ty, nhóm,
 * phòng ban, chức vụ hoặc từng nhân viên; xem thử một người trong một tháng. Nút ghi chỉ hiện với `hrm.payroll.policy.manage`.
 */
export default function PayPoliciesScreen() {
  const { can } = useHrmPermissions();
  const canManage = can('hrm.payroll.policy.manage');
  const [items, setItems] = useState<HrmPayItem[]>([]);
  const [policies, setPolicies] = useState<HrmPayPolicy[]>([]);
  const [assignments, setAssignments] = useState<HrmPayPolicyAssignment[]>([]);
  const [groups, setGroups] = useState<HrmPayrollEmployeeGroup[]>([]);
  const [scopeOptions, setScopeOptions] = useState<HrmPayPolicyScopeOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<DialogState>(null);
  const [showCancelled, setShowCancelled] = useState(false);
  const [previewEmployee, setPreviewEmployee] = useState('');
  const [previewMonth, setPreviewMonth] = useState(currentMonth());
  const preview = usePayPolicyPreview(previewEmployee, previewMonth);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [nextItems, nextPolicies, nextAssignments, nextGroups] = await Promise.all([
        payPolicyApi.items(),
        payPolicyApi.policies(),
        payPolicyApi.assignments(),
        payPolicyApi.groups(),
      ]);
      setItems(nextItems);
      setPolicies(nextPolicies);
      setAssignments(nextAssignments);
      setGroups(nextGroups);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không tải được chính sách lương');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    payPolicyApi
      .scopeOptions()
      .then(setScopeOptions)
      .catch(() => setScopeOptions(null));
  }, [load]);

  const shownAssignments = useMemo(
    () => sortAssignmentsByPriority(assignments.filter((a) => showCancelled || a.status === 'ACTIVE')),
    [assignments, showCancelled],
  );

  const cancel = async (assignment: HrmPayPolicyAssignment) => {
    try {
      await payPolicyApi.cancelAssignment(assignment.id);
      toast.success('Đã huỷ phân công');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Không huỷ được phân công');
    }
  };

  const assignmentColumns: SortableColumn<HrmPayPolicyAssignment>[] = [
    {
      key: 'level',
      label: 'Mức',
      width: 130,
      sortValue: (a) => ['EMPLOYEE', 'POSITION', 'UNIT', 'GROUP', 'COMPANY'].indexOf(a.scopeType),
      render: (a) => <span className="font-semibold text-slate-800">{HRM_PAY_POLICY_SCOPE_LABELS[a.scopeType]}</span>,
    },
    {
      key: 'target',
      label: 'Đối tượng',
      width: 200,
      sortValue: (a) => a.scopeLabel,
      render: (a) => (a.scopeType === 'COMPANY' ? 'Mọi nhân viên' : a.scopeLabel),
    },
    { key: 'policy', label: 'Chính sách', width: 200, sortValue: (a) => a.policyName, render: (a) => a.policyName },
    {
      key: 'range',
      label: 'Hiệu lực',
      width: 190,
      sortValue: (a) => a.effectiveFrom,
      render: (a) => (
        <span>
          {viDate(a.effectiveFrom)} → {viDate(a.effectiveTo)}
          {a.status === 'CANCELLED' ? (
            <span className="ml-1.5">
              <StatusPill tone="slate">Đã huỷ</StatusPill>
            </span>
          ) : null}
        </span>
      ),
    },
    { key: 'note', label: 'Ghi chú', width: 160, sortValue: (a) => a.note ?? '', render: (a) => a.note ?? '' },
    ...(canManage
      ? [
          {
            key: 'actions',
            label: 'Thao tác',
            width: 150,
            sortValue: () => 0,
            render: (a: HrmPayPolicyAssignment) =>
              a.status === 'ACTIVE' ? (
                <span className="flex gap-1.5">
                  <Button size="sm" variant="outline" className="h-7 text-[12px]" onClick={() => setDialog({ kind: 'assign', assignment: a })}>
                    Sửa
                  </Button>
                  <Popconfirm
                    title="Huỷ phân công này?"
                    description="Đối tượng sẽ lấy khoản từ mức thấp hơn. Bị chặn nếu đã dùng cho kỳ lương đã chốt."
                    okText="Huỷ phân công"
                    cancelText="Giữ lại"
                    okType="danger"
                    onConfirm={() => cancel(a)}
                  >
                    <Button size="sm" variant="outline" className="h-7 text-[12px] text-red-700">
                      Huỷ
                    </Button>
                  </Popconfirm>
                </span>
              ) : null,
          },
        ]
      : []),
  ];

  const itemColumns: SortableColumn<HrmPayItem>[] = [
    { key: 'name', label: 'Khoản', width: 220, sortValue: (i) => i.name, render: (i) => <span className="font-semibold">{i.name}</span> },
    {
      key: 'category',
      label: 'Loại',
      width: 150,
      sortValue: (i) => HRM_PAY_ITEM_CATEGORY_LABELS[i.category],
      render: (i) => HRM_PAY_ITEM_CATEGORY_LABELS[i.category],
    },
    { key: 'taxable', label: 'Chịu thuế', width: 100, sortValue: (i) => Number(i.taxable), render: (i) => (i.taxable ? 'Có' : 'Không') },
    { key: 'insurable', label: 'Đóng bảo hiểm', width: 120, sortValue: (i) => Number(i.insurable), render: (i) => (i.insurable ? 'Có' : 'Không') },
    {
      key: 'status',
      label: 'Trạng thái',
      width: 120,
      sortValue: (i) => i.status,
      render: (i) => <StatusPill tone={i.status === 'ACTIVE' ? 'green' : 'slate'}>{i.status === 'ACTIVE' ? 'Đang dùng' : 'Ngừng dùng'}</StatusPill>,
    },
  ];

  const employeeOptions = (scopeOptions?.employees ?? []).map((e) => ({
    value: e.id,
    label: e.name,
    description: [e.code, e.unitName].filter(Boolean).join(' · ') || undefined,
  }));
  const close = () => setDialog(null);
  const itemCreated = (item: HrmPayItem) => setItems((prev) => (prev.some((i) => i.id === item.id) ? prev : [...prev, item]));

  return (
    <div className="space-y-4 @container" data-testid="pay-policies-screen">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-bold text-slate-900">Chính sách lương</h1>
          <p className="max-w-[80ch] text-[13px] text-slate-500">
            Cấu hình một lần: chọn khoản và cách tính có sẵn, áp cho toàn công ty, nhóm, phòng ban, chức vụ hoặc từng người. Hằng
            tháng bảng lương tự lấy theo đây.
          </p>
        </div>
        {canManage ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" className="h-9" onClick={() => setDialog({ kind: 'template' })}>
              <Wand2 className="mr-1 size-4" /> Tạo nhanh từ mẫu
            </Button>
            <Button size="sm" variant="outline" className="h-9" onClick={() => setDialog({ kind: 'policy', policy: null })}>
              <Plus className="mr-1 size-4" /> Tạo chính sách
            </Button>
            <Button size="sm" variant="outline" className="h-9" onClick={() => setDialog({ kind: 'exception' })}>
              <UserCog className="mr-1 size-4" /> Ngoại lệ cho một nhân viên
            </Button>
            <Button
              size="sm"
              className="h-9 bg-blue-600 font-semibold text-white hover:bg-blue-700"
              disabled={!policies.length}
              onClick={() => setDialog({ kind: 'assign', assignment: null })}
            >
              Áp dụng chính sách
            </Button>
          </div>
        ) : null}
      </div>

      {error ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}

      {!loading && !error && policies.length === 0 ? (
        <EmptyPanel
          icon={Sparkles}
          title="Chưa có chính sách lương"
          description="Bắt đầu nhanh bằng mẫu: lương theo công, phụ cấp ăn trưa, chuyên cần, tăng ca, bảo hiểm và thuế TNCN. Số liệu mẫu cần kiểm theo văn bản hiện hành; sửa được sau khi tạo."
          action={
            canManage ? (
              <Button size="sm" className="h-9 bg-blue-600 text-white hover:bg-blue-700" onClick={() => setDialog({ kind: 'template' })}>
                Tạo nhanh từ mẫu
              </Button>
            ) : undefined
          }
        />
      ) : null}

      <Block
        title="Áp dụng cho ai"
        testId="pay-policy-assignments"
        description={HRM_PAY_POLICY_PRIORITY_NOTE}
        actions={
          <span className="flex items-center gap-2 text-[13px] text-slate-600">
            <SettingsSwitch label="Hiện cả phân công đã huỷ" checked={showCancelled} onChange={setShowCancelled} />
            Hiện cả phân công đã huỷ
          </span>
        }
      >
        <SortableTable
          label="Phân công chính sách lương"
          columns={assignmentColumns}
          rows={shownAssignments}
          rowKey={(a) => a.id}
          loading={loading}
          empty="Chưa áp chính sách cho ai. Nhân viên không có chính sách sẽ được báo khi lập bảng lương."
        />
      </Block>

      <Block title="Chính sách" testId="pay-policy-cards">
        {policies.length ? (
          <div className="grid grid-cols-1 gap-3 @lg:grid-cols-2 @4xl:grid-cols-3">
            {policies.map((policy) => {
              const latest = policy.versions[0];
              return (
                <button
                  key={policy.id}
                  type="button"
                  data-testid="pay-policy-card"
                  onClick={() => setDialog({ kind: 'policy', policy })}
                  className="flex flex-col items-start gap-1.5 rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-blue-300 hover:bg-blue-50/30"
                >
                  <span className="flex w-full items-start justify-between gap-2">
                    <span className="text-[15px] font-bold text-slate-900">{policy.name}</span>
                    <StatusPill tone={policy.status === 'ACTIVE' ? 'green' : 'slate'}>
                      {policy.status === 'ACTIVE' ? 'Đang dùng' : 'Ngừng dùng'}
                    </StatusPill>
                  </span>
                  <span className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-slate-600">
                    <span className="flex items-center gap-1">
                      <Layers aria-hidden="true" className="size-3.5" /> {policy.itemCount} khoản
                    </span>
                    <span className="flex items-center gap-1">
                      <Users aria-hidden="true" className="size-3.5" /> {policy.assignmentCount} đối tượng đang áp dụng
                    </span>
                  </span>
                  {latest ? (
                    <span className="text-[12px] text-slate-500">
                      Phiên bản {latest.versionNo} từ {viDate(latest.effectiveFrom)}
                    </span>
                  ) : null}
                  {policy.description ? <span className="text-[12px] text-slate-500">{policy.description}</span> : null}
                </button>
              );
            })}
          </div>
        ) : (
          <p className="text-[13px] text-slate-500">{loading ? 'Đang tải...' : 'Chưa có chính sách.'}</p>
        )}
      </Block>

      <Block
        title={`Khoản lương (${items.length})`}
        collapsible
        defaultOpen={false}
        testId="pay-items-block"
        description="Danh mục tên các dòng trên phiếu lương. Cách tính của từng khoản chọn trong chính sách."
        actions={
          canManage ? (
            <Button size="sm" variant="outline" className="h-8" onClick={() => setDialog({ kind: 'item', item: null })}>
              <Plus className="mr-1 size-4" /> Thêm khoản
            </Button>
          ) : undefined
        }
      >
        <SortableTable
          label="Khoản lương"
          columns={itemColumns}
          rows={items}
          rowKey={(i) => i.id}
          loading={loading}
          empty="Chưa có khoản lương."
          onRowClick={canManage ? (item) => setDialog({ kind: 'item', item }) : undefined}
        />
      </Block>

      <Block
        title={`Nhóm nhân viên (${groups.length})`}
        collapsible
        defaultOpen={false}
        testId="pay-groups-block"
        description="Nhóm tự đặt để áp chính sách cho một tập người không theo phòng ban, ví dụ lái xe, ca đêm."
        actions={
          canManage ? (
            <Button size="sm" variant="outline" className="h-8" onClick={() => setDialog({ kind: 'group', group: null })}>
              <Plus className="mr-1 size-4" /> Thêm nhóm
            </Button>
          ) : undefined
        }
      >
        {groups.length ? (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {groups.map((group) => (
              <li key={group.id}>
                <button
                  type="button"
                  onClick={() => setDialog({ kind: 'group', group })}
                  className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-left text-[14px] hover:bg-slate-50"
                >
                  <span className="font-semibold text-slate-800">{group.name}</span>
                  <span className="flex items-center gap-2 text-[13px] text-slate-500">
                    {group.members.filter((m) => !m.effectiveTo || m.effectiveTo >= new Date().toLocaleDateString('en-CA')).length} thành
                    viên
                    {group.status !== 'ACTIVE' ? <StatusPill tone="slate">Ngừng dùng</StatusPill> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-slate-500">Chưa có nhóm.</p>
        )}
      </Block>

      <Block title="Xem thử" testId="pay-policy-preview-block" description="Chọn nhân viên và tháng để xem các khoản sẽ áp dụng và khoản đó lấy từ đâu.">
        <div className="flex flex-wrap items-center gap-2">
          <SearchableSelect
            height={36}
            className="min-w-[260px] flex-1 @lg:max-w-sm"
            value={previewEmployee}
            placeholder="Chọn nhân viên..."
            options={employeeOptions}
            onChange={setPreviewEmployee}
          />
          <MonthStepper month={previewMonth} onChange={setPreviewMonth} />
        </div>
        {preview.loading ? <p className="text-[13px] text-slate-500">Đang tải...</p> : null}
        {preview.error && !preview.loading ? (
          <InfoNote tone="red" role="alert">
            {preview.error}
          </InfoNote>
        ) : null}
        {preview.preview && !preview.loading ? <PayPolicyPreviewView preview={preview.preview} /> : null}
      </Block>

      {dialog?.kind === 'template' ? <TemplateDialog onClose={close} onCreated={() => void load()} /> : null}
      {dialog?.kind === 'policy' ? (
        <PolicyEditorDialog
          policy={dialog.policy}
          items={items}
          canManage={canManage}
          onClose={close}
          onSaved={() => void load()}
          onItemCreated={itemCreated}
        />
      ) : null}
      {dialog?.kind === 'assign' || dialog?.kind === 'exception' ? (
        <AssignmentDialog
          assignment={dialog.kind === 'assign' ? dialog.assignment : null}
          exception={dialog.kind === 'exception'}
          policies={policies}
          items={items}
          groups={groups}
          scopeOptions={scopeOptions}
          onClose={close}
          onSaved={() => void load()}
          onItemCreated={itemCreated}
        />
      ) : null}
      {dialog?.kind === 'item' ? <PayItemDialog item={dialog.item} onClose={close} onSaved={() => void load()} /> : null}
      {dialog?.kind === 'group' ? (
        <GroupDialog
          group={dialog.group}
          canManage={canManage}
          scopeOptions={scopeOptions}
          onClose={close}
          onSaved={(group) => setGroups((prev) => (prev.some((g) => g.id === group.id) ? prev.map((g) => (g.id === group.id ? group : g)) : [...prev, group]))}
        />
      ) : null}
    </div>
  );
}
