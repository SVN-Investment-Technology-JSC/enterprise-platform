/**
 * Nhãn dán của chat nội bộ: bộ Noto Emoji Animation của Google (CC BY 4.0), tệp hoạt ảnh Lottie tự host ở `/stickers/noto/<mã>.json`
 * (gốc của ERP, xem `apps/web/public/stickers`). Một nhãn dán là một tin `kind: 'text'` có `sticker` (cột `sticker_id`) và chữ dự phòng
 * {@link CHAT_STICKER_FALLBACK_BODY} cho bản app cũ. Id có dạng `noto-<mã điểm Unicode hex thường, nối bằng _>`.
 *
 * Danh sách nằm ở đây để máy chủ kiểm chặt id và mọi giao diện (web, trợ lý, mobile) dùng cùng bộ và cùng từ khoá gợi ý.
 */

export const CHAT_STICKER_FALLBACK_BODY = '[Nhãn dán]';
export const CHAT_STICKER_PATH_ROOT = '/stickers/noto';
/** Giấy phép hiển thị ở nơi ghi nguồn. */
export const CHAT_STICKER_CREDIT = 'Nhãn dán: Noto Emoji Animation của Google, giấy phép CC BY 4.0.';

export interface ChatStickerPack {
  readonly id: string;
  readonly label: string;
  readonly stickerIds: readonly string[];
}

export interface ChatStickerInfo {
  readonly pack: string;
  /** Từ khoá gợi ý: tiếng Việt có dấu và không dấu (chữ thường). */
  readonly keywords: readonly string[];
}

/** Mỗi mục: [mã điểm hex, từ khoá có dấu cách nhau bằng `|`]. */
type Def = readonly [string, string];

const PACK_DEFS: readonly { readonly id: string; readonly label: string; readonly items: readonly Def[] }[] = [
  {
    id: 'vui',
    label: 'Vui vẻ',
    items: [
      ['1f600', 'haha|hihi|cười|vui'],
      ['1f603', 'cười tươi|haha|vui'],
      ['1f604', 'cười|vui vẻ|hihi'],
      ['1f601', 'cười nhe răng|hihi|vui'],
      ['1f606', 'cười híp mắt|haha|cười lớn'],
      ['1f605', 'cười gượng|toát mồ hôi|ngại|haha'],
      ['1f923', 'cười lăn|haha|hahaha|buồn cười'],
      ['1f602', 'cười ra nước mắt|haha|hahaha|kaka|buồn cười'],
      ['1f642', 'mỉm cười|cười nhẹ|ok'],
      ['1f643', 'lộn ngược|đùa|mỉa mai'],
      ['1f609', 'nháy mắt|đùa|tinh nghịch'],
      ['1f60a', 'mắt cười|hạnh phúc|hihi|dễ thương'],
      ['1f60e', 'ngầu|đeo kính|cool'],
      ['1f929', 'ngưỡng mộ|wow|tuyệt vời|mê'],
      ['1f973', 'tiệc tùng|ăn mừng|chúc mừng'],
      ['1f607', 'thiên thần|ngoan|vô tội'],
      ['1f60b', 'ngon|thèm|ngon quá'],
      ['1f92a', 'điên|hài hước|bựa'],
      ['1f911', 'tiền|giàu|lương|thưởng'],
      ['1f914', 'suy nghĩ|nghĩ|hmm|thắc mắc'],
      ['1f92b', 'suỵt|bí mật|im lặng'],
      ['1f644', 'trợn mắt|chán|thôi đi'],
      ['1f62c', 'ngượng|nhăn nhó|ngại'],
      ['1fae1', 'chào|kính chào|tuân lệnh|vâng'],
    ],
  },
  {
    id: 'yeu',
    label: 'Yêu thương',
    items: [
      ['1f970', 'yêu|thương|hạnh phúc'],
      ['1f60d', 'yêu|mê|thích|tim'],
      ['1f618', 'hôn|thơm|yêu'],
      ['2764_fe0f', 'tim|yêu|trái tim|love'],
      ['1f49b', 'tim vàng|yêu'],
      ['1f49a', 'tim xanh lá|yêu'],
      ['1f499', 'tim xanh dương|yêu'],
      ['1f49c', 'tim tím|yêu'],
      ['1f495', 'hai trái tim|yêu'],
      ['1f496', 'tim lấp lánh|yêu'],
      ['1f48b', 'nụ hôn|hôn|môi'],
      ['1faf6', 'tay trái tim|yêu thương|thương'],
      ['1f917', 'ôm|cảm ơn|ôm cái nào'],
      ['1fac2', 'ôm|hai người ôm|an ủi'],
    ],
  },
  {
    id: 'buon',
    label: 'Buồn & giận',
    items: [
      ['1f622', 'buồn|khóc|huhu'],
      ['1f62d', 'khóc to|huhu|khóc lớn|buồn'],
      ['1f625', 'thất vọng|nhẹ nhõm|phù'],
      ['1f614', 'buồn|trầm ngâm|chán'],
      ['1f61e', 'thất vọng|buồn|tiếc'],
      ['1f97a', 'cầu xin|năn nỉ|thương|làm ơn'],
      ['1f621', 'giận|tức|điên'],
      ['1f620', 'giận dữ|tức giận|cáu'],
      ['1f631', 'hét|sợ|hoảng|ôi trời'],
      ['1f628', 'sợ|hoảng'],
      ['1f630', 'lo lắng|toát mồ hôi|căng thẳng'],
      ['1f633', 'đỏ mặt|ngại|xấu hổ'],
      ['1f616', 'bực bội|khó chịu'],
      ['1f612', 'chán|bực|khó chịu'],
    ],
  },
  {
    id: 'met',
    label: 'Mệt & ốm',
    items: [
      ['1f629', 'mệt|kiệt sức|chán'],
      ['1f62b', 'mệt mỏi|stress'],
      ['1f62a', 'buồn ngủ|ngủ|mệt'],
      ['1f634', 'ngủ|ngủ ngon|zzz'],
      ['1f971', 'ngáp|buồn ngủ|chán'],
      ['1f975', 'nóng|nắng'],
      ['1f976', 'lạnh|rét'],
      ['1f912', 'sốt|ốm|bệnh'],
      ['1f637', 'khẩu trang|ốm|bệnh'],
      ['1f915', 'đau|băng đầu|bị thương'],
      ['1f922', 'buồn nôn|ốm'],
      ['1f927', 'hắt hơi|cảm|ốm'],
      ['1f635', 'choáng|chóng mặt'],
      ['1f974', 'say|choáng váng'],
      ['1f60c', 'nhẹ nhõm|thư giãn'],
    ],
  },
  {
    id: 'tay',
    label: 'Cử chỉ',
    items: [
      ['1f44d', 'ok|oke|okie|được|thích|like|tuyệt|đồng ý|tốt'],
      ['1f44e', 'không thích|dislike|không|dở'],
      ['1f44f', 'vỗ tay|giỏi|hoan hô|chúc mừng|tuyệt'],
      ['1f64f', 'cảm ơn|cám ơn|thanks|xin|nhờ|lạy|cầu nguyện'],
      ['1f44c', 'ok|oke|được|đồng ý'],
      ['1f91d', 'bắt tay|hợp tác|đồng ý|thoả thuận'],
      ['1f64c', 'hoan hô|vạn tuế|yeah'],
      ['1f4aa', 'mạnh mẽ|cố lên|khoẻ|cơ bắp|cố gắng'],
      ['1f44b', 'chào|vẫy tay|tạm biệt|hello|bye|xin chào'],
      ['1f44a', 'đấm|nắm đấm'],
      ['270a', 'nắm đấm|đoàn kết|cố lên'],
      ['261d_fe0f', 'một|chỉ lên|nhất'],
      ['270b', 'dừng|chặn|giơ tay|đợi'],
      ['1f440', 'nhìn|xem|ngó|mắt'],
    ],
  },
  {
    id: 'mung',
    label: 'Ăn mừng',
    items: [
      ['1f389', 'chúc mừng|tiệc|pháo giấy|congrats'],
      ['1f38a', 'chúc mừng|hoa giấy'],
      ['1f388', 'bóng bay|sinh nhật'],
      ['1f381', 'quà|tặng|thưởng'],
      ['1f386', 'pháo hoa|ăn mừng|năm mới'],
      ['2728', 'lấp lánh|đẹp'],
      ['1f31f', 'sao|toả sáng|xuất sắc'],
      ['2b50', 'sao|ngôi sao|đánh giá'],
      ['1f3c6', 'cúp|vô địch|chiến thắng|nhất'],
      ['1f947', 'huy chương vàng|nhất|giải nhất'],
      ['1f948', 'huy chương bạc|nhì'],
      ['1f949', 'huy chương đồng|ba'],
      ['1f451', 'vương miện|vua|đỉnh'],
      ['1f48e', 'kim cương|đá quý'],
      ['1f4af', '100|tuyệt đối|điểm 10|hoàn hảo'],
      ['1f525', 'lửa|nóng|đỉnh|hot|cháy'],
      ['1f680', 'tên lửa|bứt phá|thành công'],
      ['1f382', 'bánh sinh nhật|sinh nhật|chúc mừng sinh nhật'],
      ['1f37e', 'sâm panh|chúc mừng'],
      ['1f3af', 'trúng đích|mục tiêu|đúng'],
    ],
  },
  {
    id: 'viec',
    label: 'Công việc',
    items: [
      ['1f4a1', 'ý tưởng|bóng đèn|sáng kiến'],
      ['1f4da', 'sách|học|tài liệu'],
      ['1f4bb', 'máy tính|laptop|làm việc'],
      ['1f4c8', 'tăng|tăng trưởng|doanh thu'],
      ['1f4c9', 'giảm|sụt'],
      ['1f4ca', 'biểu đồ|báo cáo|thống kê'],
      ['23f0', 'báo thức|giờ|muộn|trễ|deadline'],
      ['23f3', 'chờ|đợi|đang chạy'],
      ['1f4e6', 'hàng|gói|giao hàng|đóng gói'],
      ['1f514', 'chuông|thông báo|nhắc'],
      ['1f512', 'khoá|bảo mật|riêng tư'],
      ['2699_fe0f', 'bánh răng|cài đặt|máy móc'],
      ['1f6e0_fe0f', 'dụng cụ|sửa|bảo trì|bảo dưỡng'],
      ['2705', 'xong|hoàn thành|đã xong|duyệt|đúng'],
      ['274c', 'sai|không|từ chối|huỷ'],
      ['2757', 'chú ý|quan trọng|lưu ý'],
      ['2753', 'hỏi|câu hỏi|không hiểu'],
      ['26a0_fe0f', 'cảnh báo|nguy hiểm|cẩn thận'],
      ['1f6a8', 'khẩn cấp|báo động|còi'],
      ['1f6a7', 'thi công|đang làm|đang sửa'],
      ['1f4b8', 'tiền|chi phí|thanh toán|lương'],
      ['270f_fe0f', 'bút|viết|ghi chú'],
      ['1f50b', 'pin|sạc|hết pin|năng lượng'],
      ['1f4f7', 'chụp ảnh|ảnh|camera'],
    ],
  },
  {
    id: 'dethuong',
    label: 'Dễ thương',
    items: [
      ['1f431', 'mèo|meo|dễ thương'],
      ['1f43c', 'gấu trúc|dễ thương'],
      ['1f43b', 'gấu'],
      ['1f423', 'gà con|chíp'],
      ['1f422', 'rùa|chậm'],
      ['1f339', 'hoa hồng|tặng hoa'],
      ['1f338', 'hoa anh đào|hoa'],
      ['1f33c', 'hoa|hướng dương'],
      ['1f340', 'may mắn|cỏ bốn lá'],
      ['1f308', 'cầu vồng|đẹp'],
      ['1f31e', 'nắng|mặt trời|chào buổi sáng'],
      ['2615', 'cà phê|cafe|trà|nghỉ giải lao'],
      ['1f353', 'dâu'],
      ['1f349', 'dưa hấu'],
    ],
  },
];

/** Bỏ dấu, chữ thường, gộp khoảng trắng: dùng cho tìm kiếm và gợi ý (so khớp không phân biệt dấu). */
export function normalizeChatStickerText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const stickerId = (code: string) => `noto-${code}`;

export const CHAT_STICKER_PACKS: readonly ChatStickerPack[] = PACK_DEFS.map((pack) => ({
  id: pack.id,
  label: pack.label,
  stickerIds: pack.items.map(([code]) => stickerId(code)),
}));

export const CHAT_STICKERS: Readonly<Record<string, ChatStickerInfo>> = Object.fromEntries(
  PACK_DEFS.flatMap((pack) =>
    pack.items.map(([code, words]) => {
      const accented = words.split('|');
      return [stickerId(code), { pack: pack.id, keywords: [...new Set([...accented, ...accented.map(normalizeChatStickerText)])] }] as const;
    }),
  ),
);

export function isChatStickerId(value: unknown): value is string {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CHAT_STICKERS, value);
}

/** Đường tới tệp Lottie của nhãn dán (tương đối với gốc ERP). */
export function chatStickerPath(id: string): string {
  return `${CHAT_STICKER_PATH_ROOT}/${id.replace(/^noto-/, '')}.json`;
}

function codePointsOf(id: string): number[] {
  return id
    .replace(/^noto-/, '')
    .split('_')
    .map((part) => Number.parseInt(part, 16));
}

/** Emoji tương ứng (hiện thay khi không tải được hoạt ảnh). */
export function chatStickerEmoji(id: string): string {
  return String.fromCodePoint(...codePointsOf(id));
}

/** Nhãn dán có cùng emoji với chuỗi cho trước (một emoji duy nhất, có hoặc không có ký tự biến thể), nếu có. */
export function chatStickerIdForEmoji(emoji: string): string | null {
  const points = [...emoji.trim()].map((char) => (char.codePointAt(0) ?? 0).toString(16));
  if (points.length === 0 || points.length > 8) return null;
  const bare = points.filter((point) => point !== 'fe0f');
  for (const candidate of [points, bare, [...bare.slice(0, 1), 'fe0f', ...bare.slice(1)]]) {
    const id = stickerId(candidate.join('_'));
    if (isChatStickerId(id)) return id;
  }
  return null;
}

const SEARCH_INDEX: readonly { readonly id: string; readonly words: readonly string[] }[] = Object.entries(CHAT_STICKERS).map(([id, info]) => ({
  id,
  words: [...new Set(info.keywords.map(normalizeChatStickerText))],
}));

/**
 * Gợi ý nhãn dán cho đoạn chữ người dùng gõ: một emoji trùng nhãn dán, hoặc một từ khoá (không phân biệt dấu). Khớp nguyên từ khoá
 * xếp trước, rồi tới từ khoá bắt đầu bằng chữ đã gõ. Chuỗi dài hơn {@link CHAT_STICKER_SUGGEST_MAX_CHARS} không gợi ý.
 */
export const CHAT_STICKER_SUGGEST_MAX_CHARS = 24;
export function suggestChatStickers(text: string, limit = 12, options: { readonly prefix?: boolean } = {}): string[] {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > CHAT_STICKER_SUGGEST_MAX_CHARS || /\n/.test(trimmed)) return [];
  const byEmoji = chatStickerIdForEmoji(trimmed);
  if (byEmoji) return [byEmoji];
  const query = normalizeChatStickerText(trimmed);
  if (query.length < 2 || !/^[a-z0-9 ]+$/.test(query)) return [];
  const exact: string[] = [];
  const starts: string[] = [];
  for (const entry of SEARCH_INDEX) {
    if (entry.words.includes(query)) exact.push(entry.id);
    else if (options.prefix && entry.words.some((word) => word.startsWith(query))) starts.push(entry.id);
  }
  return [...exact, ...starts].slice(0, limit);
}

/** Tìm trong bảng nhãn dán (khớp một phần từ khoá). */
export function searchChatStickers(text: string, limit = 60): string[] {
  const query = normalizeChatStickerText(text);
  if (!query) return [];
  const hits: string[] = [];
  for (const entry of SEARCH_INDEX) if (entry.words.some((word) => word.includes(query))) hits.push(entry.id);
  return hits.slice(0, limit);
}
