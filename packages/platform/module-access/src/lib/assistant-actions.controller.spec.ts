import { defineAssistantActions, defineAssistantBriefs, defineAssistantReads, toAssistantItem } from '@enterprise-platform/contracts-assistant';
import type { AuthenticatedPrincipal } from '@enterprise-platform/contracts-identity';
import type { Request } from 'express';
import { assistantActionsController, type AssistantCatalogResponse } from './assistant-actions.controller';
import { ModuleAccess } from './module-access';

const ACTIONS = defineAssistantActions('workspace', {
  meeting: {
    key: 'workspace.event.create',
    title: 'Tạo cuộc họp',
    permission: 'workspace.task.write',
    page: '/modules/workspace#my-work',
    draft: { title: 'Tiêu đề' },
  },
  read: {
    key: 'workspace.project.view',
    title: 'Xem dự án',
    permission: 'workspace.read',
    page: '/modules/workspace#projects',
    draft: {},
  },
});

const BRIEFS = defineAssistantBriefs('workspace', {
  queue: {
    key: 'workspace.task-queue.brief',
    title: 'Việc chờ xử lý',
    permission: 'workspace.read',
    read: '/api/workspace/v1/tasks',
    model: { title: 'Tên việc' },
    rule: 'Gom theo dự án.',
    minRows: 5,
    maxRows: 100,
  },
});

const READS = defineAssistantReads('workspace', {
  projects: {
    key: 'workspace.projects',
    title: 'Dự án',
    describe: 'Dự án người hỏi xem được.',
    permission: 'workspace.read',
    path: '/api/workspace/v1/projects',
    page: '/modules/workspace#projects',
    columns: { name: 'Tên dự án' },
  },
});

function controllerFor(granted: string[], briefs?: typeof BRIEFS) {
  const asked: string[] = [];
  const access = new ModuleAccess({
    moduleKey: 'workspace',
    verifyToken: async () =>
      ({ kind: 'tenant-user', sessionId: 's1', tenantId: 't1', userId: 'u1' }) as unknown as AuthenticatedPrincipal,
    fetcher: async (_input, init) => {
      const permission = JSON.parse(String(init?.body)).permission as string;
      asked.push(permission);
      return { ok: true, status: 200, json: async () => ({ allowed: granted.includes(permission) }) } as Response;
    },
  });
  const Controller = assistantActionsController('workspace', ACTIONS, access, { briefs, reads: briefs && READS });
  return { controller: new Controller() as { list(request: Request): Promise<AssistantCatalogResponse> }, asked };
}

const request = { headers: { authorization: 'Bearer t' }, cookies: {} } as unknown as Request;

describe('assistantActionsController', () => {
  it('chỉ trả thao tác người gọi có quyền, hỏi mỗi khoá quyền một lần', async () => {
    const { controller, asked } = controllerFor(['workspace.read']);
    const { actions } = await controller.list(request);
    expect(actions.map((a) => a.key)).toEqual(['workspace.project.view']);
    expect(asked.sort()).toEqual(['workspace.read', 'workspace.task.write']);
  });

  it('không có quyền nào thì danh mục rỗng', async () => {
    const { controller } = controllerFor([]);
    expect((await controller.list(request)).actions).toEqual([]);
  });

  it('phân hệ không khai danh mục chỉ đọc thì các mảng đó rỗng', async () => {
    const { controller } = controllerFor(['workspace.read']);
    expect(await controller.list(request)).toMatchObject({ briefs: [], reads: [], summaries: [] });
  });

  it('trả nguồn số liệu người gọi xem được, không kèm khoá quyền', async () => {
    expect((await controllerFor(['workspace.read'], BRIEFS).controller.list(request)).reads).toEqual([
      toAssistantItem(READS.projects),
    ]);
    expect((await controllerFor([], BRIEFS).controller.list(request)).reads).toEqual([]);
  });

  it('trả brief người gọi có quyền, không hỏi lại khoá quyền đã hỏi cho thao tác', async () => {
    const { controller, asked } = controllerFor(['workspace.read'], BRIEFS);
    expect((await controller.list(request)).briefs).toEqual([
      {
        key: 'workspace.task-queue.brief',
        module: 'workspace',
        title: 'Việc chờ xử lý',
        read: '/api/workspace/v1/tasks',
        model: { title: 'Tên việc' },
        rule: 'Gom theo dự án.',
        checks: {},
        minRows: 5,
        maxRows: 100,
      },
    ]);
    expect(asked.sort()).toEqual(['workspace.read', 'workspace.task.write']);
  });

  it('không có quyền của brief thì không thấy brief', async () => {
    const { controller } = controllerFor(['workspace.task.write'], BRIEFS);
    expect((await controller.list(request)).briefs).toEqual([]);
  });
});
