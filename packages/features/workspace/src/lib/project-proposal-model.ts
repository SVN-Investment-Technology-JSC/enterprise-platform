import {
  PROJECT_PROPOSAL_ERRORS,
  PROJECT_PROPOSAL_LIMITS,
  isValidDateOnly,
  type CreateProjectFromProposalRequest,
  type ProjectProposal,
  type ProposalItem,
  type ProposalItemInput,
  type ProposalItemType,
} from '@enterprise-platform/contracts-workspace';

/**
 * Bản nháp "Tạo dự án từ hợp đồng" ở phía giao diện: sửa cây, phần hợp đồng, đổi sang request. Hàm thuần, không gọi API.
 */

export interface DraftItem {
  /** Khoá ổn định trong bản nháp (từ máy chủ, hoặc sinh khi thêm tay). */
  readonly key: string;
  readonly title: string;
  readonly itemType: ProposalItemType;
  readonly description: string;
  readonly plannedStart: string;
  readonly plannedEnd: string;
  readonly quote?: string;
  readonly grounded?: boolean;
  /** Nhóm khung dự án theo Cài đặt: không xoá, không đổi loại; vẫn đổi tên được. */
  readonly frame?: boolean;
  readonly children: readonly DraftItem[];
}

export type DraftContractMode = 'none' | 'crm' | 'create';

export interface ProposalDraft {
  readonly name: string;
  readonly description: string;
  readonly startDate: string;
  readonly endDate: string;
  /** Khách Workspace đã chọn (tenant không bật Bán hàng). */
  readonly customerId: string;
  /** Khách Bán hàng đã chọn hoặc lấy từ hợp đồng Kinh doanh. */
  readonly crmCustomerId: string;
  /** Tên khách mô hình đọc được (chỉ để gợi ý chọn). */
  readonly customerHint: string;
  /** Nhóm dự án (tên trong danh mục Nhóm dự án); rỗng là chưa chọn. */
  readonly projectType: string;
  readonly contractMode: DraftContractMode;
  readonly crmContractId: string;
  readonly contractCode: string;
  readonly contractName: string;
  readonly contractValue: string;
  readonly contractSignedDate: string;
  readonly items: readonly DraftItem[];
  readonly warnings: readonly string[];
}

export const PROPOSAL_ITEM_TYPE_LABELS: Readonly<Record<ProposalItemType, string>> = {
  phase: 'Giai đoạn',
  task: 'Công việc',
  milestone: 'Mốc',
};

function toDraftItem(item: ProposalItem): DraftItem {
  return {
    key: item.key,
    title: item.title,
    itemType: item.itemType,
    description: item.description ?? '',
    plannedStart: item.plannedStart ?? '',
    plannedEnd: item.plannedEnd ?? '',
    ...(item.quote ? { quote: item.quote } : {}),
    ...(item.grounded !== undefined ? { grounded: item.grounded } : {}),
    ...(item.frame ? { frame: true } : {}),
    children: item.children.map(toDraftItem),
  };
}

/** Bản nháp ban đầu từ đề xuất. Nguồn Kinh doanh thì mặc định gắn hợp đồng đó; tải tệp thì mặc định không lưu hợp đồng. */
export function draftFromProposal(proposal: ProjectProposal): ProposalDraft {
  const crmContractId = proposal.source.crmContractId ?? '';
  return {
    name: proposal.project.name,
    description: proposal.project.description ?? '',
    startDate: proposal.project.startDate ?? '',
    endDate: proposal.project.endDate ?? '',
    customerId: '',
    crmCustomerId: proposal.project.crmCustomerId ?? '',
    customerHint: proposal.project.customerName ?? '',
    projectType: proposal.project.projectType ?? '',
    contractMode: crmContractId ? 'crm' : 'none',
    crmContractId,
    contractCode: proposal.contract.code ?? '',
    contractName: proposal.contract.name ?? '',
    contractValue: proposal.contract.value !== undefined ? String(proposal.contract.value) : '',
    contractSignedDate: proposal.contract.signedDate ?? '',
    items: proposal.items.map(toDraftItem),
    warnings: proposal.warnings,
  };
}

/* ------------------------------------------------------------------ sửa cây */

function mapTree(items: readonly DraftItem[], fn: (item: DraftItem) => DraftItem | null): DraftItem[] {
  const out: DraftItem[] = [];
  for (const item of items) {
    const next = fn(item);
    if (!next) continue;
    out.push({ ...next, children: mapTree(next.children, fn) });
  }
  return out;
}

export function updateItem(items: readonly DraftItem[], key: string, patch: Partial<Omit<DraftItem, 'key' | 'children'>>): DraftItem[] {
  return mapTree(items, (item) => (item.key === key ? { ...item, ...patch } : item));
}

/** Xoá mục (kèm mục con). Nhóm khung dự án không xoá được. */
export function removeItem(items: readonly DraftItem[], key: string): DraftItem[] {
  return mapTree(items, (item) => (item.key === key && !item.frame ? null : item));
}

let added = 0;
function newKey(): string {
  added += 1;
  return `n${Date.now().toString(36)}${added}`;
}

function blank(itemType: ProposalItemType): DraftItem {
  return { key: newKey(), title: '', itemType, description: '', plannedStart: '', plannedEnd: '', children: [] };
}

/** Thêm mục cấp 1 ở cuối. */
export function addRootItem(items: readonly DraftItem[], itemType: ProposalItemType = 'phase'): DraftItem[] {
  return [...items, blank(itemType)];
}

/** Thêm việc con cuối danh sách con của `parentKey` (bỏ qua nếu đã ở cấp sâu nhất). */
export function addChildItem(items: readonly DraftItem[], parentKey: string): DraftItem[] {
  const depthOf = depthMap(items);
  const depth = depthOf.get(parentKey);
  if (depth === undefined || depth >= PROJECT_PROPOSAL_LIMITS.maxDepth) return [...items];
  return mapTree(items, (item) => (item.key === parentKey ? { ...item, children: [...item.children, blank('task')] } : item));
}

function depthMap(items: readonly DraftItem[]): Map<string, number> {
  const map = new Map<string, number>();
  const walk = (list: readonly DraftItem[], depth: number) => {
    for (const item of list) {
      map.set(item.key, depth);
      walk(item.children, depth + 1);
    }
  };
  walk(items, 1);
  return map;
}

export interface FlatDraftRow {
  readonly item: DraftItem;
  readonly depth: number;
}

/** Duỗi phẳng để hiển thị (cha trước con). */
export function flattenDraft(items: readonly DraftItem[]): FlatDraftRow[] {
  const rows: FlatDraftRow[] = [];
  const walk = (list: readonly DraftItem[], depth: number) => {
    for (const item of list) {
      rows.push({ item, depth });
      walk(item.children, depth + 1);
    }
  };
  walk(items, 1);
  return rows;
}

export function countDraftItems(items: readonly DraftItem[]): { total: number; ungrounded: number } {
  let total = 0;
  let ungrounded = 0;
  for (const row of flattenDraft(items)) {
    total += 1;
    if (row.item.grounded === false) ungrounded += 1;
  }
  return { total, ungrounded };
}

/* ------------------------------------------------------------------ kiểm và gửi */

/** Lỗi đầu tiên của bản nháp (tiếng Việt), `undefined` khi gửi được. Máy chủ vẫn kiểm lại. */
export function draftError(draft: ProposalDraft): string | undefined {
  if (!draft.name.trim()) return 'Nhập tên dự án.';
  if (draft.startDate && !isValidDateOnly(draft.startDate)) return 'Ngày bắt đầu không hợp lệ.';
  if (draft.endDate && !isValidDateOnly(draft.endDate)) return 'Ngày kết thúc không hợp lệ.';
  if (draft.startDate && draft.endDate && draft.endDate < draft.startDate) return 'Ngày kết thúc của dự án trước ngày bắt đầu.';
  const rows = flattenDraft(draft.items);
  if (rows.length === 0) return 'Chưa có công việc nào để tạo.';
  if (rows.length > PROJECT_PROPOSAL_LIMITS.maxItems) return `Tạo được tối đa ${PROJECT_PROPOSAL_LIMITS.maxItems} công việc mỗi lần.`;
  for (const { item, depth } of rows) {
    if (!item.title.trim()) return 'Có công việc chưa có tên.';
    if (item.itemType === 'phase' && depth > 1) return `Giai đoạn "${item.title}" chỉ đặt ở cấp đầu.`;
    if (item.plannedStart && item.plannedEnd && item.plannedEnd < item.plannedStart) {
      return `Ngày kết thúc của "${item.title}" trước ngày bắt đầu.`;
    }
  }
  if (draft.contractMode === 'create') {
    if (!draft.contractCode.trim()) return 'Nhập mã hợp đồng.';
    if (!draft.contractName.trim()) return 'Nhập tên hợp đồng.';
    if (!draft.customerId && !draft.crmCustomerId) return 'Chọn khách hàng để lưu hợp đồng.';
    if (draft.contractValue && !(Number(draft.contractValue) >= 0)) return 'Giá trị hợp đồng không hợp lệ.';
  }
  return undefined;
}

function toItemInput(item: DraftItem): ProposalItemInput {
  return {
    title: item.title.trim(),
    itemType: item.itemType,
    ...(item.description.trim() ? { description: item.description.trim() } : {}),
    ...(item.plannedStart ? { plannedStart: item.plannedStart } : {}),
    ...(item.plannedEnd ? { plannedEnd: item.plannedEnd } : {}),
    ...(item.children.length ? { children: item.children.map(toItemInput) } : {}),
  };
}

export function draftToRequest(draft: ProposalDraft): CreateProjectFromProposalRequest {
  const contract: CreateProjectFromProposalRequest['contract'] =
    draft.contractMode === 'crm' && draft.crmContractId
      ? { mode: 'crm', crmContractId: draft.crmContractId }
      : draft.contractMode === 'create'
        ? {
            mode: 'create',
            code: draft.contractCode.trim(),
            name: draft.contractName.trim(),
            ...(draft.contractValue.trim() ? { value: Number(draft.contractValue) } : {}),
            ...(draft.contractSignedDate ? { signedDate: draft.contractSignedDate } : {}),
          }
        : { mode: 'none' };
  return {
    project: {
      name: draft.name.trim(),
      ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
      ...(draft.startDate ? { startDate: draft.startDate } : {}),
      ...(draft.endDate ? { endDate: draft.endDate } : {}),
      ...(draft.customerId ? { customerId: draft.customerId } : draft.crmCustomerId ? { crmCustomerId: draft.crmCustomerId } : {}),
      ...(draft.projectType ? { projectType: draft.projectType } : {}),
    },
    items: draft.items.map(toItemInput),
    contract,
  };
}

/* ------------------------------------------------------------------ tiện ích */

const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Khách khớp tên mô hình đọc được (bỏ dấu, không phân biệt hoa thường; chứa nhau). Không chắc thì không chọn. */
export function matchCustomer<T extends { readonly name: string }>(options: readonly T[], hint: string): T | undefined {
  const key = fold(hint);
  if (key.length < 4) return undefined;
  const exact = options.filter((option) => fold(option.name) === key);
  if (exact.length === 1) return exact[0];
  const partial = options.filter((option) => {
    const name = fold(option.name);
    return name.length >= 4 && (name.includes(key) || key.includes(name));
  });
  return partial.length === 1 ? partial[0] : undefined;
}

export const PROPOSAL_ACCEPT = '.docx,.doc,.pdf';

/** Kiểm tệp trước khi gửi (đuôi, dung lượng); câu tiếng Việt hoặc `undefined`. */
export function fileError(file: { readonly name: string; readonly size: number }): string | undefined {
  if (!/\.(docx|doc|pdf)$/i.test(file.name)) return PROJECT_PROPOSAL_ERRORS.CONTRACT_FORMAT_UNSUPPORTED;
  if (file.size > PROJECT_PROPOSAL_LIMITS.maxFileBytes) return PROJECT_PROPOSAL_ERRORS.CONTRACT_TOO_LARGE;
  if (file.size === 0) return PROJECT_PROPOSAL_ERRORS.CONTRACT_EMPTY;
  return undefined;
}

/** Câu báo theo mã lỗi của máy chủ; lỗi lạ dùng câu của máy chủ hoặc câu chung. */
export function proposalErrorMessage(cause: unknown, fallback = 'Không đọc được hợp đồng. Vui lòng thử lại.'): string {
  const code = (cause as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code in PROJECT_PROPOSAL_ERRORS) {
    return PROJECT_PROPOSAL_ERRORS[code as keyof typeof PROJECT_PROPOSAL_ERRORS];
  }
  const message = (cause as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message && message !== 'Failed to fetch' ? message : fallback;
}
