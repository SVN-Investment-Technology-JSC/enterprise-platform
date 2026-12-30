import { HttpProcedureClient } from './http-procedure-client.js';

const request = { actorUserId: 'u1', sourceType: 'crm_quote' as const, sourceId: 'link-1' };

describe('HttpProcedureClient: duyệt tại chỗ', () => {
  const client = new HttpProcedureClient('http://procedure/api/procedure', () => 'token');
  let fetchMock: jest.SpyInstance;
  const reply = (status: number, body: unknown) =>
    fetchMock.mockResolvedValue({ ok: status < 300, status, json: async () => body } as Response);

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  it('gọi route nội bộ bằng service token của đúng tenant', async () => {
    reply(200, { canApprove: true, canReject: false, stepId: 's1', roleStage: 'A', blocker: null });
    await expect(client.decisionOptions('t1', 'i1', request)).resolves.toMatchObject({ canApprove: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://procedure/api/procedure/v1/internal/instances/i1/decision-options');
    expect(init).toMatchObject({ method: 'POST', headers: { 'x-tenant-id': 't1', 'x-service-token': 'token' } });
    expect(JSON.parse(init.body)).toEqual(request);
  });

  it.each([
    [400, 400],
    [403, 403],
    [404, 404],
    [409, 409],
    [401, 503],
    [500, 503],
  ])('Quy trình trả %i thì Kinh doanh trả %i kèm câu của Quy trình', async (status, mapped) => {
    reply(status, { message: 'Lý do từ Quy trình.' });
    await expect(
      client.decide('t1', 'i1', { ...request, action: 'approve', expectedStepId: 's1', expectedRoleStage: 'A', idempotencyKey: 'k' }),
    ).rejects.toMatchObject({ statusCode: mapped, message: 'Lý do từ Quy trình.' });
  });
});
