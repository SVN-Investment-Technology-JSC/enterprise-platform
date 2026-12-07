import {
  REPORT_EXPORT_FORMATS,
  type ReportAudience,
  type ReportCenterCatalogItem,
  type ReportCenterKey,
  type ReportParamKey,
} from '@enterprise-platform/contracts-workspace';

interface Entry {
  readonly name: string;
  readonly description: string;
  readonly audience: ReportAudience;
  readonly params: readonly ReportParamKey[];
  readonly required?: readonly ReportParamKey[];
  readonly hasMoney?: boolean;
}

/**
 * Thư viện báo cáo dựng sẵn. Thứ tự trong đây là thứ tự hiện trên Trung tâm báo cáo. Khoá (`ReportCenterKey`) là hợp đồng với
 * máy khách và cài đặt tenant: không đổi tên.
 */
const ENTRIES: Readonly<Record<ReportCenterKey, Entry>> = {
  'my-tasks': {
    name: 'Công việc của tôi',
    description: 'Việc được giao cho bạn theo dự án, trạng thái, hạn hoàn thành; việc quá hạn, sắp đến hạn và % hoàn thành.',
    audience: 'staff',
    params: ['period', 'projects', 'taskStatus'],
  },
  'my-progress-log': {
    name: 'Nhật ký báo cáo tiến độ cá nhân',
    description: 'Bạn đã báo cáo tiến độ những gì, vào ngày nào, theo kỳ; kèm các ngày làm việc chưa báo cáo.',
    audience: 'staff',
    params: ['period', 'projects'],
  },
  'my-workload': {
    name: 'Khối lượng công việc cá nhân',
    description: 'Việc đang mở của bạn theo mức ưu tiên và theo tuần đến hạn, giờ ước tính còn lại.',
    audience: 'staff',
    params: [],
  },
  'project-detail': {
    name: 'Báo cáo chi tiết một dự án',
    description: 'Hồ sơ đầy đủ một dự án: thông tin chung, tiến độ, Gantt, thành viên, rủi ro, tài chính, vật tư xuất kho, hồ sơ quy trình, tài liệu, hoạt động.',
    audience: 'manager',
    params: ['project'],
    required: ['project'],
    hasMoney: true,
  },
  'member-progress': {
    name: 'Tiến độ công việc theo thành viên',
    description: 'Ai đang làm gì: việc mở, đến hạn tuần này, quá hạn, đã xong trong kỳ và khối lượng của từng người.',
    audience: 'manager',
    params: ['period', 'projects', 'unit', 'person', 'taskStatus'],
  },
  'overdue-upcoming': {
    name: 'Công việc quá hạn và sắp đến hạn',
    description: 'Danh sách việc trễ hạn (theo số ngày trễ) và việc sắp đến hạn, gom theo dự án và theo người.',
    audience: 'manager',
    params: ['period', 'projects', 'person', 'taskStatus'],
  },
  'by-department': {
    name: 'Báo cáo dự án theo phòng ban',
    description: 'Số dự án, số việc, việc quá hạn, tiến độ trung bình và nhân sự tham gia của từng phòng ban.',
    audience: 'manager',
    params: ['unit', 'projectStatus', 'projectType'],
    hasMoney: true,
  },
  'budget-cost': {
    name: 'Ngân sách và chi phí dự án',
    description: 'Ngân sách, chi phí đã cam kết, thực tế, dự kiến, chênh lệch và tỷ lệ đã chi của từng dự án.',
    audience: 'manager',
    params: ['projects', 'unit', 'projectStatus', 'projectType'],
    hasMoney: true,
  },
  portfolio: {
    name: 'Tổng quan danh mục dự án',
    description: 'Dự án theo trạng thái, phân loại, khách hàng; giá trị hợp đồng, đã thu, công nợ, chi phí, lãi gộp; dự án chậm hoặc rủi ro.',
    audience: 'executive',
    params: ['unit', 'projectStatus', 'projectType', 'customer'],
    hasMoney: true,
  },
  'project-health': {
    name: 'Sức khoẻ dự án',
    description: 'Đánh giá xanh, vàng, đỏ từng dự án theo tiến độ so kế hoạch, việc quá hạn và ngân sách; bảng xếp hạng kèm lý do.',
    audience: 'executive',
    params: ['unit', 'projectStatus', 'projectType', 'customer'],
    hasMoney: true,
  },
  'revenue-collection': {
    name: 'Doanh thu và thu tiền theo kỳ',
    description: 'Hợp đồng ký và tiền đã thu theo tháng, quý hoặc năm; luỹ kế và công nợ phải thu từng dự án.',
    audience: 'executive',
    params: ['period', 'granularity', 'unit', 'projectType', 'customer'],
    hasMoney: true,
  },
  staffing: {
    name: 'Năng lực và phân bổ nhân sự',
    description: 'Mức tải của từng người, người còn rảnh việc, phân bổ nhân sự theo dự án và theo phòng ban.',
    audience: 'executive',
    params: ['unit', 'projectStatus'],
  },
};

export const REPORT_CENTER_ORDER = Object.keys(ENTRIES) as ReportCenterKey[];

export function isReportKey(value: string): value is ReportCenterKey {
  return Object.prototype.hasOwnProperty.call(ENTRIES, value);
}

export function catalogItem(key: ReportCenterKey): ReportCenterCatalogItem {
  const entry = ENTRIES[key];
  return {
    key,
    name: entry.name,
    description: entry.description,
    audience: entry.audience,
    params: entry.params,
    required: entry.required ?? [],
    hasMoney: entry.hasMoney === true,
    formats: REPORT_EXPORT_FORMATS,
  };
}

export const allCatalogItems = (): ReportCenterCatalogItem[] => REPORT_CENTER_ORDER.map(catalogItem);
