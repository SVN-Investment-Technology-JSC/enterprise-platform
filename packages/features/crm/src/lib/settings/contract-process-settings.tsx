'use client';

import {
  CONTRACT_PROCESS_LIMITS,
  CONTRACT_SIGNER_MODE_LABELS,
  CONTRACT_SIGNER_MODES,
  CONTRACT_STEP_GATE_LABELS,
  CONTRACT_STEP_GATES,
  CONTRACT_TYPE_LABELS,
  CONTRACT_TYPES,
  DEFAULT_CONTRACT_PROCESS_SETTINGS,
  type ApprovalFlowOptions,
  type ContractProcessSettings,
  type ContractProcessStep,
  type ContractStepAssignee,
  type ContractStepGate,
  type CrmDocumentType,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { ArrowDown, ArrowUp, FileSignature, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { OrgNodePicker } from '../approval-flows/org-node-picker';
import { CrmDialog, Field } from '../components/crm-ui';
import { errorMessage, listDocumentTypes, loadApprovalFlowOptions, loadContractProcessSettings, saveContractProcessSettings } from '../crm-api';
import { peopleOptions, useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import { Callout, Card, ChipGroup, ConfirmDecision, EmptyState, ErrorState, FieldGroup, FormSection, IconAction, LoadingState, useFormState } from '../ui';
import { blankStep, moveStep, sampleStep, stepError, stepSummary } from './contract-process.model';
import { ActiveSwitch, SettingsFormCard, SwitchField } from './settings-kit';

const TITLE = 'Các bước chuẩn bị hợp đồng';

interface Editing {
  readonly step: ContractProcessStep;
  readonly isNew: boolean;
}

/**
 * Bước chuẩn bị hợp đồng và cách ghi người ký của công ty (`crm.manage`, server kiểm lại). Sửa trong thẻ, chỉ áp dụng khi
 * bấm Lưu và đồng ý ở hộp xác nhận. Chưa cấu hình thì hợp đồng chạy như trước.
 */
export function ContractProcessCard() {
  const { capabilities } = useCrm();
  const canEdit = capabilities.isTenantAdmin || capabilities.canManage;
  const form = useFormState<ContractProcessSettings>(DEFAULT_CONTRACT_PROCESS_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [documentTypes, setDocumentTypes] = useState<readonly CrmDocumentType[]>([]);
  // `null`: không tải được (thường vì không có quyền xem Quy trình duyệt); khi đó chỉ chọn được người theo danh bạ.
  const [catalog, setCatalog] = useState<ApprovalFlowOptions | null>();
  const [editing, setEditing] = useState<Editing>();
  const [confirming, setConfirming] = useState(false);
  const { reset } = form;

  useEffect(() => {
    setLoadError(undefined);
    loadContractProcessSettings()
      .then((value) => {
        reset(value);
        setLoaded(true);
      })
      .catch((cause) => setLoadError(errorMessage(cause, 'Không tải được các bước chuẩn bị hợp đồng.')));
  }, [attempt, reset]);

  useEffect(() => {
    listDocumentTypes()
      .then(setDocumentTypes)
      .catch(() => undefined);
    loadApprovalFlowOptions()
      .then(setCatalog)
      .catch(() => setCatalog(null));
  }, []);

  if (!loaded) {
    return (
      <Card title={TITLE} icon={<FileSignature size={16} aria-hidden />}>
        {loadError ? <ErrorState compact message={loadError} onRetry={() => setAttempt((value) => value + 1)} /> : <LoadingState lines={4} />}
      </Card>
    );
  }

  const { steps, signerMode } = form.values;
  const setSteps = (next: readonly ContractProcessStep[]) => form.set('steps', next);
  const full = steps.length >= CONTRACT_PROCESS_LIMITS.steps;
  const addButton = (
    <button type="button" className={styles.buttonGhost} disabled={!canEdit || full} onClick={() => setEditing({ step: blankStep(), isNew: true })}>
      <Plus size={14} /> Thêm bước
    </button>
  );

  async function save() {
    const saved = await saveContractProcessSettings(form.values);
    reset(saved ?? form.values);
    toast.success('Đã lưu quy trình hợp đồng.');
  }

  const activeSteps = steps.filter((step) => step.active);
  const blocking = activeSteps.filter((step) => step.gate !== 'NONE');

  return (
    <>
      <SettingsFormCard
        title={TITLE}
        icon={<FileSignature size={16} aria-hidden />}
        dirty={form.dirty}
        submitDisabled={!canEdit}
        submitLabel="Lưu quy trình hợp đồng"
        onSubmit={() => setConfirming(true)}
        onReset={() => form.reset()}
      >
        {steps.length ? (
          <>
            <ol aria-label="Danh sách bước chuẩn bị" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {steps.map((step, index) => (
                <li key={step.id} aria-label={step.name} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                  <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                    <strong>
                      {index + 1}. {step.name}
                    </strong>
                    <div className={styles.muted}>{stepSummary(step, documentTypes)}</div>
                  </div>
                  <ActiveSwitch
                    checked={step.active}
                    label={`Dùng bước ${step.name}`}
                    onChange={canEdit ? (active) => setSteps(steps.map((item) => (item.id === step.id ? { ...item, active } : item))) : undefined}
                  />
                  <span>
                    <IconAction label={`Đưa lên ${step.name}`} icon={<ArrowUp size={15} />} disabled={!canEdit || index === 0} onClick={() => setSteps(moveStep(steps, step.id, -1))} />
                    <IconAction label={`Đưa xuống ${step.name}`} icon={<ArrowDown size={15} />} disabled={!canEdit || index === steps.length - 1} onClick={() => setSteps(moveStep(steps, step.id, 1))} />
                    <IconAction label={`Sửa bước ${step.name}`} icon={<Pencil size={15} />} disabled={!canEdit} onClick={() => setEditing({ step, isNew: false })} />
                    <IconAction
                      label={`Xoá bước ${step.name}`}
                      icon={<Trash2 size={15} />}
                      danger
                      disabled={!canEdit}
                      confirm={{
                        title: 'Xoá bước này?',
                        description: `"${step.name}" không còn áp cho hợp đồng sau khi lưu.`,
                        okText: 'Xoá',
                        onConfirm: () => setSteps(steps.filter((item) => item.id !== step.id)),
                      }}
                    />
                  </span>
                </li>
              ))}
            </ol>
            <div>{addButton}</div>
          </>
        ) : (
          <EmptyState
            compact
            title="Chưa có bước chuẩn bị nào"
            description="Hợp đồng đang đi thẳng từ Nháp tới duyệt, xác nhận. Thêm bước nếu công ty cần làm việc gì trước đó."
            action={
              <>
                {addButton}
                <button type="button" className={styles.linkButton} disabled={!canEdit} onClick={() => setEditing({ step: sampleStep(), isNew: true })}>
                  Gợi ý: Thống nhất hợp đồng mẫu
                </button>
              </>
            }
          />
        )}
        <FormSection columns={1}>
          <FieldGroup label="Người ký hợp đồng" help="Ghi người ký phía công ty và căn cứ uỷ quyền lúc xác nhận hợp đồng">
            <ChipGroup
              aria-label="Cách ghi người ký"
              options={CONTRACT_SIGNER_MODES.map((mode) => ({ value: mode, label: CONTRACT_SIGNER_MODE_LABELS[mode] }))}
              value={signerMode}
              onChange={(mode) => canEdit && form.set('signerMode', mode)}
            />
          </FieldGroup>
        </FormSection>
      </SettingsFormCard>
      {editing ? (
        <StepDialog
          initial={editing.step}
          isNew={editing.isNew}
          documentTypes={documentTypes}
          catalog={catalog}
          onClose={() => setEditing(undefined)}
          onSave={(step) => {
            setSteps(editing.isNew ? [...steps, step] : steps.map((item) => (item.id === step.id ? step : item)));
            setEditing(undefined);
          }}
        />
      ) : null}
      {confirming ? (
        <ConfirmDecision title="Lưu quy trình hợp đồng?" confirmLabel="Lưu" onClose={() => setConfirming(false)} onConfirm={save}>
          <p>
            {activeSteps.length
              ? `${activeSteps.length} bước đang dùng, trong đó ${blocking.length} bước chặn trình duyệt hoặc xác nhận.`
              : 'Không có bước nào đang dùng.'}{' '}
            Người ký: {CONTRACT_SIGNER_MODE_LABELS[signerMode].toLowerCase()}.
          </p>
          <p>Thay đổi áp dụng cho các hợp đồng Nháp.</p>
        </ConfirmDecision>
      ) : null}
    </>
  );
}

const ASSIGNEE_PLACEHOLDER = 'Thêm người';

function StepDialog({
  initial,
  isNew,
  documentTypes,
  catalog,
  onSave,
  onClose,
}: {
  initial: ContractProcessStep;
  isNew: boolean;
  documentTypes: readonly CrmDocumentType[];
  catalog: ApprovalFlowOptions | null | undefined;
  onSave: (step: ContractProcessStep) => void;
  onClose: () => void;
}) {
  const { people } = useCrm();
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<string>();
  const set = (patch: Partial<ContractProcessStep>) => setDraft((current) => ({ ...current, ...patch }));

  const personOptions = catalog ? catalog.people.map((person) => ({ value: person.id, label: person.name })) : peopleOptions(people);
  const full = draft.assignees.length >= CONTRACT_PROCESS_LIMITS.assignees;
  // Có cây tổ chức thì chức danh, đơn vị chọn (và bỏ) ngay trên cây; không có thì vẫn hiện để bỏ được.
  const chips = draft.assignees.filter((assignee) => !catalog || assignee.type === 'user');
  const orgAssignees = draft.assignees.filter((assignee) => assignee.type !== 'user');

  const addPerson = (id: string) => {
    if (!id || full || draft.assignees.some((assignee) => assignee.id === id)) return;
    const label = personOptions.find((option) => option.value === id)?.label ?? id;
    set({ assignees: [...draft.assignees, { type: 'user', id, label }] });
  };

  const setOrg = (ids: readonly string[], labels: Record<string, string>) => {
    const users = draft.assignees.filter((assignee) => assignee.type === 'user');
    const next: ContractStepAssignee[] = ids.map((id) => {
      const old = orgAssignees.find((assignee) => assignee.id === id);
      const type = catalog?.positions.some((position) => position.id === id) ? 'position' : catalog?.units.some((unit) => unit.id === id) ? 'unit' : (old?.type ?? 'unit');
      return { type, id, label: labels[id] ?? old?.label ?? id };
    });
    set({ assignees: [...users, ...next].slice(0, CONTRACT_PROCESS_LIMITS.assignees) });
  };

  function submit() {
    const invalid = stepError(draft);
    if (invalid) return setError(invalid);
    onSave({
      ...draft,
      name: draft.name.trim(),
      description: draft.description?.trim() || null,
      documentTypeId: draft.requireDocument ? draft.documentTypeId : null,
    });
  }

  return (
    <CrmDialog
      open
      drawer
      wide
      title={isNew ? 'Thêm bước chuẩn bị' : 'Sửa bước chuẩn bị'}
      submitLabel={isNew ? 'Thêm vào danh sách' : 'Xong'}
      dirty={JSON.stringify(draft) !== JSON.stringify(initial)}
      onClose={onClose}
      onSubmit={submit}
    >
      <FormSection columns={1}>
        <Field label="Tên bước" required error={error}>
          <input
            className={styles.input}
            value={draft.name}
            maxLength={CONTRACT_PROCESS_LIMITS.name}
            aria-invalid={error ? true : undefined}
            onChange={(event) => {
              set({ name: event.target.value });
              setError(undefined);
            }}
          />
        </Field>
        <Field label="Mô tả">
          <textarea
            className={styles.textarea}
            rows={3}
            maxLength={CONTRACT_PROCESS_LIMITS.description}
            value={draft.description ?? ''}
            onChange={(event) => set({ description: event.target.value })}
          />
        </Field>
        <FieldGroup label="Chặn ở đâu">
          <SearchableSelect
            options={CONTRACT_STEP_GATES.map((gate) => ({ value: gate, label: CONTRACT_STEP_GATE_LABELS[gate] }))}
            value={draft.gate}
            hideDropdownSearch
            name="Chặn ở đâu"
            onChange={(value) => value && set({ gate: value as ContractStepGate })}
          />
        </FieldGroup>
        <SwitchField label="Phải có tài liệu" help="Tài liệu tải lên ở tab Tài liệu của hợp đồng" checked={draft.requireDocument} onChange={(requireDocument) => set({ requireDocument })} />
        {draft.requireDocument ? (
          <FieldGroup label="Loại tài liệu" hint="Bỏ trống thì loại nào cũng được">
            <SearchableSelect
              options={documentTypes.map((type) => ({ value: type.id, label: type.name }))}
              value={draft.documentTypeId ?? ''}
              placeholder="Loại nào cũng được"
              clearable
              name="Loại tài liệu"
              onChange={(value) => set({ documentTypeId: value || null })}
            />
          </FieldGroup>
        ) : null}
        <SwitchField label="Phải ghi chú khi đánh dấu xong" checked={draft.requireNote} onChange={(requireNote) => set({ requireNote })} />
        <SwitchField label="Làm lại khi sửa hợp đồng" help="Sửa hợp đồng Nháp sau khi bước đã xong thì bước trở về chưa xong" checked={draft.resetOnEdit} onChange={(resetOnEdit) => set({ resetOnEdit })} />
        <FieldGroup label="Áp cho loại hợp đồng" hint="Không chọn loại nào là áp cho mọi loại">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14 }}>
            {CONTRACT_TYPES.map((type) => (
              <label key={type} className={styles.checkbox}>
                <input
                  type="checkbox"
                  checked={draft.contractTypes.includes(type)}
                  onChange={(event) =>
                    set({ contractTypes: event.target.checked ? [...draft.contractTypes, type] : draft.contractTypes.filter((item) => item !== type) })
                  }
                />
                {CONTRACT_TYPE_LABELS[type]}
              </label>
            ))}
          </div>
        </FieldGroup>
        <FieldGroup label="Ai được đánh dấu xong" hint="Bỏ trống thì ai có quyền sửa hợp đồng đều đánh dấu được">
          {chips.length ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {chips.map((assignee) => (
                <span key={`${assignee.type}-${assignee.id}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  {assignee.label}
                  <IconAction label={`Bỏ ${assignee.label}`} icon={<X size={13} />} onClick={() => set({ assignees: draft.assignees.filter((item) => item !== assignee) })} />
                </span>
              ))}
            </div>
          ) : null}
          <SearchableSelect
            options={personOptions.filter((option) => !draft.assignees.some((assignee) => assignee.id === option.value))}
            value=""
            disabled={full}
            placeholder={ASSIGNEE_PLACEHOLDER}
            searchPlaceholder="Gõ để tìm…"
            emptyText="Không có lựa chọn phù hợp"
            name={ASSIGNEE_PLACEHOLDER}
            onChange={addPerson}
          />
          {catalog ? (
            <OrgNodePicker catalog={catalog} value={orgAssignees.map((assignee) => assignee.id)} labels={Object.fromEntries(orgAssignees.map((assignee) => [assignee.id, assignee.label]))} onChange={setOrg} />
          ) : null}
        </FieldGroup>
        {catalog === null ? (
          <Callout tone="info" title="Chỉ chọn được người theo danh bạ">
            Chọn chức danh, đơn vị cần thêm quyền xem Quy trình duyệt. Nhờ quản trị cấp quyền nếu cần.
          </Callout>
        ) : null}
      </FormSection>
    </CrmDialog>
  );
}
