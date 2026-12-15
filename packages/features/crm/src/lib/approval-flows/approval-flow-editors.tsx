'use client';

import {
  APPROVAL_FLOW_LIMITS,
  APPROVER_TYPE_LABELS,
  approvalFlowField,
  type ApprovalFlowApprover,
  type ApprovalFlowBranch,
  type ApprovalFlowCondition,
  type ApprovalFlowConditionGroup,
  type ApprovalFlowFallback,
  type ApprovalFlowFieldDef,
  type ApprovalFlowKind,
  type ApprovalFlowOptions,
  type ApprovalFlowStepNode,
  type ApproverType,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, VnNumberInput, type SearchableSelectOption } from '@enterprise-platform/shared-ui';
import { Plus, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { CrmDialog, Field } from '../components/crm-ui';
import styles from '../sales.module.scss';
import { IconAction } from '../ui';
import {
  blankCondition,
  blankGroup,
  changeConditionField,
  changeConditionOperator,
  fieldsOf,
  optionsOfField,
  operatorsOf,
} from './approval-flow.model';
import local from './approval-flows.module.scss';
import { OrgNodePicker } from './org-node-picker';

const SHORT_LIST = { searchInDropdown: true, hideDropdownSearch: true } as const;

const APPROVER_TYPES_FOR_PICK: readonly ApproverType[] = ['user', 'position', 'unit', 'manager'];
const FALLBACK_TYPES: readonly ApprovalFlowFallback['type'][] = ['user', 'position', 'unit'];

/** Tuỳ chọn đích của một kiểu người duyệt (người, chức danh, đơn vị). */
function targetOptions(type: 'user' | 'position' | 'unit', catalog: ApprovalFlowOptions | undefined): SearchableSelectOption[] {
  if (!catalog) return [];
  if (type === 'user') return catalog.people.map((person) => ({ value: person.id, label: person.name }));
  if (type === 'position') return catalog.positions.map((position) => ({ value: position.id, label: position.name, description: position.unitName || undefined }));
  return catalog.units.map((unit) => ({ value: unit.id, label: unit.name }));
}

const labelOf = (options: readonly SearchableSelectOption[], id: string) => options.find((option) => option.value === id)?.label ?? id;

// ---------------------------------------------------------------------------
// Bước duyệt
// ---------------------------------------------------------------------------

function ApproverRow({
  approver,
  catalog,
  disabled,
  onChange,
  onRemove,
}: {
  approver: ApprovalFlowApprover;
  catalog: ApprovalFlowOptions | undefined;
  disabled?: boolean;
  onChange: (next: ApprovalFlowApprover) => void;
  onRemove: () => void;
}) {
  const typeOptions = APPROVER_TYPES_FOR_PICK.map((type) => ({ value: type, label: APPROVER_TYPE_LABELS[type] }));
  const options = approver.type === 'manager' ? [] : targetOptions(approver.type, catalog);
  const fallbackOptions = approver.fallback ? targetOptions(approver.fallback.type, catalog) : [];
  return (
    <div className={local.editRow} role="group" aria-label="Người duyệt">
      <SearchableSelect
        {...SHORT_LIST}
        options={typeOptions}
        value={approver.type}
        disabled={disabled}
        name="Kiểu người duyệt"
        onChange={(value) => {
          const type = value as ApproverType;
          onChange(type === 'manager' ? { type, label: APPROVER_TYPE_LABELS.manager } : { type, id: '', label: '' });
        }}
      />
      {approver.type === 'manager' ? (
        <span className={local.hint}>Tự lấy theo sơ đồ tổ chức của người lập.</span>
      ) : (
        <SearchableSelect
          options={options}
          value={approver.id ?? ''}
          disabled={disabled}
          placeholder={approver.type === 'user' ? 'Chọn người' : approver.type === 'position' ? 'Chọn chức danh' : 'Chọn đơn vị'}
          searchPlaceholder="Gõ để tìm…"
          emptyText="Không có lựa chọn phù hợp"
          name={`Chọn ${APPROVER_TYPE_LABELS[approver.type].toLowerCase()}`}
          onChange={(value) => onChange({ ...approver, id: value, label: labelOf(options, value) })}
        />
      )}
      {disabled ? <span /> : <IconAction label="Bỏ người duyệt" icon={<X size={15} />} onClick={onRemove} />}
      {approver.type === 'manager' ? (
        <div className={local.fallback}>
          <SearchableSelect
            {...SHORT_LIST}
            options={FALLBACK_TYPES.map((type) => ({ value: type, label: `Nếu không có quản lý: ${APPROVER_TYPE_LABELS[type].toLowerCase()}` }))}
            value={approver.fallback?.type ?? 'user'}
            disabled={disabled}
            name="Kiểu người thay thế"
            onChange={(value) => onChange({ ...approver, fallback: { type: value as ApprovalFlowFallback['type'], id: '', label: '' } })}
          />
          <SearchableSelect
            options={fallbackOptions.length ? fallbackOptions : targetOptions(approver.fallback?.type ?? 'user', catalog)}
            value={approver.fallback?.id ?? ''}
            disabled={disabled}
            placeholder="Chọn người thay thế"
            searchPlaceholder="Gõ để tìm…"
            emptyText="Không có lựa chọn phù hợp"
            name="Người thay thế"
            onChange={(value) => {
              const type = approver.fallback?.type ?? 'user';
              onChange({ ...approver, fallback: { type, id: value, label: labelOf(targetOptions(type, catalog), value) } });
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

/** Hộp sửa một bước duyệt: tên, người duyệt (cụ thể, chức danh, trưởng đơn vị, quản lý trực tiếp), cách duyệt khi nhiều người. */
export function StepDialog({
  step,
  catalog,
  readOnly,
  canMove,
  onSave,
  onDelete,
  onMove,
  onClose,
}: {
  step: ApprovalFlowStepNode;
  catalog: ApprovalFlowOptions | undefined;
  readOnly?: boolean;
  canMove: { up: boolean; down: boolean };
  onSave: (step: ApprovalFlowStepNode) => void;
  onDelete: () => void;
  onMove: (direction: -1 | 1) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(step);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(step), [draft, step]);
  const set = (patch: Partial<ApprovalFlowStepNode>) => setDraft((current) => ({ ...current, ...patch }));
  return (
    <CrmDialog
      open
      wide
      title={readOnly ? 'Bước duyệt' : 'Sửa bước duyệt'}
      submitLabel={readOnly ? 'Đóng' : 'Xong'}
      hideCancel={readOnly}
      dirty={dirty}
      onClose={onClose}
      onSubmit={() => (readOnly ? onClose() : onSave({ ...draft, name: draft.name.trim() }))}
      footerStart={
        readOnly ? undefined : (
          <span className={local.toolbar}>
            <IconAction label="Xoá bước này" icon={<Trash2 size={15} />} danger confirm={{ title: 'Xoá bước duyệt này?', okText: 'Xoá', onConfirm: onDelete }} />
            <button type="button" className={styles.buttonGhost} disabled={!canMove.up} onClick={() => onMove(-1)}>
              Lên trước
            </button>
            <button type="button" className={styles.buttonGhost} disabled={!canMove.down} onClick={() => onMove(1)}>
              Xuống sau
            </button>
          </span>
        )
      }
    >
      <div className={local.rows}>
        <Field label="Tên bước" required>
          <input
            className={styles.input}
            value={draft.name}
            maxLength={APPROVAL_FLOW_LIMITS.name}
            readOnly={readOnly}
            placeholder="Ví dụ: Giám đốc kinh doanh duyệt"
            onChange={(event) => set({ name: event.target.value })}
          />
        </Field>
        <div className={local.rows} role="group" aria-label="Danh sách người duyệt">
          {draft.approvers.map((approver, index) => (
            <ApproverRow
              key={index}
              approver={approver}
              catalog={catalog}
              disabled={readOnly}
              onChange={(next) => set({ approvers: draft.approvers.map((item, position) => (position === index ? next : item)) })}
              onRemove={() => set({ approvers: draft.approvers.filter((_, position) => position !== index) })}
            />
          ))}
          {!draft.approvers.length ? <span className={local.hint}>Chưa có người duyệt.</span> : null}
          {!readOnly && draft.approvers.length < APPROVAL_FLOW_LIMITS.approversPerStep ? (
            <div>
              <button type="button" className={styles.buttonGhost} onClick={() => set({ approvers: [...draft.approvers, { type: 'user', id: '', label: '' }] })}>
                <Plus size={14} /> Thêm người duyệt
              </button>
            </div>
          ) : null}
        </div>
        {draft.approvers.length > 1 ? (
          <Field label="Khi có nhiều người duyệt">
            <div className={local.radioRow} role="radiogroup" aria-label="Cách duyệt khi nhiều người">
              <label>
                <input type="radio" name="step-mode" checked={draft.mode === 'any'} disabled={readOnly} onChange={() => set({ mode: 'any' })} /> Một trong số họ duyệt là đủ
              </label>
              <label>
                <input type="radio" name="step-mode" checked={draft.mode === 'all'} disabled={readOnly} onChange={() => set({ mode: 'all' })} /> Tất cả phải duyệt
              </label>
            </div>
          </Field>
        ) : null}
        <span className={local.hint}>Muốn duyệt lần lượt từng người, hãy thêm nhiều bước liên tiếp.</span>
      </div>
    </CrmDialog>
  );
}

// ---------------------------------------------------------------------------
// Điều kiện
// ---------------------------------------------------------------------------

function ConditionValue({
  condition,
  field,
  catalog,
  disabled,
  onChange,
}: {
  condition: ApprovalFlowCondition;
  field: ApprovalFlowFieldDef;
  catalog: ApprovalFlowOptions | undefined;
  disabled?: boolean;
  onChange: (next: ApprovalFlowCondition) => void;
}) {
  if (field.type === 'boolean') {
    return (
      <SearchableSelect
        {...SHORT_LIST}
        options={[
          { value: 'yes', label: 'Có' },
          { value: 'no', label: 'Không' },
        ]}
        value={condition.value === true ? 'yes' : condition.value === false ? 'no' : ''}
        disabled={disabled}
        placeholder="Chọn"
        name={field.label}
        onChange={(value) => onChange({ ...condition, value: value === 'yes' })}
      />
    );
  }
  if (field.type === 'org') {
    return (
      <OrgNodePicker
        catalog={catalog}
        value={Array.isArray(condition.value) ? condition.value : []}
        labels={condition.valueLabels}
        disabled={disabled}
        onChange={(value, valueLabels) => onChange({ ...condition, value, valueLabels })}
      />
    );
  }
  if (field.type === 'select') {
    const options = optionsOfField(field, catalog);
    const multi = condition.op === 'in' || condition.op === 'not_in';
    const picked = Array.isArray(condition.value) ? condition.value : typeof condition.value === 'string' && condition.value ? [condition.value] : [];
    const names = (code: string) => condition.valueLabels?.[code] ?? options.find((option) => option.value === code)?.label ?? code;
    const choose = (code: string) => {
      if (!code) return;
      const label = options.find((option) => option.value === code)?.label ?? code;
      const valueLabels = { ...(condition.valueLabels ?? {}), [code]: label };
      if (multi) onChange({ ...condition, value: picked.includes(code) ? picked : [...picked, code], valueLabels });
      else onChange({ ...condition, value: code, valueLabels });
    };
    return (
      <div>
        {multi && picked.length ? (
          <div className={local.chips}>
            {picked.map((code) => (
              <span key={code} className={local.chip}>
                {names(code)}
                {disabled ? null : (
                  <button type="button" aria-label={`Bỏ ${names(code)}`} onClick={() => onChange({ ...condition, value: picked.filter((item) => item !== code) })}>
                    <X size={12} />
                  </button>
                )}
              </span>
            ))}
          </div>
        ) : null}
        <SearchableSelect
          options={options}
          value={multi ? '' : typeof condition.value === 'string' ? condition.value : ''}
          disabled={disabled}
          placeholder={multi ? 'Thêm giá trị' : 'Chọn giá trị'}
          searchPlaceholder="Gõ để tìm…"
          emptyText="Không có lựa chọn phù hợp"
          name={field.label}
          onChange={choose}
        />
      </div>
    );
  }
  const parse = (raw: string) => {
    const value = Number(raw);
    return raw === '' || !Number.isFinite(value) ? undefined : value;
  };
  const between = condition.op === 'between';
  return (
    <span className={local.toolbar}>
      <VnNumberInput
        value={typeof condition.value === 'number' ? String(condition.value) : ''}
        maxDecimals={field.type === 'money' ? 0 : 4}
        allowNegative={field.type === 'number'}
        disabled={disabled}
        className={styles.input}
        style={{ width: between ? 130 : 170 }}
        aria-label={between ? `${field.label}: từ` : field.label}
        onChange={(raw) => onChange({ ...condition, value: parse(raw) })}
      />
      {between ? (
        <>
          <span>đến</span>
          <VnNumberInput
            value={condition.valueTo === undefined ? '' : String(condition.valueTo)}
            maxDecimals={field.type === 'money' ? 0 : 4}
            allowNegative={field.type === 'number'}
            disabled={disabled}
            className={styles.input}
            style={{ width: 130 }}
            aria-label={`${field.label}: đến`}
            onChange={(raw) => onChange({ ...condition, valueTo: parse(raw) })}
          />
        </>
      ) : null}
      {field.unit ? <span className={local.hint}>{field.unit}</span> : null}
    </span>
  );
}

/**
 * Hộp sửa một điều kiện, theo mô hình của 1Office nhưng gọn hơn: tên điều kiện; các NHÓM "Đồng thời thỏa mãn các điều kiện
 * sau" (mỗi nhóm nhiều dòng "trường – phép so sánh – giá trị", nối VÀ); nhiều nhóm nối HOẶC (thỏa một nhóm là đi theo nhánh).
 * "+" trong nhóm thêm dòng, "+" ngoài thêm nhóm; có xoá dòng, xoá nhóm. Màn hẹp xếp dọc.
 */
export function BranchDialog({
  kind,
  branch,
  catalog,
  readOnly,
  canMove,
  onSave,
  onDelete,
  onMove,
  onClose,
}: {
  kind: ApprovalFlowKind;
  branch: ApprovalFlowBranch;
  catalog: ApprovalFlowOptions | undefined;
  readOnly?: boolean;
  canMove: { up: boolean; down: boolean };
  onSave: (branch: ApprovalFlowBranch) => void;
  onDelete: () => void;
  onMove: (direction: -1 | 1) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(branch);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(branch), [draft, branch]);
  const fields = fieldsOf(kind);
  const fieldOptions = fields.map((field) => ({ value: field.code, label: field.label, description: field.hint }));
  const patchGroup = (groupId: string, change: (group: ApprovalFlowConditionGroup) => ApprovalFlowConditionGroup | null) =>
    setDraft((current) => ({
      ...current,
      groups: current.groups.flatMap((group) => {
        if (group.id !== groupId) return [group];
        const next = change(group);
        return next ? [next] : [];
      }),
    }));
  const update = (groupId: string, index: number, next: ApprovalFlowCondition) =>
    patchGroup(groupId, (group) => ({ ...group, conditions: group.conditions.map((item, position) => (position === index ? next : item)) }));

  return (
    <CrmDialog
      open
      extraWide
      title={readOnly ? 'Điều kiện' : 'Sửa điều kiện'}
      subtitle="Thỏa điều kiện thì đi theo các bước của nhánh này; không thỏa thì xét điều kiện kế tiếp."
      submitLabel={readOnly ? 'Đóng' : 'Cập nhật'}
      hideCancel={readOnly}
      dirty={dirty}
      onClose={onClose}
      onSubmit={() => (readOnly ? onClose() : onSave({ ...draft, name: draft.name.trim() }))}
      footerStart={
        readOnly ? undefined : (
          <span className={local.toolbar}>
            <IconAction label="Xoá điều kiện này" icon={<Trash2 size={15} />} danger confirm={{ title: 'Xoá điều kiện này cùng các bước của nó?', okText: 'Xoá', onConfirm: onDelete }} />
            <button type="button" className={styles.buttonGhost} disabled={!canMove.up} onClick={() => onMove(-1)}>
              Xét trước
            </button>
            <button type="button" className={styles.buttonGhost} disabled={!canMove.down} onClick={() => onMove(1)}>
              Xét sau
            </button>
          </span>
        )
      }
    >
      <div className={local.rows}>
        <Field label="Tên điều kiện" required>
          <input
            className={styles.input}
            value={draft.name}
            maxLength={APPROVAL_FLOW_LIMITS.name}
            readOnly={readOnly}
            placeholder="Ví dụ: Đơn lớn của phòng thí nghiệm"
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
        </Field>
        <div className={local.groups} role="group" aria-label="Các nhóm điều kiện">
          {draft.groups.map((group, groupIndex) => (
            <div key={group.id} style={{ display: 'contents' }}>
              {groupIndex > 0 ? <span className={local.orWord}>HOẶC</span> : null}
              <div className={local.group} role="group" aria-label={`Nhóm điều kiện ${groupIndex + 1}`}>
                <div className={local.groupHead}>
                  <span>Đồng thời thỏa mãn các điều kiện sau</span>
                  {readOnly || draft.groups.length <= 1 ? null : (
                    <IconAction label={`Xoá nhóm ${groupIndex + 1}`} icon={<X size={15} />} onClick={() => patchGroup(group.id, () => null)} />
                  )}
                </div>
                {group.conditions.map((condition, index) => {
                  const field = approvalFlowField(kind, condition.field) ?? fields[0];
                  return (
                    <div key={condition.id} className={`${local.editRow} ${local.condRow}`} role="group" aria-label={`Điều kiện ${groupIndex + 1}.${index + 1}`}>
                      <SearchableSelect
                        options={fieldOptions}
                        value={condition.field}
                        disabled={readOnly}
                        searchInDropdown
                        hideDropdownSearch={fieldOptions.length <= 8}
                        name="Trường"
                        onChange={(code) => update(group.id, index, changeConditionField(kind, condition, code))}
                      />
                      <SearchableSelect
                        {...SHORT_LIST}
                        options={operatorsOf(field)}
                        value={condition.op}
                        disabled={readOnly}
                        name="Phép so sánh"
                        onChange={(op) => update(group.id, index, changeConditionOperator(condition, op as ApprovalFlowCondition['op']))}
                      />
                      <ConditionValue condition={condition} field={field} catalog={catalog} disabled={readOnly} onChange={(next) => update(group.id, index, next)} />
                      {readOnly || (group.conditions.length <= 1 && draft.groups.length <= 1) ? (
                        <span />
                      ) : (
                        <IconAction
                          label="Bỏ dòng điều kiện"
                          icon={<X size={15} />}
                          onClick={() =>
                            patchGroup(group.id, (current) =>
                              current.conditions.length <= 1 ? null : { ...current, conditions: current.conditions.filter((_, position) => position !== index) },
                            )
                          }
                        />
                      )}
                      {field.hint ? <span className={local.hint} style={{ gridColumn: '1 / -1' }}>{field.hint}</span> : null}
                    </div>
                  );
                })}
                {!readOnly && group.conditions.length < APPROVAL_FLOW_LIMITS.conditions ? (
                  <div>
                    <button
                      type="button"
                      className={styles.buttonGhost}
                      aria-label={`Thêm dòng điều kiện vào nhóm ${groupIndex + 1}`}
                      onClick={() => patchGroup(group.id, (current) => ({ ...current, conditions: [...current.conditions, blankCondition(kind)] }))}
                    >
                      <Plus size={14} /> Thêm điều kiện (và)
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ))}
          {!readOnly && draft.groups.length < APPROVAL_FLOW_LIMITS.groups ? (
            <div>
              <button type="button" className={styles.buttonGhost} aria-label="Thêm nhóm điều kiện" onClick={() => setDraft({ ...draft, groups: [...draft.groups, blankGroup(kind)] })}>
                <Plus size={14} /> Thêm nhóm (hoặc)
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </CrmDialog>
  );
}
