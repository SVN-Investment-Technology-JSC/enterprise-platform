'use client';

import { CRM_PAGE_LIMIT_MAX, type OpportunitySummary } from '@enterprise-platform/contracts-crm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { useEffect, useState } from 'react';
import { listCustomers, listOpportunities } from '../crm-api';
import { Field } from './crm-ui';
import { QuickAddCustomer, withCustomer, type CustomerRef } from './quick-add-customer';

/** Dự án bán hàng, hoặc thẳng khách hàng, mà báo giá hay hoạt động gắn vào. Chọn dự án thì khách lấy theo dự án. */
export function SaleTargetFields({
  customerId,
  opportunityId,
  openOnly = false,
  onCustomerChange,
  onOpportunityChange,
}: {
  customerId: string;
  opportunityId: string;
  /** Chỉ dự án còn đang chạy. */
  openOnly?: boolean;
  onCustomerChange: (id: string) => void;
  onOpportunityChange: (id: string) => void;
}) {
  const [customers, setCustomers] = useState<readonly CustomerRef[]>([]);
  const [opportunities, setOpportunities] = useState<readonly OpportunitySummary[]>([]);

  useEffect(() => {
    listCustomers({ limit: CRM_PAGE_LIMIT_MAX })
      .then((page) => setCustomers(page.items))
      .catch(() => undefined);
    listOpportunities({ limit: CRM_PAGE_LIMIT_MAX })
      .then((page) => setOpportunities(page.items))
      .catch(() => undefined);
  }, []);

  return (
    <>
      <Field label="Dự án bán hàng">
        <SearchableSelect
          options={opportunities
            .filter((item) => !openOnly || (item.stage !== 'WON' && item.stage !== 'LOST'))
            .map((item) => ({ value: item.id, label: item.name, description: item.customerName }))}
          value={opportunityId}
          placeholder="Không gắn dự án bán hàng"
          clearable
          onChange={onOpportunityChange}
        />
      </Field>
      <Field label="Hoặc khách hàng">
        <QuickAddCustomer
          disabled={Boolean(opportunityId)}
          onChosen={(customer) => {
            setCustomers((current) => withCustomer(current, customer));
            onCustomerChange(customer.id);
          }}
        >
          <SearchableSelect
            options={customers.map((item) => ({ value: item.id, label: item.name, description: item.code }))}
            value={opportunityId ? '' : customerId}
            placeholder="Chọn khách hàng"
            disabled={Boolean(opportunityId)}
            clearable
            onChange={onCustomerChange}
          />
        </QuickAddCustomer>
      </Field>
    </>
  );
}
