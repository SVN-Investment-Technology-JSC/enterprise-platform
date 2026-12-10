'use client';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, Layers, Plus, UserCog, Users, Wand2 } from 'lucide-react';
import {
  HRM_PAY_DEDUCTION_CATEGORIES,
  HRM_PAY_ITEM_CATEGORY_LABELS,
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
import { PageTitle } from '../ui/page-title';
import { MonthStepper } from '../ui/month-stepper';
import { SortableTable, type SortableColumn } from '../ui/my-leave/sortable-table';
import { AssignmentDialog } from '../ui/pay-policy/assignment-dialog';
import { GroupDialog, PayItemDialog } from '../ui/pay-policy/catalog-dialogs';
import { PayPolicyPreviewView, usePayPolicyPreview } from '../ui/pay-policy/pay-policy-preview';
import { PolicyEditorDialog } from '../ui/pay-policy/policy-editor-dialog';
import { TemplateDialog } from '../ui/pay-policy/template-dialog';
import { InfoNote, SettingsSwitch, StatusPill } from '../ui/settings-kit';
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
  nested = false,
  testId,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  /** Mục con trong một khối khác: không viền, tiêu đề nhỏ hơn. */
  nested?: boolean;
  testId?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section
      aria-label={title}
      data-testid={testId}
      className={nested ? 'space-y-2 border-t border-slate-100 pt-3' : 'space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs'}
    >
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
        ) : nested ? (
          <h3 className="text-[14px] font-bold text-slate-800">{title}</h3>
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
      label: 'Áp dụng theo',
      width: 130,
      sortValue: (a) => ['EMPLOYEE', 'POSITION', 'UNIT', 'GROUP', 'COMPANY'].indexOf(a.scopeType),
      render: (a) => <span className="font-semibold text-slate-800">{HRM_PAY_POLICY_SCOPE_LABELS[a.scopeType]}</span>,
    },
    {
      key: 'target',
      label: 'Tên',
      width: 200,
      sortValue: (a) => a.scopeLabel,
      render: (a) => (a.scopeType === 'COMPANY' ? 'Mọi nhân viên' : a.scopeLabel),
    },
    { key: 'policy', label: 'Chính sách', width: 200, sortValue: (a) => a.policyName, render: (a) => a.policyName },
    {
      key: 'range',
      label: 'Thời gian',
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
                    description="Người hoặc nhóm này sẽ dùng khoản từ chính sách chung. Không huỷ được nếu đã dùng cho kỳ lương đã chốt."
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
      width: 190,
      sortValue: (i) => HRM_PAY_ITEM_CATEGORY_LABELS[i.category],
      render: (i) => (
        <span>
          {HRM_PAY_ITEM_CATEGORY_LABELS[i.category]}
          <span className="ml-1.5 text-slate-500">({HRM_PAY_DEDUCTION_CATEGORIES.includes(i.category) ? 'trừ' : 'cộng'})</span>
        </span>
      ),
    },
    { key: 'taxable', label: 'Chịu thuế', width: 100, sortValue: (i) => Number(i.taxable), render: (i) => (i.taxable ? 'Có' : 'Không') },
    { key: 'insurable', label: 'Tính bảo hiểm', width: 120, sortValue: (i) => Number(i.insurable), render: (i) => (i.insurable ? 'Có' : 'Không') },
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
      <PageTitle
        withTabs
        title="Chính sách lương"
        actions={
          canManage ? (
            <>
              <Button size="sm" variant="outline" className="h-9" onClick={() => setDialog({ kind: 'template' })}>
                <Wand2 className="mr-1 size-4" /> Tạo nhanh từ mẫu
              </Button>
              <Button size="sm" className="h-9 bg-blue-600 font-semibold text-white hover:bg-blue-700" onClick={() => setDialog({ kind: 'item', item: null })}>
                <Plus className="mr-1 size-4" /> Thêm khoản
              </Button>
            </>
          ) : undefined
        }
      />

      {error ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}

      <Block title="Danh mục khoản lương" testId="pay-items-block">
        <SortableTable
          label="Danh mục khoản lương"
          columns={itemColumns}
          rows={items}
          rowKey={(i) => i.id}
          loading={loading}
          empty="Chưa có khoản lương. Dùng Tạo nhanh từ mẫu để có sẵn các khoản thường dùng."
          onRowClick={canManage ? (item) => setDialog({ kind: 'item', item }) : undefined}
        />
      </Block>

      <Block
        title="Nâng cao"
        collapsible
        defaultOpen={false}
        testId="pay-advanced-block"
        actions={
          canManage ? (
            <>
              <Button size="sm" variant="outline" className="h-8" onClick={() => setDialog({ kind: 'policy', policy: null })}>
                <Plus className="mr-1 size-4" /> Tạo chính sách
              </Button>
              <Button size="sm" variant="outline" className="h-8" onClick={() => setDialog({ kind: 'exception' })}>
                <UserCog className="mr-1 size-4" /> Ngoại lệ cho một nhân viên
              </Button>
              <Button size="sm" variant="outline" className="h-8" disabled={!policies.length} onClick={() => setDialog({ kind: 'assign', assignment: null })}>
                Áp dụng chính sách
              </Button>
            </>
          ) : undefined
        }
      >
        <Block
          nested
          title="Áp dụng cho ai"
          testId="pay-policy-assignments"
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
            empty="Chưa áp chính sách cho ai."
          />
        </Block>

        <Block nested title="Chính sách" testId="pay-policy-cards">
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
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-[13px] text-slate-500">{loading ? 'Đang tải...' : 'Chưa có chính sách.'}</p>
          )}
        </Block>

        <Block
          nested
          title={`Nhóm nhân viên (${groups.length})`}
          testId="pay-groups-block"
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
                      {group.members.filter((m) => !m.effectiveTo || m.effectiveTo >= new Date().toLocaleDateString('en-CA')).length} thành viên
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

        <Block nested title="Xem thử" testId="pay-policy-preview-block">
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
