'use client';

import {
  APPROVAL_FLOW_KINDS,
  APPROVAL_FLOW_KIND_LABELS,
  APPROVAL_FLOW_STATUS_LABELS,
  type ApprovalBinding,
  type ApprovalFlowKind,
  type ApprovalFlowSummary,
} from '@enterprise-platform/contracts-crm';
import { formatDateTime, SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { Copy, FileCheck2, GitBranch, Plus, Trash2, Workflow } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field } from '../components/crm-ui';
import {
  cloneApprovalFlow,
  createApprovalFlow,
  createApprovalFlowFromPolicy,
  deleteApprovalFlow,
  errorMessage,
  listApprovalFlows,
  setApprovalFlowStatus,
} from '../crm-api';
import { useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import { ActiveSwitch, SettingsHeader } from '../settings/settings-kit';
import { filterBySearch } from '../settings/settings.model';
import { actionsColumn, AvatarStack, Card, ChipGroup, DataTable, FilterBar, IconAction, PrimaryCell, SearchInput, TextCell, type DataColumn } from '../ui';
import { defaultFlowName, quoteApprovalRouteText } from './approval-flow.model';
import { ApprovalFlowDesigner, loadQuoteBinding, pausedFlowMessage } from './approval-flow-designer';
import { ApprovalThresholdsPanel } from '../settings/approval-settings';
import { ArrowLeft } from 'lucide-react';
import { PageHeader, Callout } from '../ui';
import { ConfirmDecision } from '../ui/confirm-decision';

type StatusFilter = 'all' | 'ACTIVE' | 'PAUSED';

/**
 * Quy trình duyệt của Kinh doanh (Cấu hình → Phê duyệt): danh sách luồng duyệt theo đối tượng (báo giá, đơn vượt hạn mức),
 * mỗi đối tượng một luồng Hoạt động. Bấm một dòng mở trình thiết kế sơ đồ. Quyền: xem `crm.approval_flow.read`; tạo, sửa,
 * nhân bản `.write`; kích hoạt, tạm dừng `.activate`; xoá `.delete`. Server kiểm quyền lại.
 */
export function ApprovalFlowsPage({ flowId, onOpenFlow }: { flowId?: string; onOpenFlow: (id?: string) => void }) {
  const { capabilities, people } = useCrm();
  const canWrite = capabilities.canWriteApprovalFlow === true;
  const canActivate = capabilities.canActivateApprovalFlow === true;
  const canDelete = capabilities.canDeleteApprovalFlow === true;

  const [items, setItems] = useState<ApprovalFlowSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [busyId, setBusyId] = useState<string>();
  const [creating, setCreating] = useState<'new' | 'policy' | null>(null);
  const [quoteBinding, setQuoteBinding] = useState<ApprovalBinding | null>();

  const reload = useCallback(() => {
    setLoading(true);
    setQuoteBinding(undefined);
    void loadQuoteBinding().then(setQuoteBinding);
    listApprovalFlows()
      .then((rows) => {
        setItems(rows);
        setError(undefined);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được danh sách Quy trình duyệt.')))
      .finally(() => setLoading(false));
  }, []);
  useEffect(reload, [reload]);

  const nameOf = useCallback(
    (userId: string | null) => (userId ? (people.find((person) => person.userId === userId)?.displayName ?? 'Người dùng khác') : 'Hệ thống'),
    [people],
  );

  const toggle = useCallback(
    async (row: ApprovalFlowSummary) => {
      setBusyId(row.id);
      try {
        await setApprovalFlowStatus(row.id, row.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE');
        toast.success(row.status === 'ACTIVE' ? await pausedFlowMessage(row.kind) : 'Đã kích hoạt: các luồng khác của cùng đối tượng được tạm dừng.');
        reload();
      } catch (cause) {
        toast.error(errorMessage(cause, 'Không đổi được trạng thái luồng.'));
      } finally {
        setBusyId(undefined);
      }
    },
    [reload],
  );

  /** Luồng đang chờ người dùng đồng ý bật hoặc tạm dừng. */
  const [toggling, setToggling] = useState<ApprovalFlowSummary>();

  const clone = useCallback(
    async (row: ApprovalFlowSummary) => {
      setBusyId(row.id);
      try {
        await cloneApprovalFlow(row.id);
        toast.success('Đã nhân bản luồng (ở trạng thái Tạm dừng).');
        reload();
      } catch (cause) {
        toast.error(errorMessage(cause, 'Không nhân bản được luồng.'));
      } finally {
        setBusyId(undefined);
      }
    },
    [reload],
  );

  const remove = useCallback(
    async (row: ApprovalFlowSummary) => {
      try {
        await deleteApprovalFlow(row.id);
        toast.success('Đã xoá luồng.');
        reload();
      } catch (cause) {
        toast.error(errorMessage(cause, 'Không xoá được luồng.'));
      }
    },
    [reload],
  );

  const rows = useMemo(
    () =>
      filterBySearch(items, search, (row) => [row.name, APPROVAL_FLOW_KIND_LABELS[row.kind]]).filter((row) => status === 'all' || row.status === status),
    [items, search, status],
  );

  const columns = useMemo<DataColumn<ApprovalFlowSummary>[]>(
    () => [
      { title: 'Tên quy trình', dataIndex: 'name', width: 260, render: (value: string, row) => <PrimaryCell title={value} sub={row.problems.length ? 'Chưa hoàn thiện' : `${row.stepCount} bước duyệt`} /> },
      { title: 'Đối tượng', dataIndex: 'kind', width: 200, sortValue: (row) => APPROVAL_FLOW_KIND_LABELS[row.kind], render: (value: ApprovalFlowKind) => <TextCell value={APPROVAL_FLOW_KIND_LABELS[value]} /> },
      {
        title: 'Trạng thái',
        dataIndex: 'status',
        width: 160,
        sortValue: (row) => APPROVAL_FLOW_STATUS_LABELS[row.status],
        render: (_: string, row) => (
          <ActiveSwitch
            checked={row.status === 'ACTIVE'}
            label={`${row.status === 'ACTIVE' ? 'Tạm dừng' : 'Kích hoạt'} luồng ${row.name}`}
            busy={busyId === row.id}
            disabled={!canActivate}
            onText={APPROVAL_FLOW_STATUS_LABELS.ACTIVE}
            offText={APPROVAL_FLOW_STATUS_LABELS.PAUSED}
            onChange={() => setToggling(row)}
          />
        ),
      },
      { title: 'Phiên bản', dataIndex: 'version', width: 100, render: (value: number) => <TextCell value={`v${value}`} /> },
      {
        title: 'Người theo dõi',
        key: 'followers',
        width: 150,
        sortKey: false,
        render: (_: unknown, row) => (row.followerUserIds.length ? <AvatarStack names={row.followerUserIds.map(nameOf)} /> : <TextCell value="—" />),
      },
      {
        title: 'Cập nhật',
        dataIndex: 'updatedAt',
        width: 190,
        render: (value: string, row) => <PrimaryCell title={formatDateTime(value)} sub={nameOf(row.updatedBy)} />,
      },
      actionsColumn<ApprovalFlowSummary>(
        (row) => (
          <span style={{ display: 'inline-flex', gap: 2 }}>
            <IconAction label={`Mở sơ đồ ${row.name}`} icon={<GitBranch size={15} />} onClick={() => onOpenFlow(row.id)} />
            {canWrite ? <IconAction label={`Nhân bản ${row.name}`} icon={<Copy size={15} />} disabled={busyId === row.id} onClick={() => void clone(row)} /> : null}
            {canDelete ? (
              <IconAction
                label={`Xoá ${row.name}`}
                icon={<Trash2 size={15} />}
                danger
                disabled={row.status === 'ACTIVE'}
                confirm={{ title: `Xoá luồng “${row.name}”?`, description: 'Hồ sơ đang duyệt theo luồng này vẫn chạy tiếp.', okText: 'Xoá', onConfirm: () => remove(row) }}
              />
            ) : null}
          </span>
        ),
        132,
      ),
    ],
    [busyId, canActivate, canDelete, canWrite, clone, nameOf, onOpenFlow, remove],
  );

  // Trang Ngưỡng duyệt: nơi duy nhất sửa ngưỡng, mở bằng nút ở dòng trạng thái đầu danh sách.
  if (flowId === 'thresholds') {
    return (
      <>
        <PageHeader
          title="Ngưỡng duyệt báo giá"
          description="Khi nào báo giá phải duyệt: hạn mức chiết khấu theo vai người lập, biên lợi nhuận tối thiểu, so lệch phương án kinh doanh."
          actions={
            <button type="button" className={styles.buttonGhost} onClick={() => onOpenFlow(undefined)}>
              <ArrowLeft size={14} /> Danh sách
            </button>
          }
        />
        <ApprovalThresholdsPanel />
      </>
    );
  }
  if (flowId) {
    return <ApprovalFlowDesigner flowId={flowId} onBack={() => onOpenFlow(undefined)} onChanged={reload} />;
  }

  const filtered = Boolean(search) || status !== 'all';
  const activeCount = items.filter((row) => row.status === 'ACTIVE').length;
  const actions = canWrite ? (
    <>
      <button type="button" className={styles.buttonGhost} onClick={() => setCreating('policy')}>
        <FileCheck2 size={15} /> Tạo từ cách duyệt hiện tại
      </button>
      <button type="button" className={styles.buttonPrimary} onClick={() => setCreating('new')}>
        <Plus size={15} /> Tạo quy trình
      </button>
    </>
  ) : undefined;

  return (
    <>
      <SettingsHeader tab="approval-flows" count={loading && !items.length ? undefined : items.length} actions={actions} />
      <Callout
        tone="info"
        role="status"
        actions={
          <a className={styles.buttonGhost} href="#settings/approval-flows/thresholds">
            Ngưỡng duyệt
          </a>
        }
      >
        {quoteApprovalRouteText(quoteBinding)}
      </Callout>
      <Card flush aria-label="Danh sách quy trình duyệt">
        <FilterBar
          active={filtered}
          onReset={() => {
            setSearch('');
            setStatus('all');
          }}
        >
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo tên, đối tượng…" aria-label="Tìm quy trình duyệt" />
          <ChipGroup<StatusFilter>
            aria-label="Lọc theo trạng thái"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'all', label: 'Tất cả', count: items.length },
              { value: 'ACTIVE', label: APPROVAL_FLOW_STATUS_LABELS.ACTIVE, count: activeCount },
              { value: 'PAUSED', label: APPROVAL_FLOW_STATUS_LABELS.PAUSED, count: items.length - activeCount },
            ]}
          />
        </FilterBar>
        <DataTable<ApprovalFlowSummary>
          tableId="crm.settings.approval-flows"
          aria-label="Bảng quy trình duyệt"
          rowKey="id"
          columns={columns}
          rows={rows}
          loading={loading}
          error={error}
          onRetry={reload}
          clientSort
          noun="quy trình"
          onRowClick={(row) => onOpenFlow(row.id)}
          empty={
            filtered
              ? { title: 'Không có quy trình phù hợp bộ lọc' }
              : {
                  title: 'Chưa có quy trình duyệt nào',
                  description: 'Đối tượng nào cần duyệt thì tạo quy trình cho đối tượng đó. Chưa có quy trình thì hợp đồng, đơn bán không cần duyệt; báo giá, phương án kinh doanh và đơn vượt hạn mức duyệt theo cách mặc định.',
                  icon: <Workflow size={22} />,
                  action: actions,
                }
          }
        />
      </Card>
      {toggling ? (
        <ConfirmDecision
          title={toggling.status === 'ACTIVE' ? `Tạm dừng luồng “${toggling.name}”?` : `Kích hoạt luồng “${toggling.name}”?`}
          confirmLabel={toggling.status === 'ACTIVE' ? 'Đồng ý tạm dừng' : 'Đồng ý kích hoạt'}
          onClose={() => setToggling(undefined)}
          onConfirm={() => toggle(toggling)}
        >
          <p className={styles.muted}>
            {toggling.status === 'ACTIVE'
              ? 'Các lần gửi duyệt từ giờ không đi theo luồng này nữa.'
              : 'Các lần gửi duyệt từ giờ đi theo luồng này; luồng khác của cùng đối tượng bị tạm dừng.'}
          </p>
        </ConfirmDecision>
      ) : null}
      {creating ? (
        <CreateFlowDialog
          mode={creating}
          onClose={() => setCreating(null)}
          onCreated={(id) => {
            setCreating(null);
            reload();
            onOpenFlow(id);
          }}
        />
      ) : null}
    </>
  );
}

function CreateFlowDialog({ mode, onClose, onCreated }: { mode: 'new' | 'policy'; onClose: () => void; onCreated: (id: string) => void }) {
  const [kind, setKind] = useState<ApprovalFlowKind>('QUOTE');
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  async function submit() {
    setSubmitting(true);
    setError(undefined);
    try {
      const created =
        mode === 'policy'
          ? await createApprovalFlowFromPolicy(kind)
          : await createApprovalFlow({ kind, name: name.trim() || defaultFlowName(kind), spec: { nodes: [] } });
      toast.success(mode === 'policy' ? 'Đã tạo quy trình mẫu (Tạm dừng). Chọn người thay thế khi không có quản lý, Lưu rồi Kích hoạt.' : 'Đã tạo quy trình (Tạm dừng).');
      onCreated(created.id);
    } catch (cause) {
      setError(errorMessage(cause, 'Không tạo được quy trình.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title={mode === 'policy' ? 'Tạo từ cách duyệt hiện tại' : 'Tạo quy trình duyệt'}
      subtitle={mode === 'policy' ? 'Chuyển cách duyệt đang chạy (ngưỡng, hạn mức công nợ) thành một luồng mẫu để bạn chọn người duyệt.' : undefined}
      submitLabel="Tạo"
      submitting={submitting}
      error={error}
      dirty={Boolean(name)}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Field label="Đối tượng duyệt" required>
          <SearchableSelect
            searchInDropdown
            hideDropdownSearch
            options={APPROVAL_FLOW_KINDS.filter((value) => mode === 'new' || value === 'QUOTE' || value === 'BUSINESS_PLAN' || value === 'ORDER_CREDIT').map((value) => ({ value, label: APPROVAL_FLOW_KIND_LABELS[value] }))}
            value={kind}
            name="Đối tượng duyệt"
            onChange={(value) => setKind(value as ApprovalFlowKind)}
          />
        </Field>
        {mode === 'new' ? (
          <Field label="Tên quy trình">
            <input className={styles.input} value={name} maxLength={120} placeholder={defaultFlowName(kind)} onChange={(event) => setName(event.target.value)} />
          </Field>
        ) : null}
      </div>
    </CrmDialog>
  );
}
