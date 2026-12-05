import type { Pool } from 'pg';
import type { IntegrationEventEnvelope } from '@enterprise-platform/contracts-integration';
import {
  WORKSPACE_PROJECT_REQUEST_REGISTERED,
  WORKSPACE_PROJECT_REQUEST_REJECTED,
} from '@enterprise-platform/contracts-workspace';
import { HRM_PROJECT_REQUEST_SUBMITTED, receiveWorkspaceIntegrationEvent } from './project-request-events.js';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const REQUEST = '22222222-2222-4222-8222-222222222222';
const TRIP = '33333333-3333-4333-8333-333333333333';
const USER = '44444444-4444-4444-8444-444444444444';

/**
 * Client pg giả: trả lời theo câu SQL mà `registerRequest` chạy, ghi lại sự kiện trả lời ghi vào outbox.
 */
function fakePool(project: { status: string; archived?: boolean }) {
  const replies: { type: string; payload: Record<string, unknown> }[] = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('inbox_messages')) return { rowCount: 1, rows: [{ event_id: params[1] }] };
    if (sql.includes('JOIN workspace_schema.projects p ON p.id = r.project_id')) return { rowCount: 0, rows: [] };
    if (sql.includes('FROM workspace_schema.projects WHERE id')) {
      return {
        rowCount: 1,
        rows: [
          { id: PROJECT, code: 'DA-001', name: 'Dự án A', status: project.status, archived_at: project.archived ? new Date() : null },
        ],
      };
    }
    if (sql.includes('FROM workspace_schema.project_members')) {
      return { rowCount: 1, rows: [{ role: 'member', permissions: null }] };
    }
    if (sql.includes('COALESCE(MAX(')) return { rowCount: 1, rows: [{ next: 1 }] };
    if (sql.includes('INSERT INTO workspace_schema.project_requests')) return { rowCount: 1, rows: [{ id: 'pr-1' }] };
    if (sql.includes('INSERT INTO integration_schema.outbox_events')) {
      const envelope = JSON.parse(String(params[4])) as { type: string; payload: Record<string, unknown> };
      replies.push({ type: envelope.type, payload: envelope.payload });
    }
    return { rowCount: 0, rows: [] };
  });
  const pool = { connect: async () => ({ query, release: () => undefined }) } as unknown as Pool;
  return { pool, replies, query };
}

const submitted = (payload: Record<string, unknown> = {}): IntegrationEventEnvelope =>
  ({
    id: 'evt-1',
    type: HRM_PROJECT_REQUEST_SUBMITTED,
    version: 1,
    tenantId: 't-1',
    source: 'hrm',
    occurredAt: new Date().toISOString(),
    payload: {
      requestKind: 'business_trip',
      requestId: REQUEST,
      projectId: PROJECT,
      requesterUserId: USER,
      requestTypeLabel: 'Đơn công tác',
      submittedAt: new Date().toISOString(),
      status: 'PENDING',
      version: 0,
      ...payload,
    },
  }) as unknown as IntegrationEventEnvelope;

describe('nhận đơn từ HRM: không xét trạng thái dự án, chỉ chặn dự án đã lưu trữ', () => {
  it.each(['planning', 'active', 'on_hold', 'completed', 'cancelled'])(
    'dự án %s: ghi đơn và cấp mã DT',
    async (status) => {
      const { pool, replies } = fakePool({ status });
      await receiveWorkspaceIntegrationEvent(pool, 't-1', submitted());
      expect(replies).toEqual([
        expect.objectContaining({
          type: WORKSPACE_PROJECT_REQUEST_REGISTERED,
          payload: expect.objectContaining({ code: 'DT001' }),
        }),
      ]);
    },
  );

  it('dự án đã lưu trữ: từ chối, không ghi đơn', async () => {
    const { pool, replies, query } = fakePool({ status: 'on_hold', archived: true });
    await receiveWorkspaceIntegrationEvent(pool, 't-1', submitted());
    expect(replies).toEqual([
      {
        type: WORKSPACE_PROJECT_REQUEST_REJECTED,
        payload: expect.objectContaining({ reason: 'Dự án DA-001 đã lưu trữ, không gắn đơn được.' }),
      },
    ]);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO workspace_schema.project_requests'))).toBe(
      false,
    );
  });

  it('đơn tự gắn theo đơn công tác vào dự án tạm dừng: vẫn nhận', async () => {
    const { pool, replies } = fakePool({ status: 'on_hold' });
    await receiveWorkspaceIntegrationEvent(
      pool,
      't-1',
      submitted({ requestKind: 'leave', viaRequestKind: 'business_trip', viaRequestId: TRIP }),
    );
    expect(replies.map((reply) => reply.type)).toEqual([WORKSPACE_PROJECT_REQUEST_REGISTERED]);
  });
});
