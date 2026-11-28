'use client';

import {
  STAGE_ASSIGNEE_RULES,
  STAGE_SEMANTIC_LABELS,
  type AdminPipeline,
  type AdminPipelineStage,
  type CrmDocumentType,
  type PipelineProfile,
  type PipelineTemplate,
  type StageAssigneeRule,
  type StageRequirementInput,
  type StageSemantic,
} from '@enterprise-platform/contracts-crm';
import { Popconfirm, SearchableSelect, toast, VnNumberInput } from '@enterprise-platform/shared-ui';
import { ArrowDown, ArrowUp, GitBranch, Plus, Settings2, Star, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import {
  createPipeline,
  createPipelineStage,
  deletePipeline,
  deletePipelineStage,
  errorMessage,
  listAdminPipelines,
  listDocumentTypes,
  listPipelineTemplates,
  reorderPipelineStages,
  reorderPipelines,
  setDefaultPipeline,
  setStageRequirements,
  setStageTransitions,
  updatePipeline,
  updatePipelineStage,
} from '../crm-api';
import { labelOptions, useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import { Callout, Card, ChipGroup, EmptyState, FieldGroup, FormSection, IconAction, LoadingState, PersonSelect, Steps, type StepState } from '../ui';
import local from './pipeline-settings.module.scss';
import {
  ASSIGNEE_RULE_LABELS,
  MAX_MANAGER_LEVEL,
  PIPELINE_CODE_PATTERN,
  PIPELINE_PROFILE_LABELS,
  REQUIREMENT_KIND_LABELS,
  STAGE_LOCK_HINT,
  TENDER_CARE_HINT,
  assigneeParamError,
  assigneeParamValue,
  defaultRequirementMessage,
  fieldRefOptions,
  moveId,
  normalizePipelineCode,
  pipelineActiveBlock,
  pipelineDefaultBlock,
  pipelineDeleteBlock,
  requirementFormError,
  requirementKindsFor,
  requirementNeedsRef,
  stageDeleteBlock,
  stageFormError,
  stageLabel,
  toRequirementInput,
  transitionTargets,
} from './pipeline.model';
import { ActiveSwitch, SettingsHeader, SwitchField, useSettingsDirty } from './settings-kit';

/** Trạng thái một giai đoạn trên thanh xem trước luồng: Thắng xanh lá, Thua đỏ, đã tắt gạch ngang, đang mở viền xanh. */
export function stageStepState(stage: Pick<AdminPipelineStage, 'semantic' | 'active'>, selected: boolean): StepState {
  if (!stage.active) return 'skipped';
  if (selected) return 'current';
  if (stage.semantic === 'WON') return 'done';
  if (stage.semantic === 'LOST') return 'rejected';
  return 'pending';
}

/**
 * "Cấu hình luồng" (P2G-03): quản trị luồng cơ hội, giai đoạn, bước chuyển, điều kiện chuyển, cờ bỏ qua và quy tắc gán
 * người. Chỉ `crm.manage` (thẻ nằm trong Cấu hình; server kiểm quyền lại). Gộp luôn công tắc "Gợi ý chăm sóc lại khi Thua"
 * của P2F-02. Giai đoạn cấu hình trong ngăn kéo: thông tin, người đảm nhận, bước chuyển, điều kiện; lưu một lần.
 */
export function PipelineSettings() {
  const [pipelines, setPipelines] = useState<AdminPipeline[]>([]);
  const [templates, setTemplates] = useState<PipelineTemplate[]>([]);
  const [documentTypes, setDocumentTypes] = useState<CrmDocumentType[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [stageId, setStageId] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [addingStage, setAddingStage] = useState(false);

  useEffect(() => {
    listAdminPipelines()
      .then((rows) => {
        setPipelines(rows);
        setSelectedId((current) => current ?? rows.find((row) => row.isDefault)?.id ?? rows[0]?.id);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được các luồng.')))
      .finally(() => setLoading(false));
    listPipelineTemplates()
      .then(setTemplates)
      .catch(() => setTemplates([]));
    listDocumentTypes(true)
      .then(setDocumentTypes)
      .catch(() => setDocumentTypes([]));
  }, []);

  const pipeline = pipelines.find((row) => row.id === selectedId) ?? pipelines[0];
  const stage = pipeline?.stages.find((row) => row.id === stageId);

  /** Chạy một thao tác ghi; thành công thì thay danh sách luồng, thất bại thì hiện đúng lời server. */
  const apply = useCallback(async (action: () => Promise<AdminPipeline[]>, success: string, fallback: string): Promise<boolean> => {
    setBusy(true);
    setError(undefined);
    try {
      setPipelines(await action());
      toast.success(success);
      return true;
    } catch (cause) {
      setError(errorMessage(cause, fallback));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const create = (
    <button type="button" className={styles.buttonPrimary} onClick={() => setCreating(true)}>
      <Plus size={15} /> Tạo luồng
    </button>
  );

  return (
    <>
      <SettingsHeader tab="pipelines" count={loading ? undefined : pipelines.length} actions={create} />
      {error ? (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      ) : null}
      <div className={local.layout}>
        <Card flush title="Luồng cơ hội" subtitle="Thứ tự ở đây là thứ tự trong ô chọn luồng." icon={<GitBranch size={16} aria-hidden />} aria-label="Danh sách luồng">
          {loading ? (
            <div className={local.padded}>
              <LoadingState lines={4} />
            </div>
          ) : pipelines.length === 0 ? (
            <EmptyState compact title="Chưa có luồng nào" description="Tạo luồng đầu tiên từ khung trống hoặc từ mẫu." action={create} />
          ) : (
            <ol className={local.list}>
              {pipelines.map((row, index) => (
                <li key={row.id} className={row.id === pipeline?.id ? local.itemActive : local.item}>
                  <button
                    type="button"
                    className={local.itemMain}
                    aria-current={row.id === pipeline?.id}
                    onClick={() => {
                      setSelectedId(row.id);
                      setStageId(undefined);
                    }}
                  >
                    <span className={local.itemTitle}>
                      {row.name}
                      {row.isDefault ? <StatusPill tone="info">Mặc định</StatusPill> : null}
                      {!row.active ? <StatusPill tone="neutral">Đã tắt</StatusPill> : null}
                    </span>
                    <span className={local.itemMeta}>
                      <span className={styles.mono}>{row.code}</span>
                      <span>{PIPELINE_PROFILE_LABELS[row.profile]}</span>
                      <span>{row.stages.length} giai đoạn</span>
                      <span>{row.opportunityCount.toLocaleString('vi-VN')} cơ hội</span>
                    </span>
                  </button>
                  <span className={local.moveButtons}>
                    <IconAction
                      label={`Đưa luồng ${row.name} lên`}
                      icon={<ArrowUp size={14} />}
                      disabled={busy || index === 0}
                      onClick={() => void apply(() => reorderPipelines(moveId(pipelines.map((p) => p.id), row.id, -1)), 'Đã đổi thứ tự luồng.', 'Không đổi được thứ tự luồng.')}
                    />
                    <IconAction
                      label={`Đưa luồng ${row.name} xuống`}
                      icon={<ArrowDown size={14} />}
                      disabled={busy || index === pipelines.length - 1}
                      onClick={() => void apply(() => reorderPipelines(moveId(pipelines.map((p) => p.id), row.id, 1)), 'Đã đổi thứ tự luồng.', 'Không đổi được thứ tự luồng.')}
                    />
                  </span>
                </li>
              ))}
            </ol>
          )}
        </Card>

        <div className={local.column}>
          {pipeline ? (
            <>
              <PipelineHeader key={pipeline.id} pipeline={pipeline} busy={busy} apply={apply} onDeleted={() => setSelectedId(undefined)} />
              <Card
                title="Giai đoạn"
                subtitle="Bấm một giai đoạn để cấu hình người đảm nhận, bước chuyển và điều kiện."
                aria-label="Giai đoạn của luồng"
                extra={
                  <button type="button" className={styles.buttonGhost} onClick={() => setAddingStage(true)}>
                    <Plus size={14} /> Thêm giai đoạn
                  </button>
                }
              >
                {pipeline.stages.length ? (
                  <Steps
                    aria-label={`Các giai đoạn của ${pipeline.name}`}
                    steps={pipeline.stages.map((row) => ({
                      id: row.id,
                      label: row.name,
                      sub: `${STAGE_SEMANTIC_LABELS[row.semantic]} · ${row.defaultProbability}%`,
                      state: stageStepState(row, row.id === stage?.id),
                    }))}
                    onSelect={setStageId}
                  />
                ) : null}
                <StageList pipeline={pipeline} busy={busy} onSelect={setStageId} apply={apply} onDeleted={(id) => id === stageId && setStageId(undefined)} />
              </Card>
            </>
          ) : !loading ? (
            <Card>
              <EmptyState title="Chọn một luồng" description="Chọn luồng ở cột trái để xem và cấu hình giai đoạn." icon={<GitBranch size={22} />} />
            </Card>
          ) : null}
        </div>
      </div>

      {stage && pipeline ? (
        <StageDrawer
          key={`${pipeline.id}:${stage.id}`}
          pipeline={pipeline}
          stage={stage}
          documentTypes={documentTypes}
          onClose={() => setStageId(undefined)}
          onPipelines={setPipelines}
        />
      ) : null}
      {creating ? (
        <CreatePipelineDialog
          templates={templates}
          onClose={() => setCreating(false)}
          onCreated={(rows, code) => {
            setPipelines(rows);
            setSelectedId(rows.find((row) => row.code === code)?.id);
            setStageId(undefined);
            setCreating(false);
          }}
        />
      ) : null}
      {addingStage && pipeline ? (
        <AddStageDialog
          pipeline={pipeline}
          onClose={() => setAddingStage(false)}
          onCreated={(rows) => {
            setPipelines(rows);
            setAddingStage(false);
          }}
        />
      ) : null}
    </>
  );
}

type Apply = (action: () => Promise<AdminPipeline[]>, success: string, fallback: string) => Promise<boolean>;

function Reason({ text }: { text?: string }) {
  return text ? <p className={local.reason}>{text}</p> : null;
}

function PipelineHeader({ pipeline, busy, apply, onDeleted }: { pipeline: AdminPipeline; busy: boolean; apply: Apply; onDeleted: () => void }) {
  const [name, setName] = useState(pipeline.name);
  const tender = pipeline.profile === 'TENDER';
  const activeBlock = pipelineActiveBlock(pipeline);
  const defaultBlock = pipelineDefaultBlock(pipeline);
  const deleteBlock = pipelineDeleteBlock(pipeline);
  const nameChanged = name.trim() !== pipeline.name && name.trim() !== '';
  useSettingsDirty(nameChanged && !busy);

  return (
    <Card
      title={pipeline.name}
      subtitle={`${pipeline.code} · ${PIPELINE_PROFILE_LABELS[pipeline.profile]} · ${pipeline.opportunityCount.toLocaleString('vi-VN')} cơ hội`}
      aria-label="Thông tin luồng"
      extra={
        <span className={local.headerPills}>
          {pipeline.isDefault ? <StatusPill tone="info">Mặc định</StatusPill> : null}
          <StatusPill tone={pipeline.active ? 'success' : 'neutral'}>{pipeline.active ? 'Đang bật' : 'Đã tắt'}</StatusPill>
        </span>
      }
    >
      <form
        noValidate
        className={local.nameForm}
        onSubmit={(event) => {
          event.preventDefault();
          if (nameChanged) void apply(() => updatePipeline(pipeline.id, { name: name.trim() }), 'Đã lưu tên luồng.', 'Không lưu được tên luồng.');
        }}
      >
        <Field label="Tên luồng" required>
          <input className={styles.input} value={name} maxLength={200} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Mã luồng" hint="Không đổi sau khi tạo">
          <input className={styles.input} value={pipeline.code} disabled />
        </Field>
        <button type="submit" className={styles.buttonPrimary} disabled={busy || !nameChanged}>
          Lưu tên
        </button>
      </form>
      <SwitchField
        checked={!tender && pipeline.careSuggestion}
        disabled={tender || busy}
        label="Gợi ý chăm sóc lại khi cơ hội Thua"
        hint={tender ? TENDER_CARE_HINT : 'Cơ hội chuyển sang Thua thì nhắc người phụ trách hẹn chăm sóc lại khách.'}
        onChange={(next) => void apply(() => updatePipeline(pipeline.id, { careSuggestion: next }), 'Đã lưu cấu hình luồng.', 'Không lưu được cấu hình luồng.')}
      />
      <div className={local.actionRow}>
        <button
          type="button"
          className={styles.buttonGhost}
          disabled={busy || !!defaultBlock}
          title={defaultBlock}
          onClick={() => void apply(() => setDefaultPipeline(pipeline.id), 'Đã đặt luồng mặc định.', 'Không đặt được luồng mặc định.')}
        >
          <Star size={14} aria-hidden /> Đặt làm mặc định
        </button>
        <button
          type="button"
          className={styles.buttonGhost}
          disabled={busy || !!activeBlock}
          title={activeBlock}
          onClick={() =>
            void apply(
              () => updatePipeline(pipeline.id, { active: !pipeline.active }),
              pipeline.active ? 'Đã tắt luồng.' : 'Đã bật luồng.',
              'Không đổi được trạng thái luồng.',
            )
          }
        >
          {pipeline.active ? 'Tắt luồng' : 'Bật luồng'}
        </button>
        <Popconfirm
          title="Xoá luồng?"
          description="Chỉ xoá được luồng chưa có cơ hội. Không hoàn tác được."
          okText="Xoá"
          cancelText="Huỷ"
          okType="danger"
          disabled={!!deleteBlock}
          onConfirm={async () => {
            if (await apply(() => deletePipeline(pipeline.id), 'Đã xoá luồng.', 'Không xoá được luồng.')) onDeleted();
          }}
        >
          <button type="button" className={styles.buttonDangerGhost} disabled={busy || !!deleteBlock} title={deleteBlock}>
            <Trash2 size={14} aria-hidden /> Xoá luồng
          </button>
        </Popconfirm>
      </div>
      <Reason text={pipeline.isDefault ? undefined : defaultBlock} />
      <Reason text={pipeline.isDefault ? activeBlock : deleteBlock} />
    </Card>
  );
}

function StageList({
  pipeline,
  busy,
  onSelect,
  apply,
  onDeleted,
}: {
  pipeline: AdminPipeline;
  busy: boolean;
  onSelect: (id: string) => void;
  apply: Apply;
  onDeleted: (id: string) => void;
}) {
  const ids = pipeline.stages.map((row) => row.id);
  const reorder = (id: string, direction: -1 | 1) =>
    void apply(() => reorderPipelineStages(pipeline.id, moveId(ids, id, direction)), 'Đã đổi thứ tự giai đoạn.', 'Không đổi được thứ tự giai đoạn.');
  if (!pipeline.stages.length) {
    return <EmptyState compact title="Luồng chưa có giai đoạn" description='Bấm "Thêm giai đoạn" để bắt đầu.' />;
  }
  return (
    <ol className={local.stageList} aria-label="Danh sách giai đoạn">
      {pipeline.stages.map((row, index) => {
        const deleteBlock = stageDeleteBlock(row);
        return (
          <li key={row.id} className={row.active ? local.stage : `${local.stage} ${local.stageOff}`}>
            <span className={local.stageIndex} aria-hidden>
              {index + 1}
            </span>
            <button type="button" className={local.stageMain} onClick={() => onSelect(row.id)}>
              <span className={local.itemTitle}>
                {row.name}
                <StatusPill tone={row.semantic === 'WON' ? 'success' : row.semantic === 'LOST' ? 'danger' : 'info'}>{STAGE_SEMANTIC_LABELS[row.semantic]}</StatusPill>
                {row.skippable ? <StatusPill tone="warning">Có thể bỏ qua</StatusPill> : null}
              </span>
              <span className={local.itemMeta}>
                <span className={styles.mono}>{row.code}</span>
                <span>Xác suất {row.defaultProbability}%</span>
                <span>{ASSIGNEE_RULE_LABELS[row.assigneeRule]}</span>
                <span>{row.requirements.length} điều kiện</span>
                <span>{row.opportunityCount.toLocaleString('vi-VN')} cơ hội</span>
                {deleteBlock ? <span>Đã dùng: không xoá được</span> : null}
              </span>
            </button>
            <span className={local.stageActions}>
              <ActiveSwitch
                checked={row.active}
                label={`Bật giai đoạn ${row.name}`}
                onText="Bật"
                offText="Tắt"
                disabled={busy}
                onChange={() =>
                  void apply(
                    () => updatePipelineStage(pipeline.id, row.id, { active: !row.active }),
                    row.active ? 'Đã tắt giai đoạn.' : 'Đã bật giai đoạn.',
                    'Không đổi được trạng thái giai đoạn.',
                  )
                }
              />
              <IconAction label={`Đưa ${row.name} lên`} icon={<ArrowUp size={14} />} disabled={busy || index === 0} onClick={() => reorder(row.id, -1)} />
              <IconAction
                label={`Đưa ${row.name} xuống`}
                icon={<ArrowDown size={14} />}
                disabled={busy || index === pipeline.stages.length - 1}
                onClick={() => reorder(row.id, 1)}
              />
              <IconAction label={`Cấu hình giai đoạn ${row.name}`} icon={<Settings2 size={15} />} onClick={() => onSelect(row.id)} />
              <IconAction
                label={`Xoá giai đoạn ${row.name}`}
                icon={<Trash2 size={15} />}
                danger
                disabled={busy || !!deleteBlock}
                confirm={{
                  title: 'Xoá giai đoạn?',
                  description: 'Chỉ xoá được giai đoạn chưa từng dùng. Không hoàn tác được.',
                  okText: 'Xoá',
                  onConfirm: async () => {
                    if (await apply(() => deletePipelineStage(pipeline.id, row.id), 'Đã xoá giai đoạn.', 'Không xoá được giai đoạn.')) onDeleted(row.id);
                  },
                }}
              />
            </span>
          </li>
        );
      })}
    </ol>
  );
}

type RequirementRow = StageRequirementInput & { readonly uid: number };

interface StageInfo {
  readonly code: string;
  readonly name: string;
  readonly semantic: StageSemantic;
  readonly probability: string;
  readonly skippable: boolean;
  readonly rule: StageAssigneeRule;
  readonly param: string;
}

const infoOf = (stage: AdminPipelineStage): StageInfo => ({
  code: stage.code,
  name: stage.name,
  semantic: stage.semantic,
  probability: String(stage.defaultProbability),
  skippable: stage.skippable,
  rule: stage.assigneeRule,
  param: stage.assigneeParam ?? '',
});

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * Ngăn kéo cấu hình một giai đoạn: thông tin, người đảm nhận mặc định, bước chuyển tiếp theo và điều kiện chuyển vào.
 * Lưu một lần: chỉ gọi API của phần đã đổi, theo thứ tự thông tin, bước chuyển, điều kiện.
 */
function StageDrawer({
  pipeline,
  stage,
  documentTypes,
  onClose,
  onPipelines,
}: {
  pipeline: AdminPipeline;
  stage: AdminPipelineStage;
  documentTypes: readonly CrmDocumentType[];
  onClose: () => void;
  onPipelines: (rows: AdminPipeline[]) => void;
}) {
  const { people, currentUserId } = useCrm();
  const initial = useRef({
    info: infoOf(stage),
    next: [...stage.nextStageIds],
    requirements: stage.requirements.map((item) => ({ kind: item.kind, ref: item.ref, required: item.required, message: item.message })),
  }).current;
  const [info, setInfo] = useState<StageInfo>(initial.info);
  const [next, setNext] = useState<string[]>(initial.next);
  const uid = useRef(0);
  const [rows, setRows] = useState<RequirementRow[]>(() => initial.requirements.map((item) => ({ ...item, uid: ++uid.current })));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  const semanticOptions = useMemo(() => labelOptions(STAGE_SEMANTIC_LABELS), []);
  const ruleOptions = useMemo(() => STAGE_ASSIGNEE_RULES.map((item) => ({ value: item, label: ASSIGNEE_RULE_LABELS[item] })), []);
  const kindOptions = useMemo(() => requirementKindsFor(pipeline.profile).map((kind) => ({ value: kind, label: REQUIREMENT_KIND_LABELS[kind] })), [pipeline.profile]);
  const docOptions = useMemo(() => documentTypes.map((type) => ({ value: type.code, label: type.name, badge: type.code })), [documentTypes]);
  const targets = transitionTargets(pipeline, stage);

  const plainRows: StageRequirementInput[] = rows.map((row) => ({ kind: row.kind, ref: row.ref, required: row.required, message: row.message }));
  const infoChanged = JSON.stringify(info) !== JSON.stringify(initial.info);
  const nextChanged = !sameIds(next, initial.next);
  const requirementsChanged = JSON.stringify(plainRows) !== JSON.stringify(initial.requirements);
  const dirty = infoChanged || nextChanged || requirementsChanged;

  const patchInfo = (change: Partial<StageInfo>) => setInfo((current) => ({ ...current, ...change }));
  const patchRow = (id: number, change: Partial<StageRequirementInput>) => setRows((current) => current.map((row) => (row.uid === id ? { ...row, ...change } : row)));
  const refOptionsOf = (kind: StageRequirementInput['kind'], ref?: string) => {
    const options = kind === 'DOCUMENT_TYPE' ? docOptions : fieldRefOptions(kind);
    return ref && !options.some((option) => option.value === ref) ? [...options, { value: ref, label: ref }] : options;
  };
  const refLabel = (kind: StageRequirementInput['kind'], ref?: string) => refOptionsOf(kind, ref).find((option) => option.value === ref)?.label;

  async function submit() {
    const invalid = stageFormError({ code: stage.used ? undefined : info.code, name: info.name, probability: info.probability }) ?? assigneeParamError(info.rule, info.param);
    if (invalid) return setError(invalid);
    for (const [index, row] of plainRows.entries()) {
      const rowError = requirementFormError(row);
      if (rowError) return setError(`Điều kiện ${index + 1}: ${rowError}`);
    }
    setError(undefined);
    setSubmitting(true);
    try {
      if (infoChanged) {
        const body = {
          ...(!stage.used && normalizePipelineCode(info.code) !== stage.code ? { code: normalizePipelineCode(info.code) } : {}),
          name: info.name.trim(),
          ...(!stage.used && info.semantic !== stage.semantic ? { semantic: info.semantic } : {}),
          defaultProbability: info.probability.trim() === '' ? stage.defaultProbability : Number(info.probability),
          skippable: info.skippable,
          assigneeRule: info.rule,
          assigneeParam: assigneeParamValue(info.rule, info.param),
        };
        onPipelines(await updatePipelineStage(pipeline.id, stage.id, body));
      }
      if (nextChanged && info.semantic === 'OPEN') onPipelines(await setStageTransitions(pipeline.id, stage.id, next));
      if (requirementsChanged) onPipelines(await setStageRequirements(pipeline.id, stage.id, { requirements: plainRows.map(toRequirementInput) }));
      toast.success('Đã lưu giai đoạn.');
      onClose();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được giai đoạn.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      drawer
      wide
      title={`Giai đoạn: ${stage.name}`}
      subtitle={`${pipeline.name} · ${stage.code} · ${stage.opportunityCount.toLocaleString('vi-VN')} cơ hội đang ở đây`}
      submitLabel="Lưu giai đoạn"
      dirty={dirty}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      {stage.used ? <Callout tone="info">{STAGE_LOCK_HINT} Mã và nghĩa của giai đoạn bị khoá; các phần khác vẫn sửa được.</Callout> : null}
      <FormSection title="Thông tin giai đoạn">
        <Field label="Mã giai đoạn" hint={stage.used ? STAGE_LOCK_HINT : 'Chữ hoa, số, gạch dưới'}>
          <input className={styles.input} value={info.code} maxLength={32} disabled={stage.used} onChange={(event) => patchInfo({ code: event.target.value.toUpperCase() })} />
        </Field>
        <Field label="Tên giai đoạn" required>
          <input className={styles.input} value={info.name} maxLength={200} onChange={(event) => patchInfo({ name: event.target.value })} />
        </Field>
        <Field label="Nghĩa của giai đoạn" hint={stage.used ? STAGE_LOCK_HINT : undefined}>
          <SearchableSelect options={semanticOptions} value={info.semantic} disabled={stage.used} onChange={(value) => patchInfo({ semantic: value as StageSemantic })} />
        </Field>
        <Field label="Xác suất mặc định (%)" hint="Từ 0 đến 100">
          <VnNumberInput className={styles.input} maxDecimals={0} maxLength={3} value={info.probability} onChange={(value) => patchInfo({ probability: value })} />
        </Field>
        <SwitchField
          checked={info.skippable}
          label="Có thể bỏ qua giai đoạn này"
          hint="Cơ hội được chuyển thẳng qua giai đoạn này mà không phải dừng lại."
          onChange={(value) => patchInfo({ skippable: value })}
        />
      </FormSection>

      <FormSection title="Người đảm nhận mặc định" hint="Cơ hội vào giai đoạn này thì tự giao việc cho người theo quy tắc.">
        <Field label="Quy tắc gán">
          <SearchableSelect options={ruleOptions} value={info.rule} onChange={(value) => patchInfo({ rule: value as StageAssigneeRule, param: '' })} />
        </Field>
        {info.rule === 'FIXED_USER' ? (
          <Field label="Người được gán" required>
            <PersonSelect people={people} currentUserId={currentUserId} value={info.param} aria-label="Người được gán" onChange={(value) => patchInfo({ param: value })} />
          </Field>
        ) : null}
        {info.rule === 'MANAGER_LEVEL' ? (
          <Field label="Số bậc cấp trên" required hint={`Từ 1 đến ${MAX_MANAGER_LEVEL}`}>
            <VnNumberInput className={styles.input} maxDecimals={0} maxLength={2} value={info.param} onChange={(value) => patchInfo({ param: value })} />
          </Field>
        ) : null}
        {info.rule === 'POSITION' ? (
          <Field label="Mã chức danh" required hint="Mã (id) chức danh trong sơ đồ tổ chức">
            <input className={styles.input} value={info.param} maxLength={64} onChange={(event) => patchInfo({ param: event.target.value })} />
          </Field>
        ) : null}
      </FormSection>

      <FormSection title="Bước chuyển tiếp theo" hint="Từ giai đoạn này được chuyển sang các giai đoạn đã chọn." columns={1}>
        {info.semantic !== 'OPEN' ? (
          <p className={styles.muted}>Giai đoạn Thắng hoặc Thua là điểm cuối, không có bước chuyển đi.</p>
        ) : targets.length === 0 ? (
          <p className={styles.muted}>Luồng chưa có giai đoạn khác để chuyển tới.</p>
        ) : (
          <div className={local.targets}>
            {targets.map((target) => {
              const on = next.includes(target.id);
              return (
                <label key={target.id} className={on ? local.targetOn : local.target}>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => setNext((current) => (current.includes(target.id) ? current.filter((item) => item !== target.id) : [...current, target.id]))}
                  />
                  <span>{stageLabel(target)}</span>
                </label>
              );
            })}
          </div>
        )}
      </FormSection>

      <FormSection
        title="Điều kiện chuyển vào giai đoạn này"
        hint="Thiếu điều kiện thì người dùng thấy thông báo và chưa chuyển được."
        columns={1}
        extra={
          <button
            type="button"
            className={styles.buttonGhost}
            onClick={() => setRows((current) => [...current, { kind: 'REASON', message: defaultRequirementMessage('REASON'), required: true, uid: ++uid.current }])}
          >
            <Plus size={14} /> Thêm điều kiện
          </button>
        }
      >
        {rows.length === 0 ? <p className={styles.muted}>Chưa có điều kiện nào: chuyển vào tự do.</p> : null}
        {rows.map((row, index) => (
          <div key={row.uid} className={local.reqRow}>
            <span className={local.reqIndex} aria-hidden>
              {index + 1}
            </span>
            <div className={local.reqFields}>
              <SearchableSelect
                options={kindOptions}
                value={row.kind}
                name={`Loại điều kiện ${index + 1}`}
                onChange={(value) => {
                  const kind = value as StageRequirementInput['kind'];
                  patchRow(row.uid, { kind, ref: '', required: true, message: row.message || defaultRequirementMessage(kind) });
                }}
              />
              {requirementNeedsRef(row.kind) ? (
                <SearchableSelect
                  options={refOptionsOf(row.kind, row.ref)}
                  value={row.ref || undefined}
                  placeholder={row.kind === 'DOCUMENT_TYPE' ? 'Chọn loại tài liệu' : 'Chọn trường'}
                  onChange={(value) => patchRow(row.uid, { ref: value, message: row.message || defaultRequirementMessage(row.kind, refLabel(row.kind, value)) })}
                />
              ) : null}
              <input
                className={`${styles.input} ${local.reqMessage}`}
                value={row.message}
                maxLength={500}
                placeholder="Thông báo khi thiếu"
                aria-label={`Thông báo khi thiếu điều kiện ${index + 1}`}
                onChange={(event) => patchRow(row.uid, { message: event.target.value })}
              />
              {row.kind === 'DOCUMENT_TYPE' ? (
                <label className={styles.checkbox}>
                  <input type="checkbox" checked={row.required !== false} onChange={(event) => patchRow(row.uid, { required: event.target.checked })} />
                  <span>Bắt buộc (bỏ tích là chỉ nhắc)</span>
                </label>
              ) : null}
            </div>
            <IconAction label={`Bỏ điều kiện ${index + 1}`} icon={<Trash2 size={15} />} danger onClick={() => setRows((current) => current.filter((item) => item.uid !== row.uid))} />
          </div>
        ))}
      </FormSection>
    </CrmDialog>
  );
}

const BLANK_PREFIX = 'blank:';
const TEMPLATE_PREFIX = 'tpl:';

function CreatePipelineDialog({ templates, onClose, onCreated }: { templates: readonly PipelineTemplate[]; onClose: () => void; onCreated: (rows: AdminPipeline[], code: string) => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [source, setSource] = useState(`${BLANK_PREFIX}STANDARD`);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const options = useMemo(
    () => [
      { value: `${BLANK_PREFIX}STANDARD`, label: 'Khung trống (bán hàng tiêu chuẩn)' },
      { value: `${BLANK_PREFIX}TENDER`, label: 'Khung trống (chào thầu)' },
      ...templates.map((template) => ({ value: `${TEMPLATE_PREFIX}${template.id}`, label: `Mẫu: ${template.name}` })),
    ],
    [templates],
  );
  const template = source.startsWith(TEMPLATE_PREFIX) ? templates.find((item) => `${TEMPLATE_PREFIX}${item.id}` === source) : undefined;
  const dirty = Boolean(code || name) || source !== `${BLANK_PREFIX}STANDARD`;

  async function submit() {
    const normalized = normalizePipelineCode(code);
    if (!PIPELINE_CODE_PATTERN.test(normalized)) return setError('Mã gồm chữ hoa, số, gạch dưới, bắt đầu bằng chữ, tối đa 32 ký tự.');
    if (!name.trim()) return setError('Vui lòng nhập tên luồng.');
    setSubmitting(true);
    setError(undefined);
    try {
      const body = template
        ? { code: normalized, name: name.trim(), templateId: template.id }
        : { code: normalized, name: name.trim(), profile: source.slice(BLANK_PREFIX.length) as PipelineProfile };
      const rows = await createPipeline(body);
      toast.success('Đã tạo luồng.');
      onCreated(rows, normalized);
    } catch (cause) {
      setError(errorMessage(cause, 'Không tạo được luồng.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog open title="Tạo luồng" submitLabel="Tạo luồng" dirty={dirty} submitting={submitting} error={error} onClose={onClose} onSubmit={() => void submit()}>
      <FormSection>
        <Field label="Mã luồng" required hint="Chữ hoa, số, gạch dưới; không đổi sau khi tạo">
          <input className={styles.input} value={code} maxLength={32} onChange={(event) => setCode(event.target.value.toUpperCase())} />
        </Field>
        <Field label="Tên luồng" required>
          <input className={styles.input} value={name} maxLength={200} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Tạo từ" wide hint={template ? template.description : 'Khung trống gồm sẵn giai đoạn Mới, Thắng, Thua'}>
          <SearchableSelect options={options} value={source} onChange={(value) => setSource(value || `${BLANK_PREFIX}STANDARD`)} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

function AddStageDialog({ pipeline, onClose, onCreated }: { pipeline: AdminPipeline; onClose: () => void; onCreated: (rows: AdminPipeline[]) => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [semantic, setSemantic] = useState<StageSemantic>('OPEN');
  const [probability, setProbability] = useState('10');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const semanticOptions = useMemo(() => (Object.keys(STAGE_SEMANTIC_LABELS) as StageSemantic[]).map((value) => ({ value, label: STAGE_SEMANTIC_LABELS[value] })), []);
  const dirty = Boolean(code || name) || semantic !== 'OPEN' || probability !== '10';

  async function submit() {
    const invalid = stageFormError({ code, name, probability });
    if (invalid) return setError(invalid);
    setSubmitting(true);
    setError(undefined);
    try {
      const rows = await createPipelineStage(pipeline.id, {
        code: normalizePipelineCode(code),
        name: name.trim(),
        semantic,
        defaultProbability: probability.trim() === '' ? 0 : Number(probability),
      });
      toast.success('Đã thêm giai đoạn.');
      onCreated(rows);
    } catch (cause) {
      setError(errorMessage(cause, 'Không thêm được giai đoạn.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title="Thêm giai đoạn"
      subtitle={`Vào luồng ${pipeline.name}; giai đoạn mới đứng cuối, đổi thứ tự bằng mũi tên.`}
      submitLabel="Thêm giai đoạn"
      dirty={dirty}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection>
        <Field label="Mã giai đoạn" required hint="Chữ hoa, số, gạch dưới; khoá khi đã dùng">
          <input className={styles.input} value={code} maxLength={32} onChange={(event) => setCode(event.target.value.toUpperCase())} />
        </Field>
        <Field label="Tên giai đoạn" required>
          <input className={styles.input} value={name} maxLength={200} onChange={(event) => setName(event.target.value)} />
        </Field>
        <FieldGroup label="Nghĩa của giai đoạn">
          <ChipGroup<StageSemantic> aria-label="Nghĩa của giai đoạn" options={semanticOptions} value={semantic} onChange={setSemantic} />
        </FieldGroup>
        <Field label="Xác suất mặc định (%)" hint="Từ 0 đến 100">
          <VnNumberInput className={styles.input} maxDecimals={0} maxLength={3} value={probability} onChange={setProbability} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}
