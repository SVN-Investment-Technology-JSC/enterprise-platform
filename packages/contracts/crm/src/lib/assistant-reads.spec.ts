import { assistantReadProblems } from '@enterprise-platform/contracts-assistant';
import { CRM_ASSISTANT_READS } from './assistant-reads.js';
import { CRM_PAGE_LIMIT_MAX, type CrmPage, type CustomerSummary, type WithOwnerName } from './customers.js';
import { activityDeepLink } from './dashboard.js';
import type { CustomerRecord } from './documents.js';
import type { Activity, ActivityListQuery, OpportunitySummary, PipelineRef, StageRef } from './opportunities.js';
import type { PriceListDetail, PriceListItem } from './pricing.js';

type OpportunityField = keyof WithOwnerName<OpportunitySummary> | `pipeline.${keyof PipelineRef}` | `stageInfo.${keyof StageRef}`;
/** `true` chỉ khi mọi khoá của `TKeys` là trường có thật; khai sai hay API đổi tên trường thì lỗi biên dịch ở dưới. */
type Known<TKeys, TField> = [Exclude<keyof TKeys, TField>] extends [never] ? true : false;

const { customers, opportunities, records, activities, prices } = CRM_ASSISTANT_READS;

describe('CRM_ASSISTANT_READS', () => {
  it('khai báo hợp lệ theo chuẩn của Trợ lý', () => {
    expect(assistantReadProblems(CRM_ASSISTANT_READS)).toEqual([]);
  });

  it('cột và tham số là trường có thật của API', () => {
    const known: readonly true[] = [
      true satisfies Known<typeof customers.columns, keyof WithOwnerName<CustomerSummary>>,
      true satisfies Known<typeof opportunities.columns, OpportunityField>,
      true satisfies Known<typeof records.columns, keyof CustomerRecord>,
      true satisfies Known<typeof activities.columns, keyof Activity>,
      true satisfies Known<typeof activities.params, keyof ActivityListQuery>,
      true satisfies Known<typeof prices.columns, keyof PriceListItem>,
    ];
    expect(known).toHaveLength(6);
  });

  it('thẻ báo đọc trường có thật và mở đúng hoạt động', () => {
    const fields: readonly (keyof Activity)[] = ['id', 'subject', 'dueAt'];
    const { id, name, due, link } = activities.report;
    expect([id, name, due]).toEqual(fields);
    expect(link).toBe(decodeURIComponent(activityDeepLink('{id}')));
  });

  it('bảng giá bán chỉ cho người lập báo giá, như trên màn hình', () => {
    expect(prices.permission).toBe('crm.quote.write');
  });

  it('đọc trọn danh sách trong một lần, biết tổng số dòng', () => {
    const page: readonly (keyof CrmPage<unknown>)[] = ['items', 'total'];
    for (const read of [customers, opportunities, records, activities]) expect([read.rows, read.total]).toEqual(page);
    const priceRows: keyof PriceListDetail = 'items';
    expect(prices.rows).toBe(priceRows);
    for (const read of [customers, opportunities, activities]) expect(read.path).toContain(`page=1&limit=${CRM_PAGE_LIMIT_MAX}`);
  });
});
