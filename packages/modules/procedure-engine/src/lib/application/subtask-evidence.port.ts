import type { ProcedureAttachmentRef } from '../domain/procedure-authorization.js';
import type { ProcedureTransactionDb } from './procedure-store.port.js';

/** Tệp bị xoá mềm: đủ thông tin để ghi nhật ký của hồ sơ. */
export interface RemovedProcedureAttachment {
  readonly fileName: string;
  readonly stepInstanceId?: string;
  /** Đã xoá từ trước: bên gọi không ghi thêm nhật ký. */
  readonly alreadyDeleted: boolean;
}

export interface SoftDeleteProcedureAttachmentInput {
  readonly instanceId: string;
  readonly attachmentId: string;
  readonly deletedBy: string;
  readonly reason?: string;
  /** Kết nối của transaction đang mở (`ProcedureTransactionContext.db`): xoá và nhật ký cùng giao dịch. */
  readonly db: ProcedureTransactionDb;
  /** Gọi sau khi khoá dòng tệp, trước khi xoá; ném lỗi để từ chối. */
  readonly authorize: (attachment: ProcedureAttachmentRef) => void;
}

/**
 * Đếm bằng chứng đã đính kèm cho một đầu việc E(x).
 *
 * Tách thành cổng riêng vì đính kèm sống ở bảng thường + object storage, còn
 * runtime của quy trình sống trong `runtime_state` jsonb — application không
 * được đọc thẳng bảng đính kèm.
 */
export interface SubtaskEvidenceCounter {
  /** Xoá mọi đính kèm của một hồ sơ; dùng khi xoá hẳn hồ sơ. */
  deleteForInstance?(tenantId: string, instanceId: string): Promise<number>;

  countForSubtask(tenantId: string, instanceId: string, subtaskId: string): Promise<number>;

  /** Tổng số tệp đính kèm của hồ sơ; "Đổi quy trình" chỉ cho hồ sơ chưa có tệp nào. */
  countForInstance?(tenantId: string, instanceId: string): Promise<number>;

  /**
   * Xoá MỀM một tệp đính kèm của hồ sơ trong transaction của bên gọi. Không đụng tới đối tượng trong kho lưu trữ.
   * Tệp không có (hoặc không thuộc hồ sơ) thì `not_found`; đã xoá rồi thì trả `alreadyDeleted` mà không ghi lại.
   */
  softDeleteAttachment?(input: SoftDeleteProcedureAttachmentInput): Promise<RemovedProcedureAttachment>;

  /**
   * Đính kèm một tệp do hệ thống sinh ra vào hồ sơ.
   *
   * Dùng khi mở đơn kho: bảng kê vật tư phải đi cùng đơn, để người ở bước đầu
   * của đơn đó nộp lên là đã có sẵn danh sách chứ không phải gõ lại.
   *
   * Không bắt buộc — triển khai nào không có kho tệp thì bỏ qua, đơn vẫn mở
   * được, chỉ là không có tệp đính kèm.
   */
  attachGenerated?(
    tenantId: string,
    instanceId: string,
    input: { fileName: string; contentType: string; body: string },
  ): Promise<unknown>;
}
