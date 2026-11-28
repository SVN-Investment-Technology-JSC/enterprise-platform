/**
 * Phần hiển thị của hồ sơ thầu: các bước của quy trình chào thầu và dòng lịch sử duyệt. Thuần hàm để kiểm thử riêng.
 */
import type { TenderPlanRound, TenderProfile } from '@enterprise-platform/contracts-crm';

export type TenderStepState = 'done' | 'current' | 'pending' | 'rejected';

export interface TenderStep {
  readonly id: 'profile' | 'plan' | 'result';
  readonly label: string;
  readonly sub?: string;
  readonly state: TenderStepState;
}

/**
 * Ba bước: Hồ sơ thầu (đã có), Duyệt phương án (soạn, chờ duyệt, đã duyệt, bị từ chối), Kết quả thầu (trúng, trượt).
 * Kết quả chỉ là bước đang làm khi phương án đã duyệt hoặc đã có kết quả.
 */
export function tenderSteps(profile: Pick<TenderProfile, 'result'> & { readonly plan: Pick<TenderProfile['plan'], 'status' | 'roundNo'> }): TenderStep[] {
  const { status, roundNo } = profile.plan;
  const round = roundNo > 1 ? ` · vòng ${roundNo}` : '';
  const plan: TenderStep =
    status === 'APPROVED'
      ? { id: 'plan', label: 'Duyệt phương án', sub: `Đã duyệt${round}`, state: 'done' }
      : status === 'REJECTED'
        ? { id: 'plan', label: 'Duyệt phương án', sub: `Bị từ chối${round}`, state: 'rejected' }
        : status === 'PENDING'
          ? { id: 'plan', label: 'Duyệt phương án', sub: `Chờ duyệt${round}`, state: 'current' }
          : { id: 'plan', label: 'Duyệt phương án', sub: 'Đang soạn', state: profile.result ? 'pending' : 'current' };
  const result: TenderStep =
    profile.result === 'WON'
      ? { id: 'result', label: 'Kết quả thầu', sub: 'Trúng thầu', state: 'done' }
      : profile.result === 'LOST'
        ? { id: 'result', label: 'Kết quả thầu', sub: 'Trượt thầu', state: 'rejected' }
        : { id: 'result', label: 'Kết quả thầu', sub: 'Chưa có kết quả', state: status === 'APPROVED' ? 'current' : 'pending' };
  return [{ id: 'profile', label: 'Hồ sơ thầu', sub: 'Đã lập', state: 'done' }, plan, result];
}

/** Tiêu đề và màu của một vòng duyệt phương án. */
export function roundTitle(round: Pick<TenderPlanRound, 'roundNo' | 'decision' | 'via'>): { title: string; tone: 'done' | 'rejected' | 'current' } {
  const decision = round.decision === 'APPROVED' ? 'Đã duyệt' : round.decision === 'REJECTED' ? 'Bị từ chối' : 'Chờ duyệt';
  return {
    title: `Vòng ${round.roundNo}: ${decision}${round.via === 'PROCEDURE' ? ' (qua Quy trình)' : ''}`,
    tone: round.decision === 'APPROVED' ? 'done' : round.decision === 'REJECTED' ? 'rejected' : 'current',
  };
}

/** Ô `datetime-local` (giờ máy) thành ISO cho ô chọn ngày giờ; rỗng hoặc sai thì rỗng. */
export function localInputToIso(value: string): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}
