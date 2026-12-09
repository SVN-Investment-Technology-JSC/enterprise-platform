import type { ExportSheet } from './report-export';

const BORDER = {
  top: { style: 'thin', color: { rgb: 'CBD5E1' } },
  bottom: { style: 'thin', color: { rgb: 'CBD5E1' } },
  left: { style: 'thin', color: { rgb: 'CBD5E1' } },
  right: { style: 'thin', color: { rgb: 'CBD5E1' } },
};

type Cell = string | number;

/**
 * Sinh tệp `.xlsx` ở trình duyệt, mỗi `ExportSheet` một trang tính: các dòng giới thiệu in nghiêng, rồi từng bảng
 * với tên bảng in đậm, hàng tiêu đề có nền, ô có viền; giữa hai bảng cách một dòng trống. Ô chữ luôn ghi dạng chữ
 * (kể cả khi bắt đầu bằng `=`), nên dữ liệu không bao giờ chạy như công thức.
 */
/** Thư viện Excel nặng nên chỉ tải khi người dùng bấm xuất. */
export async function downloadReportXlsx(fileName: string, sheets: readonly ExportSheet[]): Promise<void> {
  const XLSX = await import('xlsx-js-style');
  const workbook = XLSX.utils.book_new();
  for (const sheet of sheets) {
    const rows: Cell[][] = [];
    /** Kiểu của từng dòng, để tô sau khi dựng trang tính. */
    const kinds: ('intro' | 'title' | 'header' | 'body' | 'blank')[] = [];
    /** Cột xuống dòng của bảng chứa từng dòng dữ liệu (nếu bảng khai báo). */
    const wraps: (readonly boolean[] | undefined)[] = [];
    const formats: (readonly (string | undefined)[] | undefined)[] = [];
    for (const line of sheet.intro ?? []) {
      rows.push([line]);
      kinds.push('intro');
      wraps.push(undefined);
      formats.push(undefined);
    }
    for (const table of sheet.tables) {
      if (rows.length > 0) {
        rows.push([]);
        kinds.push('blank');
        wraps.push(undefined);
        formats.push(undefined);
      }
      rows.push([table.title]);
      kinds.push('title');
      wraps.push(undefined);
      formats.push(undefined);
      rows.push([...table.headers]);
      kinds.push('header');
      wraps.push(undefined);
      formats.push(undefined);
      for (const row of table.rows) {
        rows.push([...row]);
        kinds.push('body');
        wraps.push(table.wrapColumns);
        formats.push(table.numberFormats);
      }
      if (table.rows.length === 0) {
        rows.push(['Không có dữ liệu']);
        kinds.push('body');
        wraps.push(undefined);
        formats.push(undefined);
      }
    }

    const ws = XLSX.utils.aoa_to_sheet(rows);
    const columns = Math.max(1, ...sheet.tables.map((table) => table.headers.length));
    rows.forEach((row, r) => {
      const kind = kinds[r];
      if (kind === 'blank') return;
      // Dòng giới thiệu và tên bảng chỉ một ô; hàng tiêu đề và dữ liệu thì đủ số cột của bảng.
      const width = kind === 'intro' || kind === 'title' ? 1 : Math.max(row.length, 1);
      for (let c = 0; c < width; c += 1) {
        const ref = XLSX.utils.encode_cell({ r, c });
        if (!ws[ref]) ws[ref] = { t: 's', v: '' };
        const numberFormat = kind === 'body' && typeof row[c] === 'number' ? formats[r]?.[c] : undefined;
        if (numberFormat) ws[ref].z = numberFormat;
        ws[ref].s =
          kind === 'intro'
            ? { font: { italic: true, color: { rgb: '475569' } } }
            : kind === 'title'
              ? { font: { bold: true, sz: 13, color: { rgb: '1E3A8A' } } }
              : kind === 'header'
                ? {
                    border: BORDER,
                    font: { bold: true },
                    fill: { patternType: 'solid', fgColor: { rgb: 'DCE6F4' } },
                    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
                  }
                : {
                    border: BORDER,
                    // "Biểu đồ" bằng ký tự ■: tô xanh cho dễ nhìn.
                    font: typeof row[c] === 'string' && /^■+$/.test(String(row[c])) ? { color: { rgb: '2563EB' } } : {},
                    alignment: wraps[r]?.[c]
                      ? { horizontal: 'left', vertical: 'top', wrapText: true }
                      : { horizontal: typeof row[c] === 'number' ? 'right' : 'left', vertical: wraps[r] ? 'top' : 'center' },
                  };
      }
    });
    // Độ rộng cột khớp nội dung của bảng (bỏ qua dòng giới thiệu, vốn dài cả câu và chỉ nằm ở cột A).
    ws['!cols'] = Array.from({ length: columns }, (_, c) => ({
      // Bảng đặt độ rộng tay thì theo đó; không thì khớp nội dung.
      wch:
        sheet.tables.map((table) => table.columnWidths?.[c]).find((width) => width !== undefined) ??
        Math.min(
          48,
          Math.max(
            8,
            ...rows
              .filter((_row, r) => kinds[r] === 'header' || kinds[r] === 'body')
              .map((row) => String(row[c] ?? '').length + 2),
          ),
        ),
    }));
    XLSX.utils.book_append_sheet(workbook, ws, sheet.name.slice(0, 31));
  }
  XLSX.writeFile(workbook, fileName);
}
