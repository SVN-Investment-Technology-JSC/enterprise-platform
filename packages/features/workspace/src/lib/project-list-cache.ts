/**
 * Bộ nhớ đệm danh sách "Dự án" (stale-while-revalidate): mở lại trang (quay về từ một dự án, F5) thì hiện NGAY bản đã tải
 * lần trước của đúng người dùng và đúng tab, rồi làm mới ngầm. Chỉ để hiện nhanh — dữ liệu luôn được tải lại từ server.
 *
 * - Bộ nhớ của mô-đun (sống suốt phiên trong trang, không giới hạn cỡ) cho mọi tab Đang làm / Lưu trữ / Tất cả.
 * - `sessionStorage` giữ thêm MỘT bản gần nhất để F5 vẫn hiện ngay; quá cỡ thì bỏ qua, không đẩy dữ liệu khác ra.
 * - Khoá theo id người dùng: đổi tài khoản trên cùng thẻ trình duyệt không bao giờ thấy danh sách của người trước.
 * - Có số phiên bản và hạn dùng; mọi lần đọc / ghi bọc try/catch (chế độ riêng tư, bộ nhớ đầy, dữ liệu hỏng).
 */
import type { ProjectSummary } from '@enterprise-platform/contracts-workspace';
import type { ProjectListScope } from './project-list-memory';

const VERSION = 1;
const STORAGE_KEY = 'workspace.projects-list.data';
/** Bản cũ hơn chừng này thì không hiện nữa (vẫn tải mới như thường). */
export const PROJECT_LIST_CACHE_TTL_MS = 15 * 60 * 1000;
/** Cỡ tối đa (ký tự JSON) ghi vào sessionStorage; ~1000 dự án cỡ 1 MB. */
const MAX_STORED_CHARS = 2_500_000;

export interface ProjectListSnapshot {
  readonly items: readonly ProjectSummary[];
  /** Số dự án trong lưu trữ (con số trên nút tab Lưu trữ) lúc chụp. */
  readonly archivedTotal?: number;
  /** Thời điểm chụp (ms). */
  readonly at: number;
}

interface Stored extends ProjectListSnapshot {
  readonly v: number;
  readonly userId: string;
  readonly scope: ProjectListScope;
}

const memory = new Map<string, ProjectListSnapshot>();
const keyOf = (userId: string, scope: ProjectListScope) => `${userId}|${scope}`;

function storage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** Bản đã lưu của người dùng và tab này nếu còn hạn; không có id người dùng thì không đọc gì. */
export function readProjectListCache(
  userId: string | undefined,
  scope: ProjectListScope,
  now = Date.now(),
): ProjectListSnapshot | undefined {
  if (!userId) return undefined;
  const fresh = (snapshot: ProjectListSnapshot | undefined) =>
    snapshot && now - snapshot.at >= 0 && now - snapshot.at <= PROJECT_LIST_CACHE_TTL_MS ? snapshot : undefined;
  const inMemory = fresh(memory.get(keyOf(userId, scope)));
  if (inMemory) return inMemory;
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (!raw) return undefined;
    const stored = JSON.parse(raw) as Partial<Stored>;
    if (stored.v !== VERSION || stored.userId !== userId || stored.scope !== scope) return undefined;
    if (!Array.isArray(stored.items) || typeof stored.at !== 'number') return undefined;
    const snapshot = fresh({
      items: stored.items,
      archivedTotal: typeof stored.archivedTotal === 'number' ? stored.archivedTotal : undefined,
      at: stored.at,
    });
    if (snapshot) memory.set(keyOf(userId, scope), snapshot);
    return snapshot;
  } catch {
    return undefined;
  }
}

/**
 * Ghi bản mới nhất. `persist` (mặc định bật) thì sao thêm sang sessionStorage — chỉ nên bật khi vừa tải đủ từ server,
 * không phải mỗi lần sửa một dòng (chuỗi JSON cỡ MB).
 */
export function writeProjectListCache(
  userId: string | undefined,
  scope: ProjectListScope,
  items: readonly ProjectSummary[],
  archivedTotal?: number,
  options: { readonly persist?: boolean; readonly now?: number } = {},
): void {
  if (!userId) return;
  const snapshot: ProjectListSnapshot = { items, archivedTotal, at: options.now ?? Date.now() };
  memory.set(keyOf(userId, scope), snapshot);
  if (options.persist === false) return;
  try {
    const target = storage();
    if (!target) return;
    const text = JSON.stringify({ v: VERSION, userId, scope, ...snapshot } satisfies Stored);
    if (text.length > MAX_STORED_CHARS) {
      target.removeItem(STORAGE_KEY);
      return;
    }
    target.setItem(STORAGE_KEY, text);
  } catch {
    // Bộ nhớ đầy hay bị chặn: chỉ mất phần hiện nhanh sau F5.
  }
}

/** Xoá hết (dùng trong test, hay khi cần chắc chắn không còn bản cũ). */
export function clearProjectListCache(): void {
  memory.clear();
  try {
    storage()?.removeItem(STORAGE_KEY);
  } catch {
    // bỏ qua
  }
}
