/** Một bảng trong tệp xuất ra. */
export interface ExportTable {
  readonly title: string;
  readonly headers: readonly string[];
  readonly rows: readonly (readonly (string | number)[])[];
  /** Độ rộng từng cột (số ký tự) nếu muốn đặt tay; vắng hoặc `undefined` thì tự khớp nội dung. */
  readonly columnWidths?: readonly (number | undefined)[];
  /** Cột nào xuống dòng trong ô (giữ cả dấu xuống dòng) và canh lên đầu ô. */
  readonly wrapColumns?: readonly boolean[];
  /** Định dạng số của Excel theo cột (vd `#,##0` để hiện dấu phân cách hàng nghìn); vắng thì để mặc định. */
  readonly numberFormats?: readonly (string | undefined)[];
}

/** Một trang tính: vài dòng giới thiệu ở đầu rồi lần lượt các bảng. */
export interface ExportSheet {
  /** Tên trang tính, tối đa 31 ký tự theo giới hạn của Excel. */
  readonly name: string;
  readonly intro?: readonly string[];
  readonly tables: readonly ExportTable[];
}

/** Tên nhóm dự án để hiện; khoá rỗng là dự án chưa thuộc nhóm nào. */
export const groupLabel = (key: string) => key || 'Chưa phân nhóm';
