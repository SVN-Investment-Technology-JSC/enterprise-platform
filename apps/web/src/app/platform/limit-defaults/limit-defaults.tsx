'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { LIMIT_CATALOG_DEFAULTS, limitResource, type PlanDetail, type PlatformLimitDefaults } from '@enterprise-platform/contracts-tenancy';
import { RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { fetchPlans, fetchSystemDefaults, saveSystemDefaults } from '../limits/limits-api';
import { ErrorNote, Field, MoneyInput, NoticeNote, PrimaryButton, SegmentedControl, Spinner, WarningNote } from '../limits/limits-controls';
import { describeLimit, samePlanDraft } from '../limits/limits-model';
import { PlanLimitsEditor } from '../limits/plan-limits-editor';
import {
  parseWarnPercent,
  systemDefaultsDraftFrom,
  systemDefaultsDraftToRequest,
  TRIAL_EXPIRED_HINTS,
  TRIAL_EXPIRED_LABELS,
  validateSystemDefaultsDraft,
  type SystemDefaultsDraft,
  type TrialExpiredAction,
} from '../limits/tenant-settings-model';

function sameDefaults(a: SystemDefaultsDraft, b: SystemDefaultsDraft): boolean {
  return (
    samePlanDraft(a.plan, b.plan) &&
    a.warnPercent === b.warnPercent &&
    a.onTrialExpired === b.onTrialExpired &&
    (a.onTrialExpired !== 'fallback_plan' || a.fallbackPlanKey === b.fallbackPlanKey)
  );
}

/** Giá trị khi mục để "theo danh mục": không giới hạn, riêng dung lượng giữ 50 GB. */
function catalogLimitText(resourceKey: string): string {
  const fallback = LIMIT_CATALOG_DEFAULTS[resourceKey];
  const unit = limitResource(resourceKey)?.unit ?? '';
  return `Theo danh mục: ${fallback ? describeLimit(fallback, unit) : 'Không giới hạn'}`;
}

export function LimitDefaults() {
  const [saved, setSaved] = useState<PlatformLimitDefaults>();
  const [plans, setPlans] = useState<PlanDetail[]>([]);
  const [draft, setDraft] = useState<SystemDefaultsDraft>();
  const [loadError, setLoadError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      const [defaults, planList] = await Promise.all([fetchSystemDefaults(), fetchPlans().catch(() => [] as PlanDetail[])]);
      setSaved(defaults);
      setPlans(planList);
      setDraft(systemDefaultsDraftFrom(defaults));
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Không tải được mặc định hệ thống.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const initial = useMemo(() => (saved ? systemDefaultsDraftFrom(saved) : undefined), [saved]);
  const dirty = Boolean(draft && initial && !sameDefaults(draft, initial));

  useEffect(() => {
    if (!dirty || saving) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, saving]);

  const planOptions = useMemo(
    () => plans.filter((plan) => plan.status === 'active').map((plan) => ({ value: plan.key, label: plan.name })),
    [plans],
  );

  if (loadError && !draft) {
    return (
      <div className="space-y-3">
        <ErrorNote message={loadError} />
        <Button onClick={() => void load()} variant="outline">
          <RefreshCw />
          Thử lại
        </Button>
      </div>
    );
  }
  if (!draft || !initial) return <Spinner label="Đang tải mặc định hệ thống..." />;

  const validation = validateSystemDefaultsDraft(draft);
  const patch = (next: Partial<SystemDefaultsDraft>) => {
    setNotice(undefined);
    setDraft((current) => (current ? { ...current, ...next } : current));
  };

  async function save() {
    if (!draft || !saved) return;
    if (validation) {
      setError(validation);
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const next = await saveSystemDefaults(systemDefaultsDraftToRequest(draft, saved));
      setSaved(next);
      setDraft(systemDefaultsDraftFrom(next));
      setNotice('Đã lưu mặc định hệ thống.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được mặc định hệ thống.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <NoticeNote message={notice} />

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <header className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-lg font-bold text-slate-900">Cài đặt chung</h2>
          <p className="mt-0.5 text-sm text-slate-500">
            Tenant dùng các giá trị này trừ khi đặt riêng ở tab Hạn mức & tính năng của tenant.{' '}
            <Link className="font-semibold text-blue-700 hover:underline" href="/platform/support-contact">
              Thông tin liên hệ chung
            </Link>
          </p>
        </header>
        <div className="grid gap-5 px-5 py-4 lg:grid-cols-2">
          <Field label="Ngưỡng cảnh báo sắp hết hạn mức (%)">
            <MoneyInput
              aria-label="Ngưỡng cảnh báo"
              invalid={parseWarnPercent(draft.warnPercent) === null}
              onChange={(warnPercent) => patch({ warnPercent })}
              value={draft.warnPercent}
            />
            <span className="text-xs text-slate-500">Thanh mức dùng chuyển vàng và tenant được nhắc từ ngưỡng này.</span>
          </Field>
          <Field label="Khi hết hạn dùng thử">
            <SegmentedControl<TrialExpiredAction>
              aria-label="Khi hết hạn dùng thử"
              onChange={(onTrialExpired) => patch({ onTrialExpired })}
              options={[
                { value: 'warn', label: TRIAL_EXPIRED_LABELS.warn },
                { value: 'block_create', label: TRIAL_EXPIRED_LABELS.block_create },
                { value: 'fallback_plan', label: TRIAL_EXPIRED_LABELS.fallback_plan },
              ]}
              value={draft.onTrialExpired}
            />
            <span className="text-xs text-slate-500">{TRIAL_EXPIRED_HINTS[draft.onTrialExpired]}</span>
          </Field>
          {draft.onTrialExpired === 'fallback_plan' ? (
            <Field label="Gói dự phòng">
              <SearchableSelect
                emptyText="Chưa có gói nào đang dùng"
                hideDropdownSearch
                onChange={(fallbackPlanKey) => patch({ fallbackPlanKey })}
                options={planOptions}
                placeholder="Chọn gói dự phòng"
                searchInDropdown
                value={draft.fallbackPlanKey}
              />
            </Field>
          ) : null}
        </div>
      </section>

      <PlanLimitsEditor
        draft={draft.plan}
        inheritedFeatureText={() => 'Theo danh mục: Bật'}
        inheritedLimitText={catalogLimitText}
        setDraft={(update) =>
          setDraft((current) =>
            current ? { ...current, plan: typeof update === 'function' ? update(current.plan) : update } : current,
          )
        }
        unsetLabel="Theo danh mục"
      />

      <div className="sticky bottom-0 space-y-2 rounded-xl border border-slate-200 bg-white p-4 shadow-lg">
        {dirty && !validation ? (
          <WarningNote message="Mặc định hệ thống áp dụng ngay cho mọi tenant không có gói hoặc gói không khai báo mục đó. Tenant đang dùng vượt hạn mức mới sẽ bị chặn tạo mới." />
        ) : null}
        <ErrorNote message={error} />
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-slate-500">
            {dirty ? 'Có thay đổi chưa lưu.' : 'Chưa có thay đổi.'}
          </p>
          <div className="flex gap-2">
            <Button disabled={!dirty || saving} onClick={() => setDraft(initial)} variant="outline">
              Hoàn tác
            </Button>
            <PrimaryButton busy={saving} disabled={!dirty} onClick={() => void save()}>
              {dirty && !validation ? 'Lưu và áp dụng cho mọi tenant' : 'Lưu mặc định hệ thống'}
            </PrimaryButton>
          </div>
        </div>
      </div>
    </div>
  );
}
