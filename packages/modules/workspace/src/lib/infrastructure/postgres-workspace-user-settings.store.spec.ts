import type { Pool } from 'pg';
import { WorkspaceSchemaNotReadyError } from '../domain/workspace.error.js';
import { PostgresWorkspaceUserSettingsStore } from './postgres-workspace-user-settings.store.js';

describe('kho workspace_schema.user_settings', () => {
  const ME = '11111111-1111-4111-8111-111111111111';

  it('đọc / ghi đúng dòng của người dùng và khoá; ghi là upsert', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [{ value: { order: [] }, updated_at: new Date('2026-12-29T00:00:00Z') }] });
    const store = new PostgresWorkspaceUserSettingsStore(async () => ({ query }) as unknown as Pool);
    await expect(store.get('t-1', ME, 'project-tabs')).resolves.toEqual({
      value: { order: [] },
      updatedAt: new Date('2026-12-29T00:00:00Z'),
    });
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('WHERE user_id = $1 AND setting_key = $2'), [ME, 'project-tabs']);
    await store.put('t-1', ME, 'project-tabs', { order: ['a'] });
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('ON CONFLICT (user_id, setting_key) DO UPDATE'), [
      ME,
      'project-tabs',
      '{"order":["a"]}',
    ]);
  });

  it('chưa có dòng thì undefined; bảng chưa có (42P01) thì báo đang khởi tạo', async () => {
    const empty = new PostgresWorkspaceUserSettingsStore(async () => ({ query: jest.fn().mockResolvedValue({ rows: [] }) }) as unknown as Pool);
    await expect(empty.get('t-1', ME, 'project-tabs')).resolves.toBeUndefined();
    const missing = new PostgresWorkspaceUserSettingsStore(
      async () => ({ query: jest.fn().mockRejectedValue(Object.assign(new Error('no table'), { code: '42P01' })) }) as unknown as Pool,
    );
    await expect(missing.put('t-1', ME, 'project-tabs', {})).rejects.toBeInstanceOf(WorkspaceSchemaNotReadyError);
  });
});
