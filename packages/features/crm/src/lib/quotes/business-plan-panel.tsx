'use client';

import {
  BUSINESS_PLAN_COST_KIND_LABELS,
  BUSINESS_PLAN_STATUS_LABELS,
  BUSINESS_PLAN_DEVIATION_MODE_LABELS,
  BUSINESS_PLAN_LINES_MAX,
  type BusinessPlanDetail,
  type QuoteDetail,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, VnNumberInput, formatDateTime, toast } from '@enterprise-platform/shared-ui';
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Field, StatusPill } from '../components/crm-ui';
import { businessPlanAction, getBusinessPlan, saveBusinessPlan } from '../crm-api';
import { labelOptions, useCrm } from '../crm-context';
import { formatPercent } from '../pricing/pricing.model';
import { formatMoney, personName } from '../sales.model';
import styles from '../sales.module.scss';
import { Callout, DataTable, FlowList, IconAction, MoneyCell, NUMERIC_COLUMN, actionsColumn, type DataColumn, type FlowEntry } from '../ui';
import local from './quote-workspace.module.scss';
import {
  BUSINESS_PLAN_STATUS_TONE,
  buildPlanLines,
  copySourceVersion,
  draftTotal,
  draftsFromPlan,
  isPlanConflict,
  isPlanInProcedure,
  planActions,
  planConflictMessage,
  planDirty,
  planReasons,
  type PlanLineDraft,
} from './business-plan.model';

const KIND_OPTIONS = labelOptions(BUSINESS_PLAN_COST_KIND_LABELS);
let draftSeq = 0;
const newKey = () => `new-${(draftSeq += 1)}`;

/**
 * Khối "Phương án kinh doanh" của phiên bản báo giá đang xem: dòng chi phí, tổng doanh thu, giá vốn, chi phí, lợi
 * nhuận, trạng thái duyệt và các vòng duyệt; lưu và trình duyệt. Duyệt, từ chối PAKD (trực tiếp hoặc qua Quy trình)
 * nằm ở khối duyệt dưới đầu trang báo giá (`QuoteApprovalPanels`), không ở đây. Người không có quyền xem giá vốn chỉ
 * thấy doanh thu và tiền hàng. `version` của PAKD chống ghi đè: 409 thì tải lại và báo.
 */
export function BusinessPlanPanel({ detail, onChanged }: { detail: QuoteDetail; onChanged?: () => void }) {
  const { capabilities, people, currentUserId } = useCrm();
  const versionNo = detail.version.versionNo;
  const [plan, setPlan] = useState<BusinessPlanDetail | null | undefined>(detail.businessPlan);
  const [drafts, setDrafts] = useState<PlanLineDraft[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  function adopt(next: BusinessPlanDetail | null | undefined) {
    setPlan(next);
    setDrafts(next ? draftsFromPlan(next) : []);
    setNote(next?.note ?? '');
  }

  // Đổi phiên bản hoặc báo giá được tải lại: lấy PAKD theo báo giá mới.
  useEffect(() => {
    adopt(detail.businessPlan);
    setError(undefined);
  }, [detail.businessPlan, versionNo]);

  const write = capabilities.isTenantAdmin || capabilities.canWriteQuote;
  const isCurrent = versionNo === detail.currentVersion;
  const copyFrom = copySourceVersion(
    detail.versions.map((entry) => entry.versionNo),
    versionNo,
  );
  const costVisible = plan ? plan.costVisible : capabilities.canViewQuoteCost;

  async function reload() {
    try {
      adopt(await getBusinessPlan(detail.id, versionNo));
    } catch {
      /* giữ nguyên dữ liệu đang có */
    }
  }

  /** Chạy một thao tác; 409 thì tải lại bản mới nhất và báo. */
  async function run(work: () => Promise<BusinessPlanDetail>, success: string): Promise<boolean> {
    setBusy(true);
    setError(undefined);
    try {
      adopt(await work());
      toast.success(success);
      onChanged?.();
      return true;
    } catch (cause) {
      const message = planConflictMessage(cause, 'Không thực hiện được thao tác.');
      setError(message);
      toast.error(message);
      if (isPlanConflict(cause)) await reload();
      // Đang duyệt qua Quy trình: tải lại báo giá để có hồ sơ Quy trình (nút Duyệt trên Quy trình).
      if (isPlanInProcedure(cause)) onChanged?.();
      return false;
    } finally {
      setBusy(false);
    }
  }

  function save(): Promise<boolean> {
    const built = buildPlanLines(drafts);
    if (!built.ok) {
      setError(built.message);
      return Promise.resolve(false);
    }
    return run(
      () => saveBusinessPlan(detail.id, versionNo, { version: plan?.version, note: note.trim() || null, lines: built.lines }),
      'Đã lưu phương án kinh doanh.',
    );
  }

  const create = (copyFromVersionNo?: number) =>
    run(() => saveBusinessPlan(detail.id, versionNo, { copyFromVersionNo: copyFromVersionNo ?? null, lines: copyFromVersionNo ? undefined : [] }), 'Đã lập phương án kinh doanh.');

  /** Trình duyệt; phải lưu thay đổi đang soạn trước, để server duyệt đúng số đang thấy. */
  async function submit(): Promise<boolean> {
    if (!plan) return false;
    let version = plan.version;
    if (planDirty(plan, drafts, note)) {
      const built = buildPlanLines(drafts);
      if (!built.ok) {
        setError(built.message);
        return false;
      }
      setBusy(true);
      try {
        const saved = await saveBusinessPlan(detail.id, versionNo, { version, note: note.trim() || null, lines: built.lines });
        version = saved.version;
      } catch (cause) {
        const message = planConflictMessage(cause, 'Không lưu được phương án kinh doanh.');
        setError(message);
        toast.error(message);
        if (isPlanConflict(cause)) await reload();
        setBusy(false);
        return false;
      }
      setBusy(false);
    }
    return run(() => businessPlanAction(detail.id, versionNo, 'submit', { version }), 'Đã trình duyệt phương án kinh doanh.');
  }

  if (plan === undefined) return null;

  // Chưa lập PAKD.
  if (plan === null) {
    const canCreate = write && isCurrent && detail.version.status === 'DRAFT';
    return (
      <section className={local.block} aria-label="Phương án kinh doanh">
        <h3 className={local.blockTitle}>Phương án kinh doanh</h3>
        <p className={styles.muted}>Phiên bản {versionNo} chưa có phương án kinh doanh.</p>
        {error ? <p className={styles.alert}>{error}</p> : null}
        <PlanReasons detail={detail} />
        {canCreate ? (
          <div className={local.actionsRow}>
            <button type="button" className={styles.buttonPrimary} disabled={busy} onClick={() => void create()}>
              Lập phương án kinh doanh
            </button>
            {copyFrom !== undefined ? (
              <button type="button" className={styles.buttonGhost} disabled={busy} onClick={() => void create(copyFrom)}>
                Lập và chép từ phiên bản {copyFrom}
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
    );
  }

  // Duyệt, từ chối ở khối duyệt đầu trang; ở đây chỉ còn lưu và trình duyệt.
  const actions = planActions(plan, capabilities, currentUserId).filter((action) => action === 'save' || action === 'submit');
  const editing = actions.includes('save');
  const dirty = planDirty(plan, drafts, note);
  const total = editing ? draftTotal(drafts) : plan.figures?.extraCostTotal ?? 0;
  const shown = plan.figures;
  const deviation = plan.deviation;

  return (
    <section className={local.block} aria-label="Phương án kinh doanh">
      <div className={local.blockHead}>
        <h3 className={local.blockTitle}>Phương án kinh doanh · phiên bản {plan.quoteVersionNo}</h3>
        <StatusPill tone={BUSINESS_PLAN_STATUS_TONE[plan.status]}>{BUSINESS_PLAN_STATUS_LABELS[plan.status]}</StatusPill>
      </div>
      {plan.status === 'PENDING' || (plan.status === 'REJECTED' && plan.decisionReason) ? (
        <p className={styles.muted}>
          {plan.status === 'PENDING' ? 'Phương án đang chờ duyệt.' : 'Phương án bị từ chối.'} Xem khối duyệt ở đầu trang báo giá.
        </p>
      ) : null}
      {deviation?.exceeded ? (
        <Callout tone="warning" role="status">
          Lệch ngưỡng so với phương án đã duyệt ở phiên bản {deviation.baselineVersionNo} ({BUSINESS_PLAN_DEVIATION_MODE_LABELS[deviation.mode].toLowerCase()}):{' '}
          {deviation.deviationPercent === null ? 'không tính được mức lệch' : `lệch ${formatPercent(deviation.deviationPercent)}`}, vượt ngưỡng{' '}
          {formatPercent(deviation.thresholdPercent)}. Cần trình duyệt lại.
        </Callout>
      ) : null}
      <PlanReasons detail={detail} />
      {!costVisible ? <p className={styles.muted}>Bạn không có quyền xem giá vốn và lợi nhuận nên các số này được ẩn.</p> : null}
      {error ? <p className={styles.alert}>{error}</p> : null}

      {costVisible ? (
        <div className={local.stack}>
          <DataTable<PlanLineDraft>
            tableId="crm.quote.business-plan.lines"
            aria-label="Dòng chi phí"
            rowKey="key"
            columns={planColumns(editing, (key, patch) => setDrafts((list) => list.map((item) => (item.key === key ? { ...item, ...patch } : item))), (key) =>
              setDrafts((list) => list.filter((item) => item.key !== key)),
            )}
            rows={editing ? drafts : draftsFromPlan(plan)}
            clientSort
            noun="dòng chi phí"
            empty={{ title: 'Chưa có dòng chi phí', description: editing ? 'Thêm chi phí vận chuyển, lắp đặt, hoa hồng... để tính lợi nhuận của phương án.' : undefined }}
          />
          {editing ? (
            <div>
              <button
                type="button"
                className={styles.buttonGhost}
                disabled={busy || drafts.length >= BUSINESS_PLAN_LINES_MAX}
                onClick={() => setDrafts((list) => [...list, { key: newKey(), kind: 'OTHER', description: '', amount: '' }])}
              >
                <Plus size={14} /> Thêm dòng chi phí
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {editing ? (
        <Field label="Ghi chú" wide>
          <textarea className={styles.textarea} rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
      ) : plan.note ? (
        <p className={styles.muted}>Ghi chú: {plan.note}</p>
      ) : null}

      <dl className={local.totals} aria-label="Số liệu phương án">
        <TotalRow label="Tiền hàng theo giá gốc" value={formatMoney(plan.visibleFigures.grossAmount)} />
        <TotalRow label={`Chiết khấu (${formatPercent(plan.visibleFigures.discountPercent)})`} value={formatMoney(plan.visibleFigures.discountAmount)} />
        <TotalRow label="Tổng doanh thu" value={formatMoney(plan.visibleFigures.revenue)} />
        {costVisible && shown ? (
          <>
            <TotalRow label="Giá vốn hàng" value={formatMoney(shown.goodsCost)} />
            <TotalRow label="Tổng chi phí của phương án" value={formatMoney(editing ? total : shown.extraCostTotal)} />
            <TotalRow label="Tổng giá vốn và chi phí" value={formatMoney(shown.totalCost)} />
            <TotalRow
              grand
              label="Lợi nhuận"
              value={`${formatMoney(shown.profit)}${shown.marginPercent === null ? '' : ` (tỷ suất ${formatPercent(shown.marginPercent)})`}`}
            />
          </>
        ) : null}
      </dl>
      {editing && dirty && costVisible ? <p className={styles.muted}>Có thay đổi chưa lưu; số liệu lợi nhuận cập nhật sau khi lưu.</p> : null}

      {actions.length ? (
        <div className={local.actionsRow}>
          {actions.includes('save') ? (
            <button type="button" className={styles.buttonGhost} disabled={busy || !dirty} onClick={() => void save()}>
              Lưu phương án
            </button>
          ) : null}
          {actions.includes('submit') ? (
            <button type="button" className={styles.buttonPrimary} disabled={busy} onClick={() => void submit()}>
              Trình duyệt phương án
            </button>
          ) : null}
        </div>
      ) : null}

      {plan.rounds.length ? (
        <>
          <h4 className={local.blockTitle}>Các vòng duyệt</h4>
          <FlowList entries={roundEntries(plan, (userId) => personName(people, userId))} aria-label="Các vòng duyệt phương án" />
        </>
      ) : null}

    </section>
  );
}

/** Lý do cần duyệt liên quan phương án kinh doanh (lệch ngưỡng, cần duyệt phương án). */
function PlanReasons({ detail }: { detail: QuoteDetail }) {
  const reasons = planReasons([...(detail.approvalCheck ?? []), ...detail.version.approvalReasons]);
  if (!reasons.length) return null;
  return (
    <Callout tone="warning" role="status">
      <ul className={local.reasonList}>
        {reasons.map((reason) => (
          <li key={`${reason.code}-${reason.message}`}>{reason.message}</li>
        ))}
      </ul>
    </Callout>
  );
}

function TotalRow({ label, value, grand }: { label: string; value: string; grand?: boolean }) {
  return (
    <div className={grand ? `${local.totalsRow} ${local.totalsGrand}` : local.totalsRow}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

/** Cột bảng dòng chi phí; đang sửa thì mỗi ô là ô nhập, sửa theo `key` (không theo vị trí, vì bảng sắp xếp được). */
function planColumns(
  editing: boolean,
  patch: (key: string, change: Partial<PlanLineDraft>) => void,
  remove: (key: string) => void,
): DataColumn<PlanLineDraft>[] {
  const columns: DataColumn<PlanLineDraft>[] = [
    {
      title: 'Loại',
      dataIndex: 'kind',
      width: 200,
      sortValue: (row) => BUSINESS_PLAN_COST_KIND_LABELS[row.kind],
      render: (_: unknown, row) =>
        editing ? (
          <SearchableSelect options={KIND_OPTIONS} value={row.kind} clearable={false} onChange={(value) => patch(row.key, { kind: value as PlanLineDraft['kind'] })} />
        ) : (
          BUSINESS_PLAN_COST_KIND_LABELS[row.kind]
        ),
    },
    {
      title: 'Diễn giải',
      dataIndex: 'description',
      width: 280,
      render: (_: unknown, row) =>
        editing ? (
          <input
            className={styles.input}
            aria-label="Diễn giải"
            maxLength={500}
            value={row.description}
            onChange={(event) => patch(row.key, { description: event.target.value })}
          />
        ) : (
          row.description || <span className={styles.muted}>—</span>
        ),
    },
    {
      title: 'Số tiền',
      dataIndex: 'amount',
      width: 170,
      ...NUMERIC_COLUMN,
      sortValue: (row) => Number(row.amount) || 0,
      render: (_: unknown, row) =>
        editing ? (
          <VnNumberInput className={styles.input} maxDecimals={0} aria-label="Số tiền" value={row.amount} style={{ textAlign: 'right' }} onChange={(amount) => patch(row.key, { amount })} />
        ) : (
          <MoneyCell value={Number(row.amount)} />
        ),
    },
  ];
  return editing
    ? [...columns, actionsColumn<PlanLineDraft>((row) => <IconAction label="Xoá dòng chi phí" icon={<Trash2 size={15} />} danger onClick={() => remove(row.key)} />, 56)]
    : columns;
}

/** Các vòng duyệt PAKD thành dòng thời gian, vòng mới nhất ở trên. */
function roundEntries(plan: BusinessPlanDetail, nameOf: (userId: string | null | undefined) => string): FlowEntry[] {
  return [...plan.rounds].reverse().map((round) => ({
    id: `${round.roundNo}-${round.quoteVersionNo}`,
    title: `Vòng ${round.roundNo} · phiên bản ${round.quoteVersionNo}: ${round.decision === 'APPROVED' ? 'Đã duyệt' : round.decision === 'REJECTED' ? 'Từ chối' : 'Chờ duyệt'}`,
    tone: round.decision === 'APPROVED' ? 'done' : round.decision === 'REJECTED' ? 'rejected' : 'warning',
    meta: `Trình ${formatDateTime(round.submittedAt)} · ${nameOf(round.submittedBy)}${
      round.decidedAt ? ` · Quyết định ${formatDateTime(round.decidedAt)}${round.decidedBy ? ` · ${nameOf(round.decidedBy)}` : ''}` : ''
    }`,
    note:
      round.reason || round.figures ? (
        <>
          {round.reason ? <div>{round.reason}</div> : null}
          {round.figures ? (
            <div>
              Lúc trình: doanh thu {formatMoney(round.figures.revenue)}, lợi nhuận {formatMoney(round.figures.profit)}
            </div>
          ) : null}
        </>
      ) : undefined,
  }));
}
