import { WorkspaceReportSourcesController } from './presentation/report-sources.controller.js';
import { HttpProjectDataScope } from './infrastructure/http-project-data-scope.js';
import { TENANT_LIMITS_GATE, type TenantLimitsGate } from './application/tenant-limits.port.js';
import { HttpTenantLimitsGate } from './infrastructure/http-tenant-limits.gate.js';
import { PostgresPoolRegistry, TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import { Module } from '@nestjs/common';
import { CalendarService } from './application/calendar.service.js';
import { CatalogService } from './application/catalog.service.js';
import { ChatService } from './application/chat.service.js';
import { ThrottledChatService } from './application/throttled-chat.service.js';
import { ContractService } from './application/contract.service.js';
import { CustomerService } from './application/customer.service.js';
import { CrmCustomerLinkService } from './application/crm-customer-link.service.js';
import {
  CRM_CUSTOMER_COPIES,
  CRM_CUSTOMER_DIRECTORY,
  type CrmCustomerCopyStore,
  type CrmCustomerDirectory,
} from './application/crm-customer.port.js';
import { PostgresCrmCustomerCopies } from './infrastructure/crm-customer-events.js';
import { HttpCrmCustomerDirectory } from './infrastructure/http-crm-customer-directory.js';
import { DirectoryService } from './application/directory.service.js';
import { DocumentService } from './application/document.service.js';
import { InternalLookupService } from './application/internal-lookup.service.js';
import {
  EXTERNAL_REFERENCE_READER,
  type ExternalReferenceReader,
} from './application/external-reference.port.js';
import { ExternalReferenceService } from './application/external-reference.service.js';
import { FinanceService } from './application/finance.service.js';
import {
  FLEET_AVAILABILITY_READER,
  type FleetAvailabilityReader,
} from './application/fleet-availability.port.js';
import { FleetTransportService } from './application/fleet-transport.service.js';
import { HttpFleetAvailabilityClient } from './infrastructure/http-fleet-availability.js';
import { ProjectRequestService } from './application/project-request.service.js';
import { WorkdayRuleService } from './application/workday-rule.service.js';
import { ProjectCodeService } from './application/project-code.service.js';
import { ProjectDeletionService } from './application/project-deletion.service.js';
import { WorkspaceLabelService } from './application/workspace-label.service.js';
import { ProjectGroupService } from './application/project-group.service.js';
import { ProjectReportGroupService } from './application/project-report-group.service.js';
import { ProjectRoleService } from './application/project-role.service.js';
import { MyWorkService } from './application/my-work.service.js';
import {
  ORGANIZATION_DIRECTORY,
  type OrganizationDirectory,
} from './application/organization-directory.port.js';
import { ProjectService } from './application/project.service.js';
import { CustomReportService } from './application/custom-report.service.js';
import { ReportService } from './application/report.service.js';
import { ReportCenterService } from './application/report-center/report-center.service.js';
import { ReportFileService } from './application/report-center/report-file.service.js';
import {
  PROJECT_EXTRAS_READER,
  REPORT_CENTER_STORE,
  type ProjectExtrasReader,
  type ReportCenterStore,
  type ReportRenderers,
} from './application/report-center/report-center.port.js';
import { HttpProjectExtrasReader } from './infrastructure/http-project-extras.js';
import { PostgresReportCenterStore } from './infrastructure/postgres-report-center.store.js';
import { ReportCenterController } from './presentation/report-center.controller.js';
import { ReportFilesController } from './presentation/report-files.controller.js';
import { StandaloneTaskService } from './application/standalone-task.service.js';
import { WorkItemService } from './application/work-item.service.js';
import { WorkItemDeletionService } from './application/work-item-deletion.service.js';
import { HttpProcedureInstanceReplacer } from './infrastructure/http-procedure-instance-replacer.js';
import { HttpProcedureReversalChecker } from './infrastructure/http-procedure-reversal-check.js';
import { HttpProcedureStepsReader } from './infrastructure/http-procedure-steps.js';
import { WorkspaceApplication } from './application/workspace.application.js';
import { WORKSPACE_STORE, type WorkspaceStore } from './application/workspace-store.port.js';
import { HttpExternalReferenceClient } from './infrastructure/http-external-reference.js';
import { HttpOrganizationDirectory } from './infrastructure/http-organization-directory.js';
import { PostgresWorkspaceStore } from './infrastructure/postgres-workspace-store.js';
import { WorkspaceController } from './presentation/workspace.controller.js';
import { RelatedObjectsController } from './presentation/related-objects.controller.js';
import { ProjectReportGroupsController } from './presentation/project-report-groups.controller.js';
import { ProjectRefsController } from './presentation/project-refs.controller.js';
import { RelatedObjectService } from './application/related-object.service.js';
import {
  LINKABLE_PROVIDERS,
  RELATED_OBJECT_STORE,
  type LinkableProviderRegistry,
  type RelatedObjectStore,
} from './application/related-object.port.js';
import { createLinkableProviderRegistry } from './infrastructure/http-linkable-provider.js';
import { PostgresRelatedObjectStore } from './infrastructure/postgres-related-object-store.js';
import {
  WORKSPACE_CHAT_REMINDER_STORE,
  type WorkspaceChatReminderStore,
} from './application/workspace-chat-reminder.port.js';
import { WorkspaceChatReminderService } from './application/workspace-chat-reminder.service.js';
import { PostgresWorkspaceChatReminderStore } from './infrastructure/postgres-workspace-chat-reminder.store.js';
import { WorkspaceChatRemindersController } from './presentation/workspace-chat-reminders.controller.js';
import {
  WORKSPACE_USER_SETTINGS_STORE,
  type WorkspaceUserSettingsStore,
} from './application/workspace-user-settings.port.js';
import { WorkspaceUserSettingsService } from './application/workspace-user-settings.service.js';
import { PostgresWorkspaceUserSettingsStore } from './infrastructure/postgres-workspace-user-settings.store.js';
import { WorkspaceUserSettingsController } from './presentation/workspace-user-settings.controller.js';
import { CRM_CONTRACT_SOURCE, type CrmContractSource } from './application/project-proposal.port.js';
import { ProjectProposalService } from './application/project-proposal.service.js';
import { HttpCrmContractSource } from './infrastructure/http-crm-contract-source.js';
import { ProjectProposalsController } from './presentation/project-proposals.controller.js';

/** Bộ dựng tệp báo cáo, chỉ nạp thư viện khi có người xuất. */
const REPORT_RENDERERS: ReportRenderers = {
  xlsx: async (doc) => (await import('./infrastructure/report-export/index.js')).renderReportXlsx(doc),
  pdf: async (doc) => (await import('./infrastructure/report-export/index.js')).renderReportPdf(doc),
  docx: async (doc) => (await import('./infrastructure/report-export/index.js')).renderReportDocx(doc),
  csv: async (doc) => (await import('./infrastructure/report-export/index.js')).renderReportCsv(doc),
};

/**
 * Composition root của module.
 *
 * Dùng `useFactory` tường minh thay vì để Nest tự suy DI, đúng như
 * `InventoryModule`: store là lớp thường, không gắn `@Injectable`, nên phải
 * dựng bằng tay. `useExisting` nối interface token về đúng một thực thể, để
 * không sinh hai pool registry khác nhau.
 *
 * Module export luôn hai registry: composition root của app cần chúng để
 * guard đăng ký `TenantDatabaseReference` sau mỗi access-decision.
 */
@Module({
  controllers: [
    WorkspaceController,
    RelatedObjectsController,
    ProjectProposalsController,
    ProjectReportGroupsController,
    ProjectRefsController,
    WorkspaceChatRemindersController,
    WorkspaceUserSettingsController,
    ReportCenterController,
    ReportFilesController,
    WorkspaceReportSourcesController,
  ],
  providers: [
    TenantDatabaseRegistry,
    PostgresPoolRegistry,
    {
      provide: PostgresWorkspaceStore,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresWorkspaceStore(references, pools),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    { provide: WORKSPACE_STORE, useExisting: PostgresWorkspaceStore },
    {
      // Một thực thể cho cả module: cache 30 giây "tenant có bật Bán hàng" nằm trong nó.
      provide: CRM_CUSTOMER_DIRECTORY,
      useFactory: () => new HttpCrmCustomerDirectory(),
    },
    {
      provide: CRM_CUSTOMER_COPIES,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresCrmCustomerCopies((tenantId) => pools.forTenant(references.require(tenantId))),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    {
      provide: CrmCustomerLinkService,
      useFactory: (directory: CrmCustomerDirectory, copies: CrmCustomerCopyStore) =>
        new CrmCustomerLinkService(directory, copies),
      inject: [CRM_CUSTOMER_DIRECTORY, CRM_CUSTOMER_COPIES],
    },
    {
      provide: WorkspaceApplication,
      useFactory: (store: WorkspaceStore, crm: CrmCustomerDirectory) => new WorkspaceApplication(store, crm),
      inject: [WORKSPACE_STORE, CRM_CUSTOMER_DIRECTORY],
    },
    // Tạo dự án từ hợp đồng: đọc Kinh doanh qua HTTP bằng phiên người dùng.
    { provide: CRM_CONTRACT_SOURCE, useFactory: (): CrmContractSource => new HttpCrmContractSource() },
    {
      provide: ProjectProposalService,
      useFactory: (
        store: WorkspaceStore,
        projects: ProjectService,
        workItems: WorkItemService,
        contracts: ContractService,
        related: RelatedObjectService,
        crm: CrmContractSource,
        crmCustomers: CrmCustomerLinkService,
      ) =>
        new ProjectProposalService({
          store,
          projects,
          workItems,
          contracts,
          related,
          crm,
          crmCustomers,
        }),
      inject: [
        WORKSPACE_STORE,
        ProjectService,
        WorkItemService,
        ContractService,
        RelatedObjectService,
        CRM_CONTRACT_SOURCE,
        CrmCustomerLinkService,
      ],
    },
    {
      // Một thực thể cho cả module: cache danh bạ 60 giây nằm trong nó.
      provide: ORGANIZATION_DIRECTORY,
      useFactory: () => new HttpOrganizationDirectory(),
    },
    {
      provide: DirectoryService,
      useFactory: (directory: OrganizationDirectory) => new DirectoryService(directory),
      inject: [ORGANIZATION_DIRECTORY],
    },
    {
      // Một thực thể cho cả module: cache quyền theo vai nằm trong nó.
      provide: ProjectRoleService,
      useFactory: (store: WorkspaceStore) => new ProjectRoleService(store),
      inject: [WORKSPACE_STORE],
    },
    {
      provide: ProjectGroupService,
      useFactory: (store: WorkspaceStore) => new ProjectGroupService(store),
      inject: [WORKSPACE_STORE],
    },
    {
      provide: ProjectReportGroupService,
      useFactory: (store: WorkspaceStore, roles: ProjectRoleService) =>
        new ProjectReportGroupService(store, undefined, roles),
      inject: [WORKSPACE_STORE, ProjectRoleService],
    },
    {
      provide: ProjectCodeService,
      useFactory: (store: WorkspaceStore) => new ProjectCodeService(store),
      inject: [WORKSPACE_STORE],
    },
    {
      provide: WorkspaceLabelService,
      useFactory: (store: WorkspaceStore) => new WorkspaceLabelService(store),
      inject: [WORKSPACE_STORE],
    },
    {
      provide: ProjectService,
      useFactory: (
        store: WorkspaceStore,
        directory: DirectoryService,
        roles: ProjectRoleService,
        groups: ProjectGroupService,
        codes: ProjectCodeService,
        tenantLimits: TenantLimitsGate,
      ) => new ProjectService(store, directory, roles, groups, codes, tenantLimits, new HttpProjectDataScope()),
      inject: [
        WORKSPACE_STORE,
        DirectoryService,
        ProjectRoleService,
        ProjectGroupService,
        ProjectCodeService,
        TENANT_LIMITS_GATE,
      ],
    },
    {
      // Hạn mức theo gói (dự án tổng và theo tháng): hỏi Platform trước khi tạo, Platform lỗi thì cho qua.
      provide: TENANT_LIMITS_GATE,
      useFactory: () => new HttpTenantLimitsGate(),
    },
    {
      // Lịch bận của xe do HRM trả lời qua HTTP chỉ đọc; đặt xe đi bằng sự kiện.
      provide: FLEET_AVAILABILITY_READER,
      useFactory: () => new HttpFleetAvailabilityClient(),
    },
    {
      provide: FleetTransportService,
      useFactory: (store: WorkspaceStore, reader: FleetAvailabilityReader) =>
        new FleetTransportService(store, reader),
      inject: [WORKSPACE_STORE, FLEET_AVAILABILITY_READER],
    },
    {
      // Công việc cần `ProjectService` để phân giải vai trò trong dự án, nên
      // phụ thuộc này là một chiều: project không biết gì về work item.
      provide: WorkItemService,
      useFactory: (store: WorkspaceStore, projects: ProjectService, fleet: FleetTransportService) =>
        new WorkItemService(
          store,
          projects,
          new HttpProcedureReversalChecker(),
          fleet,
          new HttpProcedureInstanceReplacer(),
          new HttpProcedureStepsReader(),
        ),
      inject: [WORKSPACE_STORE, ProjectService, FleetTransportService],
    },
    {
      // Xoá công việc tách khỏi `WorkItemService`: chỉ cần store và phân giải
      // vai trò dự án, không kéo theo phụ thuộc kiểm quy trình.
      provide: WorkItemDeletionService,
      useFactory: (store: WorkspaceStore, projects: ProjectService, fleet: FleetTransportService) =>
        new WorkItemDeletionService(store, projects, fleet),
      inject: [WORKSPACE_STORE, ProjectService, FleetTransportService],
    },
    {
      provide: CalendarService,
      useFactory: (
        store: WorkspaceStore,
        projects: ProjectService,
        directory: DirectoryService,
        fleet: FleetTransportService,
      ) => new CalendarService(store, projects, directory, fleet),
      inject: [WORKSPACE_STORE, ProjectService, DirectoryService, FleetTransportService],
    },
    {
      // Có giới hạn tần suất gửi tin (60 tin/10 giây/người, như chat nội bộ).
      provide: ChatService,
      useFactory: (store: WorkspaceStore, projects: ProjectService) =>
        new ThrottledChatService(store, projects),
      inject: [WORKSPACE_STORE, ProjectService],
    },
    {
      // Nhắc hẹn trong trao đổi công việc/dự án: kho riêng (bảng chat_reminders, migration 0047).
      provide: WORKSPACE_CHAT_REMINDER_STORE,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresWorkspaceChatReminderStore((tenantId) => pools.forTenant(references.require(tenantId))),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    {
      // Tuỳ chọn riêng của người dùng (tab Danh sách dự án): kho riêng (bảng user_settings, migration 0054).
      provide: WORKSPACE_USER_SETTINGS_STORE,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresWorkspaceUserSettingsStore((tenantId) => pools.forTenant(references.require(tenantId))),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    {
      provide: WorkspaceUserSettingsService,
      useFactory: (store: WorkspaceUserSettingsStore) => new WorkspaceUserSettingsService(store),
      inject: [WORKSPACE_USER_SETTINGS_STORE],
    },
    {
      provide: WorkspaceChatReminderService,
      useFactory: (reminders: WorkspaceChatReminderStore, store: WorkspaceStore, projects: ProjectService) =>
        new WorkspaceChatReminderService(reminders, store, projects),
      inject: [WORKSPACE_CHAT_REMINDER_STORE, WORKSPACE_STORE, ProjectService],
    },
    {
      // Tham số thứ ba để mặc định: service tự dựng `S3ObjectStorage` từ biến
      // môi trường, đúng khuôn `AssetDocumentService` của Kho.
      provide: DocumentService,
      useFactory: (store: WorkspaceStore, projects: ProjectService) =>
        new DocumentService(store, projects),
      inject: [WORKSPACE_STORE, ProjectService],
    },
    {
      // Cố ý KHÔNG nhận ProjectService: trang này không có khái niệm phạm vi
      // dự án, mọi truy vấn đều bị kẹp cứng vào danh tính người gọi.
      provide: MyWorkService,
      useFactory: (store: WorkspaceStore) => new MyWorkService(store),
      inject: [WORKSPACE_STORE],
    },
    {
      // Cũng không nhận ProjectService: phạm vi báo cáo được dịch thẳng
      // thành điều kiện SQL, không đi qua lớp kiểm quyền từng dự án.
      provide: ReportService,
      useFactory: (store: WorkspaceStore) => new ReportService(store),
      inject: [WORKSPACE_STORE],
    },
    {
      // Báo cáo riêng theo tenant: bật/tắt theo cài đặt, dữ liệu qua cùng hàng rào phạm vi với `ReportService`.
      provide: CustomReportService,
      useFactory: (store: WorkspaceStore, reports: ReportService, directory: DirectoryService, labels: WorkspaceLabelService) =>
        new CustomReportService(store, reports, directory, labels),
      inject: [WORKSPACE_STORE, ReportService, DirectoryService, WorkspaceLabelService],
    },
    {
      // Trung tâm báo cáo: kho đọc riêng (không đụng WorkspaceStore), thu chi và vật tư xuất kho đọc qua API Tài chính / Kho
      // dưới danh nghĩa người xem, bộ xuất Excel / PDF / CSV nạp muộn (thư viện nặng chỉ tải khi có người xuất tệp).
      provide: REPORT_CENTER_STORE,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresReportCenterStore((tenantId) => pools.forTenant(references.require(tenantId))),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    { provide: PROJECT_EXTRAS_READER, useFactory: () => new HttpProjectExtrasReader() },
    {
      provide: ReportCenterService,
      useFactory: (
        store: WorkspaceStore,
        data: ReportCenterStore,
        reports: ReportService,
        directory: DirectoryService,
        labels: WorkspaceLabelService,
        extras: ProjectExtrasReader,
      ) =>
        new ReportCenterService(store, data, reports, directory, labels, REPORT_RENDERERS, extras),
      inject: [WORKSPACE_STORE, REPORT_CENTER_STORE, ReportService, DirectoryService, WorkspaceLabelService, PROJECT_EXTRAS_READER],
    },
    {
      provide: ReportFileService,
      useFactory: (store: WorkspaceStore, reports: ReportService, custom: CustomReportService, directory: DirectoryService, labels: WorkspaceLabelService) =>
        new ReportFileService(store, reports, custom, directory, labels, REPORT_RENDERERS),
      inject: [WORKSPACE_STORE, ReportService, CustomReportService, DirectoryService, WorkspaceLabelService],
    },
    {
      // Tra cứu cho module khác qua `/v1/internal/*`; chỉ đọc nhãn, không tài chính.
      provide: InternalLookupService,
      useFactory: (store: WorkspaceStore) => new InternalLookupService(store),
      inject: [WORKSPACE_STORE],
    },
    {
      // Một thực thể dùng chung cho cả module: cache 60 giây nằm trong nó,
      // tách làm nhiều thực thể là mỗi cái một cache riêng, vô nghĩa.
      provide: EXTERNAL_REFERENCE_READER,
      useFactory: () => new HttpExternalReferenceClient(),
    },
    {
      provide: ExternalReferenceService,
      useFactory: (
        store: WorkspaceStore,
        projects: ProjectService,
        reader: ExternalReferenceReader,
      ) => new ExternalReferenceService(store, projects, reader),
      inject: [WORKSPACE_STORE, ProjectService, EXTERNAL_REFERENCE_READER],
    },
    {
      provide: ProjectDeletionService,
      useFactory: (
        store: WorkspaceStore,
        projects: ProjectService,
        extras: ProjectExtrasReader,
        reader: ExternalReferenceReader,
      ) => new ProjectDeletionService(store, projects, extras, reader),
      inject: [WORKSPACE_STORE, ProjectService, PROJECT_EXTRAS_READER, EXTERNAL_REFERENCE_READER],
    },
    {
      provide: FinanceService,
      useFactory: (store: WorkspaceStore, projects: ProjectService) =>
        new FinanceService(store, projects),
      inject: [WORKSPACE_STORE, ProjectService],
    },
    {
      provide: WorkdayRuleService,
      useFactory: (store: WorkspaceStore) => new WorkdayRuleService(store),
      inject: [WORKSPACE_STORE],
    },
    {
      provide: ProjectRequestService,
      useFactory: (store: WorkspaceStore, projects: ProjectService) =>
        new ProjectRequestService(store, projects, new HttpProcedureReversalChecker()),
      inject: [WORKSPACE_STORE, ProjectService],
    },
    {
      // Không nhận ProjectService: việc giao lẻ không thuộc dự án nào, quyền
      // suy từ vai của người gọi trên chính việc đó.
      provide: StandaloneTaskService,
      useFactory: (store: WorkspaceStore, directory: DirectoryService) =>
        new StandaloneTaskService(
          store,
          directory,
          new HttpProcedureReversalChecker(),
          new HttpProcedureStepsReader(),
          new HttpProjectDataScope(),
        ),
      inject: [WORKSPACE_STORE, DirectoryService],
    },
    {
      provide: CatalogService,
      useFactory: (store: WorkspaceStore, projects: ProjectService) =>
        new CatalogService(store, projects),
      inject: [WORKSPACE_STORE, ProjectService],
    },
    {
      // Danh mục khách hàng không thuộc dự án nào: chỉ cần store.
      provide: CustomerService,
      useFactory: (store: WorkspaceStore, crm: CrmCustomerDirectory) => new CustomerService(store, crm),
      inject: [WORKSPACE_STORE, CRM_CUSTOMER_DIRECTORY],
    },
    {
      provide: ContractService,
      useFactory: (store: WorkspaceStore, projects: ProjectService) => new ContractService(store, projects),
      inject: [WORKSPACE_STORE, ProjectService],
    },
    // Đối tượng liên quan: kho và cổng riêng, không đụng WorkspaceStore hay con trỏ Quy trình.
    {
      provide: RELATED_OBJECT_STORE,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresRelatedObjectStore((tenantId) => pools.forTenant(references.require(tenantId))),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    { provide: LINKABLE_PROVIDERS, useFactory: () => createLinkableProviderRegistry() },
    {
      provide: RelatedObjectService,
      useFactory: (
        related: RelatedObjectStore,
        store: WorkspaceStore,
        projects: ProjectService,
        providers: LinkableProviderRegistry,
      ) => new RelatedObjectService(related, store, projects, providers),
      inject: [RELATED_OBJECT_STORE, WORKSPACE_STORE, ProjectService, LINKABLE_PROVIDERS],
    },
  ],
  exports: [
    WorkspaceApplication,
    DirectoryService,
    ProjectService,
    WorkItemService,
    CalendarService,
    ChatService,
    DocumentService,
    MyWorkService,
    ReportService,
    CustomReportService,
    ReportCenterService,
    ExternalReferenceService,
    FinanceService,
    ProjectRequestService,
    WorkdayRuleService,
    ProjectRoleService,
    ProjectGroupService,
    ProjectReportGroupService,
    ProjectCodeService,
    CatalogService,
    CustomerService,
    CrmCustomerLinkService,
    ContractService,
    FleetTransportService,
    StandaloneTaskService,
    TenantDatabaseRegistry,
    PostgresPoolRegistry,
  ],
})
export class WorkspaceModule {}
