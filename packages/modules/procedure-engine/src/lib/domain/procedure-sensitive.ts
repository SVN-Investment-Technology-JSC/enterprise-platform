import type { ProcedureInstance, ProcedureSourceSummary } from '@enterprise-platform/contracts-procedure-engine';
import { matchesProcedureAssignment, type ProcedureActor } from './procedure-authorization.js';

/**
 * Người trực tiếp làm việc trên hồ sơ: người khởi tạo, người nộp hộ, người giữ vai khác "chỉ theo dõi" (I) ở một
 * bước, người được ủy quyền hoặc được giao đầu việc. KHÔNG tính cờ toàn tenant (`override`, `read_all`): hai cờ đó
 * chỉ cho xem/can thiệp, không cho thấy số tiền nếu thiếu `procedure.instance.read_sensitive`.
 */
export function isEngagedInInstance(instance: ProcedureInstance, actor: ProcedureActor): boolean {
  if (instance.initiatedBy === actor.userId) return true;
  if (instance.createdOnBehalfBy?.userId === actor.userId) return true;
  const assigned = instance.steps.some((step) =>
    [...step.assignments, ...(step.exceptionOriginalAssignments ?? [])].some(
      (assignment) => assignment.role !== 'I' && matchesProcedureAssignment(assignment, actor),
    ),
  );
  if (assigned) return true;
  if ((instance.delegations ?? []).some((item) => item.delegatedTo === actor.userId)) return true;
  return (instance.subtasks ?? []).some((subtask) => subtask.assigneeId === actor.userId);
}

/**
 * Thuộc tính điều kiện duyệt của Bán hàng mang giá vốn, biên (mã trường ở `APPROVAL_FLOW_FIELDS` của contracts CRM). Chỉ áp cho hồ sơ do
 * Bán hàng mở (`sourceType` bắt đầu bằng `crm_`), để không đụng thuộc tính cùng mã do người dùng tự đặt ở quy trình khác.
 */
export const COST_ATTRIBUTE_CODES: ReadonlySet<string> = new Set([
  'bien_loi_nhuan',
  'thieu_gia_von',
  // Phương án kinh doanh: lợi nhuận, tỷ suất và chi phí.
  'loi_nhuan',
  'ty_suat_pakd',
  'pakd_dat_toi_thieu',
  'tong_chi_phi_pakd',
  'chi_phi_doi_ngoai',
  'ty_le_doi_ngoai',
]);

/** Hồ sơ cũ (gửi trước khi có dấu `restricted`) nhận biết dòng giá vốn theo nhãn, lý do theo nội dung. */
const COST_LABEL = /giá vốn|lợi nhuận|tổng chi phí/i;
const COST_REASON_TEXT = /giá vốn|lợi nhuận|biên lợi nhuận/i;

function isCostSummaryItem(item: ProcedureSourceSummary['items'][number]): boolean {
  if (item.restricted === 'cost') return true;
  if (COST_LABEL.test(item.label)) return true;
  return /lý do/i.test(item.label) && COST_REASON_TEXT.test(item.value);
}

/** Bỏ giá vốn, lợi nhuận, biên khỏi hồ sơ do Bán hàng mở với người không có `crm.quote.cost.read`; người duyệt cũng cần quyền này. */
function redactCostForActor(instance: ProcedureInstance, actor: ProcedureActor): ProcedureInstance {
  if (actor.canReadCost !== false) return instance;
  if (!instance.sourceType?.startsWith('crm_')) return instance;
  const values = instance.attributeValues;
  const keptValues = values
    ? Object.fromEntries(
        Object.entries(values).filter(([key]) => !(key.startsWith('process:') && COST_ATTRIBUTE_CODES.has(key.slice('process:'.length)))),
      )
    : undefined;
  const summary = instance.sourceSummary;
  const keptItems = summary ? summary.items.filter((item) => !isCostSummaryItem(item)) : undefined;
  const changedValues = !!values && !!keptValues && Object.keys(keptValues).length !== Object.keys(values).length;
  const changedSummary = !!summary && !!keptItems && keptItems.length !== summary.items.length;
  if (!changedValues && !changedSummary) return instance;
  return {
    ...instance,
    ...(changedValues && keptValues ? { attributeValues: keptValues } : {}),
    ...(changedSummary && summary && keptItems ? { sourceSummary: { ...summary, items: keptItems } } : {}),
    sensitiveRedacted: true,
  };
}

/**
 * Che số tiền trên hồ sơ với người không có `procedure.instance.read_sensitive` (cờ tính ở guard; vắng cờ thì không
 * che, như lời gọi nội bộ hay test). Che: giá trị thuộc tính kiểu "Số tiền" và số tiền phiếu của bước Tài chính.
 * Người làm việc trực tiếp trên hồ sơ (`isEngagedInInstance`) vẫn thấy: người duyệt phải thấy số mình duyệt.
 * Không đụng bản gốc: trả bản sao khi có che, trả lại chính hồ sơ khi không.
 */
export function redactSensitiveForActor(source: ProcedureInstance, actor: ProcedureActor): ProcedureInstance {
  // Giá vốn, lợi nhuận, biên: quyền riêng, che cả với người đang làm việc trên hồ sơ (người lập báo giá không có quyền này thì không thấy).
  const instance = redactCostForActor(source, actor);
  if (actor.canReadSensitive !== false) return instance;
  if (isEngagedInInstance(instance, actor)) return instance;

  const values = instance.attributeValues;
  const keptValues = values
    ? Object.fromEntries(Object.entries(values).filter(([, record]) => record.value.type !== 'money'))
    : undefined;
  const steps = instance.steps.map((step) => {
    if (!step.financeVoucher) return step;
    if (step.financeVoucher.amount === undefined && !step.financeVoucher.vouchers?.length) return step;
    const { amount: _amount, ...financeVoucher } = step.financeVoucher;
    // Hồ sơ nhiều dự án: che cả số tiền đề nghị và số tiền trên từng phiếu.
    const vouchers = financeVoucher.vouchers?.map(({ amount: _a, requestedAmount: _r, ...item }) => item);
    return { ...step, financeVoucher: { ...financeVoucher, ...(vouchers ? { vouchers } : {}) } };
  });
  // Bảng phân bổ: giữ dự án, bỏ số tiền (client hiểu `sensitiveRedacted`).
  const projectAllocations = instance.projectAllocations?.map(
    ({ amount: _amount, ...row }) => row as typeof row & { amount: number },
  );
  return {
    ...instance,
    ...(keptValues ? { attributeValues: keptValues } : {}),
    ...(projectAllocations ? { projectAllocations } : {}),
    steps,
    sensitiveRedacted: true,
  };
}
