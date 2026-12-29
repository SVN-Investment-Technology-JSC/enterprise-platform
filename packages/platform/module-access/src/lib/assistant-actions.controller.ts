import {
  toAssistantItem,
  toBriefItem,
  toCatalogItem,
  type AssistantAction,
  type AssistantBriefCatalog,
  type AssistantBriefItem,
  type AssistantCatalogItem,
  type AssistantExtractCatalog,
  type AssistantExtractItem,
  type AssistantOutlineCatalog,
  type AssistantOutlineItem,
  type AssistantReadCatalog,
  type AssistantReadItem,
  type AssistantSummaryCatalog,
  type AssistantSummaryItem,
} from '@enterprise-platform/contracts-assistant';
import { Controller, Get, Req, type Type } from '@nestjs/common';
import type { Request } from 'express';
import { ModuleAccess } from './module-access';

export interface AssistantCatalogResponse {
  readonly actions: readonly AssistantCatalogItem[];
  readonly briefs: readonly AssistantBriefItem[];
  readonly reads: readonly AssistantReadItem[];
  readonly summaries: readonly AssistantSummaryItem[];
  readonly extracts: readonly AssistantExtractItem[];
  readonly outlines: readonly AssistantOutlineItem[];
}

/** Danh mục chỉ đọc của phân hệ; loại nào không có thì bỏ. */
export interface AssistantReadOnlyCatalogs {
  readonly briefs?: AssistantBriefCatalog;
  readonly reads?: AssistantReadCatalog;
  readonly summaries?: AssistantSummaryCatalog;
  readonly extracts?: AssistantExtractCatalog;
  readonly outlines?: AssistantOutlineCatalog;
}

/**
 * Controller `GET v1/assistant/actions` cho API của một phân hệ: trả các thao tác Trợ lý mà người gọi làm được, và các bản
 * tóm tắt danh sách, nguồn số liệu, tóm tắt hồ sơ, khai báo đọc chứng từ, đọc tài liệu dài người gọi xem được.
 *
 * Mỗi khoá quyền của danh mục được hỏi Platform bằng `ModuleAccess.decision`, đúng đường guard của phân hệ đang dùng,
 * nên kết quả trùng với những gì người đó làm được trên màn hình và đổi ngay khi quản trị đổi quyền. Controller tự
 * xác thực, không dựa vào guard của app (guard HRM chỉ xét controller có tên bắt đầu bằng `Hrm`).
 *
 * @example controllers: [HealthController, assistantActionsController('workspace', WORKSPACE_ASSISTANT_ACTIONS)]
 */
export function assistantActionsController(
  moduleKey: string,
  catalog: Readonly<Record<string, AssistantAction>>,
  access: ModuleAccess = new ModuleAccess({ moduleKey }),
  readOnly: AssistantReadOnlyCatalogs = {},
): Type<unknown> {
  const actions = Object.values(catalog);
  const briefs = Object.values(readOnly.briefs ?? {});
  const reads = Object.values(readOnly.reads ?? {});
  const summaries = Object.values(readOnly.summaries ?? {});
  const extracts = Object.values(readOnly.extracts ?? {});
  const outlines = Object.values(readOnly.outlines ?? {});
  const declared = [...actions, ...briefs, ...reads, ...summaries, ...extracts, ...outlines];
  const permissions = [...new Set(declared.map((item) => item.permission))];

  @Controller('v1/assistant')
  class AssistantActionsController {
    @Get('actions')
    async list(@Req() request: Request): Promise<AssistantCatalogResponse> {
      const principal = await access.tenantUser(request);
      const decisions = await Promise.all(permissions.map((p) => access.decision(principal, p)));
      const allowed = new Set(permissions.filter((_, i) => decisions[i].allowed));
      const may = (item: { readonly permission: string }) => allowed.has(item.permission as (typeof permissions)[number]);
      return {
        actions: actions.filter(may).map(toCatalogItem),
        briefs: briefs.filter(may).map(toBriefItem),
        reads: reads.filter(may).map(toAssistantItem),
        summaries: summaries.filter(may).map(toAssistantItem),
        extracts: extracts.filter(may).map(toAssistantItem),
        outlines: outlines.filter(may).map(toAssistantItem),
      };
    }
  }

  return AssistantActionsController;
}
