import {
  isOfficeConvertible,
  OFFICE_PREVIEW_EXTENSIONS,
  OFFICE_PREVIEW_MAX_BYTES,
  mediaTypeOf,
  PREVIEW_MAX_BYTES,
  previewBlocker,
  previewKindOf,
  stepIndex,
  tooLargeMessage,
  UNSUPPORTED_MESSAGE,
  unsupportedMessage,
} from './preview-kind';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MB = 1024 * 1024;

describe('previewKindOf', () => {
  it('nhận loại theo đuôi tệp, không phân biệt hoa thường', () => {
    expect(previewKindOf('Hoa-don.PDF', 'application/pdf')).toBe('pdf');
    expect(previewKindOf('anh.jpeg', 'image/jpeg')).toBe('image');
    expect(previewKindOf('a.docx', DOCX)).toBe('docx');
    expect(previewKindOf('Thanh toán hóa đơn.xlsx', XLSX)).toBe('spreadsheet');
    expect(previewKindOf('bang-ke.csv', 'text/csv')).toBe('csv');
    expect(previewKindOf('ghi-chu.txt', 'text/plain')).toBe('text');
    expect(previewKindOf('cau-hinh.json', 'application/json')).toBe('text');
    expect(previewKindOf('clip.mp4', 'video/mp4')).toBe('video');
    expect(previewKindOf('ghi-am.mp3', 'audio/mpeg')).toBe('audio');
  });

  it('đuôi quyết định trước loại nội dung: .csv gắn nhãn ms-excel của Windows vẫn là CSV', () => {
    expect(previewKindOf('xuat-tu-windows.csv', 'application/vnd.ms-excel')).toBe('csv');
    expect(previewKindOf('a.xlsx', 'application/octet-stream')).toBe('spreadsheet');
  });

  it('tên không có đuôi quen thì dựa vào loại nội dung', () => {
    expect(previewKindOf('tep-khong-duoi', 'application/pdf')).toBe('pdf');
    expect(previewKindOf('tep-khong-duoi', 'image/png; charset=binary')).toBe('image');
    expect(previewKindOf('tep-khong-duoi', XLSX)).toBe('spreadsheet');
    expect(previewKindOf('tep-khong-duoi', 'text/csv')).toBe('csv');
  });

  it('loại không xem được: .xls, .doc, .pptx, nén, SVG, loại lạ, ms-excel không đuôi', () => {
    expect(previewKindOf('cu.xls', 'application/vnd.ms-excel')).toBeUndefined();
    expect(previewKindOf('cu.doc', 'application/msword')).toBeUndefined();
    expect(previewKindOf('bai-giang.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation')).toBeUndefined();
    expect(previewKindOf('goi.zip', 'application/zip')).toBeUndefined();
    // Đuôi đã biết là không xem được thì không cứu bằng loại nội dung.
    expect(previewKindOf('doi-duoi.xls', XLSX)).toBeUndefined();
    expect(previewKindOf('logo.svg', 'image/svg+xml')).toBeUndefined();
    expect(previewKindOf('lạ.bin', 'application/octet-stream')).toBeUndefined();
    expect(previewKindOf('khong-ten', 'application/vnd.ms-excel')).toBeUndefined();
    expect(previewKindOf('trang.html', 'text/html')).toBeUndefined();
    expect(previewKindOf('trang', undefined)).toBeUndefined();
  });
});

describe('unsupportedMessage / previewBlocker', () => {
  it('báo riêng cho .xls và nén, chung cho tệp lạ', () => {
    expect(unsupportedMessage('cu.xls')).toContain('.xls');
    expect(unsupportedMessage('goi.ZIP')).toContain('.zip');
    expect(unsupportedMessage('la.bin')).toBe(UNSUPPORTED_MESSAGE);
  });

  it('tệp lạ bị chặn từ đầu', () => {
    expect(previewBlocker({ fileName: 'cu.xls', contentType: 'application/vnd.ms-excel', sizeBytes: 10 })).toContain('.xls');
    expect(previewBlocker({ fileName: 'a.bin', contentType: 'application/octet-stream' })).toBe(UNSUPPORTED_MESSAGE);
  });

  it('tệp phải dựng trong trình duyệt mà quá trần thì bị chặn, kèm gợi ý tải về', () => {
    const over = (PREVIEW_MAX_BYTES.spreadsheet ?? 0) + 1;
    const message = previewBlocker({ fileName: 'lon.xlsx', contentType: XLSX, sizeBytes: over });
    expect(message).toBe(tooLargeMessage(PREVIEW_MAX_BYTES.spreadsheet ?? 0));
    expect(message).toContain('15 MB');
    expect(message).toContain('tải về');
    expect(previewBlocker({ fileName: 'lon.xlsx', contentType: XLSX, sizeBytes: 15 * MB })).toBeUndefined();
    expect(previewBlocker({ fileName: 'lon.csv', contentType: 'text/csv', sizeBytes: 6 * MB })).toContain('5 MB');
    expect(previewBlocker({ fileName: 'lon.docx', contentType: DOCX, sizeBytes: 30 * MB })).toContain('25 MB');
  });

  it('PDF, ảnh, video do trình duyệt tự mở dần nên không đặt trần; dung lượng không rõ thì cho qua', () => {
    expect(previewBlocker({ fileName: 'to.pdf', contentType: 'application/pdf', sizeBytes: 500 * MB })).toBeUndefined();
    expect(previewBlocker({ fileName: 'to.mp4', contentType: 'video/mp4', sizeBytes: 500 * MB })).toBeUndefined();
    expect(previewBlocker({ fileName: 'a.xlsx', contentType: XLSX })).toBeUndefined();
  });
});

describe('stepIndex', () => {
  it('chuyển tới/lui và đứng yên ở đầu, cuối danh sách (không vòng lại)', () => {
    expect(stepIndex(1, 4, 1)).toBe(2);
    expect(stepIndex(1, 4, -1)).toBe(0);
    expect(stepIndex(0, 4, -1)).toBe(0);
    expect(stepIndex(3, 4, 1)).toBe(3);
    expect(stepIndex(0, 0, 1)).toBe(0);
  });
});

describe('mediaTypeOf (loại của URL blob xem trước)', () => {
  it('PDF luôn application/pdf, kể cả khi máy chủ báo octet-stream', () => {
    expect(mediaTypeOf('pdf', 'a.pdf', 'application/octet-stream')).toBe('application/pdf');
    expect(mediaTypeOf('pdf', 'khong-duoi', '')).toBe('application/pdf');
  });

  it('ảnh/video/âm thanh theo đuôi tệp, rồi theo loại máy chủ nếu đúng nhóm, không bao giờ octet-stream', () => {
    expect(mediaTypeOf('image', 'a.JPG', 'binary/octet-stream')).toBe('image/jpeg');
    expect(mediaTypeOf('image', 'anh', 'image/webp')).toBe('image/webp');
    expect(mediaTypeOf('image', 'anh', 'application/octet-stream')).toBe('image/png');
    expect(mediaTypeOf('video', 'clip.mov', '')).toBe('video/quicktime');
    expect(mediaTypeOf('video', 'clip', 'video/webm; codecs=vp9')).toBe('video/webm');
    expect(mediaTypeOf('audio', 'ghi-am.m4a', 'application/octet-stream')).toBe('audio/mp4');
    // Đuôi lệch nhóm (tệp .mp4 mà khung coi là âm thanh) thì không dùng đuôi.
    expect(mediaTypeOf('audio', 'a.mp4', 'audio/mp4')).toBe('audio/mp4');
  });
});

describe('previewKindOf khi máy chủ báo loại chung chung', () => {
  it('các loại hay gửi vẫn xem trước được theo đuôi tệp', () => {
    for (const [name, kind] of [['a.pdf', 'pdf'], ['b.docx', 'docx'], ['c.xlsx', 'spreadsheet'], ['d.png', 'image'], ['e.jpg', 'image'], ['f.csv', 'csv'], ['g.txt', 'text']] as const) {
      expect(previewKindOf(name, 'application/octet-stream')).toBe(kind);
      expect(previewKindOf(name, '')).toBe(kind);
      expect(previewKindOf(name, 'binary/octet-stream')).toBe(kind);
    }
  });
});

describe('xem trước Office đời cũ qua bản PDF (convertOffice)', () => {
  const convert = { convertOffice: true };

  it('chỉ các đuôi chuyển được, và chỉ khi nơi dùng bật convertOffice', () => {
    expect(OFFICE_PREVIEW_EXTENSIONS).toEqual(['doc', 'xls', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf']);
    for (const name of ['a.doc', 'b.XLS', 'c.ppt', 'd.pptx', 'e.odt', 'f.ods', 'g.odp', 'h.rtf']) {
      expect(isOfficeConvertible(name)).toBe(true);
      expect(previewKindOf(name, 'application/octet-stream', convert)).toBe('pdf');
      expect(previewKindOf(name, 'application/octet-stream')).toBeUndefined();
      expect(previewBlocker({ fileName: name }, convert)).toBeUndefined();
      expect(previewBlocker({ fileName: name })).toBeTruthy();
    }
  });

  it('không đụng docx/xlsx/csv/pdf và không bao giờ nhận tệp nén', () => {
    expect(previewKindOf('a.docx', DOCX, convert)).toBe('docx');
    expect(previewKindOf('a.xlsx', XLSX, convert)).toBe('spreadsheet');
    expect(previewKindOf('a.pdf', 'application/pdf', convert)).toBe('pdf');
    for (const name of ['a.zip', 'a.rar', 'a.7z', 'a.exe', 'doc', '']) {
      expect(isOfficeConvertible(name)).toBe(false);
      expect(previewKindOf(name, undefined, convert)).toBeUndefined();
    }
    expect(previewBlocker({ fileName: 'a.zip' }, convert)).toContain('.zip');
  });

  it('tệp nguồn lớn hơn 20 MB bị chặn trước khi xin bản PDF', () => {
    expect(OFFICE_PREVIEW_MAX_BYTES).toBe(20 * MB);
    expect(previewBlocker({ fileName: 'a.doc', sizeBytes: 20 * MB }, convert)).toBeUndefined();
    expect(previewBlocker({ fileName: 'a.doc', sizeBytes: 20 * MB + 1 }, convert)).toContain('20 MB');
  });
});
