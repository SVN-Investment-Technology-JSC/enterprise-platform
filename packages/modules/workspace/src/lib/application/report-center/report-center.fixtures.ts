import type { ReportCenterKey } from '@enterprise-platform/contracts-workspace';
import type { FinanceInputs } from '../../domain/finance.rules.js';
import type {
  ExtrasResult,
  ProjectMaterialIssue,
  ProjectVoucherSummary,
  RcActivity,
  RcContract,
  RcDocumentStat,
  RcMember,
  RcProcedureRef,
  RcProgressReport,
  RcProject,
  RcRelatedObject,
  RcStandaloneTask,
  RcWorkItem,
} from './report-center.port.js';
import type { ParsedParams, ReportContext, ReportData, ReportPerson } from './report-context.js';

/**
 * Dữ liệu GIẢ LẬP dựng theo hình dạng của tenant demo (công ty thí nghiệm, kiểm định, cơ khí: 8 dự án, hợp đồng 21,1 tỷ, đã thu 8,33 tỷ)
 * cho kiểm thử và để sinh tệp mẫu. Không đọc dữ liệu thật nào. Xác định (không ngẫu nhiên) để kiểm thử ổn định.
 */

export const TODAY = '2026-12-06';
export const COMPANY = 'Công ty TNHH Kỹ thuật Thí nghiệm An Phát';

const PEOPLE_SEED: readonly [string, string, string, string][] = [
  ['u-minh', 'Lê Quang Minh', 'u-ptn', 'Trưởng phòng Thí nghiệm'],
  ['u-ha', 'Phạm Thu Hà', 'u-ptn', 'Phó phòng Thí nghiệm'],
  ['u-anh', 'Vũ Đức Anh', 'u-ptn', 'Thí nghiệm viên'],
  ['u-ngoc', 'Đỗ Thị Ngọc', 'u-ptn', 'Thí nghiệm viên'],
  ['u-tuan', 'Hoàng Minh Tuấn', 'u-ptn', 'Thí nghiệm viên'],
  ['u-thang', 'Đặng Văn Thắng', 'u-kdht', 'Trưởng phòng Kiểm định'],
  ['u-phuoc', 'Nguyễn Hữu Phước', 'u-kdht', 'Kiểm định viên chính'],
  ['u-khoa', 'Trịnh Văn Khoa', 'u-kdht', 'Kiểm định viên'],
  ['u-son', 'Lý Thanh Sơn', 'u-kdht', 'Kiểm định viên'],
  ['u-cuong', 'Vũ Văn Cường', 'u-xck', 'Quản đốc xưởng'],
  ['u-dung', 'Tạ Văn Dũng', 'u-xck', 'Tổ trưởng gia công'],
  ['u-tam', 'Nguyễn Văn Tâm', 'u-xck', 'Thợ cơ khí'],
  ['u-quy', 'Trần Văn Quý', 'u-xck', 'Thợ cơ khí'],
  ['u-kien', 'Lương Văn Kiên', 'u-khkt', 'Kỹ sư'],
  ['u-huong', 'Cao Thị Thu Hương', 'u-khkt', 'Trưởng phòng Kế hoạch - Kỹ thuật'],
];
const UNITS: readonly [string, string][] = [
  ['u-ptn', 'Phòng Thí nghiệm'],
  ['u-kdht', 'Phòng Kiểm định hiện trường'],
  ['u-xck', 'Xưởng Cơ khí'],
  ['u-khkt', 'Phòng Kế hoạch - Kỹ thuật'],
];

export const ALL_PEOPLE = new Map<string, ReportPerson>(
  PEOPLE_SEED.map(([id, name, unit, position]) => [
    id,
    { name, unitNames: [UNITS.find(([unitId]) => unitId === unit)?.[1] ?? ''], positionName: position, orgNodeIds: [unit, `pos-${id}`] },
  ]),
);
export const ORG_UNITS = new Map<string, string>([['unit-root', COMPANY], ...UNITS]);

interface ProjectSeed {
  readonly n: number;
  readonly name: string;
  readonly customer: string;
  readonly type: string;
  readonly owner: string;
  readonly unit: string;
  readonly team: readonly string[];
  readonly signed: string;
  readonly start: string;
  readonly end: string;
  readonly value: number;
  readonly collected: number;
  readonly status: 'planning' | 'active' | 'completed';
  readonly progress: number;
  readonly budget: number;
  readonly cost: number;
}

const SEEDS: readonly ProjectSeed[] = [
  { n: 1, name: 'Thí nghiệm vật liệu gói thầu cầu đường Quốc lộ 10', customer: 'Công ty CP Xây dựng Cầu đường Thăng Hải', type: 'Thí nghiệm', owner: 'u-minh', unit: 'u-ptn', team: ['u-ha', 'u-anh', 'u-ngoc', 'u-tuan', 'u-kien'], signed: '2026-01-20', start: '2026-02-02', end: '2026-12-31', value: 2_400_000_000, collected: 1_200_000_000, status: 'active', progress: 57, budget: 1_800_000_000, cost: 639_000_000 },
  { n: 2, name: 'Kiểm định cầu trục và thiết bị nâng nhà máy thép', customer: 'Công ty CP Thép Đại Phong', type: 'Kiểm định', owner: 'u-thang', unit: 'u-kdht', team: ['u-phuoc', 'u-khoa', 'u-son', 'u-kien'], signed: '2026-02-20', start: '2026-03-02', end: '2026-09-30', value: 1_650_000_000, collected: 1_650_000_000, status: 'completed', progress: 100, budget: 1_100_000_000, cost: 905_000_000 },
  { n: 3, name: 'Gia công kết cấu thép nhà xưởng giai đoạn 1', customer: 'Công ty TNHH Cơ khí Kết cấu Phú Lâm', type: 'Cơ khí chế tạo', owner: 'u-cuong', unit: 'u-xck', team: ['u-dung', 'u-tam', 'u-quy', 'u-kien'], signed: '2026-02-02', start: '2026-02-16', end: '2027-03-31', value: 5_200_000_000, collected: 1_560_000_000, status: 'active', progress: 43, budget: 4_100_000_000, cost: 1_950_000_000 },
  { n: 4, name: 'Hiệu chuẩn thiết bị đo lường nhà máy xi măng', customer: 'Công ty CP Xi măng Sông Cầu', type: 'Hiệu chuẩn', owner: 'u-ha', unit: 'u-ptn', team: ['u-anh', 'u-ngoc', 'u-kien'], signed: '2026-03-25', start: '2026-04-06', end: '2026-10-30', value: 1_100_000_000, collected: 1_100_000_000, status: 'completed', progress: 100, budget: 700_000_000, cost: 566_000_000 },
  { n: 5, name: 'Kiểm định nồi hơi và bình chịu áp lực khu hóa chất', customer: 'Công ty CP Hóa chất Đông Hưng', type: 'Kiểm định', owner: 'u-phuoc', unit: 'u-kdht', team: ['u-khoa', 'u-son', 'u-kien'], signed: '2026-04-20', start: '2026-05-04', end: '2027-01-29', value: 2_300_000_000, collected: 690_000_000, status: 'active', progress: 41, budget: 1_500_000_000, cost: 702_000_000 },
  { n: 6, name: 'Thí nghiệm bê tông và cốt thép tòa nhà văn phòng 18 tầng', customer: 'Công ty CP Đầu tư Bất động sản Việt Tín', type: 'Thí nghiệm', owner: 'u-ha', unit: 'u-ptn', team: ['u-anh', 'u-tuan', 'u-ngoc', 'u-kien'], signed: '2026-05-18', start: '2026-06-01', end: '2027-02-26', value: 3_300_000_000, collected: 990_000_000, status: 'active', progress: 37, budget: 2_200_000_000, cost: 884_000_000 },
  { n: 7, name: 'Chế tạo bồn chứa inox cho dây chuyền thực phẩm', customer: 'Công ty TNHH Thực phẩm Hương Quê', type: 'Cơ khí chế tạo', owner: 'u-cuong', unit: 'u-xck', team: ['u-dung', 'u-tam', 'u-quy', 'u-kien'], signed: '2026-06-15', start: '2026-07-01', end: '2027-03-12', value: 3_800_000_000, collected: 1_140_000_000, status: 'active', progress: 36, budget: 2_600_000_000, cost: 912_000_000 },
  { n: 8, name: 'Kiểm định định kỳ hệ thống cẩu trục kho logistics phía Nam', customer: 'Công ty TNHH Logistics Bắc Nam Việt', type: 'Kiểm định', owner: 'u-thang', unit: 'u-kdht', team: ['u-phuoc', 'u-khoa', 'u-kien'], signed: '2026-11-25', start: '2027-01-11', end: '2027-06-30', value: 1_350_000_000, collected: 0, status: 'planning', progress: 0, budget: 900_000_000, cost: 0 },
];

const code = (n: number) => `DA-2026-${String(n).padStart(3, '0')}`;
const pid = (n: number) => `p-${n}`;
const dayMs = 86_400_000;
const addDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * dayMs).toISOString().slice(0, 10);
/** Lùi về ngày làm việc gần nhất (thứ Hai đến thứ Sáu). */
const workday = (day: string): string => {
  const weekday = (Math.floor(Date.parse(`${day}T00:00:00Z`) / dayMs) + 3) % 7;
  return weekday === 5 ? addDay(day, -1) : weekday === 6 ? addDay(day, -2) : day;
};
const diff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / dayMs);

const PHASES = ['Chuẩn bị và khảo sát', 'Triển khai chính', 'Hoàn thiện và kiểm tra', 'Báo cáo, nghiệm thu'];
const TASKS: readonly (readonly string[])[] = [
  ['Khảo sát hiện trường', 'Lập đề cương và kế hoạch', 'Chuẩn bị thiết bị, dụng cụ', 'Họp khởi động với khách hàng'],
  ['Thực hiện đợt 1', 'Thực hiện đợt 2', 'Xử lý số liệu đợt 1', 'Kiểm tra chéo kết quả', 'Thực hiện đợt 3', 'Xử lý số liệu đợt 2'],
  ['Rà soát hồ sơ kỹ thuật', 'Khắc phục tồn tại', 'Kiểm tra chất lượng nội bộ', 'Lập biên bản hiện trường'],
  ['Lập báo cáo kết quả', 'Trình duyệt báo cáo', 'Bàn giao hồ sơ cho khách hàng', 'Nghiệm thu và thanh lý'],
];

export interface Fixture {
  readonly projects: RcProject[];
  readonly items: RcWorkItem[];
  readonly members: RcMember[];
  readonly contracts: RcContract[];
  readonly finance: Map<string, FinanceInputs>;
  readonly vouchers: Map<string, ProjectVoucherSummary>;
  readonly issues: Map<string, ProjectMaterialIssue[]>;
  readonly documents: RcDocumentStat[];
  readonly procedureRefs: RcProcedureRef[];
  readonly relatedObjects: RcRelatedObject[];
  readonly activity: RcActivity[];
  readonly progress: RcProgressReport[];
  readonly standalone: RcStandaloneTask[];
}

export function buildFixture(today: string = TODAY): Fixture {
  const projects: RcProject[] = [];
  const items: RcWorkItem[] = [];
  const members: RcMember[] = [];
  const contracts: RcContract[] = [];
  const finance = new Map<string, FinanceInputs>();
  const vouchers = new Map<string, ProjectVoucherSummary>();
  const issues = new Map<string, ProjectMaterialIssue[]>();
  const documents: RcDocumentStat[] = [];
  const procedureRefs: RcProcedureRef[] = [];
  const relatedObjects: RcRelatedObject[] = [];
  const activity: RcActivity[] = [];
  const progress: RcProgressReport[] = [];

  for (const seed of SEEDS) {
    const id = pid(seed.n);
    projects.push({
      id,
      code: code(seed.n),
      name: seed.name,
      description: `Dự án ${seed.type.toLowerCase()} cho ${seed.customer}. Thực hiện theo hợp đồng đã ký ngày ${seed.signed.split('-').reverse().join('/')}.`,
      status: seed.status,
      projectType: seed.type,
      orgUnitId: seed.unit,
      customerId: `c-${seed.n}`,
      customerName: seed.customer,
      ownerUserId: seed.owner,
      startDate: seed.start,
      endDate: seed.end,
      progressPercent: seed.progress,
      contractValue: seed.value,
      budget: seed.budget,
      createdAt: `${seed.signed}T03:00:00.000Z`,
      archivedAt: seed.status === 'completed' ? `${seed.end}T03:00:00.000Z` : null,
    });
    members.push({ projectId: id, userId: seed.owner, role: 'owner' });
    seed.team.forEach((userId, index) => members.push({ projectId: id, userId, role: index === 0 ? 'manager' : 'member' }));
    contracts.push({ projectId: id, code: `HĐ-2026-${String(seed.n).padStart(3, '0')}`, name: `Hợp đồng ${seed.name}`, status: seed.status === 'completed' ? 'completed' : 'active', value: seed.value, signedDate: seed.signed });

    const span = Math.max(1, diff(seed.start, seed.end));
    const phaseLen = Math.floor(span / PHASES.length);
    const completedShare = seed.progress / 100;
    PHASES.forEach((phaseName, pIndex) => {
      const phaseStart = addDay(seed.start, pIndex * phaseLen);
      const phaseEnd = addDay(seed.start, pIndex === PHASES.length - 1 ? span : (pIndex + 1) * phaseLen - 1);
      const phaseId = `${id}-ph${pIndex + 1}`;
      const tasks = TASKS[pIndex] ?? [];
      const phaseShare = Math.min(1, Math.max(0, completedShare * PHASES.length - pIndex));
      const isPlanning = seed.status === 'planning';
      const phaseProgress = Math.round(phaseShare * 100);
      items.push({
        id: phaseId, projectId: id, parentId: null, code: `GD${pIndex + 1}`, title: phaseName, itemType: 'phase',
        status: isPlanning ? 'todo' : phaseProgress >= 100 ? 'done' : phaseProgress > 0 ? 'in_progress' : 'todo',
        priority: 'normal', assigneeUserId: seed.owner, participantIds: [], plannedStart: phaseStart, plannedEnd: phaseEnd,
        actualStart: phaseProgress > 0 ? phaseStart : null, actualEnd: phaseProgress >= 100 ? phaseEnd : null,
        progressPercent: phaseProgress, estimateHours: null, estimatedCost: null, actualCost: 0, updatedAt: `${today}T01:00:00.000Z`,
      });
      const taskSpan = Math.max(2, Math.floor((diff(phaseStart, phaseEnd) + 1) / tasks.length));
      tasks.forEach((title, tIndex) => {
        const start = addDay(phaseStart, tIndex * taskSpan);
        const end = addDay(start, taskSpan - 1);
        const doneBoundary = phaseShare * tasks.length;
        const done = tIndex + 1 <= Math.floor(doneBoundary + 0.001);
        const active = !done && tIndex < doneBoundary + 1 && !isPlanning && phaseShare > 0;
        const assignee = [seed.owner, ...seed.team][(tIndex + pIndex + seed.n) % (seed.team.length + 1)] as string;
        const lateOpen = !done && end < today;
        const status = isPlanning ? 'todo' : done ? 'done' : lateOpen && (tIndex + seed.n) % 4 === 0 ? 'blocked' : active ? (tIndex % 3 === 1 ? 'review' : 'in_progress') : lateOpen ? 'in_progress' : 'todo';
        const taskId = `${phaseId}-t${tIndex + 1}`;
        items.push({
          id: taskId, projectId: id, parentId: phaseId, code: `CV${pIndex + 1}.${tIndex + 1}`, title: `${title}`, itemType: tIndex === tasks.length - 1 && pIndex === 3 ? 'milestone' : 'task',
          status, priority: lateOpen ? 'high' : tIndex % 5 === 0 ? 'urgent' : tIndex % 2 === 0 ? 'normal' : 'low',
          assigneeUserId: assignee, participantIds: [], plannedStart: start, plannedEnd: end,
          actualStart: done || active ? start : null, actualEnd: done ? end : null,
          progressPercent: done ? 100 : status === 'in_progress' ? 55 : status === 'review' ? 90 : status === 'blocked' ? 30 : 0,
          estimateHours: 8 * (2 + ((tIndex + seed.n) % 5)), estimatedCost: 12_000_000 * (1 + ((tIndex + pIndex) % 4)),
          actualCost: done ? 11_000_000 * (1 + ((tIndex + pIndex) % 4)) : status === 'in_progress' ? 4_000_000 : 0,
          updatedAt: `${done ? end : today}T02:00:00.000Z`,
        });
        if (done && (tIndex + seed.n) % 2 === 0) {
          progress.push({
            id: `${taskId}-r1`, workItemId: taskId, workItemCode: `CV${pIndex + 1}.${tIndex + 1}`, workItemTitle: title, projectId: id, projectCode: code(seed.n), projectName: seed.name,
            reportedOn: end, reportedBy: assignee, percent: 100, description: `Hoàn thành ${title.toLowerCase()}, đã bàn giao kết quả cho trưởng nhóm.`, createdAt: `${end}T09:00:00.000Z`,
          });
        }
        if (!done && (status === 'in_progress' || status === 'review' || status === 'blocked')) {
          progress.push({
            id: `${taskId}-r2`, workItemId: taskId, workItemCode: `CV${pIndex + 1}.${tIndex + 1}`, workItemTitle: title, projectId: id, projectCode: code(seed.n), projectName: seed.name,
            reportedOn: workday(addDay(today, -((tIndex * 3 + seed.n) % 20) - 1)), reportedBy: assignee, percent: 55, description: 'Đã xong phần lấy mẫu và đo đạc tại hiện trường, đang xử lý số liệu.', createdAt: `${today}T09:00:00.000Z`,
          });
        }
      });
    });

    const forecast = Math.round(seed.cost * 1.18);
    finance.set(id, { contractValue: seed.value, budget: seed.budget, committedCost: Math.round(seed.cost * 0.06), forecastCostOverride: null, actualCost: seed.cost, remainingEstimate: forecast - seed.cost });
    vouchers.set(id, {
      received: seed.collected,
      paid: seed.cost,
      pendingReceived: seed.status === 'active' && seed.n % 2 === 1 ? Math.round(seed.value * 0.1) : 0,
      pendingPaid: 0,
      vouchers: seed.collected > 0
        ? [
            { kind: 'RECEIPT', code: `PT${seed.n}-01`, date: addDay(seed.signed, 12), content: `Thu đợt 1 theo hợp đồng ${seed.name}`, status: 'APPROVED', amount: Math.round(seed.collected / (seed.collected === seed.value ? 3 : 1)) },
            ...(seed.collected === seed.value ? ([{ kind: 'RECEIPT', code: `PT${seed.n}-02`, date: addDay(seed.end, -30), content: 'Thu đợt 2 theo nghiệm thu', status: 'APPROVED', amount: Math.round(seed.collected / 3) }, { kind: 'RECEIPT', code: `PT${seed.n}-03`, date: addDay(seed.end, 5), content: 'Thu đợt cuối, thanh lý hợp đồng', status: 'APPROVED', amount: seed.collected - 2 * Math.round(seed.collected / 3) }] as const) : []),
            { kind: 'PAYMENT', code: `PC${seed.n}-01`, date: addDay(seed.start, 40), content: 'Thanh toán vật tư và thuê ngoài đợt 1', status: 'APPROVED', amount: Math.round(seed.cost / 2) },
          ]
        : [],
    });
    if (seed.status !== 'planning') {
      issues.set(id, [
        { code: `PX-26-${seed.n}01`, date: addDay(seed.start, 20), status: 'POSTED', warehouse: 'KHO-CHINH', lines: [{ materialCode: 'VT-001', materialName: 'Găng tay bảo hộ chống cắt', unit: 'Đôi', quantity: 24, amount: 2_160_000 }, { materialCode: 'VT-014', materialName: 'Khuôn đúc mẫu bê tông 150x150x150', unit: 'Bộ', quantity: 6, amount: 7_800_000 }] },
        { code: `PX-26-${seed.n}02`, date: addDay(seed.start, 75), status: 'POSTED', warehouse: 'KHO-XUONG', lines: [{ materialCode: 'VT-001', materialName: 'Găng tay bảo hộ chống cắt', unit: 'Đôi', quantity: 12, amount: 1_080_000 }, { materialCode: 'VT-030', materialName: 'Thép tấm CT3 dày 10mm', unit: 'Tấm', quantity: 8, amount: 36_800_000 }] },
      ]);
    }
    documents.push({ projectId: id, count: 4 + seed.n * 3, latestAt: `${addDay(today, -seed.n)}T03:00:00.000Z` });
    procedureRefs.push(
      { projectId: id, entityType: 'project', code: `QT-MUA-VT-${seed.n}01`, label: 'Đề nghị mua vật tư cho dự án', status: 'completed', createdAt: `${addDay(seed.start, 10)}T03:00:00.000Z` },
      { projectId: id, entityType: 'work_item', code: `QT-THANH-TOAN-${seed.n}02`, label: 'Thanh toán nhà thầu phụ đợt 2', status: seed.n % 3 === 0 ? 'rejected' : 'running', createdAt: `${addDay(today, -9)}T03:00:00.000Z` },
    );
    relatedObjects.push({ projectId: id, kind: 'crm.contract', kindLabel: 'Hợp đồng bán hàng', moduleLabel: 'Bán hàng', code: `HD-BH-${seed.n}`, label: `HD-BH-${seed.n} · ${seed.customer}`, status: 'Đang hiệu lực', createdAt: `${seed.signed}T03:00:00.000Z` });
    activity.push(
      { projectId: id, at: `${today}T01:30:00.000Z`, userId: seed.owner, kind: 'progress', workItemCode: 'CV2.1', workItemTitle: 'Thực hiện đợt 1', text: '55|Đã xong phần lấy mẫu hiện trường.' },
      { projectId: id, at: `${addDay(today, -2)}T04:30:00.000Z`, userId: seed.team[0] ?? seed.owner, kind: 'status', workItemCode: 'CV2.2', workItemTitle: 'Thực hiện đợt 2', text: 'todo>in_progress' },
    );
  }

  const standalone: RcStandaloneTask[] = [
    { id: 's1', code: 'VL-0007', title: 'Chuẩn bị hồ sơ năng lực thí nghiệm gửi khách hàng mới', status: 'in_progress', priority: 'high', dueDate: addDay(today, 3), plannedStart: addDay(today, -4), progressPercent: 40, assigneeUserId: 'u-ha' },
    { id: 's2', code: 'VL-0009', title: 'Cập nhật quy trình hiệu chuẩn nội bộ', status: 'todo', priority: 'normal', dueDate: addDay(today, -2), plannedStart: null, progressPercent: 0, assigneeUserId: 'u-ha' },
  ];
  return { projects, items, members, contracts, finance, vouchers, issues, documents, procedureRefs, relatedObjects, activity, progress, standalone };
}

export interface ContextOptions {
  readonly userId?: string;
  readonly level?: ReportContext['level'];
  readonly params?: Partial<ParsedParams>;
  readonly from?: string;
  readonly to?: string;
  readonly hasPeriod?: boolean;
  /** Dự án nào người xem được xem tiền; mặc định mọi dự án. */
  readonly moneyFor?: 'all' | readonly string[];
  readonly vouchers?: 'ok' | 'forbidden' | 'unavailable' | 'none';
  readonly issues?: 'ok' | 'forbidden' | 'none';
  readonly projectIds?: readonly string[];
  /** Số dòng tối đa của Danh sách công việc; mặc định như màn hình. */
  readonly itemListLimit?: number;
}

/** Dựng ngữ cảnh báo cáo từ dữ liệu giả lập, như `ReportCenterService.build` làm từ CSDL. */
export function fixtureContext(key: ReportCenterKey, options: ContextOptions = {}): ReportContext {
  const fixture = buildFixture();
  const userId = options.userId ?? 'u-ha';
  const level = options.level ?? 'tenant';
  const scoped = options.projectIds ? new Set(options.projectIds) : undefined;
  const moneySet = options.moneyFor === undefined || options.moneyFor === 'all' ? undefined : new Set(options.moneyFor);
  const moneyVisible = (projectId: string) => (moneySet ? moneySet.has(projectId) : true);
  const projects = fixture.projects.filter((project) => !scoped || scoped.has(project.id)).map((project) => (moneyVisible(project.id) ? project : { ...project, contractValue: null, budget: null }));
  const ids = new Set(projects.map((project) => project.id));
  const mine = (item: RcWorkItem) => item.assigneeUserId === userId || item.participantIds.includes(userId);
  const staff = key === 'my-tasks' || key === 'my-workload';
  const vouchersMode = options.vouchers ?? 'ok';
  const issuesMode = options.issues ?? 'ok';
  const extras = <T>(map: Map<string, T>, mode: 'ok' | 'forbidden' | 'unavailable' | 'none'): ExtrasResult<T> | undefined =>
    mode === 'none' ? undefined : mode === 'ok' ? { byProject: new Map([...map].filter(([id]) => ids.has(id) && moneyVisible(id))) } : { byProject: new Map(), failure: mode };
  const data: ReportData = {
    projects,
    items: fixture.items.filter((item) => ids.has(item.projectId) && (!staff || mine(item))),
    itemsTruncated: false,
    members: fixture.members.filter((member) => ids.has(member.projectId)),
    progress: fixture.progress.filter((row) => ids.has(row.projectId) && row.reportedBy === userId && row.reportedOn >= (options.from ?? '2026-11-01') && row.reportedOn <= (options.to ?? '2026-12-31')),
    progressTruncated: false,
    contracts: fixture.contracts.filter((contract) => ids.has(contract.projectId) && moneyVisible(contract.projectId)),
    finance: new Map([...fixture.finance].filter(([id]) => ids.has(id) && moneyVisible(id))),
    ...(extras(fixture.vouchers, vouchersMode) ? { vouchers: extras(fixture.vouchers, vouchersMode) as ExtrasResult<ProjectVoucherSummary> } : {}),
    ...(issuesMode === 'none'
      ? {}
      : { issues: issuesMode === 'ok' ? ({ byProject: new Map([...fixture.issues].filter(([id]) => ids.has(id))) } as ExtrasResult<readonly ProjectMaterialIssue[]>) : ({ byProject: new Map(), failure: 'forbidden' } as ExtrasResult<readonly ProjectMaterialIssue[]>) }),
    documents: fixture.documents.filter((doc) => ids.has(doc.projectId)),
    procedureRefs: fixture.procedureRefs.filter((ref) => ids.has(ref.projectId)),
    relatedObjects: fixture.relatedObjects.filter((entry) => ids.has(entry.projectId)),
    activity: fixture.activity.filter((entry) => ids.has(entry.projectId)),
    standalone: fixture.standalone.filter((task) => task.assigneeUserId === userId),
  };
  const audience = key === 'my-tasks' || key === 'my-progress-log' || key === 'my-workload' ? 'staff' : ['project-detail', 'member-progress', 'overdue-upcoming', 'by-department', 'budget-cost'].includes(key) ? 'manager' : 'executive';
  return {
    key,
    audience,
    tz: 'Asia/Ho_Chi_Minh',
    today: TODAY,
    from: options.from ?? '2026-11-01',
    to: options.to ?? (key === 'revenue-collection' ? '2026-12-31' : '2026-11-30'),
    hasPeriod: options.hasPeriod ?? false,
    params: { projectIds: [], unitIds: [], statuses: [], taskStatuses: [], groups: [], customerIds: [], granularity: 'month', ...options.params },
    itemListLimit: options.itemListLimit ?? 40,
    level,
    userId,
    userName: ALL_PEOPLE.get(userId)?.name ?? 'Người xuất',
    company: COMPANY,
    generatedAt: '2026-12-06T08:30:00.000Z',
    people: ALL_PEOPLE,
    orgUnits: ORG_UNITS,
    unitSet: new Set(options.params?.unitIds ?? []),
    labels: {
      workItem: new Map([['todo', 'Chưa làm'], ['in_progress', 'Đang làm'], ['blocked', 'Vướng mắc'], ['review', 'Chờ duyệt'], ['done', 'Hoàn thành'], ['cancelled', 'Đã huỷ']]),
      project: new Map([['planning', 'Lập kế hoạch'], ['active', 'Đang chạy'], ['on_hold', 'Tạm dừng'], ['completed', 'Hoàn thành'], ['cancelled', 'Đã huỷ']]),
      priority: new Map([['low', 'Thấp'], ['normal', 'Bình thường'], ['high', 'Cao'], ['urgent', 'Khẩn']]),
    },
    data,
    moneyVisible: (projectId) => ids.has(projectId) && moneyVisible(projectId),
    notices: [],
    filters: [],
  };
}
