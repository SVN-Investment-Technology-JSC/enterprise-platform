import { CONNECT_CUSTOMER_THEME } from '@enterprise-platform/contracts-connect';
import { NOTO_SANS_BOLD_BASE64, NOTO_SANS_REGULAR_BASE64 } from './connect-export-font.generated.js';

/**
 * "Xuất cuộc trò chuyện (PDF)" của KHÁCH (mẫu màn 11). Bản xuất là ĐÚNG những gì khách đang thấy: bỏ tin đã xoá lịch sử phía mình, tin ngoài mốc
 * "Lưu lịch sử chat", tin đã tự xoá; tin thu hồi ghi "Tin nhắn đã được thu hồi"; tệp chỉ ghi tên (không link). KHÔNG BAO GIỜ có dữ liệu nội bộ của doanh
 * nghiệp (người phụ trách, nhãn, ghi chú nội bộ, trạng thái hộp thư, số điện thoại): mô hình xuất chỉ có các trường dưới đây (có test hợp đồng).
 *
 * Dựng bằng pdfkit (thuần JavaScript, đã có trong kho mã ở phân hệ Công việc) + Noto Sans nhúng sẵn nên chữ tiếng Việt không vỡ trên máy nào.
 */
export interface ConversationExportLine {
  readonly at: string;
  readonly sender: string;
  /** Tin của chính khách đang xuất. */
  readonly mine: boolean;
  readonly kind: 'text' | 'system' | 'call' | 'card' | 'deleted';
  readonly text: string;
  /** Tên tệp đính kèm (không link, không mã lưu trữ). */
  readonly files: readonly string[];
}

export interface ConversationExport {
  readonly tenantName: string;
  readonly title: string;
  readonly customerName: string;
  readonly exportedAt: string;
  /** Mốc "Lưu lịch sử chat" đang áp (ISO) hoặc null. */
  readonly since: string | null;
  /** Bớt tin cũ vì quá giới hạn số tin của một bản xuất. */
  readonly truncated: boolean;
  readonly lines: readonly ConversationExportLine[];
}

/** Hàng tin thô (đã lọc theo góc nhìn của khách ở tầng gọi). */
export interface ExportMessageRow {
  readonly id: string;
  readonly sender_type: 'staff' | 'customer' | 'system';
  readonly sender_id: string | null;
  readonly sender_name: string;
  readonly body: string;
  readonly kind: string;
  readonly created_at: Date;
  readonly deleted_at: Date | null;
}

const PICTOGRAPH = /\p{Extended_Pictographic}\uFE0F?/gu;

/** Font nhúng là bản cắt gọn (Latin + tiếng Việt): bỏ biểu tượng cảm xúc để PDF không hiện ô trống; tin chỉ có biểu tượng thì ghi rõ. */
export function exportText(text: string): string {
  const cleaned = text.replace(PICTOGRAPH, '').replace(/\u200D|\u20E3|\uFE0F/g, '').replace(/[ \t]+/g, ' ').trim();
  return cleaned || (text.trim() ? '(biểu tượng cảm xúc)' : '');
}

/** Dựng mô hình xuất từ các hàng tin (đã sắp cũ → mới). */
export function buildConversationExport(input: {
  readonly tenantName: string;
  readonly title: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly rows: readonly ExportMessageRow[];
  readonly files: ReadonlyMap<string, readonly string[]>;
  readonly since: Date | null;
  readonly truncated: boolean;
  readonly now?: Date;
}): ConversationExport {
  const lines = input.rows.map((row): ConversationExportLine => {
    const mine = row.sender_type === 'customer' && row.sender_id === input.customerId;
    const sender = mine ? `${input.customerName} (bạn)` : row.sender_type === 'system' ? input.tenantName : row.sender_name || (row.sender_type === 'staff' ? input.tenantName : 'Khách');
    if (row.deleted_at) return { at: row.created_at.toISOString(), sender, mine, kind: 'deleted', text: 'Tin nhắn đã được thu hồi', files: [] };
    const kind: ConversationExportLine['kind'] = row.kind === 'system' ? 'system' : row.kind === 'call' ? 'call' : row.kind === 'erp_card' ? 'card' : 'text';
    return { at: row.created_at.toISOString(), sender, mine, kind, text: exportText(row.body), files: input.files.get(row.id) ?? [] };
  });
  return {
    tenantName: input.tenantName,
    title: input.title,
    customerName: input.customerName,
    exportedAt: (input.now ?? new Date()).toISOString(),
    since: input.since ? input.since.toISOString() : null,
    truncated: input.truncated,
    lines,
  };
}

const ZONE = 'Asia/Ho_Chi_Minh';
const dayOf = (iso: string) => new Intl.DateTimeFormat('vi-VN', { timeZone: ZONE, weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso));
const timeOf = (iso: string) => new Intl.DateTimeFormat('vi-VN', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
const stampOf = (iso: string) => new Intl.DateTimeFormat('vi-VN', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric', hour12: false }).format(new Date(iso));

/** Tên tệp tải về: "tro-chuyen-<tên>-<ngày>.pdf" không dấu (Content-Disposition kèm bản UTF-8). */
export function exportFileName(title: string, at: Date = new Date()): string {
  const slug = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'cuoc-tro-chuyen';
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at).replace(/-/g, '');
  return `tro-chuyen-${slug}-${day}.pdf`;
}

const REGULAR = 'Sans';
const BOLD = 'SansBold';
const SIDE = 40;
const TOP = 96;
const BOTTOM = 48;

/** Vẽ bản xuất ra PDF A4 dọc: dải đầu xanh (tên doanh nghiệp, tên cuộc trò chuyện), mỗi ngày một vạch chia, tin của khách lệch phải màu xanh. */
export async function renderConversationPdf(model: ConversationExport): Promise<Buffer> {
  // Nạp pdfkit động (chỉ khi thật sự xuất PDF) để module này không kéo pdfkit/fontkit (ESM) vào đồ thị tĩnh của api/web — tránh lỗi gói bundle và transform jest.
  const { default: PDFDocument } = await import('pdfkit');
  const theme = CONNECT_CUSTOMER_THEME;
  const regular = Buffer.from(NOTO_SANS_REGULAR_BASE64, 'base64');
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: TOP, bottom: BOTTOM, left: SIDE, right: SIDE },
    bufferPages: true,
    font: regular as unknown as string,
    info: { Title: `Cuộc trò chuyện: ${model.title}`, Author: model.customerName, Subject: model.tenantName, Creator: 'SVN Connect', Producer: 'Enterprise Platform', CreationDate: new Date(model.exportedAt) },
  });
  doc.registerFont(REGULAR, regular);
  doc.registerFont(BOLD, Buffer.from(NOTO_SANS_BOLD_BASE64, 'base64'));
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const width = doc.page.width - SIDE * 2;
  const bottom = () => doc.page.height - BOTTOM;
  let y = TOP;
  const ensure = (height: number) => {
    if (y + height > bottom()) {
      doc.addPage();
      y = TOP;
    }
  };

  // Thông tin chung + lưu ý chính sách (như mẫu màn 11).
  doc.font(REGULAR).fontSize(9).fillColor(theme.muted);
  const meta = [
    `Người xuất: ${model.customerName} · Lúc ${stampOf(model.exportedAt)}`,
    model.since ? `Chỉ gồm tin từ ${stampOf(model.since)} (theo "Lưu lịch sử chat" của bạn).` : null,
    model.truncated ? 'Cuộc trò chuyện dài: bản xuất chỉ gồm các tin mới nhất.' : null,
    'Chứng từ ERP và nhật ký kiểm toán của công ty vẫn được lưu theo chính sách.',
  ].filter((line): line is string => Boolean(line));
  for (const line of meta) {
    doc.text(line, SIDE, y, { width });
    y += doc.heightOfString(line, { width }) + 2;
  }
  y += 8;

  let lastDay = '';
  if (model.lines.length === 0) {
    doc.font(REGULAR).fontSize(10).fillColor(theme.muted).text('Không có tin nhắn nào để xuất.', SIDE, y, { width });
  }
  for (const line of model.lines) {
    const day = dayOf(line.at);
    if (day !== lastDay) {
      ensure(28);
      y += 6;
      doc.moveTo(SIDE, y + 6).lineTo(SIDE + width, y + 6).lineWidth(0.5).strokeColor(theme.border).stroke();
      doc.font(BOLD).fontSize(8.5);
      const label = ` ${day} `;
      const w = doc.widthOfString(label) + 8;
      doc.rect(SIDE + (width - w) / 2, y, w, 13).fill(theme.surface);
      doc.fillColor(theme.muted).text(label, SIDE + (width - w) / 2, y + 1.5, { width: w, align: 'center', lineBreak: false });
      y += 20;
      lastDay = day;
    }
    if (line.kind === 'system' || line.kind === 'call') {
      const text = `${timeOf(line.at)} · ${line.text || (line.kind === 'call' ? 'Cuộc gọi' : 'Thông báo')}`;
      doc.font(REGULAR).fontSize(8.5);
      const h = doc.heightOfString(text, { width: width - 40, align: 'center' });
      ensure(h + 8);
      doc.fillColor(theme.muted).text(text, SIDE + 20, y, { width: width - 40, align: 'center' });
      y += h + 8;
      continue;
    }
    const bubbleWidth = width * 0.78;
    const x = line.mine ? SIDE + width - bubbleWidth : SIDE;
    const files = line.files.length > 0 ? `\n${line.files.map((name) => `[Tệp] ${exportText(name)}`).join('\n')}` : '';
    const body = `${line.text}${files}`.trim() || '(không có nội dung)';
    const head = `${line.sender} · ${timeOf(line.at)}`;
    doc.font(BOLD).fontSize(8);
    const headH = doc.heightOfString(head, { width: bubbleWidth - 16 });
    doc.font(REGULAR).fontSize(10);
    const bodyH = doc.heightOfString(body, { width: bubbleWidth - 16, lineGap: 1 });
    const h = headH + bodyH + 14;
    ensure(h + 6);
    const fill = line.mine ? theme.bubbleMine : line.kind === 'card' ? theme.cardBg : theme.bubbleOther;
    doc.roundedRect(x, y, bubbleWidth, h, 8).fill(fill);
    if (line.kind === 'card') doc.roundedRect(x, y, bubbleWidth, h, 8).lineWidth(0.6).strokeColor(theme.cardBorder).stroke();
    doc.font(BOLD).fontSize(8).fillColor(line.mine ? '#dbeafe' : theme.muted).text(head, x + 8, y + 6, { width: bubbleWidth - 16 });
    doc.font(REGULAR).fontSize(10).fillColor(line.mine ? theme.bubbleMineText : line.kind === 'deleted' ? theme.muted : theme.text).text(body, x + 8, y + 8 + headH, { width: bubbleWidth - 16, lineGap: 1 });
    y += h + 6;
  }

  // Đầu trang (dải xanh như thanh tiêu đề của mẫu) và chân trang (số trang) cho mọi trang.
  const range = doc.bufferedPageRange();
  for (let index = 0; index < range.count; index++) {
    doc.switchToPage(range.start + index);
    const savedBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.rect(0, 0, doc.page.width, 64).fill(theme.primary);
    doc.font(BOLD).fontSize(14).fillColor(theme.primaryText).text(model.title, SIDE, 16, { width: doc.page.width - SIDE * 2, lineBreak: false, ellipsis: true });
    doc.font(REGULAR).fontSize(9).fillColor('#dbeafe').text(model.tenantName, SIDE, 38, { width: doc.page.width - SIDE * 2, lineBreak: false, ellipsis: true });
    doc.font(REGULAR).fontSize(8).fillColor(theme.muted).text(`SVN Connect · Trang ${index + 1}/${range.count}`, SIDE, doc.page.height - 30, { width: doc.page.width - SIDE * 2, align: 'center', lineBreak: false });
    doc.page.margins.bottom = savedBottom;
  }
  doc.end();
  return finished;
}
