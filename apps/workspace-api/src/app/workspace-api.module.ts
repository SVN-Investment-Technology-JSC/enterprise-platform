import {
  WORKSPACE_ASSISTANT_ACTIONS,
  WORKSPACE_ASSISTANT_OUTLINES,
  WORKSPACE_ASSISTANT_READS,
  WORKSPACE_ASSISTANT_SUMMARIES,
} from '@enterprise-platform/contracts-workspace';
import { WorkspaceModule } from '@enterprise-platform/module-workspace';
import { assistantActionsController } from '@enterprise-platform/platform-module-access';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { HealthController } from './health.controller';
import { WorkspaceAccessGuard } from './workspace-access.guard';

@Module({
  imports: [WorkspaceModule],
  controllers: [
    HealthController,
    assistantActionsController('workspace', WORKSPACE_ASSISTANT_ACTIONS, undefined, {
      reads: WORKSPACE_ASSISTANT_READS,
      summaries: WORKSPACE_ASSISTANT_SUMMARIES,
      outlines: WORKSPACE_ASSISTANT_OUTLINES,
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: WorkspaceAccessGuard }],
})
export class WorkspaceApiModule {}
