'use client';

import {
  APPROVAL_FLOW_KIND_LABELS,
  APPROVAL_FLOW_STATUS_LABELS,
  validateApprovalFlowSpec,
  type ApprovalBinding,
  type ApprovalFlow,
  type ApprovalFlowHistoryEntry,
  type ApprovalFlowKind,
  type ApprovalFlowOptions,
  type ApprovalFlowSpec,
} from '@enterprise-platform/contracts-crm';
import { formatDateTime, SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { ArrowLeft, Copy, Pause, Play, Redo2, Save, Undo2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Field } from '../components/crm-ui';
import { ConfirmDecision } from '../ui/confirm-decision';
import {
  cloneApprovalFlow,
  deleteApprovalFlow,
  errorMessage,
  listApprovalBindings,
  loadApprovalFlow,
  loadApprovalFlowOptions,
  saveApprovalFlow,
  setApprovalFlowStatus,
} from '../crm-api';
import { useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import { SwitchField, useSettingsDirty } from '../settings/settings-kit';
import { Callout, ErrorState, IconAction, LoadingState, personOptions } from '../ui';
import {
  addBranch,
  addStepToSlot,
  blankDecision,
  blankStep,
  insertNode,
  moveBranch,
  moveStepInList,
  quotePausedText,
  removeBranch,
  removeStep,
  replaceBranch,
  replaceStep,
  type StepSlot,
} from './approval-flow.model';
import { ApprovalFlowDiagram, type DiagramTarget } from './approval-flow-diagram';
import { BranchDialog, StepDialog } from './approval-flow-editors';
import local from './approval-flows.module.scss';

type DesignerTab = 'overview' | 'diagram' | 'history';

const TABS: readonly { id: DesignerTab; label: string }[] = [
  { id: 'overview', label: 'Tổng quan' },
  { id: 'diagram', label: 'Sơ đồ' },
  { id: 'history', label: 'Lịch sử' },
];

const HISTORY_LABELS: Readonly<Record<ApprovalFlowHistoryEntry['action'], string>> = {
  created: 'Tạo luồng',
  saved: 'Lưu sơ đồ',
  activated: 'Kích hoạt',
  paused: 'Tạm dừng',
  cloned: 'Nhân bản',
  settings: 'Đổi thiết lập',
};

/** Dòng QUOTE của `GET /approval-bindings` (server đã tính cả luồng Hoạt động); `null` khi không đọc được. */
export async function loadQuoteBinding(): Promise<ApprovalBinding | null> {
  try {
    return (await listApprovalBindings()).find((binding) => binding.kind === 'QUOTE') ?? null;
  } catch {
    return null;
  }
}

/** Thông báo sau khi tạm dừng: luồng Báo giá thì nói rõ báo giá trình từ giờ duyệt theo gì. */
export async function pausedFlowMessage(kind: ApprovalFlowKind): Promise<string> {
  return kind === 'QUOTE' ? quotePausedText(await loadQuoteBinding()) : 'Đã tạm dừng luồng.';
}

/** So sánh sâu bằng JSON có khoá sắp xếp (jsonb trả khoá theo thứ tự khác lúc ghi). */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Trình thiết kế một luồng duyệt (Cấu hình → Quy trình duyệt): ba thẻ Tổng quan, Sơ đồ, Lịch sử. Sơ đồ sửa bằng nút
 * "+" giữa các nút và bấm vào bước, điều kiện để mở hộp sửa; có Hoàn tác, Làm lại. Lưu một lần cho cả tên, người theo dõi và
 * sơ đồ. Luồng đang Hoạt động: lưu sơ đồ là công bố bản mới ngay cho các lần gửi duyệt sau (hồ sơ đang duyệt chạy tiếp theo
 * bản cũ).
 */
export function ApprovalFlowDesigner({ flowId, onBack, onChanged }: { flowId: string; onBack: () => void; onChanged?: () => void }) {
  const { capabilities, people, currentUserId } = useCrm();
  const canWrite = capabilities.canWriteApprovalFlow === true;
  const canActivate = capabilities.canActivateApprovalFlow === true;
  const canDelete = capabilities.canDeleteApprovalFlow === true;

  const [flow, setFlow] = useState<ApprovalFlow>();
  const [error, setError] = useState<string>();
  const [catalog, setCatalog] = useState<ApprovalFlowOptions>();
  const [tab, setTab] = useState<DesignerTab>('diagram');
  const [spec, setSpec] = useState<ApprovalFlowSpec>({ nodes: [] });
  const [past, setPast] = useState<ApprovalFlowSpec[]>([]);
  const [future, setFuture] = useState<ApprovalFlowSpec[]>([]);
  const [meta, setMeta] = useState({ name: '', description: '', followerUserIds: [] as string[], showDiagram: true });
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmingToggle, setConfirmingToggle] = useState(false);
  const [target, setTarget] = useState<DiagramTarget | null>(null);

  const load = useCallback(() => {
    loadApprovalFlow(flowId)
      .then((loaded) => {
        setFlow(loaded);
        setSpec(loaded.spec);
        setPast([]);
        setFuture([]);
        setMeta({ name: loaded.name, description: loaded.description, followerUserIds: [...loaded.followerUserIds], showDiagram: loaded.showDiagram });
        setError(undefined);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được luồng duyệt.')));
  }, [flowId]);
  useEffect(load, [load]);
  useEffect(() => {
    loadApprovalFlowOptions()
      .then(setCatalog)
      .catch(() => setCatalog(undefined));
  }, []);

  const dirty = useMemo(
    () =>
      Boolean(flow) &&
      (canonical(spec) !== canonical(flow?.spec) ||
        meta.name !== flow?.name ||
        meta.description !== flow?.description ||
        meta.showDiagram !== flow?.showDiagram ||
        canonical([...meta.followerUserIds].sort()) !== canonical([...(flow?.followerUserIds ?? [])].sort())),
    [flow, spec, meta],
  );
  useSettingsDirty(dirty && !saving);

  const issues = useMemo(() => (flow ? validateApprovalFlowSpec(flow.kind, spec) : []), [flow, spec]);
  const problemNodeIds = useMemo(() => new Set(issues.flatMap((issue) => (issue.nodeId ? [issue.nodeId] : []))), [issues]);

  const change = (next: ApprovalFlowSpec) => {
    setPast((current) => [...current.slice(-49), spec]);
    setFuture([]);
    setSpec(next);
  };
  const undo = () => {
    const previous = past.at(-1);
    if (!previous) return;
    setFuture((current) => [spec, ...current]);
    setPast(past.slice(0, -1));
    setSpec(previous);
  };
  const redo = () => {
    const next = future[0];
    if (!next) return;
    setPast((current) => [...current, spec]);
    setFuture(future.slice(1));
    setSpec(next);
  };

  if (error && !flow) return <ErrorState message={error} onRetry={load} />;
  if (!flow) return <LoadingState label="Đang tải luồng duyệt" />;

  const editable = canWrite && (flow.status !== 'ACTIVE' || canActivate);
  const nameOf = (userId: string | null) => (userId ? (people.find((person) => person.userId === userId)?.displayName ?? 'Người dùng khác') : 'Hệ thống');

  async function save() {
    if (!flow) return;
    setSaving(true);
    try {
      const saved = await saveApprovalFlow(flow.id, {
        name: meta.name,
        description: meta.description,
        spec,
        showDiagram: meta.showDiagram,
        followerUserIds: meta.followerUserIds,
        expectedVersion: flow.version,
      });
      toast.success(saved.status === 'ACTIVE' && saved.version !== flow.version ? 'Đã lưu và áp dụng cho các lần gửi duyệt sau.' : 'Đã lưu luồng duyệt.');
      setFlow(saved);
      setSpec(saved.spec);
      setPast([]);
      setFuture([]);
      onChanged?.();
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không lưu được luồng duyệt.'));
    } finally {
      setSaving(false);
    }
  }

  async function toggle() {
    if (!flow) return;
    setBusy(true);
    try {
      const next = await setApprovalFlowStatus(flow.id, flow.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE');
      toast.success(next.status === 'ACTIVE' ? 'Đã kích hoạt: các lần gửi duyệt từ giờ đi theo luồng này.' : await pausedFlowMessage(flow.kind));
      setFlow(next);
      onChanged?.();
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không đổi được trạng thái luồng.'));
    } finally {
      setBusy(false);
    }
  }

  async function clone() {
    if (!flow) return;
    setBusy(true);
    try {
      await cloneApprovalFlow(flow.id);
      toast.success('Đã nhân bản luồng (ở trạng thái Tạm dừng).');
      onChanged?.();
      onBack();
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không nhân bản được luồng.'));
      setBusy(false);
    }
  }

  async function remove() {
    if (!flow) return;
    try {
      await deleteApprovalFlow(flow.id);
      toast.success('Đã xoá luồng.');
      onChanged?.();
      onBack();
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không xoá được luồng.'));
    }
  }

  const openStep = target?.kind === 'step' ? findStep(spec, target.id) : undefined;
  const openBranch =
    target?.kind === 'branch'
      ? spec.nodes.flatMap((node) => (node.type === 'decision' && node.id === target.decisionId ? node.branches : [])).find((branch) => branch.id === target.branchId)
      : undefined;
  const branchList = target?.kind === 'branch' ? spec.nodes.flatMap((node) => (node.type === 'decision' && node.id === target.decisionId ? [node.branches] : []))[0] : undefined;

  const addStep = (slot: StepSlot) => {
    const step = blankStep('');
    change(addStepToSlot(spec, slot, step));
    setTarget({ kind: 'step', id: step.id });
  };

  return (
    <div className={local.designer}>
      <div className={local.head}>
        <button type="button" className={styles.buttonGhost} onClick={onBack}>
          <ArrowLeft size={14} /> Danh sách
        </button>
        <div className={local.headTitle}>
          <h2>{meta.name || flow.name}</h2>
          <span className={local.headMeta}>
            {APPROVAL_FLOW_KIND_LABELS[flow.kind]} · Phiên bản {flow.version} · Cập nhật {formatDateTime(flow.updatedAt)}
          </span>
        </div>
        <span className={`${local.badge} ${flow.status === 'ACTIVE' ? local.badgeActive : local.badgePaused}`}>{APPROVAL_FLOW_STATUS_LABELS[flow.status]}</span>
        <div className={local.toolbar}>
          {canActivate ? (
            <button type="button" className={flow.status === 'ACTIVE' ? styles.buttonGhost : styles.buttonPrimary} disabled={busy || dirty} title={dirty ? 'Lưu thay đổi trước' : undefined} onClick={() => setConfirmingToggle(true)}>
              {flow.status === 'ACTIVE' ? (
                <>
                  <Pause size={14} /> Tạm dừng
                </>
              ) : (
                <>
                  <Play size={14} /> Kích hoạt
                </>
              )}
            </button>
          ) : null}
          {canWrite ? (
            <button type="button" className={styles.buttonGhost} disabled={busy} onClick={() => void clone()}>
              <Copy size={14} /> Nhân bản
            </button>
          ) : null}
          {canDelete ? (
            <IconAction
              label="Xoá luồng"
              icon={<X size={15} />}
              danger
              disabled={flow.status === 'ACTIVE'}
              confirm={{ title: `Xoá luồng “${flow.name}”?`, description: 'Hồ sơ đang duyệt theo luồng này vẫn chạy tiếp.', okText: 'Xoá', onConfirm: remove }}
            />
          ) : null}
          {editable ? (
            <button type="button" className={styles.buttonPrimary} disabled={!dirty || saving} onClick={() => void save()}>
              <Save size={14} /> {saving ? 'Đang lưu…' : 'Lưu'}
            </button>
          ) : null}
        </div>
      </div>

      {flow.status === 'ACTIVE' ? (
        <Callout tone="info">Luồng đang Hoạt động: các lần gửi duyệt đều đi theo luồng này. Lưu sơ đồ là áp dụng bản mới cho các lần gửi sau.</Callout>
      ) : flow.problems.length || issues.length ? (
        <Callout tone="warning" title="Chưa kích hoạt được, cần hoàn thiện:">
          <ul className={local.problems}>
            {(issues.length ? issues.map((issue) => issue.message) : flow.problems).slice(0, 5).map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </Callout>
      ) : null}

      <div className={local.tabs} role="tablist" aria-label="Các thẻ của luồng">
        {TABS.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} className={tab === item.id ? `${local.tab} ${local.tabActive}` : local.tab} onClick={() => setTab(item.id)}>
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'overview' ? (
        <div className={local.panel}>
          <div className={local.formGrid}>
            <Field label="Tên quy trình" required>
              <input className={styles.input} value={meta.name} maxLength={120} readOnly={!canWrite} onChange={(event) => setMeta({ ...meta, name: event.target.value })} />
            </Field>
            <Field label="Đối tượng">
              <input className={styles.input} value={APPROVAL_FLOW_KIND_LABELS[flow.kind]} readOnly />
            </Field>
            <Field label="Mô tả" wide>
              <textarea className={styles.textarea} rows={2} maxLength={500} value={meta.description} readOnly={!canWrite} onChange={(event) => setMeta({ ...meta, description: event.target.value })} />
            </Field>
          </div>
          <Field label="Người theo dõi" hint="Nhận thông báo kết quả của mỗi hồ sơ duyệt theo luồng này.">
            <div>
              {meta.followerUserIds.length ? (
                <div className={local.chips}>
                  {meta.followerUserIds.map((id) => (
                    <span key={id} className={local.chip}>
                      {nameOf(id)}
                      {canWrite ? (
                        <button type="button" aria-label={`Bỏ ${nameOf(id)}`} onClick={() => setMeta({ ...meta, followerUserIds: meta.followerUserIds.filter((item) => item !== id) })}>
                          <X size={12} />
                        </button>
                      ) : null}
                    </span>
                  ))}
                </div>
              ) : null}
              {canWrite ? (
                <SearchableSelect
                  options={personOptions(people, currentUserId).filter((option) => !meta.followerUserIds.includes(option.value))}
                  value=""
                  placeholder="Thêm người theo dõi"
                  searchPlaceholder="Gõ tên để tìm…"
                  emptyText="Không tìm thấy người phù hợp"
                  name="Thêm người theo dõi"
                  onChange={(value) => value && setMeta({ ...meta, followerUserIds: [...meta.followerUserIds, value] })}
                />
              ) : !meta.followerUserIds.length ? (
                <span className={local.hint}>Chưa có người theo dõi.</span>
              ) : null}
            </div>
          </Field>
          <SwitchField
            checked={meta.showDiagram}
            label="Hiển thị sơ đồ duyệt trong chi tiết đối tượng"
            help="Hồ sơ đang duyệt theo luồng này hiện thanh tiến trình: đã duyệt, đang chờ ai, chưa tới."
            disabled={!canWrite}
            onChange={(next) => setMeta({ ...meta, showDiagram: next })}
          />
        </div>
      ) : null}

      {tab === 'diagram' ? (
        <>
          {editable ? (
            <div className={local.canvasBar}>
              <button type="button" className={styles.buttonGhost} disabled={!past.length} onClick={undo} aria-label="Hoàn tác">
                <Undo2 size={14} /> Hoàn tác
              </button>
              <button type="button" className={styles.buttonGhost} disabled={!future.length} onClick={redo} aria-label="Làm lại">
                <Redo2 size={14} /> Làm lại
              </button>
              <span className={local.hint}>Bấm “+” giữa các nút để thêm bước duyệt hoặc điều kiện; bấm vào một khối để sửa.</span>
            </div>
          ) : canWrite ? (
            <Callout tone="info">Luồng đang Hoạt động: sửa sơ đồ cần thêm quyền Kích hoạt. Bạn có thể tạm dừng hoặc nhân bản luồng để chỉnh.</Callout>
          ) : null}
          <ApprovalFlowDiagram
            flowKind={flow.kind}
            spec={spec}
            editable={editable}
            problemNodeIds={problemNodeIds}
            onOpen={setTarget}
            onInsert={(index, what) => {
              if (what === 'step') {
                const step = blankStep('');
                change(insertNode(spec, index, step));
                setTarget({ kind: 'step', id: step.id });
              } else {
                const decision = blankDecision(flow.kind);
                change(insertNode(spec, index, decision));
                setTarget({ kind: 'branch', decisionId: decision.id, branchId: decision.branches[0].id });
              }
            }}
            onAddStep={addStep}
            onAddBranch={(decisionId) => change(addBranch(spec, decisionId, flow.kind))}
          />
          {!spec.nodes.length && editable ? <span className={local.hint}>Sơ đồ còn trống: bấm “+” để thêm bước duyệt đầu tiên.</span> : null}
        </>
      ) : null}

      {tab === 'history' ? (
        <div className={local.panel}>
          <ul className={local.history} aria-label="Lịch sử luồng duyệt">
            {flow.history.map((entry, index) => (
              <li key={`${entry.at}-${index}`}>
                <span className={local.historyAt}>{formatDateTime(entry.at)}</span>
                <span>
                  <strong>{HISTORY_LABELS[entry.action]}</strong> (phiên bản {entry.version}) bởi {nameOf(entry.by)}
                  {entry.note ? ` — ${entry.note}` : ''}
                </span>
              </li>
            ))}
            {!flow.history.length ? <li>Chưa có lịch sử.</li> : null}
          </ul>
        </div>
      ) : null}

      {openStep ? (
        <StepDialog
          key={openStep.id}
          step={openStep}
          catalog={catalog}
          readOnly={!editable}
          canMove={{ up: true, down: true }}
          onClose={() => {
            // Bước vừa thêm mà chưa điền gì: đóng hộp là bỏ luôn, không để lại bước trống.
            if (editable && !openStep.name.trim() && !openStep.approvers.length) change(removeStep(spec, openStep.id));
            setTarget(null);
          }}
          onSave={(next) => {
            change(replaceStep(spec, next));
            setTarget(null);
          }}
          onDelete={() => {
            change(removeStep(spec, openStep.id));
            setTarget(null);
          }}
          onMove={(direction) => change(moveStepInList(spec, openStep.id, direction))}
        />
      ) : null}
      {openBranch && target?.kind === 'branch' && branchList ? (
        <BranchDialog
          key={openBranch.id}
          kind={flow.kind}
          branch={openBranch}
          catalog={catalog}
          readOnly={!editable}
          canMove={{ up: branchList[0]?.id !== openBranch.id, down: branchList.at(-1)?.id !== openBranch.id }}
          onClose={() => setTarget(null)}
          onSave={(next) => {
            change(replaceBranch(spec, target.decisionId, next));
            setTarget(null);
          }}
          onDelete={() => {
            change(removeBranch(spec, target.decisionId, openBranch.id));
            setTarget(null);
          }}
          onMove={(direction) => change(moveBranch(spec, target.decisionId, openBranch.id, direction))}
        />
      ) : null}
      {confirmingToggle ? (
        <ConfirmDecision
          title={flow.status === 'ACTIVE' ? `Tạm dừng luồng “${flow.name}”?` : `Kích hoạt luồng “${flow.name}”?`}
          confirmLabel={flow.status === 'ACTIVE' ? 'Đồng ý tạm dừng' : 'Đồng ý kích hoạt'}
          onClose={() => setConfirmingToggle(false)}
          onConfirm={toggle}
        >
          <p className={styles.muted}>
            {flow.status === 'ACTIVE'
              ? 'Các lần gửi duyệt từ giờ không đi theo luồng này nữa.'
              : 'Các lần gửi duyệt từ giờ đi theo luồng này; luồng khác của cùng đối tượng bị tạm dừng.'}
          </p>
        </ConfirmDecision>
      ) : null}
    </div>
  );
}

function findStep(spec: ApprovalFlowSpec, id: string) {
  for (const node of spec.nodes) {
    if (node.type === 'step') {
      if (node.id === id) return node;
      continue;
    }
    for (const branch of node.branches) {
      const found = branch.steps.find((step) => step.id === id);
      if (found) return found;
    }
    const other = node.otherwise.find((step) => step.id === id);
    if (other) return other;
  }
  return undefined;
}
