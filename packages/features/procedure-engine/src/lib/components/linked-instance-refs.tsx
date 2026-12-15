'use client';

import type { ProcedureInstance, ProcedureLinkedInstanceRef } from '@enterprise-platform/contracts-procedure-engine';
import styles from './instance-source.module.scss';

/** Đường mở thẳng một hồ sơ ở trang Hồ sơ xử lý (cùng khuôn `caseHref` của bảng hồ sơ). */
function linkedCaseHref(instanceId: string): string {
  return `#workspace/${encodeURIComponent(instanceId)}`;
}

export const LINKED_STATUS_LABEL: Record<NonNullable<ProcedureLinkedInstanceRef['status']>, string> = {
  running: 'Đang xử lý',
  completed: 'Hoàn thành',
  rejected: 'Từ chối',
  cancelled: 'Đã huỷ',
  reversed: 'Đã huỷ hiệu lực',
};

export interface LinkedRefOptions {
  /** Hồ sơ người xem đang thấy trong danh sách; dùng khi server chưa ghi `canView` (vd. bản trả về sau một thao tác). */
  readonly visibleIds?: ReadonlySet<string>;
  /** Mở hồ sơ ngay trong màn đang đứng; vắng thì dùng đường `#workspace/<id>`. */
  readonly onOpen?: (instanceId: string) => void;
}

/** Người xem mở được hồ sơ kia không: theo server, không thì theo danh sách đang thấy; không rõ thì không mở. */
export function canOpenLinked(ref: ProcedureLinkedInstanceRef, visibleIds?: ReadonlySet<string>): boolean {
  return ref.canView ?? visibleIds?.has(ref.instanceId) ?? false;
}

/** Mã hồ sơ: bấm mở được khi người xem có quyền xem hồ sơ đó, không thì chỉ hiện mã. */
export function LinkedInstanceCode({ refValue, visibleIds, onOpen }: { refValue: ProcedureLinkedInstanceRef } & LinkedRefOptions) {
  const title = refValue.definitionName ? `${refValue.code} · ${refValue.definitionName}` : refValue.code;
  if (!canOpenLinked(refValue, visibleIds)) {
    return <span title={`${title} (bạn không có quyền xem hồ sơ này)`}>{refValue.code}</span>;
  }
  if (onOpen) {
    return (
      <button
        type="button"
        className={`text-blue-600 underline ${styles.inlineLink}`}
        title={title}
        onClick={() => onOpen(refValue.instanceId)}
      >
        {refValue.code}
      </button>
    );
  }
  return (
    <a className="text-blue-600 underline" href={linkedCaseHref(refValue.instanceId)} title={title}>
      {refValue.code}
    </a>
  );
}

/** "Nối tiếp từ HS-xxx" cho hàng "Nguồn" của hồ sơ mở bởi Quy trình nối tiếp. */
export function LinkedFromValue({ instance, ...options }: { instance: ProcedureInstance } & LinkedRefOptions) {
  const parent: ProcedureLinkedInstanceRef | undefined =
    instance.linkedFrom ?? (instance.sourceId ? { instanceId: instance.sourceId, code: 'hồ sơ trước' } : undefined);
  if (!parent) return <>Quy trình nối tiếp</>;
  return (
    <>
      Nối tiếp từ <LinkedInstanceCode refValue={parent} {...options} />
      {parent.stepName ? ` (bước “${parent.stepName}”)` : ''}
    </>
  );
}

/** Giá trị hàng "Hồ sơ nối tiếp" của hồ sơ cha; không có hồ sơ nối tiếp thì trả null. */
export function LinkedChildrenValue({ instance, ...options }: { instance: ProcedureInstance } & LinkedRefOptions) {
  const children = instance.linkedChildren ?? [];
  if (!children.length) return null;
  return (
    <>
      {children.map((child, index) => (
        <span key={child.instanceId}>
          {index > 0 ? ', ' : ''}
          <LinkedInstanceCode refValue={child} {...options} />
          {child.status ? ` (${LINKED_STATUS_LABEL[child.status]})` : ''}
        </span>
      ))}
    </>
  );
}
