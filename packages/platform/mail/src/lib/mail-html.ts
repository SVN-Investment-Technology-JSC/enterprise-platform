import sanitizeHtml from 'sanitize-html';

export interface SanitizedMailHtml {
  readonly html: string;
  /** Số ảnh từ bên ngoài đã bị chặn. */
  readonly blockedImages: number;
}

export interface SanitizeMailOptions {
  /** Cho phép ảnh http(s) từ bên ngoài. Mặc định tắt (chặn ảnh theo dõi). */
  readonly allowRemoteImages?: boolean;
  /** Ảnh nhúng theo `cid:` đã đổi sang `data:` URL. */
  readonly cidImages?: ReadonlyMap<string, string>;
}

/** Trên mức này cắt bớt trước khi làm sạch (thư rác khổng lồ làm treo trang). */
export const MAIL_HTML_MAX_BYTES = 2_000_000;

const TAGS = [
  'a', 'abbr', 'address', 'article', 'b', 'big', 'blockquote', 'br', 'caption', 'center', 'cite', 'code', 'col', 'colgroup', 'dd',
  'del', 'details', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'font', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header',
  'hr', 'i', 'img', 'ins', 'li', 'mark', 'ol', 'p', 'pre', 'q', 's', 'section', 'small', 'span', 'strike', 'strong', 'sub',
  'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'tt', 'u', 'ul',
];

/** Giá trị CSS không được chứa hàm tải tài nguyên hay mã. */
const SAFE_CSS_VALUE = /^(?!.*(?:url\s*\(|expression|javascript|@import|behavior|-moz-binding|image-set|\\)).*$/i;

const STYLE_PROPERTIES = [
  'color', 'background-color', 'font-size', 'font-family', 'font-weight', 'font-style', 'text-align', 'text-decoration', 'line-height',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding', 'padding-top', 'padding-right', 'padding-bottom',
  'padding-left', 'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-collapse', 'border-color',
  'border-style', 'border-width', 'width', 'height', 'max-width', 'min-width', 'vertical-align', 'white-space', 'list-style-type',
  'text-indent', 'letter-spacing', 'word-break', 'display',
  // Thư (hoá đơn, quảng cáo) giấu đoạn xem trước bằng các thuộc tính này; bỏ đi thì đoạn ẩn hiện ra đầu thư.
  'visibility', 'opacity', 'max-height', 'min-height', 'overflow', 'overflow-x', 'overflow-y', 'text-overflow', 'font', 'font-variant',
  // Nút bấm và khung trong thư.
  'border-radius', 'border-spacing', 'table-layout', 'text-transform', 'box-sizing', 'float', 'clear', 'background', 'overflow-wrap',
  'word-wrap', 'text-shadow', 'box-shadow',
];

const RASTER_DATA_URL = /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/=]+$/i;

/** Tên thuộc tính CSS viết thường (`DISPLAY:NONE` → `display:NONE`) để danh sách cho phép nhận ra; giá trị giữ nguyên. */
function lowerStyleNames(attribs: Record<string, string>): Record<string, string> {
  const style = attribs.style;
  if (typeof style !== 'string' || !/[A-Z]/.test(style)) return attribs;
  return { ...attribs, style: style.replace(/(^|;)\s*([A-Za-z-]+)\s*:/g, (_, sep: string, name: string) => `${sep}${name.toLowerCase()}:`) };
}

function safeHref(href: string): string | undefined {
  const value = href.trim();
  if (/^(?:https?:|mailto:|tel:)/i.test(value)) return value;
  if (value.startsWith('#')) return value;
  return undefined;
}

/**
 * Làm sạch HTML của thư: chỉ giữ thẻ định dạng, bỏ script/style/form/iframe/object, thuộc tính sự kiện và `url()` trong
 * CSS; liên kết chỉ http(s), mailto, tel và mở ở tab mới có `rel=noopener`; ảnh bên ngoài bị chặn (đếm lại) trừ khi cho phép;
 * `cid:` đổi sang ảnh nhúng. Kết quả còn phải hiển thị trong iframe sandbox không script kèm CSP; đây là lớp thứ nhất.
 */
export function sanitizeMailHtml(source: string, options: SanitizeMailOptions = {}): SanitizedMailHtml {
  let blockedImages = 0;
  const input = source.length > MAIL_HTML_MAX_BYTES ? source.slice(0, MAIL_HTML_MAX_BYTES) : source;
  const styles: Record<string, RegExp[]> = {};
  for (const property of STYLE_PROPERTIES) styles[property] = [SAFE_CSS_VALUE];

  const html = sanitizeHtml(input, {
    allowedTags: TAGS,
    allowedAttributes: {
      '*': ['style', 'dir', 'lang', 'title', 'align'],
      a: ['href', 'name', 'title', 'target', 'rel'],
      img: ['src', 'alt', 'title', 'width', 'height'],
      td: ['colspan', 'rowspan', 'valign', 'width', 'height', 'bgcolor'],
      th: ['colspan', 'rowspan', 'valign', 'width', 'height', 'bgcolor'],
      table: ['width', 'cellpadding', 'cellspacing', 'border', 'bgcolor'],
      font: ['color', 'face', 'size'],
      col: ['span', 'width'],
      ol: ['start', 'type'],
    },
    allowedStyles: { '*': styles },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https', 'data'] },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    transformTags: {
      // Chạy sau biến đổi riêng của từng thẻ (a, img) nên áp cho mọi thẻ.
      '*': (tagName, attribs) => ({ tagName, attribs: lowerStyleNames(attribs) }),
      a: (tagName, attribs) => {
        const next: Record<string, string> = { ...attribs };
        const href = typeof attribs.href === 'string' ? safeHref(attribs.href) : undefined;
        if (href) next.href = href;
        else delete next.href;
        if (href && !href.startsWith('#')) {
          next.target = '_blank';
          next.rel = 'noopener noreferrer nofollow';
        } else {
          delete next.target;
          delete next.rel;
        }
        return { tagName, attribs: next };
      },
      img: (tagName, attribs) => {
        const next: Record<string, string> = { ...attribs };
        const src = (attribs.src ?? '').trim();
        delete next.src;
        if (/^cid:/i.test(src)) {
          const resolved = options.cidImages?.get(src.slice(4).replace(/^<|>$/g, '').toLowerCase());
          if (resolved && RASTER_DATA_URL.test(resolved)) next.src = resolved;
        } else if (RASTER_DATA_URL.test(src)) {
          next.src = src;
        } else if (/^https?:\/\//i.test(src)) {
          if (options.allowRemoteImages) next.src = src;
          else {
            blockedImages += 1;
            next['data-blocked'] = '1';
          }
        }
        return { tagName, attribs: next };
      },
    },
    exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs.src && !frame.attribs['data-blocked'] ? true : false,
  });
  return { html, blockedImages };
}

/** Văn bản thuần từ HTML đã làm sạch, dùng khi thư không có phần text. */
export function htmlToPlainText(html: string): string {
  return sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} })
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
