import { forbiddenField, itemProblems, publicApiPath, withModule, type AssistantItem } from './assistant-common.js';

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

/** `key` là `<tiền tố quyền>.<đối tượng>.brief`, ví dụ `hrm.ot-queue.brief`. Không đổi sau khi phát hành. */
export interface AssistantBriefDefinition extends AssistantItem {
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

export const defineAssistantBriefs = <TBriefs extends Record<string, AssistantBriefDefinition>>(module: string, briefs: TBriefs) =>
  withModule(module, briefs);

const BRIEF_KEY = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*\.brief$/;
const CHECK_CODE = /^[a-z-]+$/;
const MAX_ROWS = 200;

/**
 * Lỗi trong một danh mục brief; mảng rỗng là hợp lệ. Mỗi phân hệ gọi trong spec của mình:
 * `expect(assistantBriefProblems(HRM_ASSISTANT_BRIEFS)).toEqual([])`.
 */
export function assistantBriefProblems(catalog: AssistantBriefCatalog): string[] {
  return itemProblems(catalog, BRIEF_KEY, '<tiền tố>.<đối tượng>.brief', (brief) => {
    const problems: string[] = [];
    if (!brief.rule.trim()) problems.push('thiếu rule.');
    if (!publicApiPath(brief.read)) problems.push('read phải là /api/... và không dùng route nội bộ.');

    const fields = Object.entries(brief.model);
    if (fields.length === 0) problems.push('model phải có ít nhất một ô.');
    for (const [field, describe] of fields) {
      if (forbiddenField(field)) problems.push(`ô "${field}" không được đưa cho mô hình.`);
      if (!describe.trim()) problems.push(`ô "${field}" thiếu mô tả.`);
    }

    for (const [code, check] of Object.entries(brief.checks ?? {})) {
      if (!CHECK_CODE.test(code)) problems.push(`mã cờ "${code}" chỉ gồm chữ thường và dấu gạch nối.`);
      if (!Object.hasOwn(brief.model, check.from))
        problems.push(`cờ "${code}" đọc từ ô "${check.from}" không có trong model.`);
    }

    if (brief.minRows < 2) problems.push('minRows phải từ 2 trở lên.');
    if (brief.maxRows > MAX_ROWS || brief.maxRows < brief.minRows)
      problems.push(`maxRows phải từ minRows đến ${MAX_ROWS}.`);
    return problems;
  });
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
