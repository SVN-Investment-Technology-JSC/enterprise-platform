import { chatFileContentType } from './chat-file-type';

describe('loại tệp gửi qua chat', () => {
  it('ZIP trên Windows (x-zip-compressed) quy về application/zip để chat công việc nhận', () => {
    expect(chatFileContentType({ name: 'ho-so.zip', type: 'application/x-zip-compressed' })).toBe('application/zip');
    expect(chatFileContentType({ name: 'a.ZIP', type: 'application/x-zip' })).toBe('application/zip');
  });

  it('tệp không có loại hoặc octet-stream (kéo từ Kho NAS) suy từ đuôi tệp', () => {
    expect(chatFileContentType({ name: 'ho-so.zip', type: '' })).toBe('application/zip');
    expect(chatFileContentType({ name: 'ho-so.zip', type: 'application/octet-stream' })).toBe('application/zip');
    expect(chatFileContentType({ name: 'Bao cao.PDF', type: '' })).toBe('application/pdf');
    expect(chatFileContentType({ name: 'bang.xlsx', type: 'application/octet-stream' })).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });

  it('loại đã rõ thì giữ nguyên; đuôi lạ không đoán bừa', () => {
    expect(chatFileContentType({ name: 'a.png', type: 'image/png' })).toBe('image/png');
    expect(chatFileContentType({ name: 'a.exe', type: 'application/octet-stream' })).toBe('application/octet-stream');
    expect(chatFileContentType({ name: 'khong-duoi', type: '' })).toBe('');
  });
});
