/**
 * Cổng dữ liệu của Trung tâm báo cáo: các truy vấn CHỈ ĐỌC trên schema của Workspace, luôn nhận `projectIds` đã qua hàng rào
 * phạm vi (`ReportService.customScope`). Kho không kiểm quyền; tầng application đã làm. Kiểu hàng ở đây là dữ liệu thô, mọi phép
 * tính chỉ số nằm ở `report-metrics.ts` (thuần, kiểm thử được không cần CSDL).
 *
 * Quy ước token của repo: kho Postgres của chính module dùng chuỗi, cổng HTTP sang module khác dùng Symbol.
 */
export const REPORT_CENTER_STORE = 'REPORT_CENTER_STORE';
export const PROJECT_EXTRAS_READER = Symbol('PROJECT_EXTRAS_READER');

/** Ngày `YYYY-MM-DD`. */
export type Day = string;

export interface RcProject {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: string;
  readonly projectType: string;
  readonly orgUnitId: string | null;
  readonly customerId: string | null;
  /** Tên khách hàng (bảng khách hàng của Workspace) hoặc ô "khách hàng" nhập tay. */
  readonly customerName: string | null;
  readonly ownerUserId: string;
  readonly startDate: Day | null;
  readonly endDate: Day | null;
  readonly progressPercent: number;
  readonly contractValue: number | null;
  readonly budget: number | null;
  readonly createdAt: string;
  readonly archivedAt: string | null;
}

export interface RcWorkItem {
  readonly id: string;
  readonly projectId: string;
  readonly parentId: string | null;
  readonly code: string;
  readonly title: string;
  readonly itemType: 'phase' | 'task' | 'milestone';
  readonly status: string;
  readonly priority: string;
  readonly assigneeUserId: string | null;
  /** Người cùng làm (ngoài người phụ trách). */
  readonly participantIds: readonly string[];
  readonly plannedStart: Day | null;
  readonly plannedEnd: Day | null;
  readonly actualStart: Day | null;
  readonly actualEnd: Day | null;
  readonly progressPercent: number;
  readonly estimateHours: number | null;
  readonly estimatedCost: number | null;
  readonly actualCost: number;
  readonly updatedAt: string;
}

export interface RcMember {
  readonly projectId: string;
  readonly userId: string;
  readonly role: 'owner' | 'manager' | 'member' | 'viewer';
}

export interface RcProgressReport {
  readonly id: string;
  readonly workItemId: string;
  readonly workItemCode: string;
  readonly workItemTitle: string;
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName: string;
  readonly reportedOn: Day;
  readonly reportedBy: string;
  readonly percent: number;
  readonly description: string | null;
  readonly createdAt: string;
}

export interface RcContract {
  readonly projectId: string;
  readonly code: string;
  readonly name: string;
  readonly status: string;
  readonly value: number | null;
  readonly signedDate: Day | null;
}

export interface RcDocumentStat {
  readonly projectId: string;
  readonly count: number;
  readonly latestAt: string | null;
}

/** Hồ sơ quy trình gắn vào dự án / công việc (con trỏ sang module Quy trình, trạng thái là bản lưu đệm gần nhất). */
export interface RcProcedureRef {
  readonly projectId: string;
  readonly entityType: 'project' | 'work_item';
  readonly code: string | null;
  readonly label: string | null;
  readonly status: string | null;
  readonly createdAt: string;
}

/** Đối tượng liên quan gắn vào dự án (hồ sơ ở module khác: hợp đồng bán hàng, phiếu kho...). */
export interface RcRelatedObject {
  readonly projectId: string;
  readonly kind: string;
  readonly kindLabel: string | null;
  readonly moduleLabel: string | null;
  readonly code: string | null;
  readonly label: string;
  readonly status: string | null;
  readonly createdAt: string;
}

export interface RcActivity {
  readonly projectId: string;
  readonly at: string;
  readonly userId: string | null;
  readonly kind: 'status' | 'progress';
  readonly workItemCode: string;
  readonly workItemTitle: string;
  readonly text: string;
}

export interface RcStandaloneTask {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly status: string;
  readonly priority: string;
  readonly dueDate: Day | null;
  readonly plannedStart: Day | null;
  readonly progressPercent: number;
  readonly assigneeUserId: string;
}

export interface RcRows<T> {
  readonly rows: readonly T[];
  /** Có nhiều dòng hơn trần nên đã cắt. */
  readonly truncated: boolean;
}

export interface ReportCenterStore {
  projects(tenantId: string, projectIds: readonly string[]): Promise<readonly RcProject[]>;
  /** Mọi công việc của các dự án (kể cả giai đoạn, mốc). `mineUserId` có giá trị thì chỉ việc người đó phụ trách hoặc cùng làm. */
  workItems(tenantId: string, projectIds: readonly string[], mineUserId?: string): Promise<RcRows<RcWorkItem>>;
  members(tenantId: string, projectIds: readonly string[]): Promise<readonly RcMember[]>;
  progressReports(
    tenantId: string,
    query: { readonly projectIds: readonly string[]; readonly fromDay: Day; readonly toDay: Day; readonly timezone: string; readonly userId?: string; readonly limit: number },
  ): Promise<RcRows<RcProgressReport>>;
  contracts(tenantId: string, projectIds: readonly string[]): Promise<readonly RcContract[]>;
  documentStats(tenantId: string, projectIds: readonly string[]): Promise<readonly RcDocumentStat[]>;
  procedureRefs(tenantId: string, projectIds: readonly string[], limit: number): Promise<RcRows<RcProcedureRef>>;
  relatedObjects(tenantId: string, projectIds: readonly string[], limit: number): Promise<RcRows<RcRelatedObject>>;
  activity(tenantId: string, projectIds: readonly string[], limit: number): Promise<readonly RcActivity[]>;
  /** Việc giao lẻ (ngoài dự án) giao cho người này, đang mở hoặc xong gần đây. */
  standaloneTasks(tenantId: string, userId: string): Promise<readonly RcStandaloneTask[]>;
}

/* ------------------------------------------------------------------ module khác (qua API, dưới danh nghĩa người xem) */

export interface ProjectExtrasViewer {
  readonly tenantId: string;
  readonly userId: string;
  readonly accessToken: string;
}

export interface ProjectVoucherLine {
  readonly kind: 'RECEIPT' | 'PAYMENT';
  readonly code: string;
  readonly date: Day;
  readonly content: string;
  readonly status: string;
  readonly amount: number;
}

/** Thu chi hạch toán cho dự án, đọc từ module Tài chính. */
export interface ProjectVoucherSummary {
  readonly received: number;
  readonly paid: number;
  readonly pendingReceived: number;
  readonly pendingPaid: number;
  readonly vouchers: readonly ProjectVoucherLine[];
}

export interface ProjectMaterialIssue {
  readonly code: string;
  readonly date: Day;
  readonly status: string;
  readonly warehouse: string;
  readonly lines: readonly {
    readonly materialCode: string;
    readonly materialName: string;
    readonly unit: string;
    readonly quantity: number;
    /** Thành tiền theo giá vốn; vắng khi người xem không được xem giá vốn. */
    readonly amount: number | null;
  }[];
}

export type ExtrasFailure = 'unavailable' | 'forbidden' | 'unreachable';

export interface ExtrasResult<T> {
  readonly byProject: ReadonlyMap<string, T>;
  /** Lý do không đọc được (module chưa bật, không có quyền, không trả lời); vắng là đọc thành công. */
  readonly failure?: ExtrasFailure;
  /** Có dự án bị bỏ vì vượt trần số lần gọi. */
  readonly skipped?: number;
}

/** Đọc phần thu chi (Tài chính) và vật tư xuất kho (Kho) của dự án qua API công khai của các module đó, theo quyền người xem. */
export interface ProjectExtrasReader {
  vouchers(viewer: ProjectExtrasViewer, projectIds: readonly string[]): Promise<ExtrasResult<ProjectVoucherSummary>>;
  materialIssues(viewer: ProjectExtrasViewer, projectIds: readonly string[]): Promise<ExtrasResult<readonly ProjectMaterialIssue[]>>;
}

/** Bộ dựng tệp (Excel, PDF, CSV) từ tài liệu báo cáo; tiêm từ composition root để tầng application không phụ thuộc thư viện xuất. */
export interface ReportRenderers {
  readonly xlsx: (doc: import('@enterprise-platform/contracts-workspace').ReportDocument) => Promise<Buffer>;
  readonly pdf: (doc: import('@enterprise-platform/contracts-workspace').ReportDocument) => Promise<Buffer>;
  readonly docx: (doc: import('@enterprise-platform/contracts-workspace').ReportDocument) => Promise<Buffer>;
  readonly csv: (doc: import('@enterprise-platform/contracts-workspace').ReportDocument) => Promise<Buffer> | Buffer;
}
