import {
  HRM_PERMISSION_ACTIONS,
  TENANT_ACTION_IMPLIES,
  TENANT_PERMISSION_ACTIONS,
  type TenantAction,
} from './tenant-authorization.js';

export type TenantActionTier = 'basic' | 'advanced';

/**
 * Các hành động chi tiết, ngoại lệ, rủi ro cao (xoá vĩnh viễn, đảo bút toán, khoá sổ) hoặc cấu
 * hình kỹ thuật ít dùng. Mặc định thu gọn dưới nút "Hiện nâng cao" để quản trị viên tenant tập
 * trung vào ~100 hành động cốt lõi hàng ngày.
 */
export const TENANT_ADVANCED_ACTION_KEYS: ReadonlySet<string> = new Set<TenantAction>([
  // ERP Connect: cấp qua gói chọn nhanh "Khách hàng (Connect)"; giữ ở nhóm nâng cao để không vượt trần số action cơ bản.
  'connect.invite.manage',
  'connect.group.manage',
  'connect.customer.view_all',
  'connect.customer.message',
  'connect.inbox.shared',
  'connect.inbox.manage',
  'connect.inbox.view',
  'connect.quick_reply.manage',
  'connect.message.recall_late',
  'connect.moderate',
  'connect.crm.link',
  'connect.promotion.send',
  'connect.work.create',
  // Nhân sự & Công (47 action nâng cao / chi tiết -> giữ ~30 action cơ bản)
  'hrm.employee.link-account',
  'hrm.employee.deactivate',
  'hrm.employee.export',
  'hrm.salary.export',
  'hrm.custody.manage',
  'hrm.appointment.read',
  'hrm.appointment.read.unit',
  'hrm.appointment.manage',
  'hrm.appointment.approve',
  'hrm.career.read',
  'hrm.career.read.unit',
  'hrm.secondment.manage',
  'hrm.contract.read',
  'hrm.contract.manage',
  'hrm.shift.read',
  'hrm.shift.manage',
  'hrm.schedule.read',
  'hrm.schedule.bulk',
  'hrm.schedule.calendar',
  'hrm.attendance.import',
  'hrm.attendance.export',
  'hrm.time.configure',
  'hrm.comp_off.view',
  'hrm.comp_off.convert',
  'hrm.comp_off.adjust',
  'hrm.overtime.classify',
  'hrm.policy.view',
  'hrm.policy.manage',
  'hrm.request.manage',
  'hrm.request.create.behalf',
  'hrm.request.create.behalf.all',
  'hrm.request.proxy.configure',
  'hrm.advance.read',
  'hrm.advance.disburse',
  'hrm.attendance.adjust',
  'hrm.timesheet.adjust',
  'hrm.timesheet.reopen',
  'hrm.timesheet.export',
  'hrm.salary.manage',
  'hrm.dependent.read',
  'hrm.dependent.manage',
  'hrm.payroll.configure',
  'hrm.payroll.period.manage',
  'hrm.payroll.adjust',
  'hrm.payroll.run.cancel',
  'hrm.payroll.publish',
  'hrm.payroll.pay',
  'hrm.payroll.export',
  'hrm.payroll.read.unit',
  'hrm.payroll.reopen',
  'hrm.payroll.policy.read',
  'hrm.payroll.input',
  'hrm.payroll.submit',
  'hrm.salary.read.unit',
  'hrm.insurance.read',
  'hrm.payroll.payslip.reply',
  'hrm.automation.manage',
  'hrm.integration.manage',
  'hrm.audit.read',
  'hrm.role.manage',
  'hrm.fleet.manage',
  // Tài chính
  'finance.receipt.delete',
  'finance.payment.delete',
  'finance.transfer.delete',
  'finance.receipt.reverse',
  'finance.payment.reverse',
  'finance.transfer.reverse',
  'finance.voucher.source.process',
  'finance.voucher.source.take_over',
  'finance.voucher.source.unpost',
  'finance.voucher.source.override',
  'finance.books.lock',
  // Kho & Tài sản
  'inventory.material.delete',
  'inventory.asset.write',
  'inventory.document.reverse',
  'inventory.quality.write',
  // Bảo trì
  'maintenance.schedule.delete',
  'maintenance.occurrence.override',
  'maintenance.attachment.delete',
  // Quy trình
  'procedure.definition.delete',
  'procedure.instance.export',
  'procedure.instance.reverse',
  'procedure.instance.delete',
  'procedure.instance.read_sensitive',
  'procedure.instance.override',
  'procedure.instance.create_on_behalf',
  // Dự án & Công việc
  'workspace.project.delete',
  'workspace.report.all',
  'workspace.work_item.reverse',
  'workspace.work_item.delete',
  'workspace.document.delete',
  'workspace.project.admin',
  'workspace.customer.delete',
  'workspace.report.export',
  // Hồ sơ & Tài liệu
  'shared.trash.purge',
  'shared.nas.delete',
  'shared.folder.share',
  'shared.document.confidential',
  'shared.storage.configure',
  'shared.manage',
  'shared.document.delete',
  // Mạng nội bộ
  'social.group.admin',
  'social.directory.read',
  'social.post.moderate',
  'social.manage',
  'social.topic.manage',
  'social.settings.manage',
  // Kinh doanh
  'crm.quote.delete',
  'crm.order.cancel.returned',
  'crm.order.close',
  'crm.customer.credit.write',
  'crm.order.credit.approve',
  'crm.receivable.adjustment.approve',
  'crm.document.delete',
  'crm.document.internal.read',
  'crm.approval_flow.activate',
  'crm.approval_flow.delete',
  // Hệ thống (xoá, đặt lại mật khẩu, cấu hình dùng chung)
  'core.users.delete',
  'core.users.password.reset',
  'core.users.status.manage',
  'core.organization.assign',
  'core.organization.delete',
  'core.appearance.manage',
  'core.calendar.view_all',
  'core.calendar.event.manage',
  'core.calendar.settings',
  'core.calendar.fleet.manage',
  // Khoá cũ `core.calendar.fleet.dispatch` (đã ngưng, xem `TENANT_RETIRED_ACTION_KEYS`) vẫn tính là nâng cao để chặn leo thang như trước.
  'core.calendar.fleet.dispatch',
  // Văn thư
  'correspondence.letter.mention-confidential',
  'correspondence.letter.revoke',
  'correspondence.letter.delete',
  'correspondence.ledger.export',
  'correspondence.delegation.manage',
  'correspondence.config',
  'correspondence.letter.confidential',
]);

/**
 * Khoá quyền đã NGƯNG: không còn tác dụng, ẩn khỏi danh mục cấu hình phân quyền và gói chọn nhanh. Vẫn nằm trong `TENANT_PERMISSION_ACTIONS`
 * (khoá hợp lệ, có nhãn cho lịch sử) và KHÔNG bị xoá khỏi dữ liệu: vai trò đang giữ khoá này không vỡ, màn Phân quyền vẫn hiện nó ở vai trò đang giữ
 * để quản trị bỏ chọn nếu muốn.
 * - `core.calendar.fleet.dispatch`: người duyệt và người điều chỉnh xe nay chọn trong Lịch biểu, Cài đặt, Duyệt xe.
 */
export const TENANT_RETIRED_ACTION_KEYS: ReadonlySet<string> = new Set<TenantAction>(['core.calendar.fleet.dispatch']);

export function isTenantActionRetired(key: string): boolean {
  return TENANT_RETIRED_ACTION_KEYS.has(key);
}

/** Danh mục action cho màn cấu hình phân quyền: bỏ các khoá đã ngưng. */
export const TENANT_CONFIGURABLE_PERMISSION_ACTIONS = TENANT_PERMISSION_ACTIONS.filter((a) => !TENANT_RETIRED_ACTION_KEYS.has(a.key));

export function tenantActionTier(key: string): TenantActionTier {
  return TENANT_ADVANCED_ACTION_KEYS.has(key) ? 'advanced' : 'basic';
}

/**
 * Quyền rủi ro cao: nhóm "nâng cao" cộng mọi quyền quản lý, duyệt, xoá, xem dữ liệu nhạy cảm. Dùng để chặn leo thang:
 * người không phải quản trị tenant không được đổi mật khẩu, email hay khoá tài khoản của người giữ quyền rủi ro cao
 * mà mình không có (quyền thường như xem, tạo, sửa thì không tính, để nhân sự vẫn hỗ trợ được nhân viên thường).
 */
export function isHighRiskTenantAction(key: string): boolean {
  return (
    key === 'tenant.manage' ||
    tenantActionTier(key) === 'advanced' ||
    /(^|\.)(manage|approve|delete|sensitive)(\.|$)/.test(key)
  );
}

export interface TenantModulePreset {
  readonly id: string;
  readonly label: string;
  readonly moduleName: string;
  readonly actionKeys: readonly TenantAction[];
}

/** Gói chọn nhanh theo từng phân hệ để quản trị viên tenant gán quyền chỉ trong 1 lần bấm. */
export const TENANT_MODULE_PRESETS: readonly TenantModulePreset[] = [
  // Nhân sự & Công
  {
    id: 'hrm-self',
    label: 'Cá nhân',
    moduleName: 'Nhân sự & Công',
    actionKeys: [
      'hrm.self.read',
      'hrm.self.profile.write',
      'hrm.self.attendance',
      'hrm.self.request',
      'hrm.self.payslip',
      'hrm.self.leave',
      'hrm.self.salary',
    ],
  },
  {
    id: 'hrm-manager',
    label: 'Quản lý đơn vị',
    moduleName: 'Nhân sự & Công',
    actionKeys: [
      'hrm.self.read',
      'hrm.employee.read.unit',
      'hrm.appointment.read.unit',
      'hrm.career.read.unit',
      'hrm.attendance.read.unit',
      'hrm.timesheet.read.unit',
      'hrm.request.approve',
    ],
  },
  {
    id: 'hrm-admin',
    label: 'Toàn quyền HRM',
    moduleName: 'Nhân sự & Công',
    actionKeys: ['hrm.manage'],
  },
  // Tài chính
  {
    id: 'finance-read',
    label: 'Chỉ xem',
    moduleName: 'Tài chính',
    actionKeys: ['finance.read', 'finance.report.read'],
  },
  {
    id: 'finance-staff',
    label: 'Lập phiếu',
    moduleName: 'Tài chính',
    actionKeys: [
      'finance.read',
      'finance.receipt.create',
      'finance.payment.create',
      'finance.transfer.create',
    ],
  },
  {
    id: 'finance-approve',
    label: 'Duyệt & Quản lý',
    moduleName: 'Tài chính',
    actionKeys: [
      'finance.read',
      'finance.receipt.approve',
      'finance.payment.approve',
      'finance.transfer.approve',
      'finance.account.manage',
      'finance.report.read',
    ],
  },
  {
    id: 'finance-manage',
    label: 'Quản trị',
    moduleName: 'Tài chính',
    actionKeys: ['finance.manage'],
  },
  // Kho & Tài sản
  {
    id: 'inventory-read',
    label: 'Chỉ xem',
    moduleName: 'Kho & Tài sản',
    actionKeys: ['inventory.read'],
  },
  {
    id: 'inventory-keeper',
    label: 'Thủ kho',
    moduleName: 'Kho & Tài sản',
    actionKeys: [
      'inventory.read',
      'inventory.transaction.write',
      'inventory.stocktake.create',
      'inventory.cost.read',
    ],
  },
  {
    id: 'inventory-manage',
    label: 'Quản trị kho',
    moduleName: 'Kho & Tài sản',
    actionKeys: ['inventory.manage'],
  },
  // Bảo trì
  {
    id: 'maintenance-read',
    label: 'Chỉ xem',
    moduleName: 'Bảo trì',
    actionKeys: ['maintenance.read'],
  },
  {
    id: 'maintenance-staff',
    label: 'Xử lý đợt',
    moduleName: 'Bảo trì',
    actionKeys: ['maintenance.read', 'maintenance.occurrence.manage'],
  },
  {
    id: 'maintenance-manage',
    label: 'Quản trị',
    moduleName: 'Bảo trì',
    actionKeys: ['maintenance.manage'],
  },
  // Quy trình
  {
    id: 'procedure-user',
    label: 'Tham gia & Tạo đơn',
    moduleName: 'Quy trình',
    actionKeys: ['procedure.access', 'procedure.instance.create'],
  },
  {
    id: 'procedure-designer',
    label: 'Thiết kế & Công bố',
    moduleName: 'Quy trình',
    actionKeys: [
      'procedure.access',
      'procedure.definition.manage',
      'procedure.definition.publish',
      'procedure.instance.create',
    ],
  },
  // Dự án & Công việc
  {
    id: 'workspace-member',
    label: 'Thành viên',
    moduleName: 'Dự án & Công việc',
    actionKeys: ['workspace.read', 'workspace.task.write', 'workspace.document.read'],
  },
  {
    id: 'workspace-pm',
    label: 'Chủ nhiệm dự án',
    moduleName: 'Dự án & Công việc',
    actionKeys: [
      'workspace.read',
      'workspace.task.write',
      'workspace.project.create',
      'workspace.finance.read',
      'workspace.finance.write',
      'workspace.customer.write',
      'workspace.report.export',
      'workspace.document.read',
      'workspace.document.write',
    ],
  },
  {
    id: 'workspace-manage',
    label: 'Quản trị',
    moduleName: 'Dự án & Công việc',
    actionKeys: ['workspace.manage'],
  },
  // Hồ sơ & Tài liệu
  {
    id: 'shared-read',
    label: 'Chỉ xem',
    moduleName: 'Hồ sơ & Tài liệu',
    actionKeys: ['shared.read'],
  },
  {
    id: 'shared-writer',
    label: 'Biên tập & Tải xuống',
    moduleName: 'Hồ sơ & Tài liệu',
    actionKeys: ['shared.read', 'shared.document.write', 'shared.document.download'],
  },
  {
    id: 'shared-manage',
    label: 'Quản trị kho',
    moduleName: 'Hồ sơ & Tài liệu',
    actionKeys: ['shared.manage'],
  },
  // Mạng nội bộ
  {
    id: 'social-member',
    label: 'Thành viên',
    moduleName: 'Mạng nội bộ',
    actionKeys: ['social.read', 'social.post.write', 'social.directory.read'],
  },
  {
    id: 'social-mod',
    label: 'Kiểm duyệt',
    moduleName: 'Mạng nội bộ',
    actionKeys: ['social.post.moderate', 'social.directory.read'],
  },
  {
    id: 'social-manage',
    label: 'Quản trị',
    moduleName: 'Mạng nội bộ',
    actionKeys: ['social.manage'],
  },
  // Kinh doanh
  {
    id: 'crm-sales',
    label: 'Nhân viên kinh doanh',
    moduleName: 'Kinh doanh',
    // Lập báo giá không gồm xem giá vốn, lợi nhuận, biên: người nào cần thì cấp thêm `crm.quote.cost.read` ở màn Phân quyền.
    actionKeys: [
      'crm.read',
      'crm.opportunity.write',
      'crm.quote.write',
      'crm.order.write',
    ],
  },
  {
    id: 'crm-manager',
    label: 'Quản lý bán hàng',
    moduleName: 'Kinh doanh',
    actionKeys: [
      'crm.read.all',
      'crm.opportunity.write',
      'crm.quote.write',
      'crm.quote.approve',
      'crm.order.write',
      'crm.contract.write',
      'crm.report.read',
      // Báo cáo công nợ và lợi nhuận cần quyền riêng; gói quản lý vẫn xem đủ như trước.
      'crm.receivable.read',
      'crm.quote.cost.read',
    ],
  },
  {
    id: 'crm-view',
    label: 'Chỉ xem (không giá vốn, công nợ)',
    moduleName: 'Kinh doanh',
    actionKeys: ['crm.read'],
  },
  {
    id: 'crm-receivable',
    label: 'Kế toán công nợ',
    moduleName: 'Kinh doanh',
    // `crm.read.all` vì công nợ lọc theo phạm vi chủ phụ trách khách: kế toán công nợ cần thấy khách của mọi nhân viên.
    actionKeys: ['crm.read.all', 'crm.receivable.read', 'crm.receivable.write', 'crm.receivable.adjustment.approve', 'crm.report.read'],
  },
  {
    id: 'crm-director',
    label: 'Giám đốc kinh doanh',
    moduleName: 'Kinh doanh',
    actionKeys: [
      'crm.read.all',
      'crm.quote.approve',
      'crm.quote.cost.read',
      'crm.order.credit.approve',
      'crm.customer.credit.write',
      'crm.receivable.read',
      'crm.report.read',
    ],
  },
  {
    id: 'crm-manage',
    label: 'Quản trị CRM',
    moduleName: 'Kinh doanh',
    actionKeys: ['crm.manage'],
  },
  // Văn thư
  {
    id: 'correspondence-user',
    label: 'Soạn & Xử lý',
    moduleName: 'Văn thư',
    actionKeys: ['correspondence.read', 'correspondence.outgoing.create'],
  },
  {
    id: 'correspondence-clerk',
    label: 'Văn thư',
    moduleName: 'Văn thư',
    actionKeys: [
      'correspondence.letter.register',
      'correspondence.letter.publish',
      'correspondence.letter.archive',
      'correspondence.report.read',
    ],
  },
  {
    id: 'correspondence-manage',
    label: 'Quản trị',
    moduleName: 'Văn thư',
    actionKeys: ['correspondence.manage'],
  },
  // Hệ thống: người dùng, tổ chức, lịch biểu (chỉ là gói chọn nhanh; không tự gán cho ai)
  {
    id: 'core-users',
    label: 'Quản lý tài khoản',
    moduleName: 'Hệ thống',
    actionKeys: ['core.users.read', 'core.users.create', 'core.users.update'],
  },
  {
    id: 'core-organization',
    label: 'Quản lý sơ đồ tổ chức',
    moduleName: 'Hệ thống',
    actionKeys: ['core.organization.read', 'core.organization.create', 'core.organization.update'],
  },
  {
    id: 'core-calendar-staff',
    label: 'Lịch: nhân viên',
    moduleName: 'Hệ thống',
    actionKeys: ['core.calendar.read', 'core.calendar.create', 'core.calendar.room.book'],
  },
  {
    id: 'core-calendar-lead',
    label: 'Lịch: trưởng đơn vị',
    moduleName: 'Hệ thống',
    actionKeys: ['core.calendar.read', 'core.calendar.create', 'core.calendar.room.book', 'core.calendar.view_team'],
  },
  {
    id: 'core-calendar-fleet-request',
    label: 'Điều xe: nhân viên đăng ký xe',
    moduleName: 'Hệ thống',
    actionKeys: ['core.calendar.read', 'core.calendar.fleet.request'],
  },
  // Báo cáo (ứng dụng lõi): gói chọn nhanh, không gồm nguồn dữ liệu (cấp riêng theo từng phân hệ gốc ở nhóm "Nguồn dữ liệu").
  {
    id: 'report-viewer',
    label: 'Báo cáo: người xem',
    moduleName: 'Báo cáo',
    actionKeys: ['report.access'],
  },
  {
    id: 'report-author',
    label: 'Báo cáo: người lập',
    moduleName: 'Báo cáo',
    actionKeys: ['report.access', 'report.create', 'report.share', 'report.export'],
  },
  {
    id: 'report-manager',
    label: 'Báo cáo: quản lý',
    moduleName: 'Báo cáo',
    actionKeys: ['report.manage'],
  },
  // Mail (ứng dụng lõi): người dùng chỉ vào hộp thư của mình; quản trị Mail cấu hình máy chủ chung của công ty.
  {
    id: 'mail-user',
    label: 'Mail: người dùng',
    moduleName: 'Mail',
    actionKeys: ['mail.use'],
  },
  {
    id: 'mail-admin',
    label: 'Mail: quản trị máy chủ',
    moduleName: 'Mail',
    actionKeys: ['mail.settings'],
  },
  // ERP Connect: nhân viên chăm sóc khách xem và trả lời; quản lý hộp thư khách phân công, gắn nhãn; mời khách đứng riêng.
  {
    id: 'connect-agent',
    label: 'Khách hàng (Connect): nhân viên trả lời',
    moduleName: 'Khách hàng · ERP Connect',
    actionKeys: ['connect.inbox.view', 'connect.work.create'],
  },
  {
    id: 'connect-manager',
    label: 'Khách hàng (Connect): quản lý, nhận khách chờ, mời khách, gắn CRM',
    moduleName: 'Khách hàng · ERP Connect',
    actionKeys: ['connect.inbox.manage', 'connect.invite.manage', 'connect.group.manage', 'connect.inbox.shared', 'connect.crm.link', 'connect.work.create'],
  },
];

/**
 * Trả về bản đồ `actionKey -> managerKey` cho những action đã được bao hàm bởi một quyền quản lý
 * đang được chọn, giúp giao diện báo cho người dùng biết không cần tích trùng.
 */
export function impliedBySelection(
  selectedKeys: readonly string[],
): ReadonlyMap<string, string> {
  const implied = new Map<string, string>();
  const selected = new Set(selectedKeys);
  for (const [manager, children] of Object.entries(TENANT_ACTION_IMPLIES)) {
    if (!selected.has(manager)) continue;
    for (const child of children) {
      if (!implied.has(child)) implied.set(child, manager);
    }
  }
  if (selected.has('hrm.manage')) {
    for (const item of HRM_PERMISSION_ACTIONS) {
      if (item.key !== 'hrm.manage' && !implied.has(item.key)) {
        implied.set(item.key, 'hrm.manage');
      }
    }
  }
  return implied;
}
