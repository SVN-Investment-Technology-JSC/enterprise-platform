import type { ApprovalFlowSpec } from '@enterprise-platform/contracts-crm';

/**
 * Sơ đồ mẫu dùng cho kiểm thử (biên dịch, chạy thử trên máy chạy quy trình). Giá trị mã khớp
 * `__fixtures__/approval-flow-quote.definition.json`, do `approval-flow-compile.spec.ts` sinh và kiểm.
 */
export const SAMPLE_QUOTE_FLOW_SPEC: ApprovalFlowSpec = {
  nodes: [
    {
      type: 'decision',
      id: 'd1',
      branches: [
        {
          id: 'b1',
          name: 'Giá trị lớn',
          match: 'all',
          conditions: [{ id: 'c1', field: 'tong_gia_tri', op: 'gte', value: 1_000_000_000 }],
          steps: [
            {
              type: 'step',
              id: 's1',
              name: 'Tổng giám đốc duyệt',
              approvers: [{ type: 'position', id: 'pos-tgd', label: 'Tổng giám đốc' }],
              mode: 'any',
            },
          ],
        },
        {
          id: 'b2',
          name: 'Biên thấp hoặc chiết khấu cao',
          match: 'any',
          conditions: [
            { id: 'c2', field: 'bien_loi_nhuan', op: 'lt', value: 10 },
            { id: 'c3', field: 'chiet_khau_binh_quan', op: 'gt', value: 15 },
          ],
          steps: [
            {
              type: 'step',
              id: 's2',
              name: 'Trưởng đơn vị kinh doanh duyệt',
              approvers: [{ type: 'unit', id: 'unit-kd', label: 'Phòng Kinh doanh' }],
              mode: 'any',
            },
          ],
        },
        {
          id: 'b3',
          name: 'Nhóm khách VIP',
          match: 'all',
          conditions: [
            {
              id: 'c4',
              field: 'nhom_khach_hang',
              op: 'in',
              value: ['grp-vip'],
              valueLabels: { 'grp-vip': 'Khách VIP' },
            },
          ],
          steps: [],
        },
      ],
      otherwise: [
        {
          type: 'step',
          id: 's3',
          name: 'Quản lý trực tiếp duyệt',
          approvers: [{ type: 'manager', label: 'Quản lý trực tiếp của người lập', fallback: { type: 'user', id: 'u-backup', label: 'Người dự phòng' } }],
          mode: 'any',
        },
      ],
    },
    {
      type: 'step',
      id: 's4',
      name: 'Kế toán kiểm tra',
      approvers: [
        { type: 'user', id: 'u-ketoan-1', label: 'Kế toán 1' },
        { type: 'user', id: 'u-ketoan-2', label: 'Kế toán 2' },
      ],
      mode: 'all',
    },
  ],
};
