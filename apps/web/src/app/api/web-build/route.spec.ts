/** @jest-environment node */
import { GET } from './route';

describe('GET /api/web-build', () => {
  const original = process.env.NEXT_PUBLIC_BUILD_ID;
  afterEach(() => {
    if (original === undefined) delete process.env.NEXT_PUBLIC_BUILD_ID;
    else process.env.NEXT_PUBLIC_BUILD_ID = original;
  });

  it('trả mã bản dựng, không cho cache', async () => {
    process.env.NEXT_PUBLIC_BUILD_ID = 'abc123';
    const response = GET();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual({ id: 'abc123' });
  });

  it('chưa có mã thì trả chuỗi rỗng (phía trình duyệt bỏ qua)', async () => {
    delete process.env.NEXT_PUBLIC_BUILD_ID;
    expect(await GET().json()).toEqual({ id: '' });
  });
});
