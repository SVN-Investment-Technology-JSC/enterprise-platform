import type { ReportBlock, ReportDocument, ReportTone } from '@enterprise-platform/contracts-workspace';
import type { RcProject } from './report-center.port.js';
import {
  NO_CUSTOMER_LABEL,
  NO_TYPE_LABEL,
  NO_UNIT_LABEL,
  dayText,
  documentOf,
  groupBy,
  percentOf,
  personName,
  projectStatusLabel,
  statsByProject,
  unitName,
  type ReportContext,
} from './report-context.js';
import {
  HEALTH_LABELS,
  healthOf,
  itemStats,
  moneyOf,
  periodSlots,
  progressTone,
  projectTone,
  type Health,
  type MoneyFigures,
} from './report-metrics.js';

/** Một dòng tổng hợp cho mỗi dự án: tiến độ, sức khoẻ, tiền (nếu người xem được xem). */
interface ProjectLine {
  readonly project: RcProject;
  readonly stats: ReturnType<typeof itemStats>;
  readonly health: Health;
  readonly money: MoneyFigures | undefined;
  readonly progress: number;
}

function projectLines(ctx: ReportContext): ProjectLine[] {
  const stats = statsByProject(ctx.data.items, ctx.today);
  const empty = itemStats([], ctx.today);
  const voucherKnown = ctx.data.vouchers !== undefined && ctx.data.vouchers.failure === undefined;
  return ctx.data.projects.map((project) => {
    const s = stats.get(project.id) ?? empty;
    const inputs = ctx.moneyVisible(project.id) ? ctx.data.finance.get(project.id) : undefined;
    const collected = voucherKnown ? (ctx.data.vouchers?.byProject.get(project.id)?.received ?? 0) : null;
    const money = inputs ? moneyOf(inputs, collected) : undefined;
    const health = healthOf({ project, stats: s, today: ctx.today, ...(money ? { forecastCost: money.forecastCost, actualCost: money.actualCost } : {}) });
    return { project, stats: s, health, money, progress: project.status === 'completed' ? 100 : project.progressPercent };
  });
}

const sumOf = <T>(rows: readonly T[], pick: (row: T) => number | null | undefined): number => rows.reduce((total, row) => total + (pick(row) ?? 0), 0);

function noteVoucherAvailability(ctx: ReportContext): void {
  const result = ctx.data.vouchers;
  if (!result) return;
  if (result.failure === 'forbidden') ctx.notices.push('Số đã thu và công nợ không hiển thị vì bạn chưa có quyền xem phiếu thu chi ở module Tài chính.');
  else if (result.failure) ctx.notices.push('Số đã thu và công nợ không có trong báo cáo vì module Tài chính chưa bật hoặc chưa trả lời.');
  else if (result.skipped && result.skipped > 0) ctx.notices.push(`Số đã thu chỉ lấy cho ${ctx.data.projects.length - result.skipped} dự án đầu (giới hạn số lần đọc Tài chính); ${result.skipped} dự án còn lại chưa có số đã thu.`);
}

/* ------------------------------------------------------------------ 9. Tổng quan danh mục dự án */

export function buildPortfolio(ctx: ReportContext): ReportDocument {
  const lines = projectLines(ctx);
  const projects = ctx.data.projects;
  noteVoucherAvailability(ctx);
  const moneyLines = lines.filter((line) => line.money);
  const showMoney = moneyLines.length > 0;
  const collectedKnown = moneyLines.some((line) => line.money?.collected !== null && line.money?.collected !== undefined);
  const contractTotal = sumOf(moneyLines, (line) => line.money?.contractValue);
  const collectedTotal = sumOf(moneyLines, (line) => line.money?.collected);
  const receivableTotal = sumOf(moneyLines, (line) => line.money?.receivable);
  const costTotal = sumOf(moneyLines, (line) => line.money?.actualCost);
  const profitTotal = sumOf(moneyLines, (line) => line.money?.profit);
  const active = lines.filter((line) => line.project.status !== 'planning' && line.project.status !== 'cancelled');
  const averageProgress = active.length > 0 ? Math.round(active.reduce((sum, line) => sum + line.progress, 0) / active.length) : 0;
  const risky = lines.filter((line) => line.health.state === 'bad' || line.health.state === 'warn');

  const count = (status: string) => projects.filter((project) => project.status === status).length;
  const kpis: Extract<ReportBlock, { type: 'kpis' }>['items'][number][] = [
    { label: 'Tổng số dự án', value: projects.length, format: 'number' },
    { label: 'Đang chạy', value: count('active'), format: 'number', tone: 'info', hint: `${count('on_hold')} tạm dừng · ${count('planning')} lập kế hoạch` },
    { label: 'Đã hoàn thành', value: count('completed'), format: 'number', tone: 'good' },
    { label: 'Tiến độ trung bình', value: averageProgress, format: 'percent', hint: 'Dự án đã bắt đầu' },
    { label: 'Dự án chậm hoặc rủi ro', value: risky.length, format: 'number', tone: risky.length > 0 ? 'warn' : 'good', hint: `${lines.filter((line) => line.health.state === 'bad').length} ở mức nguy cơ` },
  ];
  if (showMoney) {
    kpis.push(
      { label: 'Tổng giá trị hợp đồng', value: contractTotal, format: 'money' },
      ...(collectedKnown
        ? [
            { label: 'Đã thu', value: collectedTotal, format: 'money' as const, tone: 'good' as const, hint: contractTotal ? `${percentOf(collectedTotal, contractTotal)}% giá trị hợp đồng` : undefined },
            { label: 'Công nợ phải thu', value: receivableTotal, format: 'money' as const, tone: receivableTotal > 0 ? ('warn' as const) : ('good' as const) },
          ]
        : []),
      { label: 'Chi phí thực tế', value: costTotal, format: 'money' },
      { label: 'Lãi gộp ước tính', value: profitTotal, format: 'money', tone: profitTotal < 0 ? 'bad' : 'good', hint: contractTotal ? `Biên ${percentOf(profitTotal, contractTotal)}%` : undefined },
    );
  }
  const blocks: ReportBlock[] = [{ type: 'kpis', title: 'Chỉ số danh mục dự án', items: kpis }];

  const statusKeys = [...ctx.labels.project.keys()].filter((key) => projects.some((project) => project.status === key));
  if (projects.length > 0) {
    blocks.push({ type: 'chart', title: 'Dự án theo trạng thái', kind: 'pie', labels: statusKeys.map((key) => projectStatusLabel(ctx, key)), series: [{ name: 'Số dự án', values: statusKeys.map(count), pointTones: statusKeys.map(projectTone) }] });
    const byType = groupBy(projects, (project) => project.projectType || NO_TYPE_LABEL);
    blocks.push({
      type: 'chart',
      title: 'Dự án theo phân loại',
      kind: 'hbar',
      labels: [...byType.keys()],
      series: [{ name: 'Số dự án', values: [...byType.values()].map((list) => list.length) }],
    });
    blocks.push({
      type: 'chart',
      title: 'Dự án theo sức khoẻ',
      kind: 'pie',
      labels: (['good', 'warn', 'bad', 'muted'] as const).map((state) => HEALTH_LABELS[state]),
      series: [{ name: 'Số dự án', values: (['good', 'warn', 'bad', 'muted'] as const).map((state) => lines.filter((line) => line.health.state === state).length), pointTones: ['good', 'warn', 'bad', 'muted'] }],
    });
  }
  if (showMoney) {
    const top = [...moneyLines].sort((a, b) => (b.money?.contractValue ?? 0) - (a.money?.contractValue ?? 0)).slice(0, 10);
    blocks.push({
      type: 'chart',
      title: 'Top dự án theo giá trị hợp đồng',
      kind: 'hbar',
      format: 'money',
      labels: top.map((line) => line.project.code),
      series: [
        { name: 'Giá trị hợp đồng', values: top.map((line) => line.money?.contractValue ?? 0) },
        ...(collectedKnown ? [{ name: 'Đã thu', tone: 'good' as const, values: top.map((line) => line.money?.collected ?? 0) }] : []),
      ],
    });
  }

  blocks.push({
    type: 'table',
    title: 'Danh mục dự án',
    columns: [
      { key: 'code', label: 'Mã dự án', width: 15 },
      { key: 'name', label: 'Tên dự án', width: 36, wrap: true },
      { key: 'customer', label: 'Khách hàng', width: 26, wrap: true },
      { key: 'status', label: 'Trạng thái', width: 14, align: 'center' },
      { key: 'owner', label: 'Phụ trách', width: 20 },
      { key: 'end', label: 'Kết thúc', format: 'date', width: 12 },
      { key: 'progress', label: 'Tiến độ', format: 'percent', width: 18, bar: true },
      { key: 'health', label: 'Sức khoẻ', width: 13, align: 'center' },
      ...(showMoney
        ? [
            { key: 'value', label: 'Giá trị hợp đồng (đ)', format: 'money' as const, width: 19 },
            ...(collectedKnown
              ? [
                  { key: 'collected', label: 'Đã thu (đ)', format: 'money' as const, width: 17 },
                  { key: 'receivable', label: 'Còn phải thu (đ)', format: 'money' as const, width: 17 },
                ]
              : []),
          ]
        : []),
    ],
    rows: lines.map((line) => ({
      code: line.project.code,
      name: line.project.name,
      customer: line.project.customerName ?? NO_CUSTOMER_LABEL,
      status: { v: projectStatusLabel(ctx, line.project.status), tone: projectTone(line.project.status) },
      owner: personName(ctx, line.project.ownerUserId),
      end: line.project.endDate,
      progress: line.progress,
      health: { v: line.health.label, tone: line.health.state },
      value: line.money?.contractValue ?? null,
      collected: line.money?.collected ?? null,
      receivable: line.money?.receivable ?? null,
    })),
    ...(projects.length > 0
      ? {
          totals: {
            code: 'Tổng',
            name: `${projects.length} dự án`,
            progress: averageProgress,
            value: showMoney ? contractTotal : null,
            collected: showMoney ? collectedTotal : null,
            receivable: showMoney ? receivableTotal : null,
          },
        }
      : {}),
    emptyText: 'Không có dự án nào trong phạm vi bạn được xem.',
  });
  blocks.push({
    type: 'table',
    title: 'Dự án chậm hoặc có rủi ro',
    columns: [
      { key: 'code', label: 'Mã dự án', width: 15 },
      { key: 'name', label: 'Tên dự án', width: 36, wrap: true },
      { key: 'owner', label: 'Phụ trách', width: 20 },
      { key: 'health', label: 'Mức độ', width: 13, align: 'center' },
      { key: 'progress', label: 'Tiến độ', format: 'percent', width: 18, bar: true },
      { key: 'reasons', label: 'Lý do', width: 60, wrap: true },
    ],
    rows: [...risky]
      .sort((a, b) => b.health.score - a.health.score)
      .map((line) => ({
        code: line.project.code,
        name: line.project.name,
        owner: personName(ctx, line.project.ownerUserId),
        health: { v: line.health.label, tone: line.health.state },
        progress: line.progress,
        reasons: line.health.reasons.join(' '),
      })),
    emptyText: 'Không có dự án nào chậm hoặc có rủi ro.',
  });
  if (showMoney) {
    const byCustomer = groupBy(moneyLines, (line) => line.project.customerName ?? NO_CUSTOMER_LABEL);
    blocks.push({
      type: 'table',
      title: 'Top khách hàng theo giá trị hợp đồng',
      columns: [
        { key: 'customer', label: 'Khách hàng', width: 44, wrap: true },
        { key: 'count', label: 'Số dự án', format: 'number', width: 10 },
        { key: 'value', label: 'Giá trị hợp đồng (đ)', format: 'money', width: 20 },
        ...(collectedKnown ? [{ key: 'collected', label: 'Đã thu (đ)', format: 'money' as const, width: 18 }, { key: 'receivable', label: 'Còn phải thu (đ)', format: 'money' as const, width: 18 }] : []),
      ],
      rows: [...byCustomer.entries()]
        .map(([customer, list]) => ({
          customer,
          count: list.length,
          value: sumOf(list, (line) => line.money?.contractValue),
          collected: sumOf(list, (line) => line.money?.collected),
          receivable: sumOf(list, (line) => line.money?.receivable),
        }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 15),
    });
  }
  return documentOf(ctx, {
    title: 'Tổng quan danh mục dự án',
    subtitle: `Tính đến ${dayText(ctx.today)}`,
    fileParts: ['TongQuanDanhMucDuAn', ctx.level === 'tenant' ? 'ToanCongTy' : 'PhamViXem'],
    orientation: 'landscape',
    period: false,
    blocks,
  });
}

/* ------------------------------------------------------------------ 10. Sức khoẻ dự án */

export function buildProjectHealth(ctx: ReportContext): ReportDocument {
  const lines = projectLines(ctx)
    .filter((line) => line.project.status !== 'cancelled')
    .sort((a, b) => b.health.score - a.health.score || a.project.code.localeCompare(b.project.code));
  const count = (state: Health['state']) => lines.filter((line) => line.health.state === state).length;
  const rated = lines.filter((line) => line.health.state !== 'muted');
  const blocks: ReportBlock[] = [
    {
      type: 'kpis',
      title: 'Sức khoẻ danh mục dự án',
      items: [
        { label: 'Tốt', value: count('good'), format: 'number', tone: 'good', hint: rated.length ? `${percentOf(count('good'), rated.length)}% dự án đã đánh giá` : undefined },
        { label: 'Cần chú ý', value: count('warn'), format: 'number', tone: 'warn' },
        { label: 'Nguy cơ', value: count('bad'), format: 'number', tone: count('bad') > 0 ? 'bad' : 'good' },
        { label: 'Chưa bắt đầu / tạm dừng', value: count('muted'), format: 'number', tone: 'muted' },
        { label: 'Tổng dự án', value: lines.length, format: 'number' },
      ],
    },
  ];
  if (lines.length > 0) {
    blocks.push({ type: 'chart', title: 'Phân bố sức khoẻ dự án', kind: 'pie', labels: (['good', 'warn', 'bad', 'muted'] as const).map((state) => HEALTH_LABELS[state]), series: [{ name: 'Số dự án', values: (['good', 'warn', 'bad', 'muted'] as const).map(count), pointTones: ['good', 'warn', 'bad', 'muted'] }] });
    const worst = lines.filter((line) => line.health.variance !== undefined).slice(0, 12);
    if (worst.length > 0) {
      blocks.push({
        type: 'chart',
        title: 'Tiến độ thực tế so với kế hoạch (12 dự án đáng lo nhất)',
        kind: 'bar',
        format: 'percent',
        labels: worst.map((line) => line.project.code),
        series: [
          { name: 'Thực tế', values: worst.map((line) => line.progress) },
          { name: 'Kế hoạch theo thời gian', tone: 'muted', values: worst.map((line) => line.health.planned ?? 0) },
        ],
      });
    }
  }
  const showBudget = lines.some((line) => line.money?.budget);
  blocks.push({
    type: 'table',
    title: 'Bảng xếp hạng sức khoẻ dự án (đáng lo nhất trước)',
    columns: [
      { key: 'rank', label: '#', format: 'number', width: 5 },
      { key: 'code', label: 'Mã dự án', width: 15 },
      { key: 'name', label: 'Tên dự án', width: 32, wrap: true },
      { key: 'owner', label: 'Phụ trách', width: 18 },
      { key: 'health', label: 'Sức khoẻ', width: 13, align: 'center' },
      { key: 'progress', label: 'Tiến độ thực tế', format: 'percent', width: 18, bar: true },
      { key: 'planned', label: 'Kế hoạch', format: 'percent', width: 10 },
      { key: 'variance', label: 'Lệch (điểm)', format: 'number', width: 11 },
      { key: 'open', label: 'Việc mở', format: 'number', width: 9 },
      { key: 'overdue', label: 'Quá hạn', format: 'number', width: 9 },
      ...(showBudget ? [{ key: 'budgetUsed', label: '% ngân sách đã chi', format: 'percent' as const, width: 13 }] : []),
      { key: 'reasons', label: 'Lý do', width: 46, wrap: true },
    ],
    rows: lines.map((line, index) => ({
      rank: index + 1,
      code: line.project.code,
      name: line.project.name,
      owner: personName(ctx, line.project.ownerUserId),
      health: { v: line.health.label, tone: line.health.state },
      progress: line.progress,
      planned: line.health.planned ?? null,
      variance: line.health.variance === undefined ? null : { v: line.health.variance, tone: progressTone(line.health.variance) },
      open: line.stats.open,
      overdue: line.stats.overdue > 0 ? { v: line.stats.overdue, tone: 'bad' as const } : 0,
      budgetUsed: line.money?.budget ? percentOf(line.money.actualCost, line.money.budget) : null,
      reasons: line.health.reasons.join(' '),
    })),
    emptyText: 'Không có dự án nào trong phạm vi bạn được xem.',
  });
  blocks.push({
    type: 'text',
    title: 'Cách đánh giá',
    text: [
      'Nguy cơ (đỏ): dự án đang chạy đã quá ngày kết thúc; hoặc chậm hơn kế hoạch từ 25 điểm trở lên; hoặc từ 30% việc đang mở (ít nhất 3 việc) bị quá hạn; hoặc chi phí dự kiến vượt ngân sách trên 10%.',
      'Cần chú ý (vàng): chậm hơn kế hoạch từ 10 điểm; hoặc có việc quá hạn; hoặc có việc vướng mắc; hoặc đã chi từ 90% ngân sách.',
      'Tốt (xanh): không rơi vào hai mức trên. Dự án hoàn thành luôn xanh; dự án lập kế hoạch hoặc đã huỷ không đánh giá.',
      'Kế hoạch theo thời gian = tỷ lệ thời gian đã trôi giữa ngày bắt đầu và ngày kết thúc của dự án; Lệch = tiến độ thực tế trừ kế hoạch (âm là chậm). Phần ngân sách chỉ tính với dự án bạn được xem tài chính.',
    ].join('\n'),
  });
  return documentOf(ctx, {
    title: 'Sức khoẻ dự án',
    subtitle: `Đánh giá xanh, vàng, đỏ · tính đến ${dayText(ctx.today)}`,
    fileParts: ['SucKhoeDuAn', ctx.level === 'tenant' ? 'ToanCongTy' : 'PhamViXem'],
    orientation: 'landscape',
    period: false,
    blocks,
  });
}

/* ------------------------------------------------------------------ 11. Doanh thu và thu tiền theo kỳ */

export function buildRevenueCollection(ctx: ReportContext): ReportDocument {
  const projects = ctx.data.projects.filter((project) => ctx.moneyVisible(project.id));
  const hidden = ctx.data.projects.length - projects.length;
  if (hidden > 0) ctx.notices.push(`${hidden} dự án không có trong báo cáo vì bạn chưa có quyền xem tài chính của các dự án đó.`);
  noteVoucherAvailability(ctx);
  const visibleIds = new Set(projects.map((project) => project.id));
  const voucherKnown = ctx.data.vouchers !== undefined && ctx.data.vouchers.failure === undefined;

  // Hợp đồng ký: ưu tiên bảng hợp đồng (ngày ký); dự án chưa có hợp đồng nào mà có giá trị hợp đồng thì lấy theo ngày bắt đầu dự án.
  type Signed = { projectId: string; code: string; day: string | null; value: number };
  const signed: Signed[] = [];
  const projectsWithContract = new Set<string>();
  for (const contract of ctx.data.contracts) {
    if (!visibleIds.has(contract.projectId) || contract.status === 'cancelled' || contract.status === 'draft') continue;
    projectsWithContract.add(contract.projectId);
    signed.push({ projectId: contract.projectId, code: contract.code, day: contract.signedDate, value: contract.value ?? 0 });
  }
  let fallbackUsed = 0;
  for (const project of projects) {
    if (projectsWithContract.has(project.id) || !project.contractValue) continue;
    fallbackUsed += 1;
    signed.push({ projectId: project.id, code: project.code, day: project.startDate, value: project.contractValue });
  }
  const receipts = voucherKnown
    ? projects.flatMap((project) =>
        (ctx.data.vouchers?.byProject.get(project.id)?.vouchers ?? [])
          .filter((voucher) => voucher.kind === 'RECEIPT' && voucher.status === 'APPROVED')
          .map((voucher) => ({ projectId: project.id, day: voucher.date, amount: voucher.amount })),
      )
    : [];

  const slots = periodSlots(ctx.from, ctx.to, ctx.params.granularity);
  const inSlot = (day: string | null, slot: { from: string; to: string }) => day !== null && day >= slot.from && day <= slot.to;
  let cumSigned = 0;
  let cumCollected = 0;
  const slotRows = slots.map((slot) => {
    const contractsIn = signed.filter((entry) => inSlot(entry.day, slot));
    const signedValue = sumOf(contractsIn, (entry) => entry.value);
    const collected = sumOf(
      receipts.filter((entry) => inSlot(entry.day, slot)),
      (entry) => entry.amount,
    );
    cumSigned += signedValue;
    cumCollected += collected;
    return { label: slot.label, count: contractsIn.length, signed: signedValue, collected, cumSigned, cumCollected, gap: cumSigned - cumCollected };
  });
  const totalSigned = sumOf(slotRows, (row) => row.signed);
  const totalCollected = sumOf(slotRows, (row) => row.collected);

  const perProject = projects
    .map((project) => {
      const received = voucherKnown ? (ctx.data.vouchers?.byProject.get(project.id)?.received ?? 0) : null;
      const value = project.contractValue;
      const firstContract = signed.filter((entry) => entry.projectId === project.id && entry.day).sort((a, b) => (a.day ?? '').localeCompare(b.day ?? ''))[0];
      return {
        project,
        signedDay: firstContract?.day ?? null,
        value,
        received,
        receivable: value !== null && received !== null ? Math.max(0, value - received) : null,
        rate: value && received !== null ? percentOf(received, value) : null,
      };
    })
    .filter((row) => row.value !== null)
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  const receivableNow = sumOf(perProject, (row) => row.receivable);

  const blocks: ReportBlock[] = [
    {
      type: 'kpis',
      title: 'Doanh thu và thu tiền trong kỳ',
      items: [
        { label: 'Giá trị hợp đồng ký trong kỳ', value: totalSigned, format: 'money', hint: `${signed.filter((entry) => entry.day !== null && entry.day >= ctx.from && entry.day <= ctx.to).length} hợp đồng` },
        { label: 'Đã thu trong kỳ', value: voucherKnown ? totalCollected : null, format: 'money', tone: 'good', hint: voucherKnown ? undefined : 'Chưa đọc được từ module Tài chính' },
        { label: 'Tỷ lệ thu / ký trong kỳ', value: voucherKnown && totalSigned > 0 ? percentOf(totalCollected, totalSigned) : null, format: 'percent' },
        { label: 'Công nợ phải thu hiện tại', value: voucherKnown ? receivableNow : null, format: 'money', tone: receivableNow > 0 ? 'warn' : 'good', hint: 'Mọi dự án trong phạm vi: hợp đồng trừ đã thu' },
      ],
    },
  ];
  if (slotRows.length > 0) {
    blocks.push({
      type: 'chart',
      title: `Hợp đồng ký và tiền đã thu theo ${ctx.params.granularity === 'month' ? 'tháng' : ctx.params.granularity === 'quarter' ? 'quý' : 'năm'}`,
      kind: 'bar',
      format: 'money',
      labels: slotRows.map((row) => row.label),
      series: [
        { name: 'Hợp đồng ký', values: slotRows.map((row) => row.signed) },
        ...(voucherKnown ? [{ name: 'Đã thu', tone: 'good' as const, values: slotRows.map((row) => row.collected) }] : []),
      ],
    });
    if (slotRows.length > 1) {
      blocks.push({
        type: 'chart',
        title: 'Luỹ kế hợp đồng ký và đã thu',
        kind: 'line',
        format: 'money',
        labels: slotRows.map((row) => row.label),
        series: [
          { name: 'Luỹ kế hợp đồng ký', values: slotRows.map((row) => row.cumSigned) },
          ...(voucherKnown ? [{ name: 'Luỹ kế đã thu', tone: 'good' as const, values: slotRows.map((row) => row.cumCollected) }] : []),
        ],
      });
    }
  }
  blocks.push({
    type: 'table',
    title: 'Theo kỳ',
    columns: [
      { key: 'label', label: 'Kỳ', width: 16 },
      { key: 'count', label: 'Số hợp đồng ký', format: 'number', width: 12 },
      { key: 'signed', label: 'Giá trị hợp đồng ký (đ)', format: 'money', width: 22 },
      { key: 'collected', label: 'Đã thu (đ)', format: 'money', width: 20 },
      { key: 'cumSigned', label: 'Luỹ kế ký (đ)', format: 'money', width: 20 },
      { key: 'cumCollected', label: 'Luỹ kế thu (đ)', format: 'money', width: 20 },
      { key: 'gap', label: 'Chênh lệch luỹ kế ký trừ thu (đ)', format: 'money', width: 24 },
    ],
    rows: slotRows.map((row) => ({ ...row, collected: voucherKnown ? row.collected : null, cumCollected: voucherKnown ? row.cumCollected : null, gap: voucherKnown ? row.gap : null })),
    ...(slotRows.length > 0 ? { totals: { label: 'Tổng', count: sumOf(slotRows, (row) => row.count), signed: totalSigned, collected: voucherKnown ? totalCollected : null } } : {}),
    note: [
      'Hợp đồng ký tính theo ngày ký trong bảng hợp đồng; dự án chưa có hợp đồng nào được tính theo ngày bắt đầu dự án' + (fallbackUsed > 0 ? ` (${fallbackUsed} dự án)` : '') + '.',
      'Tiền đã thu là phiếu thu đã ghi sổ ở module Tài chính hạch toán cho dự án, theo ngày phiếu.',
    ].join(' '),
  });
  blocks.push({
    type: 'table',
    title: 'Theo dự án (toàn thời gian)',
    columns: [
      { key: 'code', label: 'Mã dự án', width: 15 },
      { key: 'name', label: 'Tên dự án', width: 34, wrap: true },
      { key: 'customer', label: 'Khách hàng', width: 26, wrap: true },
      { key: 'signed', label: 'Ngày ký', format: 'date', width: 12 },
      { key: 'value', label: 'Giá trị hợp đồng (đ)', format: 'money', width: 19 },
      { key: 'received', label: 'Đã thu (đ)', format: 'money', width: 18 },
      { key: 'receivable', label: 'Còn phải thu (đ)', format: 'money', width: 18 },
      { key: 'rate', label: '% đã thu', format: 'percent', width: 18, bar: true },
    ],
    rows: perProject.map((row) => ({
      code: row.project.code,
      name: row.project.name,
      customer: row.project.customerName ?? NO_CUSTOMER_LABEL,
      signed: row.signedDay,
      value: row.value,
      received: row.received,
      receivable: row.receivable === null ? null : { v: row.receivable, tone: row.receivable > 0 ? ('warn' as const) : ('good' as const) },
      rate: row.rate,
    })),
    ...(perProject.length > 0 ? { totals: { code: 'Tổng', name: `${perProject.length} dự án`, value: sumOf(perProject, (row) => row.value), received: voucherKnown ? sumOf(perProject, (row) => row.received) : null, receivable: voucherKnown ? receivableNow : null } } : {}),
    emptyText: 'Không có dự án nào có giá trị hợp đồng trong phạm vi bạn được xem.',
  });
  ctx.filters.push({ label: 'Gộp theo', value: ctx.params.granularity === 'month' ? 'Tháng' : ctx.params.granularity === 'quarter' ? 'Quý' : 'Năm' });
  return documentOf(ctx, {
    title: 'Doanh thu và thu tiền theo kỳ',
    subtitle: `Từ hợp đồng và phiếu thu của dự án · ${dayText(ctx.from)} – ${dayText(ctx.to)}`,
    fileParts: ['DoanhThuVaThuTien', ctx.level === 'tenant' ? 'ToanCongTy' : 'PhamViXem'],
    orientation: 'landscape',
    blocks,
  });
}

/* ------------------------------------------------------------------ 12. Năng lực và phân bổ nhân sự */

/** Một người làm 40 giờ mỗi tuần: khối lượng còn lại đo bằng số tuần công. */
const HOURS_PER_WEEK = 40;

export function buildStaffing(ctx: ReportContext): ReportDocument {
  const today = ctx.today;
  const projects = new Map(ctx.data.projects.map((project) => [project.id, project]));
  const itemsByPerson = groupBy(
    ctx.data.items.filter((item) => item.assigneeUserId),
    (item) => item.assigneeUserId ?? '',
  );
  const membership = groupBy(ctx.data.members, (member) => member.userId);
  const personIds = new Set<string>([...itemsByPerson.keys(), ...membership.keys()]);
  const wantedUnits = ctx.unitSet;

  const rows = [...personIds]
    .filter((userId) => wantedUnits.size === 0 || (ctx.people.get(userId)?.orgNodeIds ?? []).some((id) => wantedUnits.has(id)))
    .map((userId) => {
      const list = itemsByPerson.get(userId) ?? [];
      const s = itemStats(list, today);
      const roles = membership.get(userId) ?? [];
      const projectIds = new Set([...roles.map((role) => role.projectId), ...list.map((item) => item.projectId)]);
      const weeks = Math.round((s.estimateHours / HOURS_PER_WEEK) * 10) / 10;
      const tone: ReportTone = weeks > 8 || s.overdue > 5 ? 'bad' : weeks > 4 || s.overdue > 0 ? 'warn' : 'good';
      return {
        userId,
        name: personName(ctx, userId) || '(không rõ)',
        unit: ctx.people.get(userId)?.unitNames.join(', ') ?? '',
        position: ctx.people.get(userId)?.positionName ?? '',
        projects: projectIds.size,
        leads: roles.filter((role) => role.role === 'owner' || role.role === 'manager').length,
        open: s.open,
        overdue: s.overdue,
        hours: s.estimateHours,
        weeks,
        tone,
      };
    })
    .sort((a, b) => b.hours - a.hours || b.open - a.open || a.name.localeCompare(b.name, 'vi'));

  const idle = rows.filter((row) => row.open === 0);
  const byProject = ctx.data.projects.map((project) => {
    const items = ctx.data.items.filter((item) => item.projectId === project.id);
    const s = itemStats(items, today);
    const members = ctx.data.members.filter((member) => member.projectId === project.id);
    const assignees = new Set(items.filter((item) => isOpenItem(item.status) && item.assigneeUserId).map((item) => item.assigneeUserId));
    const lead = members.find((member) => member.role === 'owner')?.userId ?? project.ownerUserId;
    return {
      code: project.code,
      name: project.name,
      lead: personName(ctx, lead),
      members: members.length,
      workers: assignees.size,
      open: s.open,
      overdue: s.overdue,
      hours: s.estimateHours,
      perWorker: assignees.size > 0 ? Math.round((s.open / assignees.size) * 10) / 10 : 0,
    };
  });
  const byUnit = groupBy(rows, (row) => row.unit || NO_UNIT_LABEL);

  const blocks: ReportBlock[] = [
    {
      type: 'kpis',
      title: 'Năng lực và phân bổ nhân sự',
      items: [
        { label: 'Nhân sự tham gia dự án', value: rows.length, format: 'number' },
        { label: 'Đang có việc mở', value: rows.length - idle.length, format: 'number', tone: 'info' },
        { label: 'Chưa có việc mở', value: idle.length, format: 'number', tone: idle.length > 0 ? 'muted' : 'default', hint: 'Có thể nhận thêm việc' },
        { label: 'Quá tải (trên 8 tuần công)', value: rows.filter((row) => row.weeks > 8).length, format: 'number', tone: rows.some((row) => row.weeks > 8) ? 'bad' : 'good' },
        { label: 'Giờ ước tính còn lại', value: Math.round(sumOf(rows, (row) => row.hours) * 10) / 10, format: 'hours' },
      ],
    },
  ];
  if (rows.length > 0) {
    const top = rows.slice(0, 15);
    blocks.push({ type: 'chart', title: 'Khối lượng còn lại theo người (giờ ước tính, 15 người nhiều nhất)', kind: 'hbar', format: 'hours', labels: top.map((row) => row.name), series: [{ name: 'Giờ ước tính', values: top.map((row) => row.hours) }] });
    blocks.push({
      type: 'chart',
      title: 'Việc đang mở theo phòng ban',
      kind: 'bar',
      labels: [...byUnit.keys()],
      series: [{ name: 'Việc đang mở', values: [...byUnit.values()].map((list) => sumOf(list, (row) => row.open)) }],
    });
  }
  blocks.push({
    type: 'table',
    title: 'Phân bổ theo nhân sự',
    note: 'Mức tải = giờ ước tính còn lại chia 40 giờ mỗi tuần (số tuần công). Xanh: đến 4 tuần; vàng: trên 4 tuần hoặc có việc quá hạn; đỏ: trên 8 tuần hoặc trên 5 việc quá hạn. Việc chưa khai giờ ước tính không được tính vào giờ.',
    columns: [
      { key: 'name', label: 'Nhân sự', width: 26 },
      { key: 'unit', label: 'Phòng ban', width: 22, wrap: true },
      { key: 'position', label: 'Chức danh', width: 20, wrap: true },
      { key: 'projects', label: 'Số dự án', format: 'number', width: 9 },
      { key: 'leads', label: 'Phụ trách / quản lý', format: 'number', width: 11 },
      { key: 'open', label: 'Việc mở', format: 'number', width: 9 },
      { key: 'overdue', label: 'Quá hạn', format: 'number', width: 9 },
      { key: 'hours', label: 'Giờ ước tính', format: 'hours', width: 12 },
      { key: 'load', label: 'Mức tải (tuần công)', width: 14, align: 'center' },
    ],
    rows: rows.slice(0, 400).map((row) => ({
      name: row.name,
      unit: row.unit,
      position: row.position,
      projects: row.projects,
      leads: row.leads,
      open: row.open,
      overdue: row.overdue > 0 ? { v: row.overdue, tone: 'bad' as const } : 0,
      hours: row.hours,
      load: { v: `${String(row.weeks).replace('.', ',')} tuần`, tone: row.tone },
    })),
    emptyText: 'Không có nhân sự nào trong phạm vi đã chọn.',
  });
  blocks.push({
    type: 'table',
    title: 'Phân bổ theo dự án',
    columns: [
      { key: 'code', label: 'Mã dự án', width: 15 },
      { key: 'name', label: 'Tên dự án', width: 36, wrap: true },
      { key: 'lead', label: 'Phụ trách', width: 20 },
      { key: 'members', label: 'Thành viên', format: 'number', width: 10 },
      { key: 'workers', label: 'Người đang có việc', format: 'number', width: 11 },
      { key: 'open', label: 'Việc mở', format: 'number', width: 9 },
      { key: 'overdue', label: 'Quá hạn', format: 'number', width: 9 },
      { key: 'hours', label: 'Giờ ước tính', format: 'hours', width: 12 },
      { key: 'perWorker', label: 'Việc mở / người', format: 'number', width: 11 },
    ],
    rows: byProject.map((row) => ({ ...row, overdue: row.overdue > 0 ? { v: row.overdue, tone: 'bad' as const } : 0 })),
    emptyText: 'Không có dự án nào trong phạm vi bạn được xem.',
  });
  blocks.push({
    type: 'table',
    title: 'Tổng hợp theo phòng ban',
    columns: [
      { key: 'unit', label: 'Phòng ban', width: 30, wrap: true },
      { key: 'people', label: 'Nhân sự', format: 'number', width: 10 },
      { key: 'open', label: 'Việc mở', format: 'number', width: 10 },
      { key: 'overdue', label: 'Quá hạn', format: 'number', width: 10 },
      { key: 'hours', label: 'Giờ ước tính', format: 'hours', width: 13 },
      { key: 'avg', label: 'Giờ / người', format: 'hours', width: 12 },
    ],
    rows: [...byUnit.entries()]
      .map(([unit, list]) => ({
        unit,
        people: list.length,
        open: sumOf(list, (row) => row.open),
        overdue: sumOf(list, (row) => row.overdue),
        hours: Math.round(sumOf(list, (row) => row.hours) * 10) / 10,
        avg: list.length > 0 ? Math.round((sumOf(list, (row) => row.hours) / list.length) * 10) / 10 : 0,
      }))
      .sort((a, b) => b.hours - a.hours),
  });
  void projects;
  void unitName;
  return documentOf(ctx, {
    title: 'Năng lực và phân bổ nhân sự',
    subtitle: `Theo công việc đang mở · tính đến ${dayText(today)}`,
    fileParts: ['PhanBoNhanSu', ctx.level === 'tenant' ? 'ToanCongTy' : 'PhamViXem'],
    orientation: 'landscape',
    period: false,
    blocks,
  });
}

const isOpenItem = (status: string): boolean => status !== 'done' && status !== 'cancelled';
