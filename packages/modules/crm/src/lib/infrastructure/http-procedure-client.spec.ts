import { HttpProcedureClient } from './http-procedure-client.js';

const TENANT = 'tenant-1';

function client(respond: (url: string, init: RequestInit) => { status: number; body?: unknown }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const original = global.fetch;
  global.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const { status, body } = respond(url, init);
    return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { http: new HttpProcedureClient('http://procedure/api/procedure', () => 'token'), calls, restore: () => (global.fetch = original) };
}

describe('HttpProcedureClient: luồng duyệt của Kinh doanh', () => {
  it('không gắn tay định nghĩa do luồng duyệt quản lý làm cách duyệt', async () => {
    const { http, restore } = client(() => ({ status: 200, body: { id: 'd1', code: 'C', name: 'N', managedBy: { source: 'crm', ref: 'f', version: 1 } } }));
    try {
      await expect(http.publishedDefinition(TENANT, 'd1')).rejects.toMatchObject({ code: 'PROCEDURE_MANAGED', statusCode: 409 });
    } finally {
      restore();
    }
  });

  it('quy trình thường vẫn gắn được', async () => {
    const { http, restore } = client(() => ({ status: 200, body: { id: 'd1', code: 'C', name: 'N' } }));
    try {
      await expect(http.publishedDefinition(TENANT, 'd1')).resolves.toEqual({ id: 'd1', code: 'C', name: 'N' });
    } finally {
      restore();
    }
  });

  it('công bố định nghĩa: gửi service token và tenant; trả mã; lỗi nghiệp vụ là PROCEDURE_REJECTED (không thử lại), lỗi hạ tầng là 503', async () => {
    const ok = client(() => ({ status: 201, body: { id: 'd2', code: 'CODE', name: 'NAME' } }));
    try {
      await expect(ok.http.createManagedDefinition(TENANT, { source: 'crm', ref: 'f', version: 2, definition: {} })).resolves.toEqual({ id: 'd2', code: 'CODE', name: 'NAME' });
      expect(ok.calls[0].url).toBe('http://procedure/api/procedure/v1/internal/managed-definitions');
      expect(ok.calls[0].init.headers).toMatchObject({ 'x-tenant-id': TENANT, 'x-service-token': 'token' });
      expect(JSON.parse(ok.calls[0].init.body as string)).toMatchObject({ source: 'crm', ref: 'f', version: 2 });
    } finally {
      ok.restore();
    }
    const rejected = client(() => ({ status: 400, body: { message: 'Bước “X” chưa được phân vai RCSI.' } }));
    try {
      await expect(rejected.http.createManagedDefinition(TENANT, { source: 'crm', ref: 'f', version: 1, definition: {} })).rejects.toMatchObject({
        code: 'PROCEDURE_REJECTED',
        message: 'Bước “X” chưa được phân vai RCSI.',
      });
    } finally {
      rejected.restore();
    }
    const down = client(() => ({ status: 502, body: {} }));
    try {
      await expect(down.http.createManagedDefinition(TENANT, { source: 'crm', ref: 'f', version: 1, definition: {} })).rejects.toMatchObject({ code: 'PROCEDURE_UNAVAILABLE' });
    } finally {
      down.restore();
    }
  });

  it('tiến trình hồ sơ: 404 là rỗng, lỗi hạ tầng ném 503, dữ liệu sai bị từ chối', async () => {
    const missing = client(() => ({ status: 404, body: { code: 'not_found' } }));
    try {
      await expect(missing.http.stepOverview(TENANT, 'i1')).resolves.toBeUndefined();
    } finally {
      missing.restore();
    }
    const bad = client(() => ({ status: 200, body: { nope: true } }));
    try {
      await expect(bad.http.stepOverview(TENANT, 'i1')).rejects.toMatchObject({ code: 'PROCEDURE_UNAVAILABLE' });
    } finally {
      bad.restore();
    }
    const fine = client(() => ({ status: 200, body: { instanceCode: 'PR-1', status: 'running', steps: [] } }));
    try {
      await expect(fine.http.stepOverview(TENANT, 'i1')).resolves.toMatchObject({ instanceCode: 'PR-1' });
    } finally {
      fine.restore();
    }
  });
});
