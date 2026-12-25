import { ObjectNotFoundError, ObjectTooLargeError } from '@enterprise-platform/adapter-storage';
import { S3DocumentStorage } from './s3-document-storage.js';

describe('S3DocumentStorage.readObject', () => {
  const make = (getObject: jest.Mock) => new S3DocumentStorage({ getObject } as never);

  it('trả byte và truyền trần dung lượng', async () => {
    const getObject = jest.fn(async () => ({ body: new Uint8Array([1]), contentType: 'x', sizeBytes: 1 }));
    await expect(make(getObject).readObject('k', 50)).resolves.toEqual({ body: new Uint8Array([1]) });
    expect(getObject).toHaveBeenCalledWith('k', { maxBytes: 50 });
  });

  it('không có object thì null, quá lớn thì too-large, lỗi khác ném tiếp', async () => {
    await expect(make(jest.fn().mockRejectedValue(new ObjectNotFoundError('k'))).readObject('k', 1)).resolves.toBeNull();
    await expect(make(jest.fn().mockRejectedValue(new ObjectTooLargeError('k', 9, 1))).readObject('k', 1)).resolves.toBe('too-large');
    await expect(make(jest.fn().mockRejectedValue(new Error('down'))).readObject('k', 1)).rejects.toThrow('down');
  });
});
