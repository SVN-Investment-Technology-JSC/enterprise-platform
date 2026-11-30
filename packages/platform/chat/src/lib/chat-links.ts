/** Một tin có thể dán rất nhiều liên kết; mục "Liên kết" chỉ lấy tối đa chừng này mỗi tin. */
export const CHAT_MAX_LINKS_PER_MESSAGE = 30;
const MAX_LINK_LENGTH = 2048;

/**
 * Ứng viên liên kết: bắt đầu bằng http:// hoặc https:// (không dính sau chữ, số, "@", "/", "." hay "-", để không bắt
 * nhầm giữa một chuỗi khác), kéo dài tới khoảng trắng hoặc ký tự không thể nằm trong URL viết tay.
 */
const LINK_CANDIDATE = /(?<![\w@/.-])https?:\/\/[^\s<>"'`{}|\\^\u00a0\u2000-\u200b\u2028\u2029\u3000]+/gi;

/** Dấu câu hay dính vào cuối liên kết trong câu văn ("xem https://a.vn/x." hay "(https://a.vn)"). */
const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', "'", '"', '’', '”', '…', '*', '_', '~', '>']);
const CLOSING_PAIRS: Readonly<Record<string, string>> = { ')': '(', ']': '[' };

function count(text: string, char: string): number {
  let total = 0;
  for (const item of text) if (item === char) total += 1;
  return total;
}

/** Bỏ dấu câu cuối; ngoặc đóng chỉ bỏ khi không có ngoặc mở tương ứng trong liên kết (giữ được link kiểu Wikipedia). */
function trimTrailing(candidate: string): string {
  let link = candidate;
  while (link.length > 0) {
    const last = link[link.length - 1];
    const opening = CLOSING_PAIRS[last];
    if (opening) {
      if (count(link, opening) >= count(link, last)) break;
      link = link.slice(0, -1);
      continue;
    }
    if (!TRAILING_PUNCTUATION.has(last)) break;
    link = link.slice(0, -1);
  }
  return link;
}

function validLink(candidate: string): URL | null {
  if (candidate.length > MAX_LINK_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname || url.username || url.password) return null;
  return url;
}

/**
 * Các liên kết http(s) trong nội dung một tin, theo thứ tự xuất hiện: bỏ dấu câu cuối, bỏ chuỗi không phải URL hợp lệ
 * (kể cả URL kèm tên đăng nhập/mật khẩu), trùng nhau chỉ lấy một, tối đa `CHAT_MAX_LINKS_PER_MESSAGE`.
 */
export function extractLinks(body: string): string[] {
  const links: string[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(LINK_CANDIDATE)) {
    const link = trimTrailing(match[0]);
    const url = validLink(link);
    if (!url) continue;
    const key = url.href;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push(link);
    if (links.length >= CHAT_MAX_LINKS_PER_MESSAGE) break;
  }
  return links;
}
