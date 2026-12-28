import type { ScreenConfirmMode } from '@enterprise-platform/contracts-assistant';
import type { ScreenConfirmRequest, ScreenRiskClassification } from './screen-agent-types';

/** Selector của các vùng hệ thống cấm cả cây con (subtree). */
export const SCREEN_AGENT_IGNORED_SELECTOR = [
  '[data-page-agent-ignore="true"]',
  '[data-browser-use-ignore="true"]',
  '#savina-assistant-panel',
  '#savina-screen-agent-hud',
  '[data-screen-agent-hud="true"]',
].join(', ');

/**
 * Thuộc tính đánh dấu chỉ bản thân phần tử không tương tác (KHÔNG lan xuống cây con):
 * `patchReact()` của `@page-agent/page-controller` gắn thuộc tính này lên `#root` / `[data-reactroot]`,
 * nên nếu dùng `.closest()` sẽ vô tình chặn toàn bộ phần tử con của ứng dụng React.
 */
const SELF_NOT_INTERACTIVE_SELECTOR = '[data-page-agent-not-interactive="true"]';

const INTERACTIVE_ANCESTOR_SELECTOR = [
  'button',
  'a',
  '[role="button"]',
  '[role="menuitem"]',
  'input[type="submit"]',
  'input[type="button"]',
].join(', ');

const DESTRUCTIVE_SELECTOR = [
  '.ant-btn-dangerous',
  '[data-danger="true"]',
  '[data-confirm="destructive"]',
].join(', ');

const SUBMIT_SELECTOR = 'button[type="submit"], input[type="submit"], form button:not([type])';
const COMMIT_SELECTOR = `${SUBMIT_SELECTOR}, [data-confirm="commit"]`;

const DESTRUCTIVE_TERMS = [
  'xóa công ty',
  'xoá công ty',
  'tắt phân hệ',
  'khóa sổ',
  'khoá sổ',
  'thu hồi',
  'gỡ bỏ',
  'vô hiệu',
  'duyệt chi',
  'phê duyệt',
  'phê chuẩn',
  'chuyển tiền',
  'chi tiền',
  'thanh toán',
  'xóa',
  'xoá',
  'hủy',
  'huỷ',
  'delete',
  'remove',
  'destroy',
  'revoke',
  'archive',
  'approve',
  'reject',
  'pay',
  'disburse',
];

const COMMIT_TERMS = [
  'xác nhận',
  'hoàn tất',
  'ban hành',
  'cập nhật',
  'xuất kho',
  'nhập kho',
  'xuất phiếu',
  'phát hành',
  'lưu',
  'tạo',
  'gửi',
  'duyệt',
  'nộp',
  'chốt',
  'ký',
  'save',
  'submit',
  'create',
  'send',
  'confirm',
  'publish',
  'apply',
  'post',
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildTermRegex(terms: readonly string[]): RegExp {
  const alternation = terms.map((term) => escapeRegex(term.normalize('NFC'))).join('|');
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternation})(?![\\p{L}\\p{N}])`, 'iu');
}

/** Từ ghép có chữ trùng với thao tác ghi: "Nhật ký" không phải là "ký". */
const LOOKALIKE_WORDS = /(?<![\p{L}\p{N}])nhật ký(?![\p{L}\p{N}])/giu;

const DESTRUCTIVE_REGEX = buildTermRegex(DESTRUCTIVE_TERMS);
const COMMIT_REGEX = buildTermRegex(COMMIT_TERMS);

const MAX_LABEL_LENGTH = 80;
const PROTECTED_ELEMENT_REASON = 'Phần tử được bảo vệ, Trợ lý không được thao tác.';

/**
 * Các đường dẫn quản trị siêu cấp (`/platform` và nhánh con) bị chặn hoàn toàn khỏi tự động hóa DOM.
 */
export function isRouteBlockedForScreenAgent(pathname: string): boolean {
  const cleanPath = pathname.split(/[?#]/, 1)[0]?.trim().toLowerCase() ?? '';
  return cleanPath === '/platform' || cleanPath.startsWith('/platform/');
}

/**
 * Kiểm tra phần tử hoặc bất kỳ phần tử cha nào (kể cả qua Shadow DOM host) nằm trong vùng cấm của Screen Agent.
 */
export function isIgnoredElement(element: Element | null): boolean {
  if (!element) return false;
  if (typeof element.matches === 'function' && element.matches(SELF_NOT_INTERACTIVE_SELECTOR)) {
    return true;
  }
  let current: Element | null = element;
  while (current) {
    if (typeof current.closest === 'function' && current.closest(SCREEN_AGENT_IGNORED_SELECTOR) !== null) {
      return true;
    }
    const root: Node | null = typeof current.getRootNode === 'function' ? current.getRootNode() : null;
    if (root && typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot && root.host) {
      current = root.host;
      continue;
    }
    break;
  }
  return false;
}

function hitTestPoint(x?: number, y?: number): Element | null {
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    typeof document === 'undefined' ||
    typeof document.elementFromPoint !== 'function'
  ) {
    return null;
  }
  return document.elementFromPoint(x, y);
}

/**
 * Xác định phần tử thực sự sẽ nhận cú click tại tọa độ `(x, y)` để phòng lỗi hit-test khi lớp phủ che lên nút gốc.
 */
export function resolveEffectiveTarget(element: HTMLElement, x?: number, y?: number): HTMLElement {
  const hit = hitTestPoint(x, y);
  if (hit) {
    if (isIgnoredElement(hit)) {
      if (hit instanceof HTMLElement) return hit;
      const ignoredAncestor = hit.closest<HTMLElement>(SCREEN_AGENT_IGNORED_SELECTOR);
      return ignoredAncestor ?? (hit as unknown as HTMLElement);
    }
    const hitInteractive = hit.closest<HTMLElement>(INTERACTIVE_ANCESTOR_SELECTOR);
    if (hitInteractive) return hitInteractive;
  }

  const originalInteractive = element.closest<HTMLElement>(INTERACTIVE_ANCESTOR_SELECTOR);
  if (originalInteractive) return originalInteractive;

  if (hit instanceof HTMLElement && hit !== document.body && hit !== document.documentElement) {
    return hit;
  }
  return element;
}

function normalizeLabel(raw: string | null | undefined): string {
  if (!raw) return '';
  const collapsed = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_LABEL_LENGTH) return collapsed;
  return collapsed.slice(0, MAX_LABEL_LENGTH).trimEnd();
}

/**
 * Trích xuất nhãn hiển thị ngắn gọn (tiếng Việt/Anh, tối đa 80 ký tự) của một phần tử để hiển thị trên Confirm Gate / HUD.
 */
export function extractElementLabel(element: HTMLElement): string {
  const ariaLabel = normalizeLabel(element.getAttribute('aria-label'));
  if (ariaLabel) return ariaLabel;

  const title = normalizeLabel(element.getAttribute('title'));
  if (title) return title;

  const text = normalizeLabel(element.innerText || element.textContent);
  if (text) return text;

  if (element instanceof HTMLInputElement && element.type !== 'password') {
    const value = normalizeLabel(element.value);
    if (value) return value;
  }

  return normalizeLabel(element.tagName.toLowerCase());
}

function matchesSelectorSelfOrAncestor(element: HTMLElement, selector: string): boolean {
  return element.matches(selector) || element.closest(selector) !== null;
}

/**
 * Bấm vào chỉ mở chỗ khác, không ghi gì: liên kết sang trang khác, thẻ (tab), nút mở menu hoặc hộp thoại. Chữ trên đó
 * ("Đơn từ cần bạn duyệt", "Lưu trữ 0", "Đăng ký nghỉ phép") không nói lên việc ghi dữ liệu nên không dò.
 */
function onlyOpens(element: HTMLElement): boolean {
  if (element.closest(`${DESTRUCTIVE_SELECTOR}, [data-confirm="commit"]`)) return false;
  if (element.matches('a[href]')) {
    const href = element.getAttribute('href') ?? '';
    return /^(?:\/(?!\/|api\/)|#.)/.test(href) && !element.hasAttribute('download');
  }
  if (element.matches('[role="tab"]')) return true;
  return element.matches('[aria-haspopup]:not([aria-haspopup="false"]), button[aria-expanded]') && !element.matches(SUBMIT_SELECTOR);
}

export type JevRisk = 'safe' | 'confirm' | 'fallback';

// Chỉ mô tả phần tử đích, không gửi giá trị ô nhập hay nội dung của cả hàng trong bảng.
export function describeControl(element: HTMLElement, action: ScreenConfirmRequest['action']) {
  const role = element.getAttribute('role');
  const input = element instanceof HTMLInputElement;
  const isField = action !== 'click' || input || element.matches('textarea, select, [contenteditable="true"]');
  const kind = role === 'tab' || role === 'switch' || role === 'checkbox' || role === 'option' ? role
    : input && element.type === 'checkbox' ? 'checkbox'
    : isField ? 'field'
    : element.matches('a, [role="link"]') ? 'link'
    : element.matches('button, [role="button"]') ? 'button' : 'other';
  const area = element.closest('[role="dialog"], [role="alertdialog"], dialog, .ant-modal, .ant-drawer') ? 'dialog'
    : element.closest('nav, aside, [role="navigation"], [role="tablist"]') ? 'navigation'
    : element.closest('form, [role="form"], .ant-form') ? 'form'
    : element.closest('[role="toolbar"]') ? 'toolbar' : 'page';
  let label: string;
  if (isField) {
    label = normalizeLabel(element.getAttribute('aria-label') || element.getAttribute('placeholder') ||
      element.getAttribute('name') || element.tagName.toLowerCase());
  } else if (element.matches('tr, [role="row"]')) {
    label = 'Dòng trong bảng';
  } else {
    label = extractElementLabel(element);
  }
  return {
    action, kind, area, label,
    opens_popup: element.matches('[aria-haspopup]:not([aria-haspopup="false"]), [aria-expanded]'),
    submit: element.matches(SUBMIT_SELECTOR),
  };
}

// Jev phân biệt nút mở form với hành động ghi thật. Các nút cam kết rõ ràng vẫn phải được xác nhận.
// "Lưu trữ", "Đăng ký" vừa là tên mục vừa là thao tác nên để Jev phân biệt theo ngữ cảnh.
const FINAL_ACTION = /^(?:lưu(?! trữ)|gửi|trình duyệt|duyệt|phê duyệt|xác nhận|nộp|ký|chốt|phát hành|ban hành|đăng(?! ký)|save|send|submit|approve|confirm)(?![\p{L}\p{N}])/iu;

/** Ở trang thì các nút này mở form trống, còn trong form hay hộp thoại thì chính là nút ghi. */
const CREATE_ACTION = /^(?:tạo|lập|giao|đăng ký)(?![\p{L}\p{N}])/iu;

export function applyJevRisk(
  local: ScreenRiskClassification,
  target: HTMLElement,
  review: JevRisk,
): ScreenRiskClassification {
  if (local.decision === 'block' || local.settled || review === 'fallback') return local;
  if (review === 'confirm') return { ...local, decision: 'confirm', risk: local.risk === 'safe' ? 'commit' : local.risk };
  const { kind, area } = describeControl(target, 'click');
  if (kind === 'button' && (area === 'form' || area === 'dialog') && CREATE_ACTION.test(local.label)) {
    return { ...local, decision: 'confirm', risk: local.risk === 'safe' ? 'commit' : local.risk };
  }
  if (local.decision !== 'confirm') return local;
  if (target.closest(`${DESTRUCTIVE_SELECTOR}, [data-confirm="commit"]`)) return local;
  const navigation = target.matches('a[href], [role="tab"]') &&
    /^(?:mở|xem|danh sách|lịch sử|đơn chờ|chờ)(?![\p{L}\p{N}])/iu.test(local.label);
  if ((local.risk === 'destructive' && !navigation) || FINAL_ACTION.test(local.label)) return local;
  if (target.matches(SUBMIT_SELECTOR) &&
      !/^(?:tìm|lọc|search|filter)(?![\p{L}\p{N}])/iu.test(local.label)) return local;
  return { ...local, decision: 'allow', risk: 'safe' };
}

/**
 * Phân loại rủi ro trước khi Trợ lý bấm vào một phần tử:
 * - Phần tử thuộc vùng cấm (kể cả qua hit-test tọa độ): `block`.
 * - Liên kết, thẻ, nút mở menu hoặc hộp thoại: `allow` ngay, không dò chữ.
 * - Nút mang tính hủy diệt / phê duyệt tài chính: luôn `confirm` (`destructive`).
 * - Nút ghi/gửi dữ liệu: `confirm` khi `all-mutations`, `allow` khi `destructive-only`.
 * - Phần tử đọc/điều hướng thông thường: `allow` (`safe`).
 */
export function classifyElementRisk(
  element: HTMLElement,
  confirmMode: ScreenConfirmMode,
  coords?: { readonly x: number; readonly y: number },
): ScreenRiskClassification {
  const hit = hitTestPoint(coords?.x, coords?.y);
  const effectiveTarget = resolveEffectiveTarget(element, coords?.x, coords?.y);
  const label = extractElementLabel(effectiveTarget) || extractElementLabel(element);

  if (isIgnoredElement(element) || isIgnoredElement(hit) || isIgnoredElement(effectiveTarget)) {
    return {
      decision: 'block',
      risk: 'destructive',
      label,
      reason: PROTECTED_ELEMENT_REASON,
    };
  }

  if (onlyOpens(effectiveTarget)) return { decision: 'allow', risk: 'safe', label, settled: true };

  const candidateTexts = [
    extractElementLabel(effectiveTarget),
    extractElementLabel(element),
    normalizeLabel(effectiveTarget.getAttribute('aria-label')),
    normalizeLabel(effectiveTarget.getAttribute('title')),
  ]
    .filter(Boolean)
    .map((text) => text.replace(LOOKALIKE_WORDS, ' '));

  const isDestructive =
    matchesSelectorSelfOrAncestor(effectiveTarget, DESTRUCTIVE_SELECTOR) ||
    matchesSelectorSelfOrAncestor(element, DESTRUCTIVE_SELECTOR) ||
    candidateTexts.some((text) => DESTRUCTIVE_REGEX.test(text));

  if (isDestructive) {
    return {
      decision: 'confirm',
      risk: 'destructive',
      label,
    };
  }

  const isCommit =
    matchesSelectorSelfOrAncestor(effectiveTarget, COMMIT_SELECTOR) ||
    matchesSelectorSelfOrAncestor(element, COMMIT_SELECTOR) ||
    candidateTexts.some((text) => COMMIT_REGEX.test(text));

  if (isCommit) {
    return {
      decision: confirmMode === 'all-mutations' ? 'confirm' : 'allow',
      risk: 'commit',
      label,
    };
  }

  return {
    decision: 'allow',
    risk: 'safe',
    label,
  };
}
