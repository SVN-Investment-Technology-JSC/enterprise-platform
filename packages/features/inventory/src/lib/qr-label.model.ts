import { qrContentForCode } from '@enterprise-platform/contracts-inventory';

/** Một mã cần in tem. */
export interface QrLabelItem {
  /** Mã sản phẩm: cũng là nội dung của mã QR. */
  readonly code: string;
  readonly name: string;
  readonly unit?: string;
  /** Vị trí kệ/ô (dạng chữ), nếu có. */
  readonly location?: string;
}

export type QrLabelSizeId = '50x30' | '70x40' | 'a4-3x8';

export interface QrLabelSize {
  readonly id: QrLabelSizeId;
  readonly label: string;
  /** Kích thước một tem (mm). */
  readonly widthMm: number;
  readonly heightMm: number;
  /** Trang in (mm) và lưới tem; cuộn tem là một tem mỗi trang. */
  readonly pageWidthMm: number;
  readonly pageHeightMm: number;
  readonly columns: number;
  readonly rows: number;
  /** Cạnh mã QR (mm). */
  readonly qrMm: number;
  /** Cỡ chữ (pt) của mã, tên, dòng phụ. */
  readonly codePt: number;
  readonly namePt: number;
  readonly metaPt: number;
  /** Khổ giấy khai cho `@page`. */
  readonly pageCss: string;
}

export const QR_LABEL_SIZES: readonly QrLabelSize[] = [
  {
    id: '50x30',
    label: 'Tem 50 × 30 mm',
    widthMm: 50,
    heightMm: 30,
    pageWidthMm: 50,
    pageHeightMm: 30,
    columns: 1,
    rows: 1,
    qrMm: 23,
    codePt: 8,
    namePt: 6.5,
    metaPt: 6,
    pageCss: '50mm 30mm',
  },
  {
    id: '70x40',
    label: 'Tem 70 × 40 mm',
    widthMm: 70,
    heightMm: 40,
    pageWidthMm: 70,
    pageHeightMm: 40,
    columns: 1,
    rows: 1,
    qrMm: 31,
    codePt: 11,
    namePt: 8.5,
    metaPt: 7.5,
    pageCss: '70mm 40mm',
  },
  {
    id: 'a4-3x8',
    label: 'Giấy A4, lưới 3 × 8 (24 tem)',
    widthMm: 70,
    heightMm: 37.125,
    pageWidthMm: 210,
    pageHeightMm: 297,
    columns: 3,
    rows: 8,
    qrMm: 28,
    codePt: 10,
    namePt: 8,
    metaPt: 7,
    pageCss: 'A4',
  },
];

export const DEFAULT_QR_LABEL_SIZE: QrLabelSizeId = '50x30';
export const MAX_QR_COPIES = 99;

export function labelSizeOf(id: string | undefined): QrLabelSize {
  return QR_LABEL_SIZES.find((size) => size.id === id) ?? QR_LABEL_SIZES[0];
}

/** Số bản mỗi mã: số nguyên từ 1 đến `MAX_QR_COPIES`; giá trị lạ về 1. */
export function clampCopies(value: unknown): number {
  const copies = Math.trunc(Number(value));
  if (!Number.isFinite(copies) || copies < 1) return 1;
  return Math.min(copies, MAX_QR_COPIES);
}

/** Nhân bản mỗi mã `copies` lần, giữ thứ tự; bỏ mã rỗng và gộp mã trùng (mỗi mã chỉ in theo số bản đã chọn). */
export function expandLabels(items: readonly QrLabelItem[], copies: number): QrLabelItem[] {
  const seen = new Set<string>();
  const unique = items.filter((item) => {
    const code = qrContentForCode(item.code);
    if (!code || seen.has(code)) return false;
    seen.add(code);
    return true;
  });
  const count = clampCopies(copies);
  return unique.flatMap((item) => Array.from({ length: count }, () => ({ ...item, code: qrContentForCode(item.code) })));
}

/** Chia tem vào các trang in: cuộn tem một tem mỗi trang, A4 theo lưới (đủ hàng, đủ cột mới sang trang mới). */
export function paginateLabels<T>(labels: readonly T[], size: QrLabelSize): T[][] {
  const perPage = size.columns * size.rows;
  const pages: T[][] = [];
  for (let start = 0; start < labels.length; start += perPage) pages.push(labels.slice(start, start + perPage));
  return pages;
}

/** Số tem mỗi trang của khổ giấy (cuộn tem là 1). */
export function labelsPerPage(size: QrLabelSize): number {
  return size.columns * size.rows;
}

/** Số ô đầu trang cần bỏ qua hợp lệ: 0 đến (số tem mỗi trang - 1); khổ cuộn tem luôn là 0. */
export function clampSkip(value: unknown, size: QrLabelSize): number {
  const skip = Math.trunc(Number(value));
  if (!Number.isFinite(skip) || skip < 0) return 0;
  return Math.min(skip, labelsPerPage(size) - 1);
}

/** Số trang cần in cho `count` tem (kể cả `skip` ô đầu bỏ trống để dùng lại tờ giấy đã in dở). */
export function pageCountFor(count: number, size: QrLabelSize, skip = 0): number {
  if (count <= 0) return 0;
  return Math.ceil((count + clampSkip(skip, size)) / labelsPerPage(size));
}

/**
 * Sắp tem vào lưới của các trang, liền nhau từ ô đầu (hoặc sau `skip` ô trống để dùng lại tờ A4 đã in dở): mọi mã,
 * mọi lần chọn dồn chung vào một lô nên không tốn trang cho từng mã. Ô trống là `null`.
 */
export function layoutLabelPages<T>(labels: readonly T[], size: QrLabelSize, skip = 0): (T | null)[][] {
  const cells: (T | null)[] = [...Array.from({ length: clampSkip(skip, size) }, () => null), ...labels];
  const perPage = labelsPerPage(size);
  const pages: (T | null)[][] = [];
  for (let start = 0; start < cells.length; start += perPage) pages.push(cells.slice(start, start + perPage));
  return pages;
}

/** CSS in: chỉ in vùng tem, vừa khổ giấy/tem. `rootId` là phần tử chứa các trang tem. */
export function printCss(size: QrLabelSize, rootId: string): string {
  return [
    `#${rootId}{display:none}`,
    '@media print{',
    `body>*:not(#${rootId}){display:none!important}`,
    `#${rootId}{display:block!important;position:static!important;width:auto!important;height:auto!important;transform:none!important}`,
    'html,body{margin:0!important;padding:0!important;background:#fff!important;overflow:visible!important;height:auto!important}',
    `@page{size:${size.pageCss};margin:0}`,
    '}',
  ].join('');
}
