'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import {
  LIMIT_FEATURES,
  LIMIT_RESOURCES,
  type FeatureDefinition,
  type LimitResourceDefinition,
} from '@enterprise-platform/contracts-tenancy';
import {
  useCallback,
  useMemo,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { Badge, MoneyInput, SegmentedControl } from './limits-controls';
import {
  EMPTY_PLAN_LIMIT_DRAFT,
  groupDefinitions,
  MODE_LABELS,
  planFeatureDraft,
  planLimitDraft,
  type PlanDraft,
  type PlanFeatureDraft,
  type PlanLimitDraft,
  type PlanLimitDraftMode,
} from './limits-model';
import { ResizableTable, type GridColumn } from './resizable-table';

const limitModeSelect = (unsetLabel: string) => [
  { value: 'unset', label: unsetLabel },
  { value: 'limited', label: MODE_LABELS.limited },
  { value: 'unlimited', label: MODE_LABELS.unlimited },
  { value: 'blocked', label: MODE_LABELS.blocked },
];

const ENFORCEMENT_SELECT = [
  { value: 'hard', label: 'Chặn khi vượt' },
  { value: 'soft', label: 'Cho vượt, tính phí' },
] as const;

const FEATURE_SELECT = [
  { value: 'unset', label: 'Mặc định' },
  { value: 'on', label: 'Bật' },
  { value: 'off', label: 'Tắt' },
] as const;

export interface PlanLimitsEditorProps {
  readonly draft: PlanDraft;
  readonly setDraft: Dispatch<SetStateAction<PlanDraft>>;
  /** Nhãn của lựa chọn "không đặt" (gói: theo mặc định hệ thống; mặc định hệ thống: theo danh mục). */
  readonly unsetLabel?: string;
  /** Giá trị đang kế thừa khi để "không đặt", hiện mờ dưới ô chọn; không truyền thì không hiện. */
  readonly inheritedLimitText?: (resourceKey: string) => string;
  readonly inheritedFeatureText?: (featureKey: string) => string;
}

/** Hai bảng chỉnh hạn mức và tính năng; dùng chung cho hộp sửa gói và trang mặc định hệ thống. */
export function PlanLimitsEditor({
  draft,
  setDraft,
  unsetLabel = 'Mặc định (không đặt)',
  inheritedLimitText,
  inheritedFeatureText,
}: PlanLimitsEditorProps) {
  const modeOptions = useMemo(() => limitModeSelect(unsetLabel), [unsetLabel]);
  const setLimit = useCallback(
    (resourceKey: string, patch: Partial<PlanLimitDraft>) => {
      setDraft((current) => ({
        ...current,
        limits: {
          ...current.limits,
          [resourceKey]: { ...planLimitDraft(current, resourceKey), ...patch },
        },
      }));
    },
    [],
  );
  const setFeature = useCallback(
    (featureKey: string, value: PlanFeatureDraft) => {
      setDraft((current) => ({
        ...current,
        features: { ...current.features, [featureKey]: value },
      }));
    },
    [],
  );

  const limitGroups = useMemo(
    () => groupDefinitions(LIMIT_RESOURCES, 'resource'),
    [],
  );
  const featureGroups = useMemo(
    () => groupDefinitions(LIMIT_FEATURES, 'feature'),
    [],
  );

  const limitColumns = useMemo<GridColumn<LimitResourceDefinition>[]>(
    () => [
      {
        key: 'resource',
        title: 'Tài nguyên',
        width: 250,
        render: (definition) => (
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-900">{definition.label}</span>
              {definition.enforced ? null : <Badge tone="amber">Chưa áp dụng</Badge>}
            </div>
            <p className="text-xs text-slate-500">
              {definition.unit}, {definition.period === 'monthly' ? 'tính theo tháng' : 'tính tổng'}
            </p>
          </div>
        ),
      },
      {
        key: 'mode',
        title: 'Chế độ',
        width: 190,
        render: (definition) => {
          const mode = planLimitDraft(draft, definition.key).mode;
          return (
            <div className="space-y-1">
              <SearchableSelect
                height={32}
                hideDropdownSearch
                onChange={(value) =>
                  setLimit(definition.key, {
                    mode: value as PlanLimitDraftMode,
                  })
                }
                options={modeOptions}
                searchInDropdown
                value={mode}
              />
              {mode === 'unset' && inheritedLimitText ? (
                <p className="text-xs text-slate-400">
                  {inheritedLimitText(definition.key)}
                </p>
              ) : null}
            </div>
          );
        },
      },
      {
        key: 'amount',
        title: 'Số lượng',
        width: 150,
        render: (definition) => {
          const limit = planLimitDraft(draft, definition.key);
          if (limit.mode !== 'limited')
            return <span className="text-slate-400">—</span>;
          return (
            <div className="space-y-0.5">
              <MoneyInput
                aria-label={`Số lượng ${definition.label}`}
                invalid={limit.limitValue.trim() === ''}
                onChange={(limitValue) =>
                  setLimit(definition.key, { limitValue })
                }
                value={limit.limitValue}
              />
              <p className="text-xs text-slate-500">{definition.unit}</p>
            </div>
          );
        },
      },
      {
        key: 'enforcement',
        title: 'Khi vượt',
        width: 180,
        render: (definition) => {
          const limit = planLimitDraft(draft, definition.key);
          if (limit.mode !== 'limited')
            return <span className="text-slate-400">—</span>;
          return (
            <SearchableSelect
              height={32}
              hideDropdownSearch
              onChange={(value) =>
                setLimit(definition.key, {
                  enforcement: value as PlanLimitDraft['enforcement'],
                })
              }
              options={ENFORCEMENT_SELECT}
              searchInDropdown
              value={limit.enforcement}
            />
          );
        },
      },
      {
        key: 'price',
        title: 'Đơn giá vượt (đ)',
        width: 160,
        render: (definition) => {
          const limit = planLimitDraft(draft, definition.key);
          if (limit.mode !== 'limited' || limit.enforcement !== 'soft')
            return <span className="text-slate-400">—</span>;
          return (
            <MoneyInput
              aria-label={`Đơn giá vượt ${definition.label}`}
              onChange={(overageUnitPrice) =>
                setLimit(definition.key, { overageUnitPrice })
              }
              placeholder="0"
              value={limit.overageUnitPrice}
            />
          );
        },
      },
    ],
    [draft, setLimit],
  );

  const featureColumns = useMemo<GridColumn<FeatureDefinition>[]>(
    () => [
      {
        key: 'feature',
        title: 'Tính năng',
        width: 340,
        render: (definition) => (
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-900">
                {definition.label}
              </span>
              {definition.enforced ? null : (
                <Badge tone="amber">Chưa áp dụng</Badge>
              )}
            </div>
            <p className="text-xs leading-snug text-slate-500">
              {definition.description}
            </p>
          </div>
        ),
      },
      {
        key: 'state',
        title: 'Trạng thái',
        width: 260,
        render: (definition) => (
          <div>
            <SegmentedControl
              aria-label={`Trạng thái ${definition.label}`}
              onChange={(value) => setFeature(definition.key, value)}
              options={FEATURE_SELECT}
              size="sm"
              value={planFeatureDraft(draft, definition.key)}
            />
            {planFeatureDraft(draft, definition.key) === 'unset' &&
            inheritedFeatureText ? (
              <p className="mt-1 text-xs text-slate-400">
                {inheritedFeatureText(definition.key)}
              </p>
            ) : null}
          </div>
        ),
      },
    ],
    [draft, setFeature],
  );

  const limitSort = useCallback(
    (
      definition: LimitResourceDefinition,
      key: string,
    ): string | number | null => {
      if (key === 'resource') return definition.label;
      const limit = draft.limits[definition.key] ?? EMPTY_PLAN_LIMIT_DRAFT;
      if (key === 'mode')
        return limit.mode === 'unset' ? '' : MODE_LABELS[limit.mode];
      if (key === 'amount')
        return limit.mode === 'limited' ? Number(limit.limitValue) || 0 : null;
      if (key === 'enforcement')
        return limit.mode === 'limited' ? limit.enforcement : null;
      if (key === 'price')
        return limit.mode === 'limited' && limit.enforcement === 'soft'
          ? Number(limit.overageUnitPrice) || 0
          : null;
      return null;
    },
    [draft.limits],
  );
  const featureSort = useCallback(
    (definition: FeatureDefinition, key: string): string | number | null => {
      if (key === 'feature') return definition.label;
      const value = draft.features[definition.key] ?? 'unset';
      return value === 'unset' ? '' : value;
    },
    [draft.features],
  );

  return (
    <>
      <section className="overflow-hidden rounded-lg border border-slate-200">
        <h3 className="border-b border-slate-200 bg-white px-4 py-2.5 text-base font-bold text-slate-900">
          Hạn mức
        </h3>
        <ResizableTable
          aria-label="Hạn mức của gói"
          columns={limitColumns}
          emptyText="Chưa có tài nguyên nào."
          groups={limitGroups}
          rowKey={(definition) => definition.key}
          sortValueOf={limitSort}
          tableId="platform.plan-limits"
        />
      </section>

      <section className="overflow-hidden rounded-lg border border-slate-200">
        <h3 className="border-b border-slate-200 bg-white px-4 py-2.5 text-base font-bold text-slate-900">
          Tính năng
        </h3>
        <ResizableTable
          aria-label="Tính năng của gói"
          columns={featureColumns}
          emptyText="Chưa có tính năng nào."
          groups={featureGroups}
          rowKey={(definition) => definition.key}
          sortValueOf={featureSort}
          tableId="platform.plan-features"
        />
      </section>
    </>
  );
}
