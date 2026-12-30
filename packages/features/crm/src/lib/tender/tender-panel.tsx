'use client';

import {
  TENDER_PLAN_STATUS_LABELS,
  TENDER_RESULT_LABELS,
  TENDER_SUBMISSION_METHOD_LABELS,
  type OpportunityDetail,
  type TenderPartner,
  type TenderProfile,
} from '@enterprise-platform/contracts-crm';
import { formatDateTime, Popconfirm, toast } from '@enterprise-platform/shared-ui';
import { FileSignature, Gavel, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { StatusPill } from '../components/crm-ui';
import { ContractFormDialog } from '../contracts/contracts-page';
import { deleteTenderPartner, getTender, tenderPlanAction, type TenderPlanAction } from '../crm-api';
import { useCrm } from '../crm-context';
import { formatMoney, personName } from '../sales.model';
import styles from '../sales.module.scss';
import {
  ApprovalPanel,
  Callout,
  Card,
  DataTable,
  EmptyState,
  FlowList,
  IconAction,
  InfoItem,
  InfoList,
  LoadingState,
  PersonChip,
  PrimaryCell,
  Steps,
  TextCell,
  actionsColumn,
  type DataColumn,
  type FlowEntry,
} from '../ui';
import { PartnerDialog, ResultDialog, TenderFormDialog } from './tender-dialogs';
import { TENDER_PLAN_STATUS_TONE, isTenderConflict, tenderActions, tenderErrorMessage } from './tender.model';
import { roundTitle, tenderSteps } from './tender-view.model';

const DONE: Record<TenderPlanAction, string> = {
  submit: 'Đã trình duyệt phương án chào thầu.',
  approve: 'Đã duyệt phương án chào thầu.',
  reject: 'Đã từ chối phương án chào thầu.',
};

/**
 * Hồ sơ thầu của dự án luồng Chào thầu: khối duyệt phương án (đang chờ duyệt hoặc vừa bị từ chối) ở đầu, các bước (hồ
 * sơ, duyệt phương án, kết quả), thông tin gói thầu, liên danh, các vòng duyệt, kết quả Trúng/Trượt và hợp đồng từ kết
 * quả trúng. `version` của hồ sơ chống ghi đè:
 * 409 thì tải lại.
 */
export function TenderPanel({
  opportunity,
  onChanged,
  onOpenContract,
  part = 'full',
  onProfile,
}: {
  opportunity: OpportunityDetail;
  onChanged: () => void;
  onOpenContract?: (id: string) => void;
  /**
   * `approval`: chỉ khối duyệt phương án (đặt dưới đầu trang dự án, cùng vị trí với mọi khối duyệt khác của CRM);
   * `body`: hồ sơ thầu không kèm khối duyệt (tab Hồ sơ thầu); `full`: cả hai.
   */
  part?: 'full' | 'approval' | 'body';
  /** Báo sau mỗi thao tác làm đổi hồ sơ (để phần còn lại trên trang tải lại). */
  onProfile?: () => void;
}) {
  const { capabilities, people, currentUserId } = useCrm();
  const [profile, setProfile] = useState<TenderProfile | null | undefined>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<'form' | 'result' | 'contract'>();
  const [partner, setPartner] = useState<TenderPartner | 'new'>();

  const reload = useCallback(async () => {
    try {
      setProfile(await getTender(opportunity.id));
      setError(undefined);
    } catch (cause) {
      setError(tenderErrorMessage(cause, 'Không tải được hồ sơ thầu.'));
    }
  }, [opportunity.id]);

  useEffect(() => {
    setProfile(undefined);
    void reload();
  }, [reload]);

  /** Nhận hồ sơ mới từ server sau một thao tác; `changed` báo cho trang chi tiết tải lại (giai đoạn có thể đổi). */
  const adopt = (next: TenderProfile, changed = false) => {
    setProfile(next);
    setError(undefined);
    onProfile?.();
    if (changed) onChanged();
  };

  async function runAction(work: () => Promise<TenderProfile>, success: string, changed = false): Promise<boolean> {
    setBusy(true);
    setError(undefined);
    try {
      adopt(await work(), changed);
      toast.success(success);
      return true;
    } catch (cause) {
      const message = tenderErrorMessage(cause, 'Không thực hiện được thao tác.');
      setError(message);
      toast.error(message);
      if (isTenderConflict(cause)) await reload();
      return false;
    } finally {
      setBusy(false);
    }
  }

  const id = opportunity.id;
  const actions = profile ? tenderActions(profile, capabilities, currentUserId) : [];
  const can = (action: (typeof actions)[number]) => actions.includes(action);
  const canPartners = can('partners');

  // Dựng lại mỗi lần vẽ: cột phụ thuộc quyền, trạng thái bận và hàm thao tác của lần vẽ này.
  const partnerColumns: DataColumn<TenderPartner>[] = (() => {
    const all: DataColumn<TenderPartner>[] = [
      { title: 'Đối tác', dataIndex: 'name', width: 280, render: (value: string) => <PrimaryCell title={value} /> },
      { title: 'Phạm vi đảm nhận', dataIndex: 'scope', width: 360, render: (value: string | null) => <TextCell value={value} /> },
    ];
    if (canPartners) {
      all.push(
        actionsColumn<TenderPartner>(
          (row) => (
            <>
              <IconAction label="Sửa đối tác" icon={<Pencil size={15} />} disabled={busy} onClick={() => setPartner(row)} />
              <IconAction
                label="Xoá đối tác"
                danger
                disabled={busy}
                icon={<Trash2 size={15} />}
                confirm={{
                  title: 'Xoá đối tác này khỏi liên danh?',
                  okText: 'Xoá',
                  onConfirm: () => runAction(() => deleteTenderPartner(id, row.id), 'Đã xoá đối tác.').then(() => undefined),
                }}
              />
            </>
          ),
          88,
        ),
      );
    }
    return all;
  })();

  if (part === 'approval' && !profile) return null;
  if (profile === undefined && !error) return <LoadingState lines={4} label="Đang tải hồ sơ thầu" />;
  const canCreate = capabilities.isTenantAdmin || capabilities.canWriteOpportunity;

  if (!profile) {
    return (
      <Card title="Hồ sơ thầu" icon={<Gavel size={16} />}>
        {error ? <Callout tone="danger" role="alert">{error}</Callout> : null}
        <EmptyState
          title="Dự án này chưa có hồ sơ thầu"
          icon={<Gavel size={22} />}
          action={
            canCreate && opportunity.stageInfo.semantic === 'OPEN' ? (
              <button type="button" className={styles.buttonPrimary} onClick={() => setDialog('form')}>
                <Plus size={14} /> Tạo hồ sơ thầu
              </button>
            ) : undefined
          }
        />
        {dialog === 'form' ? (
          <TenderFormDialog
            opportunityId={opportunity.id}
            onClose={() => setDialog(undefined)}
            onSaved={(saved) => {
              setDialog(undefined);
              adopt(saved, true);
            }}
          />
        ) : null}
      </Card>
    );
  }

  const plan = profile.plan;
  const rounds: FlowEntry[] = profile.rounds.map((round) => {
    const head = roundTitle(round);
    const decided = round.decidedAt
      ? ` · Quyết định ${formatDateTime(round.decidedAt)}${round.decidedBy ? ` bởi ${personName(people, round.decidedBy)}` : ''}`
      : '';
    return {
      id: round.id,
      title: head.title,
      tone: head.tone,
      meta: `Trình ${formatDateTime(round.submittedAt)} bởi ${personName(people, round.submittedBy)}${decided}`,
      note: round.reason ? `Lý do: ${round.reason}` : undefined,
    };
  });
  /** Duyệt, từ chối từ khối duyệt; lỗi ném ra câu cho người dùng để khối giữ ý kiến đang nhập và báo ngay dưới nút. */
  async function decide(action: 'approve' | 'reject', comment: string): Promise<void> {
    if (!profile) return;
    setBusy(true);
    try {
      const body = action === 'reject' || comment ? { version: profile.version, reason: comment } : { version: profile.version };
      adopt(await tenderPlanAction(id, action, body));
      toast.success(DONE[action]);
    } catch (cause) {
      if (isTenderConflict(cause)) await reload();
      throw new Error(tenderErrorMessage(cause, 'Không thực hiện được thao tác.'));
    } finally {
      setBusy(false);
    }
  }
  const canDecide = can('approve');
  const approval =
    plan.status === 'PENDING' || (plan.status === 'REJECTED' && plan.decisionReason) ? (
      <ApprovalPanel
        subject={`Phương án chào thầu vòng ${plan.roundNo || 1}`}
        state={plan.status === 'PENDING' ? 'pending' : 'rejected'}
        canDecide={canDecide}
        submitted={
          plan.submittedBy || plan.submittedAt
            ? [plan.submittedBy ? personName(people, plan.submittedBy) : '', plan.submittedAt ? formatDateTime(plan.submittedAt) : ''].filter(Boolean).join(' · ')
            : undefined
        }
        waitingOn={
          plan.via === 'PROCEDURE'
            ? `Quy trình${plan.procedureInstanceCode ? ` (hồ sơ ${plan.procedureInstanceCode})` : ''}`
            : 'Người có quyền duyệt báo giá'
        }
        reasons={
          plan.status === 'REJECTED' && plan.decisionReason
            ? [`${plan.decidedBy ? personName(people, plan.decidedBy) : 'Người duyệt'}: ${plan.decisionReason}`]
            : []
        }
        facts={[
          { label: 'Gói thầu', value: profile.packageName },
          { label: 'Bên mời thầu', value: profile.inviterName },
          { label: 'Liên danh', value: profile.hasJointVenture ? `${profile.partners.length} đối tác` : 'Không' },
        ]}
        approveLabel="Duyệt phương án"
        rejectLabel="Từ chối phương án"
        onApprove={canDecide ? (comment) => decide('approve', comment) : undefined}
        onReject={can('reject') ? (comment) => decide('reject', comment) : undefined}
      />
    ) : null;
  if (part === 'approval') return approval;
  const deadlinePassed = !!profile.submissionDeadline && !profile.submittedAt && Date.parse(profile.submissionDeadline) < Date.now();

  return (
    <section aria-label="Hồ sơ thầu" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error ? (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      ) : null}
      {part === 'full' ? approval : null}
      <Card aria-label="Tiến độ hồ sơ thầu">
        <Steps steps={tenderSteps(profile)} aria-label="Tiến độ hồ sơ thầu" />
      </Card>

      <Card
        title="Thông tin gói thầu"
        icon={<Gavel size={16} />}
        extra={
          <>
            {profile.result ? <StatusPill tone={profile.result === 'WON' ? 'success' : 'danger'}>{TENDER_RESULT_LABELS[profile.result]}</StatusPill> : null}
            {can('edit') ? (
              <button type="button" className={styles.buttonGhost} onClick={() => setDialog('form')}>
                <Pencil size={14} /> Sửa hồ sơ thầu
              </button>
            ) : null}
          </>
        }
      >
        <InfoList columns={3}>
          <InfoItem label="Tên gói thầu">{profile.packageName}</InfoItem>
          <InfoItem label="Bên mời thầu">{profile.inviterName}</InfoItem>
          <InfoItem label="Mã gói thầu">{profile.packageCode}</InfoItem>
          <InfoItem label="Hạn nộp">
            {profile.submissionDeadline ? (
              <span className={deadlinePassed ? styles.fieldError : undefined}>
                {formatDateTime(profile.submissionDeadline)}
                {deadlinePassed ? ' (đã qua)' : ''}
              </span>
            ) : null}
          </InfoItem>
          <InfoItem label="Hình thức nộp">{profile.submissionMethod ? TENDER_SUBMISSION_METHOD_LABELS[profile.submissionMethod] : null}</InfoItem>
          <InfoItem label="Người nộp">
            {profile.submitterUserId ? <PersonChip name={personName(people, profile.submitterUserId)} userId={profile.submitterUserId} /> : null}
          </InfoItem>
          <InfoItem label="Đã nộp lúc">{profile.submittedAt ? formatDateTime(profile.submittedAt) : null}</InfoItem>
          <InfoItem label="Liên danh">{profile.hasJointVenture ? 'Có' : 'Không'}</InfoItem>
          <InfoItem label="Kịch bản chọn" wide>
            {profile.scenario ? <span style={{ whiteSpace: 'pre-wrap' }}>{profile.scenario}</span> : null}
          </InfoItem>
        </InfoList>
      </Card>

      {profile.hasJointVenture ? (
        <Card
          flush
          title="Đối tác liên danh"
          subtitle={profile.partners.length ? `${profile.partners.length} đối tác` : undefined}
          extra={
            canPartners ? (
              <button type="button" className={styles.buttonGhost} onClick={() => setPartner('new')}>
                <Plus size={14} /> Thêm đối tác
              </button>
            ) : null
          }
        >
          <DataTable<TenderPartner>
            tableId="crm.tender.partners"
            aria-label="Bảng đối tác liên danh"
            rowKey="id"
            columns={partnerColumns}
            rows={profile.partners}
            clientSort
            noun="đối tác"
            empty={{ title: 'Chưa có đối tác' }}
          />
        </Card>
      ) : null}

      <Card
        title="Duyệt phương án chào thầu"
        subtitle={`Vòng ${plan.roundNo || 1}`}
        extra={<StatusPill tone={TENDER_PLAN_STATUS_TONE[plan.status]}>{TENDER_PLAN_STATUS_LABELS[plan.status]}</StatusPill>}
      >
        {profile.planLocked ? <Callout tone="warning">Phương án đang chờ duyệt nên khoá sửa kịch bản, liên danh và đối tác.</Callout> : null}
        {plan.status === 'APPROVED' ? (
          <Callout tone="info">Sửa kịch bản, liên danh hoặc đối tác sẽ đưa phương án về trạng thái đang soạn để duyệt lại.</Callout>
        ) : null}
        {plan.procedureInstanceCode ? <p className={styles.muted}>Hồ sơ Quy trình: {plan.procedureInstanceCode}</p> : null}
        {can('submit') ? (
          <div className={styles.toolbar}>
            {can('submit') ? (
              <Popconfirm
                title="Trình duyệt phương án chào thầu?"
                description={`Gói thầu ${profile.packageName}. Trong lúc chờ duyệt không sửa được kịch bản, liên danh và đối tác.`}
                okText="Đồng ý trình duyệt"
                cancelText="Huỷ"
                okType="primary"
                placement="bottom-start"
                onConfirm={() => runAction(() => tenderPlanAction(id, 'submit', { version: profile.version }), DONE.submit).then(() => undefined)}
              >
                <button type="button" className={styles.buttonPrimary} disabled={busy}>
                  <Send size={14} /> Trình duyệt phương án
                </button>
              </Popconfirm>
            ) : null}
          </div>
        ) : null}
        {rounds.length ? <FlowList entries={rounds} aria-label="Các vòng duyệt phương án" /> : <p className={styles.muted}>Chưa trình duyệt vòng nào.</p>}
      </Card>

      <Card
        title="Kết quả thầu"
        extra={
          <>
            {can('result') ? (
              <button type="button" className={styles.buttonGhost} disabled={busy} onClick={() => setDialog('result')}>
                Ghi kết quả thầu
              </button>
            ) : null}
            {profile.result === 'WON' && profile.contractDraft ? (
              <button type="button" className={styles.buttonPrimary} onClick={() => setDialog('contract')}>
                <FileSignature size={14} /> Tạo hợp đồng từ kết quả trúng
              </button>
            ) : null}
          </>
        }
      >
        {profile.result ? (
          <InfoList columns={3}>
            <InfoItem label="Kết quả">
              <StatusPill tone={profile.result === 'WON' ? 'success' : 'danger'}>{TENDER_RESULT_LABELS[profile.result]}</StatusPill>
            </InfoItem>
            {profile.winningPrice !== null ? <InfoItem label="Giá trúng thầu">{formatMoney(profile.winningPrice)}</InfoItem> : null}
            {profile.winnerName ? <InfoItem label="Đơn vị trúng thầu">{profile.winnerName}</InfoItem> : null}
            {profile.lostReason ? (
              <InfoItem label="Lý do trượt" wide>
                {profile.lostReason}
              </InfoItem>
            ) : null}
            {profile.resultRecordedAt ? (
              <InfoItem label="Ghi nhận">
                {formatDateTime(profile.resultRecordedAt)}
                {profile.resultRecordedBy ? ` · ${personName(people, profile.resultRecordedBy)}` : ''}
              </InfoItem>
            ) : null}
          </InfoList>
        ) : (
          <p className={styles.muted}>Chưa có kết quả. Trúng cần phương án đã duyệt.</p>
        )}
      </Card>

      {dialog === 'form' ? (
        <TenderFormDialog
          opportunityId={id}
          profile={profile}
          onClose={() => setDialog(undefined)}
          onSaved={(saved) => {
            setDialog(undefined);
            adopt(saved, true);
          }}
          onConflict={reload}
        />
      ) : null}
      {partner ? (
        <PartnerDialog
          opportunityId={id}
          partner={partner === 'new' ? undefined : partner}
          onClose={() => setPartner(undefined)}
          onSaved={(saved) => {
            setPartner(undefined);
            adopt(saved);
          }}
        />
      ) : null}
      {dialog === 'result' ? (
        <ResultDialog
          opportunityId={id}
          profile={profile}
          onClose={() => setDialog(undefined)}
          onSaved={(saved) => {
            setDialog(undefined);
            adopt(saved, true);
          }}
          onConflict={reload}
        />
      ) : null}
      {dialog === 'contract' && profile.contractDraft ? (
        <ContractFormDialog
          draft={profile.contractDraft}
          onClose={() => setDialog(undefined)}
          onSaved={(saved) => {
            setDialog(undefined);
            onOpenContract?.(saved.id);
          }}
        />
      ) : null}
    </section>
  );
}
