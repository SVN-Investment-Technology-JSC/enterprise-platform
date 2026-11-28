'use client';

import {
  TENDER_RESULT_LABELS,
  TENDER_SUBMISSION_METHOD_LABELS,
  type TenderPartner,
  type TenderProfile,
  type TenderResult,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, VnNumberInput, toast } from '@enterprise-platform/shared-ui';
import { DateTimePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { useState } from 'react';
import { CrmDialog, Field } from '../components/crm-ui';
import { addTenderPartner, createTender, recordTenderResult, updateTender, updateTenderPartner } from '../crm-api';
import { labelOptions, useCrm } from '../crm-context';
import styles from '../sales.module.scss';
import { ChipGroup, FieldGroup, FormSection, PersonSelect } from '../ui';
import {
  EMPTY_TENDER_DRAFT,
  buildCreateRequest,
  buildResultRequest,
  buildUpdateRequest,
  draftFromProfile,
  isTenderConflict,
  tenderErrorMessage,
  toLocalInput,
  type TenderDraft,
} from './tender.model';
import { localInputToIso } from './tender-view.model';

const METHOD_OPTIONS = labelOptions(TENDER_SUBMISSION_METHOD_LABELS);
const RESULT_OPTIONS = (Object.keys(TENDER_RESULT_LABELS) as TenderResult[]).map((value) => ({ value, label: TENDER_RESULT_LABELS[value] }));

/** Tạo hồ sơ thầu (chưa có `profile`) hoặc sửa các trường; ngăn kéo bên phải chia nhóm gói thầu, nộp hồ sơ, liên danh. */
export function TenderFormDialog({
  opportunityId,
  profile,
  onClose,
  onSaved,
  onConflict,
}: {
  opportunityId: string;
  profile?: TenderProfile;
  onClose: () => void;
  onSaved: (saved: TenderProfile) => void;
  onConflict?: () => Promise<void>;
}) {
  const { people, currentUserId } = useCrm();
  const [initial] = useState<TenderDraft>(() => (profile ? draftFromProfile(profile) : EMPTY_TENDER_DRAFT));
  const [draft, setDraft] = useState<TenderDraft>(initial);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const set = (patch: Partial<TenderDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const hasPartners = (profile?.partners.length ?? 0) > 0;
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  async function submit() {
    setError(undefined);
    let work: () => Promise<TenderProfile>;
    if (profile) {
      const built = buildUpdateRequest(draft, profile);
      if (!built.ok) return setError(built.message);
      work = () => updateTender(opportunityId, built.body);
    } else {
      const built = buildCreateRequest(draft);
      if (!built.ok) return setError(built.message);
      work = () => createTender(opportunityId, built.body);
    }
    setSubmitting(true);
    try {
      const saved = await work();
      toast.success(profile ? 'Đã lưu hồ sơ thầu.' : 'Đã tạo hồ sơ thầu.');
      onSaved(saved);
    } catch (cause) {
      setError(tenderErrorMessage(cause, 'Không lưu được hồ sơ thầu.'));
      if (isTenderConflict(cause)) await onConflict?.();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      drawer
      wide
      title={profile ? 'Sửa hồ sơ thầu' : 'Tạo hồ sơ thầu'}
      subtitle={profile ? profile.packageName : 'Thông tin gói thầu, nộp hồ sơ và phương án chào thầu.'}
      submitLabel={profile ? 'Lưu thay đổi' : 'Tạo hồ sơ thầu'}
      submitting={submitting}
      dirty={dirty}
      error={error}
      footerStart={<span className={styles.muted}>Các trường có * là bắt buộc</span>}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection title="Gói thầu">
        <Field label="Tên gói thầu" required wide>
          <input className={styles.input} value={draft.packageName} maxLength={300} onChange={(event) => set({ packageName: event.target.value })} />
        </Field>
        <Field label="Bên mời thầu" required>
          <input className={styles.input} value={draft.inviterName} maxLength={300} onChange={(event) => set({ inviterName: event.target.value })} />
        </Field>
        <Field label="Mã gói thầu">
          <input className={styles.input} value={draft.packageCode} maxLength={100} onChange={(event) => set({ packageCode: event.target.value })} />
        </Field>
      </FormSection>
      <FormSection title="Nộp hồ sơ">
        <Field label="Hạn nộp" hint="Không được ở quá khứ.">
          <DateTimePickerInput
            value={localInputToIso(draft.submissionDeadline)}
            onChange={(iso) => set({ submissionDeadline: toLocalInput(iso) })}
            height={38}
            aria-label="Hạn nộp hồ sơ thầu"
          />
        </Field>
        <Field label="Hình thức nộp">
          <SearchableSelect options={METHOD_OPTIONS} value={draft.submissionMethod} placeholder="Chọn hình thức nộp" clearable onChange={(value) => set({ submissionMethod: value })} />
        </Field>
        <Field label="Người nộp" wide>
          <PersonSelect
            people={people}
            currentUserId={currentUserId}
            value={draft.submitterUserId}
            placeholder="Chọn người nộp"
            aria-label="Người nộp hồ sơ thầu"
            onChange={(value) => set({ submitterUserId: value })}
          />
        </Field>
      </FormSection>
      <FormSection title="Phương án chào thầu" columns={1}>
        <FieldGroup label="Liên danh" hint={hasPartners ? 'Hãy xoá danh sách đối tác trước khi bỏ chọn liên danh.' : 'Có liên danh thì cần ít nhất một đối tác trước khi trình duyệt.'}>
          <label className={styles.checkbox}>
            <input type="checkbox" checked={draft.hasJointVenture} disabled={hasPartners} onChange={(event) => set({ hasJointVenture: event.target.checked })} /> Có liên danh
          </label>
        </FieldGroup>
        <Field label="Kịch bản chọn" wide hint="Nội dung phương án chào thầu đưa đi duyệt.">
          <textarea className={styles.textarea} rows={5} value={draft.scenario} maxLength={4000} onChange={(event) => set({ scenario: event.target.value })} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

/** Thêm hoặc sửa đối tác liên danh. */
export function PartnerDialog({
  opportunityId,
  partner,
  onClose,
  onSaved,
}: {
  opportunityId: string;
  partner?: TenderPartner;
  onClose: () => void;
  onSaved: (saved: TenderProfile) => void;
}) {
  const [name, setName] = useState(partner?.name ?? '');
  const [scope, setScope] = useState(partner?.scope ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const dirty = name !== (partner?.name ?? '') || scope !== (partner?.scope ?? '');

  async function submit() {
    if (!name.trim()) return setError('Vui lòng nhập tên đối tác.');
    const body = { name: name.trim(), scope: scope.trim() || null };
    setSubmitting(true);
    setError(undefined);
    try {
      const saved = partner ? await updateTenderPartner(opportunityId, partner.id, body) : await addTenderPartner(opportunityId, body);
      toast.success(partner ? 'Đã lưu đối tác.' : 'Đã thêm đối tác.');
      onSaved(saved);
    } catch (cause) {
      setError(tenderErrorMessage(cause, 'Không lưu được đối tác.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      title={partner ? 'Sửa đối tác liên danh' : 'Thêm đối tác liên danh'}
      submitLabel={partner ? 'Lưu' : 'Thêm đối tác'}
      submitting={submitting}
      dirty={dirty}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div className={styles.fieldGrid}>
        <Field label="Tên đối tác" required wide>
          <input className={styles.input} value={name} maxLength={300} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Phạm vi đảm nhận" wide>
          <textarea className={styles.textarea} rows={3} value={scope} maxLength={1000} onChange={(event) => setScope(event.target.value)} />
        </Field>
      </div>
    </CrmDialog>
  );
}

/** Ghi kết quả thầu: Trúng cần giá trúng, Trượt cần lý do. Dự án chuyển sang giai đoạn Trúng hoặc Trượt tương ứng. */
export function ResultDialog({
  opportunityId,
  profile,
  onClose,
  onSaved,
  onConflict,
}: {
  opportunityId: string;
  profile: TenderProfile;
  onClose: () => void;
  onSaved: (saved: TenderProfile) => void;
  onConflict?: () => Promise<void>;
}) {
  const [result, setResult] = useState<TenderResult>('WON');
  const [winningPrice, setWinningPrice] = useState('');
  const [winnerName, setWinnerName] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const won = result === 'WON';
  const dirty = result !== 'WON' || winningPrice !== '' || winnerName !== '' || reason !== '';

  async function submit() {
    const built = buildResultRequest({ result, winningPrice, winnerName, reason }, profile.version);
    if (!built.ok) return setError(built.message);
    setSubmitting(true);
    setError(undefined);
    try {
      const saved = await recordTenderResult(opportunityId, built.body);
      toast.success(won ? 'Đã ghi kết quả: trúng thầu.' : 'Đã ghi kết quả: trượt thầu.');
      onSaved(saved);
    } catch (cause) {
      setError(tenderErrorMessage(cause, 'Không ghi được kết quả thầu.'));
      if (isTenderConflict(cause)) await onConflict?.();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      danger={!won}
      title="Ghi kết quả thầu"
      subtitle="Dự án sẽ chuyển sang giai đoạn Trúng hoặc Trượt tương ứng."
      submitLabel="Ghi kết quả"
      submitting={submitting}
      dirty={dirty}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div className={styles.fieldGrid}>
        <FieldGroup label="Kết quả" required wide>
          <ChipGroup<TenderResult> options={RESULT_OPTIONS} value={result} onChange={setResult} aria-label="Kết quả thầu" />
        </FieldGroup>
        {won ? (
          <Field label="Giá trúng thầu (đồng)" required wide>
            <VnNumberInput className={styles.input} maxDecimals={0} value={winningPrice} placeholder="0" onChange={setWinningPrice} />
          </Field>
        ) : null}
        <Field label="Đơn vị trúng thầu" wide hint={won ? 'Để trống nếu là đơn vị mình.' : undefined}>
          <input className={styles.input} value={winnerName} maxLength={300} onChange={(event) => setWinnerName(event.target.value)} />
        </Field>
        {!won ? (
          <Field label="Lý do trượt" required wide>
            <textarea className={styles.textarea} rows={3} value={reason} maxLength={2000} onChange={(event) => setReason(event.target.value)} />
          </Field>
        ) : null}
      </div>
    </CrmDialog>
  );
}
