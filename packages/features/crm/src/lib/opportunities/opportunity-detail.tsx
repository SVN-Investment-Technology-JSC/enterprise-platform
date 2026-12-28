'use client';

import {
  QUOTE_STATUS_LABELS,
  type OpportunityDetail,
  type OpportunityStagePlan,
  type QuoteSummary,
} from '@enterprise-platform/contracts-crm';
import { formatDateTime, toast } from '@enterprise-platform/shared-ui';
import { ArrowRight, Banknote, Building2, CalendarClock, FileText, Pencil, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityPanel } from '../activities/activity-panel';
import { ReadOnlyPill, StatusPill } from '../components/crm-ui';
import { getOpportunity, errorMessage, getStagePlan, listOpportunityPromotions, listQuotes } from '../crm-api';
import { CrmReadOnlyScope, readOnlyCapabilities, useCanWrite, useCrm } from '../crm-context';
import { DocumentsPanel } from '../documents';
import { RelatedProjectsPanel } from '../contracts/related-projects-panel';
import { usePlacements } from '../contracts/related-projects';
import { QUOTE_STATUS_TONE } from '../quotes/quote.model';
import { CreateQuoteDialog } from '../quotes/quotes-page';
import { canEditStageAssignee, canLeaveCurrentStage, formatMoney, personName, stageTone } from '../sales.model';
import styles from '../sales.module.scss';
import { isTenderPipeline } from '../tender/tender.model';
import { TenderPanel } from '../tender/tender-panel';
import {
  Callout,
  Card,
  PrimaryCell,
  DataTable,
  DateCell,
  DetailHeader,
  DetailLayout,
  DetailPage,
  ErrorState,
  FlowList,
  InfoItem,
  InfoList,
  LoadingState,
  MetaItem,
  MoneyCell,
  NUMERIC_COLUMN,
  PersonChip,
  Steps,
  TabBar,
  formatDisplayDate,
  type DataColumn,
  type TabItem,
} from '../ui';
import { CareSuggestionDialog } from './care-suggestion-dialog';
import { shouldOfferCareFollowUp } from './care-suggestion.model';
import { CompetitorPanel } from './competitor-panel';
import { EstimatePanel } from './estimate-panel';
import view from './opportunities.module.scss';
import { OpportunityFormDialog, StageMoveDialog } from './opportunity-dialogs';
import { OpportunityPromotionsPanel } from './opportunity-promotions-panel';
import { buildStageSteps, historyEntry, isCloseDateOverdue } from './opportunity-view.model';
import { StagePlanPanel } from './stage-plan';
import { usePipelines } from './use-pipelines';

type Tab = 'overview' | 'quotes' | 'estimate' | 'promotions' | 'tender' | 'activities' | 'documents' | 'related';

/**
 * Trang chi tiết dự án bán hàng: đầu trang (khách, người phụ trách, ngày chốt, giá trị; nút Sửa và Chuyển giai đoạn),
 * thanh các bước giai đoạn, các tab (tổng quan và kế hoạch giai đoạn, báo giá, dự toán và đối thủ, khuyến mãi, hồ sơ
 * thầu, hoạt động, tài liệu) và cột tóm tắt kèm lịch sử giai đoạn. Nút chỉ hiện với người được phép; server vẫn kiểm.
 */
export function OpportunityDetailView({
  opportunityId,
  onBack,
  onChanged,
  onOpenCustomer,
  onOpenQuote,
  onOpenContract,
}: {
  opportunityId: string;
  onBack: () => void;
  onChanged: () => void;
  onOpenCustomer: (id: string) => void;
  onOpenQuote: (id: string) => void;
  onOpenContract?: (id: string) => void;
}) {
  const { people, currentUserId, capabilities: roleCapabilities } = useCrm();
  const { pipelines } = usePipelines();
  const [detail, setDetail] = useState<OpportunityDetail>();
  // Dự án chỉ thấy nhờ phạm vi xem theo nhánh: chỉ xem (không sửa, chuyển giai đoạn, lập báo giá; máy chủ vẫn chặn 403).
  const capabilities = detail?.readOnly ? readOnlyCapabilities(roleCapabilities) : roleCapabilities;
  const canWrite = useCanWrite() && !detail?.readOnly;
  const [plan, setPlan] = useState<OpportunityStagePlan>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = useState<Tab>('overview');
  // Dự án, công việc đã gắn cơ hội này (liên kết của Không gian làm việc); ẩn khi người xem không dùng được Dự án.
  const related = usePlacements('crm.opportunity', opportunityId);
  const [editing, setEditing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [quotes, setQuotes] = useState<readonly QuoteSummary[]>();
  const [promotionCount, setPromotionCount] = useState<number>();
  // Số hoạt động, tài liệu: biết khi đã mở tab đó (khối tự tải và báo số).
  const [activityCount, setActivityCount] = useState<number>();
  const [documentCount, setDocumentCount] = useState<number>();
  /** Dự án vừa Thua ở luồng bật gợi ý: hiện hộp thoại tạo lịch chăm sóc lại (P2F-01). */
  const [careFor, setCareFor] = useState<Pick<OpportunityDetail, 'id' | 'name' | 'ownerUserId'>>();

  useEffect(() => {
    let alive = true;
    setError(undefined);
    getOpportunity(opportunityId)
      .then((next) => alive && setDetail(next))
      .catch((cause) => alive && setError(errorMessage(cause, 'Không tải được dự án bán hàng.')));
    return () => {
      alive = false;
    };
  }, [opportunityId, attempt]);

  // Kế hoạch giai đoạn: tải lại khi dự án đổi giai đoạn (version đổi).
  useEffect(() => {
    if (!detail) return undefined;
    let alive = true;
    getStagePlan(detail.id)
      .then((next) => alive && setPlan(next))
      .catch(() => alive && setPlan(undefined));
    return () => {
      alive = false;
    };
  }, [detail?.id, detail?.version]);

  // Báo giá của dự án (mới nhất trước): cho tab Báo giá và số đếm trên tab.
  useEffect(() => {
    if (!detail) return undefined;
    let alive = true;
    listQuotes({ opportunityId: detail.id, includeBranch: true, limit: 20 })
      .then((page) => alive && setQuotes(page.items))
      .catch(() => alive && setQuotes([]));
    return () => {
      alive = false;
    };
  }, [detail?.id, detail?.version]);

  useEffect(() => {
    let alive = true;
    listOpportunityPromotions(opportunityId)
      .then((rows) => alive && setPromotionCount(rows.length))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [opportunityId]);

  /** Bản lưu trả về không kèm PAKD (chỉ GET một dự án mới có): giữ PAKD đang có để khối Dự toán vẫn đối chiếu được. */
  const adopt = useCallback((saved: OpportunityDetail) => {
    setDetail((current) => ({ ...saved, latestBusinessPlan: saved.latestBusinessPlan ?? current?.latestBusinessPlan }));
  }, []);
  // Hai phần của hồ sơ thầu (khối duyệt dưới đầu trang, tab Hồ sơ thầu) tải lại phần kia sau mỗi thao tác.
  const [tenderDecisions, setTenderDecisions] = useState(0);
  const [tenderBodyEdits, setTenderBodyEdits] = useState(0);
  const refetch = useCallback(() => {
    getOpportunity(opportunityId)
      .then(setDetail)
      .catch(() => undefined);
  }, [opportunityId]);

  const pipeline = pipelines.find((item) => item.id === detail?.pipeline.id);
  const nameOf = useCallback((userId: string | null) => personName(people, userId), [people]);
  const steps = useMemo(
    () => (detail ? buildStageSteps({ items: plan?.items, pipelineStages: pipeline?.stages, current: detail.stageInfo, nameOf }) : []),
    [detail, plan?.items, pipeline?.stages, nameOf],
  );
  const history = useMemo(() => (detail ? detail.history.map((entry) => historyEntry(entry, pipeline?.stages, nameOf, formatDateTime)) : []), [detail, pipeline, nameOf]);

  if (!detail) {
    return (
      <DetailPage>
        <DetailHeader backLabel="Dự án bán hàng" onBack={onBack} title={error ? 'Không mở được dự án' : 'Đang tải dự án…'} />
        <Card>{error ? <ErrorState message={error} onRetry={() => setAttempt((value) => value + 1)} /> : <LoadingState lines={6} label="Đang tải dự án" />}</Card>
      </DetailPage>
    );
  }

  const open = detail.stageInfo.semantic === 'OPEN';
  // Ẩn nút chuyển giai đoạn với người không phải chủ, không đảm nhận giai đoạn hiện tại, không có crm.manage (server vẫn trả 403).
  const canLeave = canLeaveCurrentStage(capabilities, currentUserId, detail, plan?.items);
  const canEditPlan = canEditStageAssignee(capabilities, currentUserId, detail);
  // Hồ sơ thầu, tài liệu chưa mở theo phạm vi xem theo nhánh: dự án chỉ xem thì ẩn.
  const tender = isTenderPipeline(pipeline) && !detail.readOnly;
  const owner = personName(people, detail.ownerUserId);
  const overdue = isCloseDateOverdue(detail);
  const weighted = detail.expectedValue === null ? null : Math.round((detail.expectedValue * detail.probability) / 100);

  const tabs: TabItem<Tab>[] = [
    { id: 'overview', label: 'Tổng quan' },
    { id: 'quotes', label: 'Báo giá', count: quotes?.length },
    { id: 'estimate', label: 'Dự toán và đối thủ' },
    { id: 'promotions', label: 'Khuyến mãi', count: promotionCount },
    { id: 'tender', label: 'Hồ sơ thầu', hidden: !tender },
    { id: 'activities', label: 'Hoạt động', count: activityCount },
    { id: 'documents', label: 'Tài liệu', count: documentCount, hidden: detail.readOnly === true },
    {
      id: 'related',
      label: 'Dự án liên quan',
      count: related.placements.state === 'ready' ? related.placements.items.length : undefined,
      hidden: related.placements.state === 'hidden',
    },
  ];
  const current =
    (tab === 'tender' && !tender) || (tab === 'documents' && detail.readOnly) || (tab === 'related' && related.placements.state === 'hidden') ? 'overview' : tab;

  return (
    <CrmReadOnlyScope readOnly={detail.readOnly}>
    <DetailPage>
      <DetailHeader
        backLabel="Dự án bán hàng"
        onBack={onBack}
        status={
          <>
            <StatusPill tone={stageTone(detail.stageInfo.semantic)}>{detail.stageInfo.name}</StatusPill>
            {detail.readOnly ? <ReadOnlyPill /> : null}
          </>
        }
        eyebrow={<span className={view.muted}>Luồng {detail.pipeline.name}</span>}
        title={detail.name}
        meta={
          <>
            <MetaItem icon={<Building2 size={14} />} title="Khách hàng">
              <button type="button" className={view.linkButton} onClick={() => onOpenCustomer(detail.customerId)}>
                {detail.customerName}
              </button>
            </MetaItem>
            <MetaItem title="Người phụ trách">
              <PersonChip name={owner || undefined} userId={detail.ownerUserId} size={20} />
            </MetaItem>
            <MetaItem icon={<CalendarClock size={14} />} title="Ngày chốt dự kiến">
              <span className={overdue ? styles.fieldError : undefined}>
                {detail.expectedCloseDate ? `Chốt ${formatDisplayDate(detail.expectedCloseDate)}${overdue ? ' (đã qua)' : ''}` : 'Chưa có ngày chốt'}
              </span>
            </MetaItem>
            <MetaItem icon={<Banknote size={14} />} title="Giá trị dự kiến">
              {formatMoney(detail.expectedValue) || 'Chưa có giá trị'}
            </MetaItem>
          </>
        }
        actions={
          canWrite ? (
            <>
              {open ? (
                <button type="button" className={styles.buttonGhost} onClick={() => setEditing(true)}>
                  <Pencil size={14} /> Sửa
                </button>
              ) : null}
              {canLeave && detail.nextStages.length ? (
                <button type="button" className={styles.buttonPrimary} onClick={() => setMoving(true)}>
                  Chuyển giai đoạn <ArrowRight size={14} />
                </button>
              ) : null}
            </>
          ) : null
        }
      />

      {steps.length ? (
        <Card aria-label="Các giai đoạn của dự án">
          <Steps steps={steps} aria-label="Các giai đoạn của dự án" />
        </Card>
      ) : null}

      {/* Khối duyệt phương án thầu: ngay dưới đầu trang như mọi khối duyệt khác của CRM. */}
      {tender ? (
        <TenderPanel
          key={`approval-${tenderBodyEdits}`}
          part="approval"
          opportunity={detail}
          onProfile={() => setTenderDecisions((value) => value + 1)}
          onChanged={() => {
            refetch();
            onChanged();
          }}
        />
      ) : null}

      <DetailLayout
        main={
          <>
            <TabBar<Tab> tabs={tabs} value={current} onChange={setTab} aria-label="Nội dung dự án" />
            <div role="tabpanel" className={view.stack}>
              {current === 'overview' ? (
                <>
                  {detail.stageInfo.semantic === 'LOST' ? (
                    <Callout tone="danger" title="Dự án đã thua">
                      {detail.lostReason ? `Lý do: ${detail.lostReason}` : null}
                    </Callout>
                  ) : detail.stageInfo.semantic === 'WON' ? (
                    <Callout tone="success" title="Dự án đã thắng">
                      {detail.closedAt ? `Đóng lúc ${formatDateTime(detail.closedAt)}.` : null}
                    </Callout>
                  ) : null}
                  <Card title="Thông tin dự án">
                    <InfoList columns={3}>
                      <InfoItem label="Khách hàng">
                        <button type="button" className={view.linkButton} onClick={() => onOpenCustomer(detail.customerId)}>
                          {detail.customerName}
                        </button>
                      </InfoItem>
                      <InfoItem label="Luồng bán hàng">{detail.pipeline.name}</InfoItem>
                      <InfoItem label="Giai đoạn">
                        <StatusPill tone={stageTone(detail.stageInfo.semantic)}>{detail.stageInfo.name}</StatusPill>
                      </InfoItem>
                      <InfoItem label="Giá trị dự kiến">{formatMoney(detail.expectedValue)}</InfoItem>
                      <InfoItem label="Xác suất thắng">{`${detail.probability}%`}</InfoItem>
                      <InfoItem label="Ngày chốt dự kiến">{formatDisplayDate(detail.expectedCloseDate)}</InfoItem>
                      <InfoItem label="Ngân sách khách">{formatMoney(detail.budget)}</InfoItem>
                      <InfoItem label="Người phụ trách">
                        <PersonChip name={owner || undefined} userId={detail.ownerUserId} />
                      </InfoItem>
                      <InfoItem label="Ngày tạo">{formatDisplayDate(detail.createdAt, true)}</InfoItem>
                      <InfoItem label="Nhu cầu" wide>
                        {detail.need ? <span className={view.preLine}>{detail.need}</span> : null}
                      </InfoItem>
                      {detail.lostReason ? (
                        <InfoItem label="Lý do thua" wide>
                          <span className={view.preLine}>{detail.lostReason}</span>
                        </InfoItem>
                      ) : null}
                    </InfoList>
                  </Card>
                  <StagePlanPanel
                    opportunity={detail}
                    plan={plan}
                    canEdit={canWrite && canEditPlan}
                    canSkip={canWrite && canLeave}
                    onPlan={(next) => {
                      setPlan(next);
                      refetch();
                    }}
                  />
                </>
              ) : current === 'quotes' ? (
                <OpportunityQuotes opportunity={detail} quotes={quotes} onOpenQuote={onOpenQuote} />
              ) : current === 'estimate' ? (
                <>
                  <EstimatePanel
                    opportunity={detail}
                    costVisible={roleCapabilities.canViewQuoteCost}
                    canEdit={canWrite && open}
                    onSaved={(saved) => {
                      adopt(saved);
                      onChanged();
                    }}
                  />
                  <CompetitorPanel
                    opportunity={detail}
                    canEdit={canWrite && open}
                    onSaved={(saved) => {
                      adopt(saved);
                      onChanged();
                    }}
                  />
                </>
              ) : current === 'promotions' ? (
                <OpportunityPromotionsPanel opportunityId={detail.id} canEdit={canWrite && open} onCountChange={setPromotionCount} />
              ) : current === 'tender' ? (
                <TenderPanel
                  key={`body-${tenderDecisions}`}
                  part="body"
                  opportunity={detail}
                  onProfile={() => setTenderBodyEdits((value) => value + 1)}
                  onOpenContract={onOpenContract}
                  onChanged={() => {
                    refetch();
                    onChanged();
                  }}
                />
              ) : current === 'activities' ? (
                <ActivityPanel scope={{ opportunityId: detail.id }} onTotalChange={setActivityCount} />
              ) : current === 'related' ? (
                <RelatedProjectsPanel kind="crm.opportunity" contractId={detail.id} placements={related.placements} onReload={related.reload} />
              ) : (
                <DocumentsPanel entityType="opportunity" entityId={detail.id} onCountChange={setDocumentCount} />
              )}
            </div>
          </>
        }
        aside={
          <>
            <Card title="Tóm tắt">
              <InfoList columns={1}>
                <InfoItem label="Giá trị dự kiến">{formatMoney(detail.expectedValue)}</InfoItem>
                <InfoItem label="Giá trị theo xác suất">{weighted === null ? null : `${formatMoney(weighted)} (${detail.probability}%)`}</InfoItem>
                <InfoItem label="Ngày chốt dự kiến">{formatDisplayDate(detail.expectedCloseDate)}</InfoItem>
                <InfoItem label="Người phụ trách">
                  <PersonChip name={owner || undefined} userId={detail.ownerUserId} />
                </InfoItem>
                <InfoItem label="Cập nhật lần cuối">{formatDisplayDate(detail.updatedAt, true)}</InfoItem>
              </InfoList>
            </Card>
            <Card title="Lịch sử giai đoạn" subtitle={`${detail.history.length} lần thay đổi`}>
              {history.length ? <FlowList entries={history} aria-label="Lịch sử giai đoạn" /> : <p className={view.muted}>Chưa có thay đổi giai đoạn.</p>}
            </Card>
          </>
        }
      />

      {editing ? (
        <OpportunityFormDialog
          opportunity={detail}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            adopt(saved);
            setEditing(false);
            onChanged();
          }}
        />
      ) : null}
      {moving ? (
        <StageMoveDialog
          opportunity={detail}
          onClose={() => setMoving(false)}
          onMoved={(next) => {
            adopt(next);
            setMoving(false);
            onChanged();
            toast.success(`Đã chuyển sang ${next.stageInfo.name}.`);
            if (shouldOfferCareFollowUp(next)) setCareFor({ id: next.id, name: next.name, ownerUserId: next.ownerUserId });
          }}
        />
      ) : null}
      {careFor ? <CareSuggestionDialog opportunity={careFor} onClose={() => setCareFor(undefined)} /> : null}
    </DetailPage>
    </CrmReadOnlyScope>
  );
}

/**
 * Báo giá của dự án (mới nhất trước) và nút lập báo giá. Sang giai đoạn Báo giá server tự tạo nháp; sang Thắng cần
 * một báo giá Khách chấp nhận.
 */
function OpportunityQuotes({
  opportunity,
  quotes,
  onOpenQuote,
}: {
  opportunity: OpportunityDetail;
  quotes: readonly QuoteSummary[] | undefined;
  onOpenQuote: (id: string) => void;
}) {
  const { capabilities } = useCrm();
  const canWriteQuote = capabilities.isTenantAdmin || capabilities.canWriteQuote;
  const [creating, setCreating] = useState(false);
  const open = opportunity.stageInfo.semantic === 'OPEN';
  const needsAcceptedQuote = opportunity.nextStages.some((stage) => stage.semantic === 'WON');
  const rows = quotes ?? [];

  const columns = useMemo<DataColumn<QuoteSummary>[]>(
    () => [
      {
        title: 'Báo giá',
        dataIndex: 'quoteName',
        width: 300,
        render: (value: string | null, row) => <PrimaryCell title={value || 'Báo giá chưa đặt tên'} sub={`Phiên bản ${row.currentVersion}`} />,
      },
      {
        title: 'Trạng thái',
        dataIndex: 'status',
        width: 170,
        sortValue: (row) => QUOTE_STATUS_LABELS[row.status],
        render: (_: unknown, row) => <StatusPill tone={QUOTE_STATUS_TONE[row.status]}>{QUOTE_STATUS_LABELS[row.status]}</StatusPill>,
      },
      { title: 'Hiệu lực đến', dataIndex: 'validUntil', width: 130, render: (value: string | null) => <DateCell value={value} /> },
      { title: 'Tổng cộng', dataIndex: 'totalAmount', width: 170, ...NUMERIC_COLUMN, render: (value: number) => <MoneyCell value={value} /> },
      { title: 'Cập nhật', dataIndex: 'updatedAt', width: 150, render: (value: string) => <DateCell value={value} withTime /> },
    ],
    [],
  );

  return (
    <Card
      flush
      title="Báo giá"
      icon={<FileText size={16} />}
      extra={
        open && canWriteQuote ? (
          <button type="button" className={styles.buttonPrimary} onClick={() => setCreating(true)}>
            <Plus size={14} /> Lập báo giá
          </button>
        ) : null
      }
    >
      {needsAcceptedQuote && !rows.some((quote) => quote.status === 'ACCEPTED') ? (
        <div className={view.cardNotice}>
          <Callout tone="info">Cần một báo giá được khách chấp nhận trước khi chuyển sang giai đoạn Thắng.</Callout>
        </div>
      ) : null}
      <DataTable<QuoteSummary>
        tableId="crm.opportunity.quotes"
        aria-label="Báo giá của dự án"
        rowKey="id"
        columns={columns}
        rows={rows}
        loading={!quotes}
        clientSort
        noun="báo giá"
        onRowClick={(row) => onOpenQuote(row.id)}
        empty={{ title: 'Chưa có báo giá' }}
      />
      {creating ? <CreateQuoteDialog opportunityId={opportunity.id} onClose={() => setCreating(false)} onCreated={onOpenQuote} /> : null}
    </Card>
  );
}
