/**
 * Móc LƯU TRỮ NHÓM CỦA ĐƠN (phần nhóm W3: "Nhóm có thể … lưu trữ khi đóng đơn", mẫu màn 6). Phần CRM (W4) gọi `archiveGroupsForOrder(orderId)` khi làm mới
 * thẻ đơn thấy đơn chuyển Hoàn tất / Huỷ. Bản cài thật do W3 cung cấp qua token `CONNECT_ORDER_GROUP_ARCHIVER` (đổi `useValue` ở `platform-connect.module.ts`
 * khi gộp nhánh); mặc định không làm gì.
 */
export interface ConnectOrderGroupArchiver {
  archiveGroupsForOrder(tenantId: string, orderId: string): Promise<void>;
  /** Đơn mở lại (Hoàn tất/Huỷ → đang xử lý): bỏ lưu trữ các nhóm gắn đơn. */
  restoreGroupsForOrder(tenantId: string, orderId: string): Promise<void>;
}

export const CONNECT_ORDER_GROUP_ARCHIVER = 'CONNECT_ORDER_GROUP_ARCHIVER';

export const noopOrderGroupArchiver: ConnectOrderGroupArchiver = {
  async archiveGroupsForOrder(): Promise<void> {
    /* W3 cài bản thật */
  },
  async restoreGroupsForOrder(): Promise<void> {
    /* W3 cài bản thật */
  },
};
