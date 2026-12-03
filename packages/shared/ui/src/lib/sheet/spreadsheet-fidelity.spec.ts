import { Workbook } from 'exceljs';
import {
  OFFICE_THEME_COLORS,
  applyTint,
  buildWorksheetGrid,
  estimateTextWidth,
  fontStack,
  readWorkbookPreview,
  resolveColor,
  themePalette,
} from './spreadsheet-preview';

async function roundTrip(workbook: Workbook): Promise<Workbook> {
  const buffer = await workbook.xlsx.writeBuffer();
  const bytes = new Uint8Array(buffer as ArrayBuffer);
  return new Workbook().xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}

async function gridOf(build: (sheet: ReturnType<Workbook['addWorksheet']>) => void) {
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet('S');
  build(sheet);
  const loaded = await roundTrip(workbook);
  return buildWorksheetGrid(loaded.worksheets[0] as never, false);
}

describe('chữ xuống dòng và chữ tràn sang ô trống', () => {
  it('ô không xuống dòng: chữ dài tràn sang các ô trống bên phải (không bẻ giữa từ), ô bị phủ thành null', async () => {
    const grid = await gridOf((sheet) => {
      sheet.getColumn(1).width = 8;
      sheet.getColumn(2).width = 8;
      sheet.getColumn(3).width = 8;
      sheet.getColumn(4).width = 30;
      sheet.getCell('A1').value = 'Chuyển khoản qua ngân hàng';
      sheet.getCell('D1').value = 'x';
    });
    const row = grid.rows[0]?.cells ?? [];
    expect(row[0]).toMatchObject({ text: 'Chuyển khoản qua ngân hàng' });
    expect(row[0]?.wrap).toBeUndefined();
    expect(row[0]?.colSpan).toBeGreaterThan(1);
    expect(row[1]).toBeNull();
    // Dừng khi gặp ô có chữ: ô D giữ nguyên.
    expect(row[3]).toMatchObject({ text: 'x' });
  });

  it('ô wrapText thì giữ trong ô (không tràn), đánh dấu wrap', async () => {
    const grid = await gridOf((sheet) => {
      sheet.getColumn(1).width = 8;
      sheet.getCell('A1').value = 'Người đề nghị thanh toán';
      sheet.getCell('A1').alignment = { wrapText: true };
      sheet.getCell('D1').value = 'x';
    });
    const first = grid.rows[0]?.cells[0];
    expect(first?.wrap).toBe(true);
    expect(first?.colSpan).toBeUndefined();
    expect(grid.rows[0]?.cells[1]).not.toBeNull();
  });

  it('số, chữ căn phải/giữa và ô gộp không tràn; chữ đủ chỗ trong ô thì không tràn', async () => {
    const grid = await gridOf((sheet) => {
      sheet.getColumn(1).width = 6;
      sheet.getCell('A1').value = 123456789012;
      sheet.getCell('A2').value = 'Chữ rất dài căn phải';
      sheet.getCell('A2').alignment = { horizontal: 'right' };
      sheet.getCell('A3').value = 'Chữ rất dài ô gộp';
      sheet.mergeCells('A3:B3');
      sheet.getColumn(5).width = 20;
      sheet.getCell('E1').value = 'x';
      sheet.getColumn(2).width = 30;
      sheet.getCell('A4').value = 'Ngắn';
      sheet.getCell('B4').value = 'x';
    });
    expect(grid.rows[0]?.cells[0]?.colSpan).toBeUndefined();
    expect(grid.rows[1]?.cells[0]?.colSpan).toBeUndefined();
    expect(grid.rows[2]?.cells[0]?.colSpan).toBe(2);
    expect(grid.rows[3]?.cells[0]?.colSpan).toBeUndefined();
  });

  it('ước lượng bề rộng chữ tăng theo số ký tự, cỡ chữ và chữ đậm', () => {
    expect(estimateTextWidth('abcdef', 14)).toBeGreaterThan(estimateTextWidth('abc', 14));
    expect(estimateTextWidth('abc', 20)).toBeGreaterThan(estimateTextWidth('abc', 14));
    expect(estimateTextWidth('ABC', 14, true)).toBeGreaterThan(estimateTextWidth('ABC', 14));
  });
});

describe('viền ô', () => {
  it('cạnh chung giữa hai ô chỉ vẽ một lần (ở ô trên/ô trái); cạnh trên/trái chỉ ở dòng/cột đầu', async () => {
    const grid = await gridOf((sheet) => {
      sheet.getCell('A1').value = 'a';
      sheet.getCell('B1').value = 'b';
      sheet.getCell('A2').value = 'c';
      sheet.getCell('B2').value = 'd';
      sheet.getCell('A1').border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' } };
      sheet.getCell('A2').border = { top: { style: 'thin' }, bottom: { style: 'medium', color: { argb: 'FFFF0000' } } };
      sheet.getCell('B2').border = { left: { style: 'thin' }, right: { style: 'thick' } };
    });
    const [a1, b1] = grid.rows[0]?.cells ?? [];
    const [a2, b2] = grid.rows[1]?.cells ?? [];
    expect(a1?.border).toMatchObject({ top: { width: 1, style: 'solid', color: '#000000' }, left: { width: 1 }, bottom: { width: 1 } });
    // A1 phải = B1.left (chưa đặt) hoặc A1.right (chưa đặt): không có cạnh phải.
    expect(a1?.border?.right).toBeUndefined();
    // B1 không có viền riêng nhưng cạnh trên của hàng đầu không đặt, cạnh dưới lấy từ B2.top (không đặt): không viền.
    expect(b1?.border).toBeUndefined();
    // A2: cạnh phải lấy từ B2.left; cạnh dưới là của chính nó; cạnh trên đã do A1 vẽ.
    expect(a2?.border?.right).toMatchObject({ width: 1, style: 'solid' });
    expect(a2?.border?.bottom).toMatchObject({ width: 2, style: 'solid', color: '#ff0000' });
    expect(a2?.border?.top).toBeUndefined();
    expect(b2?.border?.right).toMatchObject({ width: 3, style: 'solid' });
  });

  it('ô gộp lấy cạnh ở các ô rìa của vùng gộp; kiểu nét đứt, chấm, đôi', async () => {
    const grid = await gridOf((sheet) => {
      sheet.getCell('A1').value = 'Tiêu đề';
      sheet.mergeCells('A1:C1');
      sheet.getCell('C1').border = { right: { style: 'dashed' } };
      sheet.getCell('A2').value = 'x';
      sheet.getCell('A2').border = { bottom: { style: 'dotted' }, right: { style: 'double' } };
    });
    const title = grid.rows[0]?.cells[0];
    expect(title?.colSpan).toBe(3);
    expect(title?.border?.right).toMatchObject({ style: 'dashed' });
    expect(grid.rows[1]?.cells[0]?.border).toMatchObject({ bottom: { style: 'dotted' }, right: { style: 'double', width: 3 } });
  });
});

describe('chiều cao dòng, đường lưới, bề rộng cột', () => {
  it('chiều cao dòng pt sang điểm ảnh; dòng không đặt thì không có height; chiều cao mặc định theo sheet', async () => {
    const grid = await gridOf((sheet) => {
      sheet.getCell('A1').value = 'a';
      sheet.getRow(1).height = 30;
      sheet.getCell('A2').value = 'b';
    });
    expect(grid.rows[0]?.height).toBe(40);
    expect(grid.rows[1]?.height).toBeUndefined();
    expect(grid.defaultRowHeight).toBe(20);
  });

  it('showGridLines: bật theo mặc định, tắt khi tệp tắt', async () => {
    const on = await gridOf((sheet) => {
      sheet.getCell('A1').value = 'a';
    });
    expect(on.showGridLines).toBe(true);
    const off = await gridOf((sheet) => {
      sheet.views = [{ showGridLines: false }];
      sheet.getCell('A1').value = 'a';
    });
    expect(off.showGridLines).toBe(false);
  });

  it('cột rộng hơn 480 điểm ảnh không bị cắt (đến 800)', async () => {
    const grid = await gridOf((sheet) => {
      sheet.getColumn(1).width = 90;
      sheet.getCell('A1').value = 'a';
    });
    expect(grid.columns[0]?.width).toBe(635);
  });
});

describe('màu theme, font, rich text, indent', () => {
  it('màu theme kèm tint của chữ và nền theo bảng Office; ARGB bỏ kênh alpha', async () => {
    const grid = await gridOf((sheet) => {
      sheet.getCell('A1').value = 'a';
      sheet.getCell('A1').font = { color: { theme: 4, tint: 0.4 } as never };
      sheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { theme: 5 } as never };
      sheet.getCell('B1').value = 'b';
      sheet.getCell('B1').font = { color: { argb: 'FF123456' } };
    });
    expect(grid.rows[0]?.cells[0]?.style).toMatchObject({ color: applyTint(OFFICE_THEME_COLORS[4] as string, 0.4), background: '#ed7d31' });
    expect(grid.rows[0]?.cells[1]?.style?.color).toBe('#123456');
  });

  it('resolveColor: theme, tint âm làm tối, indexed, không xác định', () => {
    expect(resolveColor({ theme: 1 } as never)).toBe('#000000');
    expect(resolveColor({ theme: 0 } as never)).toBe('#ffffff');
    const darker = resolveColor({ theme: 4, tint: -0.25 } as never) as string;
    expect(darker).not.toBe('#4472c4');
    expect(Number.parseInt(darker.slice(1, 3), 16)).toBeLessThan(0x44);
    expect(resolveColor({ indexed: 10 } as never)).toBe('#ff0000');
    expect(resolveColor({} as never)).toBeUndefined();
    expect(resolveColor(undefined)).toBeUndefined();
    expect(applyTint('#808080', 0)).toBe('#808080');
    expect(applyTint('#808080', 0.5)).toBe('#c0c0c0');
  });

  it('bảng màu theme lấy từ chính tệp khi có, không thì dùng bảng Office', async () => {
    const workbook = new Workbook();
    workbook.addWorksheet('S').getCell('A1').value = 1;
    const loaded = await roundTrip(workbook);
    // Tệp do exceljs ghi có theme riêng (accent1 = #4f81bd), không phải bảng Office mới.
    expect(themePalette(loaded)).toHaveLength(12);
    expect(themePalette(loaded)[4]).toBe('#4f81bd');
    // exceljs lộ `model` qua getter nên dùng một workbook giả để kiểm phần đọc XML theme.
    const fake = {
      model: {
        themes: {
          theme1:
            '<a:clrScheme><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:accent1><a:srgbClr val="FF0000"/></a:accent1></a:clrScheme>',
        },
      },
    } as unknown as Workbook;
    const palette = themePalette(fake);
    expect(palette[4]).toBe('#ff0000');
    expect(palette[0]).toBe('#ffffff');
    expect(themePalette({ model: {} } as unknown as Workbook)).toEqual(OFFICE_THEME_COLORS);
    expect(palette[5]).toBe(OFFICE_THEME_COLORS[5]);
  });

  it('font: tên, cỡ pt sang px, dự phòng theo kiểu có chân/không chân', async () => {
    const grid = await gridOf((sheet) => {
      sheet.getCell('A1').value = 'a';
      sheet.getCell('A1').font = { name: 'Arial', size: 10, bold: true };
      sheet.getCell('B1').value = 'b';
      sheet.getCell('B1').font = { name: 'Times New Roman', size: 12 };
    });
    expect(grid.rows[0]?.cells[0]?.style).toMatchObject({ fontSize: 13.3, bold: true });
    expect(grid.rows[0]?.cells[0]?.style?.fontFamily).toContain("'Arial'");
    expect(grid.rows[0]?.cells[1]?.style?.fontSize).toBe(16);
    expect(grid.rows[0]?.cells[1]?.style?.fontFamily).toContain('serif');
    expect(fontStack("Evil'; } body { display:none")).not.toMatch(/[;{}]/);
    expect(fontStack('Courier New')).toContain('monospace');
    expect(fontStack(undefined)).toBeUndefined();
  });

  it('rich text giữ từng đoạn với kiểu riêng; text vẫn là chữ thuần', async () => {
    const grid = await gridOf((sheet) => {
      sheet.getCell('A1').value = {
        richText: [
          { text: 'Phần ', font: { bold: true } },
          { text: 'dành cho', font: { italic: true, underline: true, color: { argb: 'FFFF0000' }, size: 12 } },
        ],
      };
    });
    const cell = grid.rows[0]?.cells[0];
    expect(cell?.text).toBe('Phần dành cho');
    expect(cell?.runs).toMatchObject([
      { text: 'Phần ', bold: true },
      { text: 'dành cho', italic: true, underline: true, color: '#ff0000', fontSize: 16 },
    ]);
  });

  it('thụt lề và căn dọc', async () => {
    const grid = await gridOf((sheet) => {
      sheet.getCell('A1').value = 'a';
      sheet.getCell('A1').alignment = { indent: 2, vertical: 'top' };
    });
    expect(grid.rows[0]?.cells[0]).toMatchObject({ indent: 2, style: { verticalAlign: 'top' } });
  });
});

describe('ảnh nhúng', () => {
  // PNG 1x1 trong suốt.
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAmAnH5wAAAABJRU5ErkJggg==';

  it('giữ ảnh neo theo ô kèm kích thước; ảnh neo ngoài vùng dữ liệu bị bỏ', async () => {
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet('S');
    for (let r = 1; r <= 6; r += 1) sheet.getCell(`A${r}`).value = r;
    sheet.getCell('C3').value = 'x';
    const id = workbook.addImage({ base64: PNG, extension: 'png' });
    sheet.addImage(id, { tl: { col: 1, row: 1 }, ext: { width: 120, height: 40 } });
    sheet.addImage(id, { tl: { col: 20, row: 50 }, ext: { width: 10, height: 10 } });
    const loaded = await roundTrip(workbook);
    const grid = buildWorksheetGrid(loaded.worksheets[0] as never, false);
    expect(grid.images).toHaveLength(1);
    expect(grid.images[0]).toMatchObject({ col: 1, row: 1, width: 120, height: 40 });
    expect(grid.images[0]?.src).toMatch(/^data:image\/png;base64,/);
  });
});

describe('readWorkbookPreview', () => {
  it('truyền bảng màu theme của tệp vào lưới', async () => {
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet('S');
    sheet.getCell('A1').value = 'a';
    sheet.getCell('A1').font = { color: { theme: 4 } as never };
    const buffer = await workbook.xlsx.writeBuffer();
    const bytes = new Uint8Array(buffer as ArrayBuffer);
    const [source] = await readWorkbookPreview(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(source?.build().rows[0]?.cells[0]?.style?.color).toMatch(/^#[0-9a-f]{6}$/);
  });
});
