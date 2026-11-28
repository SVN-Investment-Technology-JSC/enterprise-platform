import { HttpFinanceAccess, interpretFinanceDecision } from './http-finance-access.js';

const INPUT = { tenantId: 't1', userId: 'u1', sessionId: 's1' };
const reply = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
const reader = (fetcher: jest.Mock, token = 'secret') =>
  new HttpFinanceAccess('http://platform/decisions', token, fetcher as unknown as typeof fetch);
const permissionsAsked = (fetcher: jest.Mock) =>
  fetcher.mock.calls.map(([, init]) => (JSON.parse(init.body) as { permission: string }).permission);

describe('HttpFinanceAccess', () => {
  it('có finance.read (kể cả quản trị tenant, finance.manage): true sau một lần hỏi, moduleKey finance, kèm service token', async () => {
    const fetcher = jest.fn().mockResolvedValue(reply({ allowed: true }));
    await expect(reader(fetcher).canViewVouchers(INPUT)).resolves.toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('http://platform/decisions');
    expect(init.headers['x-service-token']).toBe('secret');
    expect(JSON.parse(init.body)).toEqual({
      sessionId: 's1',
      userId: 'u1',
      tenantId: 't1',
      moduleKey: 'finance',
      permission: 'finance.read',
    });
  });

  it('không có finance.read nhưng duyệt phiếu thu: true (hỏi tiếp finance.receipt.approve)', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(reply({ allowed: false, code: 'PERMISSION_DENIED' }))
      .mockResolvedValueOnce(reply({ allowed: true }));
    await expect(reader(fetcher).canViewVouchers(INPUT)).resolves.toBe(true);
    expect(permissionsAsked(fetcher)).toEqual(['finance.read', 'finance.receipt.approve']);
  });

  it('chỉ có quyền lập phiếu (thiếu cả hai quyền): false', async () => {
    const fetcher = jest.fn().mockResolvedValue(reply({ allowed: false, code: 'PERMISSION_DENIED' }));
    await expect(reader(fetcher).canViewVouchers(INPUT)).resolves.toBe(false);
    expect(permissionsAsked(fetcher)).toEqual(['finance.read', 'finance.receipt.approve']);
  });

  it('chưa mua Tài chính hoặc không vào được Tài chính: false, không hỏi thêm', async () => {
    for (const code of ['MODULE_NOT_ENTITLED', 'MODULE_ROLE_FORBIDDEN', 'SESSION_INACTIVE']) {
      const fetcher = jest.fn().mockResolvedValue(reply({ allowed: false, code }));
      await expect(reader(fetcher).canViewVouchers(INPUT)).resolves.toBe(false);
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });

  it('lỗi mạng, HTTP lỗi, thiếu phiên hay thiếu token: false, không ném', async () => {
    await expect(reader(jest.fn().mockRejectedValue(new Error('down'))).canViewVouchers(INPUT)).resolves.toBe(false);
    await expect(reader(jest.fn().mockResolvedValue(reply({}, false))).canViewVouchers(INPUT)).resolves.toBe(false);
    const unused = jest.fn();
    await expect(reader(unused).canViewVouchers({ ...INPUT, sessionId: undefined })).resolves.toBe(false);
    await expect(reader(unused, '').canViewVouchers(INPUT)).resolves.toBe(false);
    expect(unused).not.toHaveBeenCalled();
  });

  it('payload lạ thì dừng (không có quyền)', () => {
    expect(interpretFinanceDecision(null)).toBe('stop');
    expect(interpretFinanceDecision({ allowed: 'yes' })).toBe('stop');
    expect(interpretFinanceDecision({ allowed: false, code: 'PERMISSION_DENIED' })).toBe('denied');
    expect(interpretFinanceDecision({ allowed: true })).toBe('allowed');
  });
});
