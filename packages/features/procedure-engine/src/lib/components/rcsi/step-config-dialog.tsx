'use client';

import type {
  FinanceVoucherFormulaField,
  FinanceVoucherSourceField,
  ProcedureApprovalMode,
  ProcedureApprovalException,
  ProcedureDefinition,
  ProcedureStepExceptionApproval,
  ProcedureFinanceVoucherKind,
  ProcedureLinkedInitiator,
  ProcedureLinkedOptions,
  ProcedureStepDefinition,
  ProcedureStepIntegration,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  buildFlowIndex,
  effectiveApprovalMode,
  firstFlowStepId,
  procedureApproverCounts,
  PROCEDURE_APPROVAL_MODE_LABELS,
  PROCEDURE_MULTI_APPROVER_ROLES,
  FINANCE_VOUCHER_FORMULA_FIELDS,
  FINANCE_VOUCHER_SOURCE_ATTRIBUTE_CODES,
  FINANCE_VOUCHER_SOURCE_FIELD_LABELS,
  FINANCE_VOUCHER_SOURCE_FIELDS,
  PROCEDURE_FINANCE_VOUCHER_KIND_LABELS,
  PROCEDURE_FINANCE_VOUCHER_KINDS,
  PROCEDURE_LINKED_INITIATOR_LABELS,
  PROCEDURE_LINKED_INITIATORS,
} from '@enterprise-platform/contracts-procedure-engine';
import { MinimalPopupForm, SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import { FormulaOperandEditor } from './formula-operand-editor';
import { Landmark, ListChecks, Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  autoMatchedCandidate,
  candidatesForField,
  cleanIntegration,
  financeFormulaChoices,
  financeAttributeCandidates,
  financeReturnTargets,
} from './finance-step';
import { buildExceptionApproval, describeExceptionOption, resolveSelectedExceptions } from '../approval-exception-model';
import { branchOfStep, type BranchTarget } from './flow-edit';
import styles from './flow-editors.module.scss';
import {
  buildLinkedOptions,
  initialLinkedOptionsDraft,
  linkedOptionsDraftError,
  linkedPreview,
  linkedSourceChoices,
  linkedTargetChoices,
  type LinkedOptionsDraft,
} from './linked-options-model';

export interface StepConfigChange {
  readonly slaHours?: number;
  readonly linkedDefinitionId?: string;
  /** Cấu hình hồ sơ nối tiếp; undefined = mặc định cũ ("Hệ thống", không chép). */
  readonly linkedOptions?: ProcedureLinkedOptions;
  /** undefined = không đổi nhánh; null = về trục chính. */
  readonly branch?: BranchTarget | null;
  /** Cấu hình bước Tài chính; undefined = bước thường. */
  readonly integration?: ProcedureStepIntegration;
  /** Cách duyệt khi pha có từ 2 người duyệt; undefined = mặc định (một người là đủ). */
  readonly approvalMode?: ProcedureApprovalMode;
  /** Duyệt ngoại lệ; undefined = tắt. */
  readonly exceptionApproval?: Pick<ProcedureStepExceptionApproval, 'enabled' | 'exceptionIds'>;
}

const ROLE_NAMES: Readonly<Record<string, string>> = { R: 'thực hiện (R)', C: 'kiểm soát (C)', A: 'phê duyệt (A)' };

/** Lựa chọn cách duyệt khi có nhiều người, kèm hậu quả ngắn gọn. */
export const APPROVAL_MODE_OPTIONS: readonly { value: ProcedureApprovalMode; label: string; description: string }[] = [
  {
    value: 'any',
    label: PROCEDURE_APPROVAL_MODE_LABELS.any,
    description: 'Người đầu tiên duyệt là bước đi tiếp; những người còn lại không cần duyệt nữa.',
  },
  {
    value: 'all',
    label: PROCEDURE_APPROVAL_MODE_LABELS.all,
    description: 'Bước chỉ đi tiếp khi mọi người đã duyệt; một người từ chối là đơn bị từ chối.',
  },
];

/** "2 người phê duyệt (A)" cho các vai có từ 2 người duyệt; rỗng khi bước không có vai nào như vậy. */
export function multiApproverSummary(assignments: ProcedureStepDefinition['assignments']): string {
  const counts = procedureApproverCounts(assignments);
  return PROCEDURE_MULTI_APPROVER_ROLES.filter((role) => (counts[role] ?? 0) >= 2)
    .map((role) => `${counts[role]} người ${ROLE_NAMES[role]}`)
    .join(', ');
}

const TRUNK = '__trunk__';
/** Giá trị của ô ánh xạ khi để server tự khớp theo mã chuẩn. */
const AUTO = '';
/** Giá trị đặc biệt trong ô chọn nguồn của trường phiếu: nhập công thức thay vì chọn thuộc tính. */
const FORMULA = '__formula__';
/** Vai được phép ở bước Tài chính: không có pha nào cần người bấm hoàn thành. */
const FINANCE_ALLOWED_ROLES = new Set(['R', 'I']);

/**
 * Cấu hình một bước: SLA, quy trình nối tiếp, nhánh chứa bước, và lối vào
 * thuộc tính. Gom vào một Dialog để hàng bước trên ma trận chỉ còn tên bước và
 * vài nút, không chen chúc ô nhập.
 */
export function StepConfigDialog({
  definition,
  step,
  linkTargets,
  exceptions = [],
  readOnly,
  onClose,
  onSave,
  onOpenAttributes,
}: {
  definition: ProcedureDefinition;
  step: ProcedureStepDefinition;
  linkTargets: readonly ProcedureDefinition[];
  /** Danh mục ngoại lệ đang hoạt động, lấy từ cấu hình module. */
  exceptions?: readonly ProcedureApprovalException[];
  readOnly: boolean;
  onClose: () => void;
  onSave: (change: StepConfigChange) => void;
  onOpenAttributes: () => void;
}) {
  const current = branchOfStep(definition, step.id);
  const [sla, setSla] = useState(step.slaHours ? String(step.slaHours) : '');
  const [link, setLink] = useState(step.linkedDefinitionId ?? '');
  const [linked, setLinked] = useState<LinkedOptionsDraft>(() => initialLinkedOptionsDraft(step));
  const [copyTouched, setCopyTouched] = useState(false);
  const [branch, setBranch] = useState(current ? `${current.gatewayId}:${current.branchId}` : TRUNK);
  const [error, setError] = useState<string>();
  const [finance, setFinance] = useState<ProcedureStepIntegration | undefined>(step.integration);
  const [approvalMode, setApprovalMode] = useState<ProcedureApprovalMode>(effectiveApprovalMode(step));
  const multiApprovers = multiApproverSummary(step.assignments);
  const [exceptionEnabled, setExceptionEnabled] = useState(step.exceptionApproval?.enabled === true);
  const [exceptionIds, setExceptionIds] = useState<readonly string[]>(step.exceptionApproval?.exceptionIds ?? []);
  const selectedExceptions = useMemo(
    () => resolveSelectedExceptions(exceptionIds, exceptions),
    [exceptionIds, exceptions],
  );
  const pickableExceptions = useMemo(
    () => exceptions.filter((item) => !exceptionIds.includes(item.id)),
    [exceptions, exceptionIds],
  );

  const financeCandidates = useMemo(() => financeAttributeCandidates(definition, step.id), [definition, step.id]);
  const financeFormulaVariables = useMemo(
    () => financeFormulaChoices(definition, financeCandidates),
    [definition, financeCandidates],
  );
  const returnTargets = useMemo(() => financeReturnTargets(definition, step.id), [definition, step.id]);
  const extraRoles = [...new Set(step.assignments.map((item) => item.role))].filter((role) => !FINANCE_ALLOWED_ROLES.has(role));
  const setMapping = (field: FinanceVoucherSourceField, key: string) =>
    setFinance((current) => {
      if (!current) return current;
      // Chọn lại thuộc tính thì bỏ công thức của trường đó.
      const { [field as FinanceVoucherFormulaField]: _dropped, ...formulas } = current.formulas ?? {};
      return {
        ...current,
        mapping: { ...current.mapping, [field]: key || undefined },
        formulas: Object.keys(formulas).length ? formulas : undefined,
      };
    });
  const setFormula = (field: FinanceVoucherFormulaField, source: string) =>
    setFinance((current) =>
      current
        ? { ...current, mapping: { ...current.mapping, [field]: undefined }, formulas: { ...current.formulas, [field]: source } }
        : current,
    );

  // Bước đang có điểm rẽ nhánh đứng sau thì không đưa vào nhánh được: đó là
  // rẽ nhánh lồng nhau, chưa hỗ trợ.
  const hasGatewayAfter = (definition.gateways ?? []).some((gateway) => gateway.afterStepId === step.id);
  const branchOptions = useMemo(() => {
    const stepName = (id: string) => definition.steps.find((item) => item.id === id)?.name ?? '';
    return [
      { value: TRUNK, label: 'Trục chính (không thuộc nhánh nào)' },
      ...(definition.gateways ?? []).flatMap((gateway) =>
        gateway.branches.map((item) => ({
          value: `${gateway.id}:${item.id}`,
          label: item.label,
          description: `${gateway.name} · sau bước “${stepName(gateway.afterStepId)}”`,
          disabled: hasGatewayAfter || gateway.afterStepId === step.id,
        })),
      ),
    ];
  }, [definition, hasGatewayAfter, step.id]);

  const linkedDefinition = link ? linkTargets.find((candidate) => candidate.id === link) : undefined;
  const preview = useMemo(
    () => linkedPreview(definition.attributes, linkedDefinition?.attributes, linked),
    [definition.attributes, linkedDefinition?.attributes, linked],
  );
  const sourceChoices = useMemo(() => linkedSourceChoices(definition.attributes), [definition.attributes]);
  const linkedStartsWithS = useMemo(() => {
    if (!linkedDefinition) return false;
    const firstId = firstFlowStepId(buildFlowIndex(linkedDefinition.steps, linkedDefinition.gateways));
    const first = linkedDefinition.steps.find((candidate) => candidate.id === firstId);
    return !!first?.assignments.some((assignment) => assignment.role === 'S');
  }, [linkedDefinition]);
  const setInitiator = (initiator: ProcedureLinkedInitiator) =>
    setLinked((current) => ({
      ...current,
      initiator,
      // Chưa ai đụng vào ô chép thì đi theo mặc định của người khởi tạo (kế thừa thì chép trùng mã).
      copyMatching: copyTouched ? current.copyMatching : initiator === 'parent_initiator',
    }));
  const setRow = (index: number, patch: Partial<LinkedOptionsDraft['rows'][number]>) =>
    setLinked((current) => ({
      ...current,
      rows: current.rows.map((row, position) => (position === index ? { ...row, ...patch } : row)),
    }));

  const save = () => {
    const trimmed = sla.trim();
    const slaHours = trimmed ? Number(trimmed) : undefined;
    if (slaHours !== undefined && (!Number.isInteger(slaHours) || slaHours < 1 || slaHours > 8760)) {
      setError('SLA phải là số giờ nguyên từ 1 đến 8760.');
      return;
    }
    if (finance && Object.values(finance.formulas ?? {}).some((source) => typeof source === 'string' && !source.trim())) {
      setError('Nhập công thức cho trường phiếu đã chọn "Tính bằng công thức", hoặc chọn lại thuộc tính.');
      return;
    }
    const linkedError = link ? linkedOptionsDraftError(linked) : undefined;
    if (linkedError) {
      setError(linkedError);
      return;
    }
    const previous = current ? `${current.gatewayId}:${current.branchId}` : TRUNK;
    let nextBranch: BranchTarget | null | undefined;
    if (branch !== previous) {
      if (branch === TRUNK) {
        nextBranch = null;
      } else {
        const [gatewayId = '', branchId = ''] = branch.split(':');
        nextBranch = { gatewayId, branchId };
      }
    }
    onSave({
      exceptionApproval: buildExceptionApproval(exceptionEnabled, exceptionIds),
      slaHours,
      linkedDefinitionId: link || undefined,
      linkedOptions: link
        ? buildLinkedOptions(linked, new Set((definition.attributes ?? []).map((attribute) => attribute.code)))
        : undefined,
      branch: nextBranch,
      integration: finance ? cleanIntegration(finance) : undefined,
      // Giữ trống khi là mặc định, để định nghĩa cũ không đổi gì nếu người dùng không chọn.
      approvalMode: approvalMode === 'all' ? 'all' : step.approvalMode ? 'any' : undefined,
    });
  };

  return (
    <MinimalPopupForm
      isOpen
      title={`Cấu hình bước “${step.name}”`}
      maxWidth="720px"
      onClose={onClose}
    >
      <div className={styles.editor}>
        <label className={styles.fieldRow}>
          <span>SLA (giờ)</span>
          <input
            className={styles.input}
            inputMode="numeric"
            value={sla}
            placeholder="Bỏ trống = bước không có SLA"
            disabled={readOnly}
            onChange={(event) => setSla(event.target.value.replace(/[^0-9]/g, ''))}
          />
        </label>

        <div className={styles.fieldRow}>
          <span>Quy trình nối tiếp</span>
          <SearchableSelect
            options={linkTargets
              .filter((candidate) => candidate.id !== definition.id)
              .map((candidate) => ({ value: candidate.id, label: candidate.name, description: candidate.code }))}
            value={link}
            placeholder="Không nối tiếp"
            disabled={readOnly}
            onChange={setLink}
          />
        </div>

        {link ? (
          <div className={styles.financeSection} data-testid="linked-options">
            <div className={styles.fieldRow}>
              <span>Người khởi tạo hồ sơ nối tiếp</span>
              <SearchableSelect
                options={PROCEDURE_LINKED_INITIATORS.map((value) => ({
                  value,
                  label: PROCEDURE_LINKED_INITIATOR_LABELS[value],
                  description:
                    value === 'parent_initiator'
                      ? 'Người tạo hồ sơ này làm bước đầu của hồ sơ nối tiếp; chức danh và quản lý trực tiếp lấy theo người đó.'
                      : 'Hồ sơ nối tiếp do Hệ thống khởi tạo; bước đầu là vai S thì không ai thao tác được.',
                }))}
                value={linked.initiator}
                clearable={false}
                disabled={readOnly}
                onChange={(value) => value && setInitiator(value as ProcedureLinkedInitiator)}
              />
            </div>

            <label className={styles.checkbox}>
              <input
                type="checkbox"
                checked={linked.copyMatching}
                disabled={readOnly}
                onChange={(event) => {
                  setCopyTouched(true);
                  setLinked((current) => ({ ...current, copyMatching: event.target.checked }));
                }}
              />
              <span>Chép thuộc tính trùng mã từ hồ sơ hiện tại</span>
            </label>

            {linked.copyMatching && preview.matches.length ? (
              <div className={styles.checkList} aria-label="Thuộc tính trùng mã">
                {preview.matches.map((row) => (
                  <label key={row.code} title={row.blockedReason ?? `${row.code} · ${row.typeLabel}`}>
                    <input
                      type="checkbox"
                      checked={!row.blockedReason && !row.excluded}
                      disabled={readOnly || Boolean(row.blockedReason)}
                      onChange={(event) =>
                        setLinked((current) => ({
                          ...current,
                          excluded: event.target.checked
                            ? current.excluded.filter((code) => code !== row.code)
                            : [...current.excluded, row.code],
                        }))
                      }
                    />
                    <span>
                      {row.name}
                      {row.blockedReason ? ` (${row.blockedReason})` : row.excluded ? ' (không chép)' : ''}
                    </span>
                  </label>
                ))}
              </div>
            ) : null}

            <div className={styles.fieldRow}>
              <span>Ánh xạ thêm</span>
              {linked.rows.map((row, index) => (
                <div key={index} className={styles.linkedMapRow}>
                  <SearchableSelect
                    options={sourceChoices}
                    value={row.from}
                    placeholder="Thuộc tính quy trình này"
                    disabled={readOnly}
                    onChange={(value) => setRow(index, { from: value, to: '' })}
                  />
                  <span aria-hidden="true">→</span>
                  <SearchableSelect
                    options={linkedTargetChoices(definition.attributes, linkedDefinition?.attributes, row.from)}
                    value={row.to}
                    placeholder="Thuộc tính quy trình nối tiếp"
                    disabled={readOnly}
                    onChange={(value) => setRow(index, { to: value })}
                  />
                  {readOnly ? null : (
                    <button
                      type="button"
                      className={styles.iconButton}
                      aria-label="Xoá dòng ánh xạ"
                      onClick={() =>
                        setLinked((current) => ({
                          ...current,
                          rows: current.rows.filter((_, position) => position !== index),
                        }))
                      }
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  )}
                </div>
              ))}
              {readOnly ? null : (
                <button
                  type="button"
                  className={styles.linkButton}
                  onClick={() => setLinked((current) => ({ ...current, rows: [...current.rows, { from: '', to: '' }] }))}
                >
                  <Plus size={14} aria-hidden="true" />
                  Thêm dòng ánh xạ
                </button>
              )}
              <small className={styles.hint}>
                Chép giá trị một thuộc tính sang thuộc tính cùng kiểu có mã khác, ví dụ so_tien → so_tien_tam_ung. Dòng
                ánh xạ đè lên phần tự khớp.
              </small>
            </div>

            <p className={styles.preview} data-testid="linked-preview">
              {preview.copied.length ? `Sẽ chép: ${preview.copied.join(', ')}` : 'Không chép thuộc tính nào'}
              {preview.skipped.length ? `; bỏ qua: ${preview.skipped.join('; ')}` : ''}.
            </p>
            {linkedDefinition && linked.initiator === 'system' && linkedStartsWithS ? (
              <p className={styles.warning}>
                Bước đầu của “{linkedDefinition.name}” là vai S nên hồ sơ nối tiếp do Hệ thống khởi tạo sẽ kẹt vì không ai
                thao tác được. Hãy chọn “Người khởi tạo hồ sơ hiện tại”.
              </p>
            ) : null}
          </div>
        ) : null}

        {(definition.gateways ?? []).length ? (
          <div className={styles.fieldRow}>
            <span>Thuộc nhánh</span>
            <SearchableSelect
              options={branchOptions}
              value={branch}
              clearable={false}
              disabled={readOnly}
              onChange={(value) => setBranch(value || TRUNK)}
            />
            {hasGatewayAfter ? (
              <small className={styles.hint}>Bước có điểm rẽ nhánh đứng sau nên phải ở trục chính.</small>
            ) : null}
          </div>
        ) : null}

        {multiApprovers ? (
          <div className={styles.fieldRow} data-testid="approval-mode-field">
            <span>Cách duyệt khi có nhiều người</span>
            <SearchableSelect
              options={APPROVAL_MODE_OPTIONS.map((option) => ({ ...option }))}
              value={approvalMode}
              clearable={false}
              disabled={readOnly}
              onChange={(value) => value && setApprovalMode(value as ProcedureApprovalMode)}
            />
            <small className={styles.hint}>
              Bước có {multiApprovers}. Mỗi dòng phân công tính là một người duyệt; phân công theo chức danh/đơn vị
              chỉ cần một người giữ chức danh đó duyệt. Người dự phòng của quản lý trực tiếp duyệt thay cho quản lý.
            </small>
          </div>
        ) : null}

        <div className={styles.fieldRow}>
          <span>Thuộc tính của bước</span>
          <button type="button" className={styles.linkButton} onClick={onOpenAttributes}>
            <ListChecks size={14} aria-hidden="true" />
            {step.attributes?.length ? `${step.attributes.length} thuộc tính — xem / sửa` : 'Khai báo thuộc tính'}
          </button>
        </div>

        <div className={styles.financeSection}>
          <label className={styles.financeToggle}>
            <input
              type="checkbox"
              checked={exceptionEnabled}
              disabled={readOnly}
              onChange={(event) => setExceptionEnabled(event.target.checked)}
            />
            <span>Sử dụng duyệt ngoại lệ</span>
          </label>
          <small className={styles.hint}>
            Người hoặc chức danh khớp đúng vai và đúng người của ngoại lệ được chọn sẽ không phải duyệt ở bước này.
          </small>
          {exceptionEnabled ? (
            <>
              {selectedExceptions.length ? (
                <ul className={styles.exceptionList} aria-label="Ngoại lệ đã chọn">
                  {selectedExceptions.map((row) => (
                    <li
                      key={row.id}
                      className={`${styles.exceptionItem} ${row.missing ? styles.exceptionItemMissing : ''}`}
                    >
                      <span>{row.label}</span>
                      {readOnly ? null : (
                        <button
                          type="button"
                          className={styles.dangerButton}
                          onClick={() => setExceptionIds((ids) => ids.filter((id) => id !== row.id))}
                        >
                          Bỏ chọn
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className={styles.fieldRow}>
                <span>Thêm ngoại lệ</span>
                <SearchableSelect
                  options={pickableExceptions.map((item) => ({
                    value: item.id,
                    label: describeExceptionOption(item),
                    description: item.description,
                  }))}
                  value=""
                  placeholder={
                    exceptions.length === 0 ? 'Chưa có ngoại lệ nào đang hoạt động' : 'Chọn ngoại lệ để thêm…'
                  }
                  disabled={readOnly || pickableExceptions.length === 0}
                  onChange={(value) => {
                    if (value) setExceptionIds((ids) => (ids.includes(value) ? ids : [...ids, value]));
                  }}
                />
              </div>
              {exceptionIds.length === 0 ? (
                <p className={styles.warning}>Chưa chọn ngoại lệ nào; cần chọn ít nhất một ngoại lệ trước khi công bố.</p>
              ) : null}
            </>
          ) : null}
        </div>

        <div className={styles.financeSection}>
          <label className={styles.financeToggle}>
            <input
              type="checkbox"
              checked={Boolean(finance)}
              disabled={readOnly}
              onChange={(event) =>
                setFinance(event.target.checked ? { module: 'finance', action: 'voucher', voucherKind: 'PAYMENT' } : undefined)
              }
            />
            <Landmark size={14} aria-hidden="true" />
            <span>Bước Tài chính</span>
          </label>
          <small className={styles.hint}>Tự tạo phiếu nháp khi hồ sơ tới bước; bước chỉ đóng khi kế toán ghi sổ.</small>

          {finance ? (
            <>
              <div className={styles.fieldRow}>
                <span>Loại phiếu</span>
                <SearchableSelect
                  options={PROCEDURE_FINANCE_VOUCHER_KINDS.map((kind) => ({
                    value: kind,
                    label: PROCEDURE_FINANCE_VOUCHER_KIND_LABELS[kind],
                  }))}
                  value={finance.voucherKind}
                  clearable={false}
                  disabled={readOnly}
                  onChange={(value) =>
                    setFinance((current) =>
                      current && value ? { ...current, voucherKind: value as ProcedureFinanceVoucherKind } : current,
                    )
                  }
                />
              </div>

              <div className={styles.fieldRow}>
                <span>Lấy dữ liệu phiếu từ thuộc tính hồ sơ</span>
                <div className={styles.mappingTable}>
                  {FINANCE_VOUCHER_SOURCE_FIELDS.map((field) => {
                    const auto = autoMatchedCandidate(field, financeCandidates);
                    const allCodes = FINANCE_VOUCHER_SOURCE_ATTRIBUTE_CODES[field];
                    const codes = allCodes.length > 4 ? `${allCodes.slice(0, 4).join(', ')}, …` : allCodes.join(', ');
                    const autoLabel = auto
                      ? `Tự khớp theo mã chuẩn: ${auto.attribute.name} (${auto.attribute.code})`
                      : `Tự khớp theo mã chuẩn (${codes}): chưa có thuộc tính khớp`;
                    const canFormula = FINANCE_VOUCHER_FORMULA_FIELDS.includes(field as FinanceVoucherFormulaField);
                    const formulaSource = canFormula ? finance.formulas?.[field as FinanceVoucherFormulaField] : undefined;
                    return (
                      <div key={field} className={styles.mappingRow}>
                        <span className={styles.mappingLabel}>
                          {FINANCE_VOUCHER_SOURCE_FIELD_LABELS[field]}
                          {field === 'amount' ? <em> *</em> : null}
                        </span>
                        <SearchableSelect
                          options={[
                            { value: AUTO, label: autoLabel },
                            ...(canFormula ? [{ value: FORMULA, label: 'Tính bằng công thức…', description: 'Ví dụ [so_tien] * 1.1 + [phi]' }] : []),
                            ...candidatesForField(field, financeCandidates).map((candidate) => ({
                              value: candidate.key,
                              label: candidate.attribute.name,
                              description: `${candidate.attribute.code} · ${candidate.scopeLabel}`,
                            })),
                          ]}
                          value={formulaSource !== undefined ? FORMULA : (finance.mapping?.[field] ?? AUTO)}
                          clearable={false}
                          disabled={readOnly}
                          onChange={(value) => (value === FORMULA ? setFormula(field as FinanceVoucherFormulaField, formulaSource ?? '') : setMapping(field, value))}
                        />
                        {formulaSource !== undefined ? (
                          <div className={styles.mappingFormula}>
                            <FormulaOperandEditor
                              fixedFormula
                              label={FINANCE_VOUCHER_SOURCE_FIELD_LABELS[field]}
                              value={formulaSource}
                              choices={financeFormulaVariables}
                              onChange={(text) => setFormula(field as FinanceVoucherFormulaField, text)}
                            />
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className={styles.fieldRow}>
                <span>Khi kế toán trả hồ sơ, chuyển về bước</span>
                <SearchableSelect
                  options={returnTargets.map((target) => ({ value: target.id, label: target.name, description: target.key }))}
                  value={finance.returnToStepId ?? ''}
                  placeholder="Bước liền trước trên đường đã đi"
                  disabled={readOnly}
                  onChange={(value) =>
                    setFinance((current) => (current ? { ...current, returnToStepId: value || undefined } : current))
                  }
                />
              </div>

              <div className={styles.fieldRow}>
                <label className={styles.financeToggle}>
                  <input
                    type="checkbox"
                    checked={finance.splitByProject === true}
                    disabled={readOnly}
                    onChange={(event) =>
                      setFinance((current) => {
                        if (!current) return current;
                        const { splitByProject: _split, maxProjects: _max, ...rest } = current;
                        return event.target.checked ? { ...rest, splitByProject: true } : rest;
                      })
                    }
                  />
                  <span>Tách phiếu theo dự án (một hồ sơ nhiều dự án)</span>
                </label>
                <small className={styles.hint}>
                  Người mở hồ sơ nhập bảng phân bổ: mỗi dự án một số tiền. Cùng một luồng duyệt; bước này sinh mỗi dự án một phiếu và
                  đóng khi mọi phiếu còn hiệu lực đã ghi sổ. Số tiền của hồ sơ tự bằng tổng (cần thuộc tính số tiền cấp quy trình,
                  không dùng công thức). Mỗi dự án có một công việc bên Workspace trỏ về cùng hồ sơ.
                </small>
                {finance.splitByProject ? (
                  <label className={styles.fieldRow}>
                    <span>Số dự án tối đa trong một hồ sơ (bỏ trống = không giới hạn)</span>
                    <VnNumberInput
                      value={finance.maxProjects ? String(finance.maxProjects) : ''}
                      maxDecimals={0}
                      disabled={readOnly}
                      placeholder="Không giới hạn"
                      aria-label="Số dự án tối đa"
                      onChange={(value) =>
                        setFinance((current) => {
                          if (!current) return current;
                          const { maxProjects: _max, ...rest } = current;
                          const parsed = Number(value);
                          return value && Number.isInteger(parsed) && parsed > 0 ? { ...rest, maxProjects: parsed } : rest;
                        })
                      }
                    />
                  </label>
                ) : null}
              </div>

              {extraRoles.length ? (
                <p className={styles.warning}>
                  Bước Tài chính chỉ được có vai R (người ghi sổ) và I (người được báo). Bước này đang có vai{' '}
                  {extraRoles.join(', ')}; hãy bỏ trước khi công bố.
                </p>
              ) : (
                <small className={styles.hint}>Người giữ vai R cần quyền ghi sổ phiếu bên Tài chính.</small>
              )}
            </>
          ) : null}
        </div>

        {error ? <p className={styles.errorText}>{error}</p> : null}

        <footer className={styles.footer}>
          <span />
          <div className={styles.footerRight}>
            <button type="button" className={styles.cancelButton} onClick={onClose}>
              {readOnly ? 'Đóng' : 'Huỷ'}
            </button>
            {readOnly ? null : (
              <button type="button" className={styles.submitButton} onClick={save}>
                Lưu cấu hình
              </button>
            )}
          </div>
        </footer>
      </div>
    </MinimalPopupForm>
  );
}
