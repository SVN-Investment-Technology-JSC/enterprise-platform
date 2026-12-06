/**
 * Họp bằng link: phần thuần (không React) về đường dẫn `/meet/<mã>`: dựng, nhận diện trong tin chat, mở cửa sổ họp.
 * Link chia sẻ dùng gốc công khai của ERP; link dán trong chat của gốc khác (kể cả tên miền khác) không được coi là link họp của mình.
 */

export const MEETING_PATH = '/meet';
/** Gốc công khai dùng khi dựng link để chia sẻ ngoài trình duyệt hiện tại (ví dụ máy chủ chưa trả `url`). */
export const MEETING_PUBLIC_ORIGIN = 'https://erp.svndts.com';

const CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,39}$/;

/** Mã hợp lệ (chữ, số, gạch; 6-40 ký tự) hay `null`. Dấu cách hai đầu bỏ đi; không đổi hoa/thường (máy chủ so không phân biệt). */
export function normalizeMeetingCode(raw: string | null | undefined): string | null {
  const code = (raw ?? '').trim();
  return CODE.test(code) ? code : null;
}

export const meetingPath = (code: string): string => `${MEETING_PATH}/${encodeURIComponent(code)}`;

/** Mã họp trong một địa chỉ (dán trong chat), chỉ khi cùng gốc với trang hoặc đúng gốc công khai; còn lại `null`. */
export function meetingCodeFromHref(href: string, origin: string): string | null {
  let url: URL;
  try {
    url = new URL(href.trim(), `${origin}/`);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.origin !== origin && url.origin !== MEETING_PUBLIC_ORIGIN) return null;
  const match = /^\/meet\/([^/]+)\/?$/.exec(url.pathname);
  if (!match) return null;
  try {
    return normalizeMeetingCode(decodeURIComponent(match[1] as string));
  } catch {
    return null;
  }
}

/** Dòng chữ chia sẻ vào chat: tên cuộc họp và link (link tách riêng một dòng để tự thành link bấm được). */
export function meetingShareText(title: string, url: string, scheduledAt?: string): string {
  const when = scheduledAt && !Number.isNaN(Date.parse(scheduledAt)) ? ` (${new Date(scheduledAt).toLocaleString('vi-VN')})` : '';
  return `Mời bạn tham gia cuộc họp "${title}"${when}:\n${url}`;
}

/** Giờ dự kiến hiển thị (giờ địa phương); sai dạng thì rỗng. */
export function formatMeetingTime(iso: string | undefined): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return '';
  return new Date(iso).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });
}
