import { BadRequestException } from '@nestjs/common';
import { readRequestProject } from './hrm-request-project-links.js';

describe('readRequestProject', () => {
  it('nhận id dự án nhập từ dữ liệu cũ (DA-IMP-*) dù không đúng version/variant RFC-4122', () => {
    expect(readRequestProject({ projectId: '7298bf20-f6bb-9732-d0a0-fbd3282f8cb3', projectCode: 'DA-IMP-591' })).toEqual({
      id: '7298bf20-f6bb-9732-d0a0-fbd3282f8cb3',
      code: 'DA-IMP-591',
      name: undefined,
    });
  });

  it('id rỗng nghĩa là không gắn dự án; id sai hình dạng bị từ chối', () => {
    expect(readRequestProject({ projectId: '  ' })).toBeUndefined();
    expect(readRequestProject({})).toBeUndefined();
    expect(() => readRequestProject({ projectId: 'khong-phai-uuid' })).toThrow(BadRequestException);
    expect(() => readRequestProject({ projectId: '7298bf20-f6bb-9732-d0a0' })).toThrow('Dự án không hợp lệ');
  });
});
