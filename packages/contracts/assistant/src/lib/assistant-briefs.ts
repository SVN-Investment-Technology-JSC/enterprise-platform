import {
  tenantModulePermissions,
  type TenantAction,
} from '@enterprise-platform/contracts-identity';

/**
 * Chuẩn khai báo bản tóm tắt (brief) cho Trợ lý Savina.
 *
 * Mỗi phân hệ khai danh sách nào Trợ lý được gom nhóm trong `packages/contracts/<phân hệ>/src/lib/assistant-briefs.ts`.
 * Trợ lý đọc danh sách bằng phiên của chính người xem, chỉ đưa các ô khai ở `model` cho mô hình ngôn ngữ; đếm, cộng và
 * so số do mã làm.
 */

/** Đối chiếu số: mô hình chỉ ĐỌC ra con số có trong phần chữ của dòng, MÃ so với `field`. */
export interface AssistantBriefCheck {
  /** Con số cần đọc, kèm cách đổi đơn vị. */
  readonly read: string;
  /** Ô chữ để đọc con số; phải có trong `model`. */
  readonly from: string;
  /** Trường số của dòng để so. Mã tự so nên không cần đưa cho mô hình; dòng có giá trị null thì không đối chiếu. */
  readonly field: string;
  /** Lệch từ mức này trở lên thì gắn cờ. */
  readonly tolerance: number;
  /** Câu hiện cho người dùng. */
  readonly text: string;
}

export interface AssistantBriefDefinition {
  /** `<tiền tố quyền>.<đối tượng>.brief`, ví dụ `hrm.ot-queue.brief`. Không đổi sau khi phát hành. */
  readonly key: string;
  readonly title: string;
  /** Khoá quyền sẵn có của phân hệ. Người không có quyền này không thấy brief. */
  readonly permission: TenantAction | 'module.access';
  /** GET `/api/<phân hệ>/v1/...`, không dùng route nội bộ. Trả `{ data: [...] }`, mỗi dòng có `id`. */
  readonly read: string;
  /** Ô đưa cho mô hình: tên trường → mô tả. Ô không khai ở đây không rời khỏi Trợ lý. */
  readonly model: Readonly<Record<string, string>>;
  /** Quy tắc nghiệp vụ của việc gom nhóm, một hai câu. */
  readonly rule: string;
  /** Khoá là mã cờ, ví dụ `hours-mismatch`. */
  readonly checks?: Readonly<Record<string, AssistantBriefCheck>>;
  /** Ít dòng hơn mức này thì không cần tóm tắt. */
  readonly minRows: number;
  readonly maxRows: number;
}

/** Brief đã gắn phân hệ, do `defineAssistantBriefs` trả về. */
export type AssistantBrief = AssistantBriefDefinition & { readonly module: string };

export type AssistantBriefCatalog = Readonly<Record<string, AssistantBrief>>;

/** Một brief như Trợ lý nhận qua `GET /api/<phân hệ>/v1/assistant/actions` (đã lọc theo quyền người gọi). */
export interface AssistantBriefItem {
  readonly key: string;
  readonly module: string;
  readonly title: string;
  readonly read: string;
  readonly model: Readonly<Record<string, string>>;
  readonly rule: string;
  readonly checks: Readonly<Record<string, AssistantBriefCheck>>;
  readonly minRows: number;
  readonly maxRows: number;
}

export function toBriefItem(brief: AssistantBrief): AssistantBriefItem {
  return {
    key: brief.key,
    module: brief.module,
    title: brief.title,
    read: brief.read,
    model: brief.model,
    rule: brief.rule,
    checks: brief.checks ?? {},
    minRows: brief.minRows,
    maxRows: brief.maxRows,
  };
}

/** Gắn mã phân hệ cho từng brief, giữ nguyên tên khoá (như `defineAssistantActions`). */
export function defineAssistantBriefs<TBriefs extends Record<string, AssistantBriefDefinition>>(
  module: string,
  briefs: TBriefs,
): { readonly [K in keyof TBriefs]: TBriefs[K] & { readonly module: string } } {
  return Object.fromEntries(
    Object.entries(briefs).map(([name, brief]) => [name, Object.freeze({ ...brief, module })]),
  ) as { readonly [K in keyof TBriefs]: TBriefs[K] & { readonly module: string } };
}

const BRIEF_KEY = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*\.brief$/;
const CHECK_CODE = /^[a-z-]+$/;
const MAX_ROWS = 200;

/** Ô động của Quy trình: có thể chứa lý do nghỉ, số tiền. */
const FORBIDDEN_FIELDS = new Set(['attributeValues', 'sourceSummary']);
/** Dữ liệu nhạy cảm không bao giờ đưa cho mô hình. */
const FORBIDDEN_FIELD =
  /salary|wage|bank|accountNo|accountNumber|identity|taxCode|insurance|cost|leaveType/i;

/**
 * Lỗi trong một danh mục brief; mảng rỗng là hợp lệ. Mỗi phân hệ gọi trong spec của mình:
 * `expect(assistantBriefProblems(HRM_ASSISTANT_BRIEFS)).toEqual([])`.
 */
export function assistantBriefProblems(catalog: AssistantBriefCatalog): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const [name, brief] of Object.entries(catalog)) {
    const where = `${brief.module}/${name}`;
    const allowed = tenantModulePermissions(brief.module);
    const prefixes = new Set(
      allowed.filter((p) => p !== 'module.access').map((p) => p.split('.')[0]),
    );

    if (!BRIEF_KEY.test(brief.key))
      problems.push(`${where}: key "${brief.key}" phải có dạng <tiền tố>.<đối tượng>.brief, chữ thường.`);
    else if (prefixes.size > 0 && !prefixes.has(brief.key.split('.')[0]))
      problems.push(`${where}: key "${brief.key}" phải bắt đầu bằng "${[...prefixes].join('" hoặc "')}.".`);
    if (seen.has(brief.key)) problems.push(`${where}: key "${brief.key}" bị trùng.`);
    seen.add(brief.key);

    if (!allowed.includes(brief.permission))
      problems.push(`${where}: quyền "${brief.permission}" không thuộc phân hệ "${brief.module}".`);
    if (!brief.title.trim()) problems.push(`${where}: thiếu title.`);
    if (!brief.rule.trim()) problems.push(`${where}: thiếu rule.`);
    if (!brief.read.startsWith('/api/') || brief.read.includes('/internal/'))
      problems.push(`${where}: read phải là /api/... và không dùng route nội bộ.`);

    const fields = Object.entries(brief.model);
    if (fields.length === 0) problems.push(`${where}: model phải có ít nhất một ô.`);
    for (const [field, describe] of fields) {
      if (FORBIDDEN_FIELDS.has(field) || FORBIDDEN_FIELD.test(field))
        problems.push(`${where}: ô "${field}" không được đưa cho mô hình.`);
      if (!describe.trim()) problems.push(`${where}: ô "${field}" thiếu mô tả.`);
    }

    for (const [code, check] of Object.entries(brief.checks ?? {})) {
      if (!CHECK_CODE.test(code))
        problems.push(`${where}: mã cờ "${code}" chỉ gồm chữ thường và dấu gạch nối.`);
      if (!Object.hasOwn(brief.model, check.from))
        problems.push(`${where}: cờ "${code}" đọc từ ô "${check.from}" không có trong model.`);
    }

    if (brief.minRows < 2) problems.push(`${where}: minRows phải từ 2 trở lên.`);
    if (brief.maxRows > MAX_ROWS || brief.maxRows < brief.minRows)
      problems.push(`${where}: maxRows phải từ minRows đến ${MAX_ROWS}.`);
  }
  return problems;
}

/** Thân của `POST /api/assistant/v1/briefs/{key}`: các dòng màn hình đang tính là của người xem (1 đến 500 uuid). */
export interface AssistantBriefRequest {
  readonly ids: readonly string[];
}

/** Một nhóm; mỗi dòng nằm trong tối đa một nhóm, dòng không có ở nhóm nào là "Chưa xếp". */
export interface AssistantBriefGroup {
  readonly label: string;
  readonly ids: readonly string[];
}

/** Dòng có số ghi trong phần chữ (`stated`) lệch với trường của dòng (`actual`). */
export interface AssistantBriefFlag {
  readonly id: string;
  readonly code: string;
  readonly text: string;
  readonly stated: number;
  readonly actual: number;
}

export interface AssistantBriefReady {
  readonly status: 'ready';
  readonly key: string;
  readonly title: string;
  /** ISO 8601. */
  readonly generatedAt: string;
  readonly groups: readonly AssistantBriefGroup[];
  readonly flags: readonly AssistantBriefFlag[];
}

/** Phản hồi 200 của `POST /api/assistant/v1/briefs/{key}`. */
export type AssistantBriefResponse =
  | AssistantBriefReady
  /** Đang soạn: hỏi lại sau `retryAfterMs`. */
  | { readonly status: 'pending'; readonly retryAfterMs: number }
  /** Ít hơn `minRows` dòng. */
  | { readonly status: 'skipped' }
  /** Máy AI lỗi hoặc bận quá lâu. */
  | { readonly status: 'unavailable' };
