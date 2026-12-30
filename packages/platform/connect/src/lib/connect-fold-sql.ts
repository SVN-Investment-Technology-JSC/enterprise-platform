/** Bỏ dấu tiếng Việt trong SQL (tìm "bao gia" ra "báo giá") mà không cần tiện ích `unaccent`: `translate` từng ký tự có dấu sang ký tự không dấu. */
const VN_LETTERS: ReadonlyArray<readonly [string, string]> = [
  ['àáạảãâầấậẩẫăằắặẳẵ', 'a'], ['èéẹẻẽêềếệểễ', 'e'], ['ìíịỉĩ', 'i'], ['òóọỏõôồốộổỗơờớợởỡ', 'o'], ['ùúụủũưừứựửữ', 'u'], ['ỳýỵỷỹ', 'y'], ['đ', 'd'],
];
/** Chữ có dấu (thường và HOA: `lower()` của DB dùng LC_CTYPE "C" không hạ chữ HOA có dấu) và chữ không dấu tương ứng, cùng độ dài. */
export const VN_ACCENTED = VN_LETTERS.map(([chars]) => chars + chars.toUpperCase()).join('');
export const VN_PLAIN = VN_LETTERS.map(([chars, plain]) => plain.repeat(chars.length * 2)).join('');
export const foldSql = (expr: string) => `translate(lower(${expr}), '${VN_ACCENTED}', '${VN_PLAIN}')`;
