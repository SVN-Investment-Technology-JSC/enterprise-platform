import { HttpException, StreamableFile } from '@nestjs/common';
import type { ReportFile } from '../application/report-center/report-file.js';
import type { WorkspaceActor } from '../application/workspace.application.js';
import { WorkspaceError } from '../domain/workspace.error.js';

/** Phần HTTP dùng chung của các controller báo cáo. */
export interface WorkspaceRequest {
  workspaceActor?: WorkspaceActor;
  headers?: Record<string, string | string[] | undefined>;
  cookies?: Record<string, string | undefined>;
}

export function actorOf(request: WorkspaceRequest): WorkspaceActor {
  if (!request.workspaceActor) {
    throw new HttpException({ statusCode: 401, code: 'UNAUTHENTICATED', message: 'Thiếu trusted workspace context.' }, 401);
  }
  return request.workspaceActor;
}

export async function execute<TValue>(operation: () => Promise<TValue>): Promise<TValue> {
  try {
    return await operation();
  } catch (error) {
    if ((error as { code?: string } | null)?.code === '22P02') {
      throw new HttpException({ statusCode: 404, code: 'NOT_FOUND', message: 'Không tìm thấy mục được yêu cầu.' }, 404);
    }
    if (!(error instanceof WorkspaceError)) throw error;
    throw new HttpException({ statusCode: error.statusCode, code: error.code, message: error.message }, error.statusCode);
  }
}

export function fileResponse(file: ReportFile): StreamableFile {
  return new StreamableFile(file.body, {
    type: file.contentType,
    disposition: `attachment; filename="${file.fileName}"`,
    length: file.body.length,
  });
}
