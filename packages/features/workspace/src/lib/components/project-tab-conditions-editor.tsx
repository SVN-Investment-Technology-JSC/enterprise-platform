'use client';

import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import {
  MAX_TAB_CONDITIONS,
  MAX_TAB_GROUPS,
  PROJECT_TAB_FIELDS,
  projectTabField,
  type ProjectTabCondition,
  type ProjectTabConditionGroups,
  type ProjectTabField,
  type ProjectTabOptionSource,
} from '../project-tab-conditions';
import styles from '../workspace.module.scss';
import { Choice } from './choice';
import tabStyles from './project-tabs.module.scss';

export interface ConditionOption {
  readonly value: string;
  readonly label: string;
}

/** Danh sách lựa chọn cho trường kiểu "thuộc" (trạng thái, nhóm dự án, nhãn, khách hàng, phòng ban, người). */
export type ConditionOptions = Readonly<Partial<Record<ProjectTabOptionSource, readonly ConditionOption[]>>>;

const FIELD_OPTIONS = PROJECT_TAB_FIELDS.map((field) => ({ value: field.key, label: field.label }));

function parseNumber(text: string): number | undefined {
  const cleaned = text.replace(/[.\s]/g, '').replace(',', '.');
  if (!cleaned) return undefined;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : undefined;
}

function ValueEditor({
  condition,
  options,
  onChange,
}: {
  condition: ProjectTabCondition;
  options: ConditionOptions;
  onChange: (next: ProjectTabCondition) => void;
}) {
  const field = projectTabField(condition.field);
  if (!field) return null;
  if (field.kind === 'text') {
    return (
      <input
        aria-label={field.label}
        value={condition.text ?? ''}
        maxLength={100}
        onChange={(event) => onChange({ ...condition, text: event.target.value })}
      />
    );
  }
  if (field.kind === 'date') {
    return (
      <span className={tabStyles.conditionRange}>
        <input type="date" aria-label={`${field.label} từ`} value={condition.from ?? ''} onChange={(event) => onChange({ ...condition, from: event.target.value || undefined })} />
        <span aria-hidden>–</span>
        <input type="date" aria-label={`${field.label} đến`} value={condition.to ?? ''} onChange={(event) => onChange({ ...condition, to: event.target.value || undefined })} />
      </span>
    );
  }
  if (field.kind === 'number') {
    return (
      <span className={tabStyles.conditionRange}>
        <input
          inputMode="decimal"
          aria-label={`${field.label} từ`}
          placeholder="Từ"
          value={condition.min === undefined ? '' : condition.min.toLocaleString('vi-VN')}
          onChange={(event) => onChange({ ...condition, min: parseNumber(event.target.value) })}
        />
        <span aria-hidden>–</span>
        <input
          inputMode="decimal"
          aria-label={`${field.label} đến`}
          placeholder="Đến"
          value={condition.max === undefined ? '' : condition.max.toLocaleString('vi-VN')}
          onChange={(event) => onChange({ ...condition, max: parseNumber(event.target.value) })}
        />
      </span>
    );
  }
  const list = field.source ? (options[field.source] ?? []) : [];
  const selected = new Set(condition.values ?? []);
  const labelOf = new Map(list.map((option) => [option.value, option.label]));
  return (
    <>
      {(condition.values ?? []).map((value) => (
        <span key={value} className={tabStyles.conditionChip}>
          {labelOf.get(value) ?? value}
          <button
            type="button"
            aria-label={`Bỏ ${labelOf.get(value) ?? value}`}
            onClick={() => onChange({ ...condition, values: (condition.values ?? []).filter((item) => item !== value) })}
          >
            <X size={12} aria-hidden />
          </button>
        </span>
      ))}
      <Choice
        label={`Chọn ${field.label.toLowerCase()}`}
        className={tabStyles.conditionPicker}
        value=""
        placeholder="Chọn…"
        options={list.filter((option) => !selected.has(option.value))}
        onChange={(value) => {
          if (value) onChange({ ...condition, values: [...(condition.values ?? []), value] });
        }}
      />
    </>
  );
}

/**
 * Bộ lọc điều kiện của tab tự tạo, theo "Bộ lọc" của 1Office: mỗi nhóm là các điều kiện phải thoả cùng lúc, "Hoặc" thêm nhóm
 * khác (thoả một nhóm là đủ). Thêm điều kiện bằng cách chọn trường; toán tử cố định theo kiểu trường.
 */
export function ProjectTabConditionsEditor({
  groups,
  options,
  onChange,
}: {
  groups: ProjectTabConditionGroups;
  options: ConditionOptions;
  onChange: (next: ProjectTabCondition[][]) => void;
}) {
  // Nhóm mới bấm "Hoặc" mà chưa có điều kiện vẫn phải hiện để chọn trường.
  const [pendingGroup, setPendingGroup] = useState(false);
  const list: ProjectTabCondition[][] = groups.map((group) => [...group]);
  const shown = pendingGroup || list.length === 0 ? [...list, []] : list;

  const update = (next: ProjectTabCondition[][]) => onChange(next.filter((group) => group.length > 0));
  const addCondition = (groupIndex: number, field: ProjectTabField) => {
    const next = shown.map((group) => [...group]);
    (next[groupIndex] as ProjectTabCondition[]).push({ field });
    setPendingGroup(false);
    update(next);
  };

  return (
    <div className={tabStyles.conditions} role="group" aria-label="Bộ lọc">
      {shown.map((group, groupIndex) => (
        <div key={groupIndex} className={tabStyles.conditionGroup} role="group" aria-label={`Nhóm điều kiện ${groupIndex + 1}`}>
          {groupIndex > 0 ? <span className={tabStyles.conditionOr}>Hoặc</span> : null}
          {group.map((condition, conditionIndex) => {
            const field = projectTabField(condition.field);
            return (
              <div key={conditionIndex} className={tabStyles.conditionRow}>
                <span className={tabStyles.conditionLabel}>
                  {field?.label ?? condition.field}
                  <span className={tabStyles.conditionOp}>{field?.op}</span>
                </span>
                <span className={tabStyles.conditionValue}>
                  <ValueEditor
                    condition={condition}
                    options={options}
                    onChange={(changed) => {
                      const next = shown.map((item) => [...item]);
                      (next[groupIndex] as ProjectTabCondition[])[conditionIndex] = changed;
                      update(next);
                    }}
                  />
                </span>
                <button
                  type="button"
                  className={tabStyles.iconBtn}
                  aria-label={`Xoá điều kiện ${field?.label ?? ''}`}
                  title="Xoá điều kiện"
                  onClick={() => {
                    const next = shown.map((item) => [...item]);
                    (next[groupIndex] as ProjectTabCondition[]).splice(conditionIndex, 1);
                    update(next);
                  }}
                >
                  <X size={15} aria-hidden />
                </button>
              </div>
            );
          })}
          <div className={tabStyles.conditionAdd}>
            {group.length < MAX_TAB_CONDITIONS ? (
              <Choice
                label="Thêm điều kiện"
                className={tabStyles.conditionPicker}
                value=""
                placeholder="+ Điều kiện"
                options={FIELD_OPTIONS}
                onChange={(value) => {
                  if (value) addCondition(groupIndex, value as ProjectTabField);
                }}
              />
            ) : null}
            {groupIndex === shown.length - 1 && group.length > 0 && shown.length < MAX_TAB_GROUPS ? (
              <button type="button" className={styles.buttonGhost} onClick={() => setPendingGroup(true)}>
                <Plus size={14} aria-hidden /> Hoặc
              </button>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}
