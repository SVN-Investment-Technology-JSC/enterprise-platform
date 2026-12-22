/** Giá trị điền sẵn vào form "Tạo đơn / yêu cầu"; chỉ ô có mặt mới được điền. */
export interface StartPrefillValues {
  readonly title?: string;
  readonly definitionId?: string;
  /** ISO 8601, như `startDueAt` của request mở hồ sơ. */
  readonly startDueAt?: string;
  readonly endDueAt?: string;
  readonly projectId?: string;
  /** Mô tả công việc khi gắn dự án. */
  readonly description?: string;
  /** Quy trình tách phiếu theo dự án: các dòng phân bổ Trợ lý đề xuất (dự án, số tiền, nội dung riêng). */
  readonly allocations?: readonly { readonly projectId: string; readonly amount: number; readonly content?: string }[];
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function isoDateTime(value: unknown): string | undefined {
  const raw = text(value);
  return raw && !Number.isNaN(Date.parse(raw)) ? raw : undefined;
}

/**
 * Đổi bản nháp của Trợ lý (`ProcedureStartAssistantDraft`) và biến thể (mã quy trình) thành giá trị form. Giá trị
 * sai kiểu, ngày không đọc được, hay quy trình không còn công bố thì bỏ qua để người dùng tự chọn.
 */
export function startDraftToPrefill(
  draft: Readonly<Record<string, unknown>>,
  variant: string | undefined,
  publishedDefinitionIds: readonly string[],
): StartPrefillValues {
  const values: { -readonly [K in keyof StartPrefillValues]: StartPrefillValues[K] } = {};

  const title = text(draft['title']);
  if (title) values.title = title;

  if (variant && publishedDefinitionIds.includes(variant)) values.definitionId = variant;

  const startDueAt = isoDateTime(draft['startDueAt']);
  if (startDueAt) values.startDueAt = startDueAt;
  const endDueAt = isoDateTime(draft['endDueAt']);
  if (endDueAt) values.endDueAt = endDueAt;

  const projectId = text(draft['projectId']);
  if (projectId) values.projectId = projectId;

  const description = text(draft['description']);
  if (description) values.description = description;

  // Bảng phân bổ: bỏ dòng sai kiểu (thiếu dự án, số tiền không phải số dương) và dòng trùng dự án; còn lại giữ thứ tự.
  const raw = draft['projectAllocations'];
  if (Array.isArray(raw)) {
    const seen = new Set<string>();
    const allocations = raw.flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const row = item as Record<string, unknown>;
      const projectId = text(row['projectId']);
      const amount = typeof row['amount'] === 'number' ? row['amount'] : Number(text(row['amount'])?.replace(/[^\d]/g, ''));
      if (!projectId || seen.has(projectId) || !Number.isFinite(amount) || amount <= 0) return [];
      seen.add(projectId);
      const content = text(row['content']);
      return [{ projectId, amount: Math.round(amount), ...(content ? { content } : {}) }];
    });
    if (allocations.length) values.allocations = allocations;
  }

  return values;
}
