'use client';

import { CRM_PAGE_LIMIT_MAX, opportunityNameKey, type OpportunitySummary } from '@enterprise-platform/contracts-crm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Field } from '../components/crm-ui';
import { QuickAddCustomer, withCustomer, type CustomerRef } from '../components/quick-add-customer';
import { getCustomer, getOpportunity, listCustomers, listOpportunities, type CrmApiError } from '../crm-api';
import { useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import local from './quote-workspace.module.scss';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Tìm được cả theo mã khách vì SearchableSelect tìm trong description. */
export function customerOptions(customers: readonly CustomerRef[]) {
  return customers.map((item) => ({ value: item.id, label: item.name, description: item.code }));
}

export interface QuoteTarget {
  readonly customerId: string;
  readonly opportunityId: string;
  /** undefined là không tạo mới, chuỗi rỗng là đã bật tạo nhanh nhưng chưa nhập. */
  readonly newOpportunityName?: string;
}

function canLink(item: OpportunitySummary) {
  return !item.readOnly && item.stageInfo.semantic === 'OPEN';
}

/** Hộp thoại và màn đầy đủ dùng cùng danh sách, quy tắc nhận diện trùng và xử lý khi người khác vừa lưu. */
export function useQuoteTarget(initial?: QuoteTarget, query?: Partial<QuoteTarget>, fixedId?: string) {
  const [value, setValue] = useState<QuoteTarget>(() => ({
    customerId: initial?.customerId ?? '',
    opportunityId: fixedId ?? initial?.opportunityId ?? '',
    newOpportunityName: initial?.newOpportunityName,
  }));
  const { customerId, opportunityId, newOpportunityName } = value;
  const [customers, setCustomers] = useState<readonly CustomerRef[]>([]);
  const [projects, setProjects] = useState<readonly OpportunitySummary[]>([]);
  const [selected, setSelected] = useState<OpportunitySummary>();
  const [refresh, setRefresh] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const opportunity = projects.find((item) => item.id === opportunityId) ?? (selected?.id === opportunityId ? selected : undefined);
  const effectiveCustomerId = opportunityId ? opportunity?.customerId ?? '' : customerId;
  const queryCustomerId = query?.customerId;
  const queryOpportunityId = query?.opportunityId;

  useEffect(() => {
    if (fixedId) return;
    listCustomers({ limit: CRM_PAGE_LIMIT_MAX })
      .then(({ items }) => setCustomers((current) => [...current, ...items.filter((item) => !current.some((c) => c.id === item.id))]))
      .catch(() => undefined);
  }, [fixedId]);

  useEffect(() => {
    if (fixedId) return;
    let active = true;
    if (queryOpportunityId && UUID_PATTERN.test(queryOpportunityId)) {
      getOpportunity(queryOpportunityId).then((item) => {
        if (!active || !canLink(item)) return;
        setSelected(item);
        setValue({ customerId: item.customerId, opportunityId: item.id });
      }).catch(() => undefined);
    } else if (queryCustomerId && UUID_PATTERN.test(queryCustomerId)) {
      getCustomer(queryCustomerId).then((item) => {
        if (!active) return;
        setCustomers((current) => withCustomer(current, item));
        setValue((current) => current.customerId ? current : { ...current, customerId: item.id });
      }).catch(() => undefined);
    }
    return () => { active = false; };
  }, [fixedId, queryCustomerId, queryOpportunityId]);

  useEffect(() => {
    if (fixedId) return;
    let active = true;
    // Khi đã chọn khách, đọc hết các trang của riêng khách đó, không chỉ danh sách gần đây.
    async function load() {
      const items = new Map<string, OpportunitySummary>();
      let cursor: string | undefined;
      do {
        const page = await listOpportunities({ customerId: customerId || undefined, limit: CRM_PAGE_LIMIT_MAX, cursor });
        if (!active) return;
        for (const item of page.items) items.set(item.id, item);
        cursor = page.nextCursor ?? undefined;
      } while (customerId && cursor);
      setProjects([...items.values()]);
      setLoadFailed(false);
    }
    void load().catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, [customerId, fixedId, refresh]);

  const key = newOpportunityName && opportunityNameKey(newOpportunityName);
  const matches = key ? projects.filter((item) => item.customerId === customerId && opportunityNameKey(item.name) === key) : [];
  const available = projects.filter((item) => (!customerId || item.customerId === customerId) && canLink(item));
  if (opportunity && !available.some((item) => item.id === opportunity.id)) available.unshift(opportunity);

  function refreshOnConflict(cause: unknown) {
    if ((cause as CrmApiError | undefined)?.code === 'OPPORTUNITY_NAME_EXISTS') setRefresh((n) => n + 1);
  }

  return {
    value, setValue, customers, setCustomers, effectiveCustomerId, opportunity, available, matches, loadFailed,
    setSelected, refreshOnConflict,
  };
}

export function QuoteTargetFields({ target, onEdit, busy }: {
  target: ReturnType<typeof useQuoteTarget>;
  onEdit: () => void;
  busy: boolean;
}) {
  const { capabilities, people } = useCrm();
  const { value, customers, setCustomers, opportunity, effectiveCustomerId, matches, available } = target;
  const { customerId, opportunityId, newOpportunityName } = value;
  const canCreate = capabilities.isTenantAdmin || (capabilities.canWriteOpportunity && capabilities.canWriteQuote);
  const quick = newOpportunityName !== undefined;
  const nameId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (quick) nameInput.current?.focus(); }, [quick]);

  function change(next: QuoteTarget) {
    target.setValue(next);
    onEdit();
  }

  function chooseCustomer(id: string) {
    if (id !== customerId) change({ customerId: id, opportunityId: '', newOpportunityName: quick && id ? '' : undefined });
  }

  function chooseProject(item?: OpportunitySummary) {
    target.setSelected(item);
    change({ customerId: item?.customerId ?? effectiveCustomerId, opportunityId: item?.id ?? '' });
  }

  const customerOptionsList = customerOptions(customers);
  if (opportunity && !customerOptionsList.some((item) => item.value === opportunity.customerId)) {
    customerOptionsList.unshift({ value: opportunity.customerId, label: opportunity.customerName, description: opportunity.customerCode });
  }

  return (
    <>
      <Field label="Báo giá đến (khách hàng)" required={!opportunityId}>
        <QuickAddCustomer
          disabled={busy || Boolean(opportunityId)}
          onChosen={(item) => {
            setCustomers((current) => withCustomer(current, item));
            chooseCustomer(item.id);
          }}
        >
          <SearchableSelect
            options={customerOptionsList}
            height={38}
            value={effectiveCustomerId}
            placeholder="Chọn khách hàng"
            disabled={busy || Boolean(opportunityId)}
            clearable
            onChange={chooseCustomer}
          />
        </QuickAddCustomer>
      </Field>
      <div className={styles.field}>
        <div className={local.projectLabel}>
          {quick ? (
            <label htmlFor={nameId} className={styles.fieldLabel}>Tên dự án mới <span className={styles.required}>*</span></label>
          ) : <span className={styles.fieldLabel}>Dự án bán hàng</span>}
          {canCreate && !opportunityId && (
            <button
              type="button"
              className={styles.linkButton}
              disabled={busy || !customerId}
              title={!customerId ? 'Chọn khách hàng trước khi tạo dự án' : undefined}
              onClick={() => change({ ...value, newOpportunityName: quick ? undefined : '' })}
            >
              {quick ? 'Hủy tạo mới' : <><Plus size={14} aria-hidden /> Tạo nhanh dự án</>}
            </button>
          )}
        </div>
        {quick ? (
          <input
            id={nameId}
            ref={nameInput}
            className={styles.input}
            placeholder="Nhập tên công trình hoặc dự án"
            value={newOpportunityName}
            maxLength={300}
            aria-required
            aria-invalid={matches.length > 0}
            aria-describedby={nameId + '-hint'}
            disabled={busy}
            onChange={(event) => change({ ...value, newOpportunityName: event.target.value })}
          />
        ) : (
          <SearchableSelect
            options={available.map((item) => ({ value: item.id, label: item.name, description: customerId ? item.stageInfo.name : item.customerName }))}
            height={38}
            value={opportunityId}
            placeholder="Không gắn dự án bán hàng"
            disabled={busy}
            clearable
            onChange={(id) => chooseProject(available.find((item) => item.id === id))}
          />
        )}
      </div>
      {quick && (
        <div id={nameId + '-hint'} className={styles.fieldWide} aria-live="polite">
          {matches.length ? (
            <div className={local.projectMatches}>
              <strong>Khách hàng đã có dự án trùng tên</strong>
              {matches.map((item) => (
                <div key={item.id} className={local.actionsRow}>
                  <span>{[item.name, item.stageInfo.name, people.find((person) => person.userId === item.ownerUserId)?.displayName].filter(Boolean).join(' · ')}</span>
                  {canLink(item) ? (
                    <button type="button" className={styles.linkButton} disabled={busy} onClick={() => chooseProject(item)}>Dùng dự án này</button>
                  ) : <span>Dự án đã đóng hoặc chỉ được xem. Nếu là gói thầu mới, hãy ghi rõ tên gói thầu.</span>}
                </div>
              ))}
            </div>
          ) : (
            <p className={local.hint}>{target.loadFailed
              ? 'Chưa tải được danh sách dự án. CRM sẽ kiểm tra trùng khi lưu.'
              : 'Dự án mới sẽ được tạo và gắn với báo giá khi lưu.'}</p>
          )}
        </div>
      )}
    </>
  );
}
