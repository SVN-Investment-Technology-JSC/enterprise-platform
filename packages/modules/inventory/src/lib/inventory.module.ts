import { PostgresPoolRegistry, TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import { Module } from '@nestjs/common';
import { AssetDocumentService } from './application/asset-document.service.js';
import { InventoryApplication } from './application/inventory.application.js';
import { INVENTORY_STORE, type InventoryStore } from './application/inventory-store.port.js';
import { INVENTORY_ORGANIZATION, type InventoryOrganizationPort } from './application/organization.port.js';
import { PROCEDURE_APPROVAL, type ProcedureApprovalPort } from './application/procedure-approval.port.js';
import { HttpProcedureApprovalClient } from './infrastructure/http-procedure-approval.client.js';
import { HttpInventoryOrganizationReader } from './infrastructure/http-organization.reader.js';
import { StockDocumentService } from './application/stock-document.service.js';
import {
  STOCK_DOCUMENT_STORE,
  type StockDocumentStore,
} from './application/stock-document-store.port.js';
import { PostgresInventoryStore } from './infrastructure/postgres-inventory-store.js';
import { PostgresStockDocumentStore } from './infrastructure/postgres-stock-document.store.js';
import { LotService } from './application/lot.service.js';
import { QualityService } from './application/quality.service.js';
import { SerialService } from './application/serial.service.js';
import {
  TRACEABILITY_STORE,
  type TraceabilityStore,
} from './application/traceability-store.port.js';
import { PostgresTraceabilityStore } from './infrastructure/postgres-traceability.store.js';
import {
  INVENTORY_REPORT_STORE,
  type InventoryReportStore,
} from './application/inventory-report-store.port.js';
import { InventoryReportService } from './application/inventory-report.service.js';
import { PostgresInventoryReportStore } from './infrastructure/postgres-inventory-report.store.js';
import { InventoryReportsController } from './presentation/inventory-reports.controller.js';
import { InventoryController } from './presentation/inventory.controller.js';
import { InternalCatalogController } from './presentation/internal-catalog.controller.js';
import { InternalDocumentsController } from './presentation/internal-documents.controller.js';
import { LotController } from './presentation/lot.controller.js';
import { SerialController } from './presentation/serial.controller.js';
import { StockDocumentController } from './presentation/stock-document.controller.js';
import { StocktakeService } from './application/stocktake.service.js';
import { STOCKTAKE_STORE, type StocktakeStore } from './application/stocktake-store.port.js';
import { PostgresStocktakeStore } from './infrastructure/postgres-stocktake.store.js';
import { StocktakeController } from './presentation/stocktake.controller.js';
import { StockMovementService } from './application/stock-movement.service.js';
import { STOCK_MOVEMENT_STORE, type StockMovementStore } from './application/stock-movement-store.port.js';
import { PostgresStockMovementStore } from './infrastructure/postgres-stock-movement.store.js';
import { StockMovementController } from './presentation/stock-movement.controller.js';
import { StorageLocationService } from './application/storage-location.service.js';
import {
  STORAGE_LOCATION_STORE,
  type StorageLocationStore,
} from './application/storage-location-store.port.js';
import { PostgresStorageLocationStore } from './infrastructure/postgres-storage-location.store.js';
import { StorageLocationController } from './presentation/storage-location.controller.js';
import { RequisitionFulfilmentService } from './application/requisition-fulfilment.service.js';
import { PurchaseReceiptService } from './application/purchase-receipt.service.js';
import {
  PROCEDURE_INSTANCE_READER,
  type ProcedureInstanceReader,
} from './application/procedure-instance-reader.port.js';
import { HttpProcedureInstanceReader } from './infrastructure/http-procedure-instance.reader.js';
import { RequisitionController } from './presentation/requisition.controller.js';
import { PurchaseReceiptController } from './presentation/purchase-receipt.controller.js';
import { LinkableController } from './presentation/linkable.controller.js';
import { InventoryInsightService } from './application/inventory-insight.service.js';
import {
  INVENTORY_INSIGHT_STORE,
  type InventoryInsightStore,
} from './application/inventory-insight-store.port.js';
import { PostgresInventoryInsightStore } from './infrastructure/postgres-inventory-insight.store.js';
import { InventoryInsightController } from './presentation/inventory-insight.controller.js';
import { MaterialProposalService } from './application/material-proposal.service.js';
import { MATERIAL_PROPOSAL_STORE, type MaterialProposalStore } from './application/material-proposal-store.port.js';
import { PostgresMaterialProposalStore } from './infrastructure/postgres-material-proposal.store.js';
import { MaterialProposalController } from './presentation/material-proposal.controller.js';
import { PurchasingService } from './application/purchasing.service.js';
import { PURCHASING_STORE, type PurchasingStore } from './application/purchasing-store.port.js';
import { PostgresPurchasingStore } from './infrastructure/postgres-purchasing.store.js';
import { PurchasingController } from './presentation/purchasing.controller.js';
import { InventoryCommentService } from './application/inventory-comment.service.js';
import { INVENTORY_COMMENT_STORE, type InventoryCommentStore } from './application/inventory-comment-store.port.js';
import { PostgresInventoryCommentStore } from './infrastructure/postgres-inventory-comment.store.js';
import { InventoryCommentController } from './presentation/inventory-comment.controller.js';

@Module({
  controllers: [
    // Trước InventoryController: route tĩnh `internal/materials/fingerprint` phải
    // khớp trước `internal/materials/:code` (Express khớp theo thứ tự đăng ký).
    InternalCatalogController,
    // Định mức tồn và tra cứu theo mã quét: tuyến tĩnh (`stock-levels`, `lookup/:code`, `internal/lookup/:code`).
    InventoryInsightController,
    InventoryController,
    StockDocumentController,
    StocktakeController,
    LotController,
    SerialController,
    InternalDocumentsController,
    InventoryReportsController,
    StockMovementController,
    StorageLocationController,
    RequisitionController,
    PurchaseReceiptController,
    LinkableController,
    MaterialProposalController,
    PurchasingController,
    InventoryCommentController,
  ],
  providers: [
    TenantDatabaseRegistry,
    PostgresPoolRegistry,
    {
      provide: PostgresInventoryStore,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresInventoryStore(references, pools),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    { provide: INVENTORY_STORE, useExisting: PostgresInventoryStore },
    {
      provide: STOCK_DOCUMENT_STORE,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresStockDocumentStore(references, pools),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    {
      provide: MATERIAL_PROPOSAL_STORE,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresMaterialProposalStore(references, pools),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    {
      provide: INVENTORY_COMMENT_STORE,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresInventoryCommentStore(references, pools),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    {
      provide: InventoryCommentService,
      useFactory: (store: InventoryCommentStore) => new InventoryCommentService(store),
      inject: [INVENTORY_COMMENT_STORE],
    },
    {
      provide: PURCHASING_STORE,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresPurchasingStore(references, pools),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    {
      provide: PurchasingService,
      useFactory: (
        store: PurchasingStore,
        inventory: InventoryStore,
        organization: InventoryOrganizationPort,
        documents: StockDocumentStore,
        application: InventoryApplication,
        stockDocuments: StockDocumentService,
        proposals: MaterialProposalService,
        procedureApproval: ProcedureApprovalPort,
      ) =>
        new PurchasingService(
          store,
          inventory,
          organization,
          { documents, store: inventory, inventory: application, stockDocuments, proposals },
          procedureApproval,
          proposals,
        ),
      inject: [
        PURCHASING_STORE,
        INVENTORY_STORE,
        INVENTORY_ORGANIZATION,
        STOCK_DOCUMENT_STORE,
        InventoryApplication,
        StockDocumentService,
        MaterialProposalService,
        PROCEDURE_APPROVAL,
      ],
    },
    { provide: PROCEDURE_APPROVAL, useFactory: () => new HttpProcedureApprovalClient() },
    {
      provide: MaterialProposalService,
      useFactory: (
        store: MaterialProposalStore,
        procedures: ProcedureInstanceReader,
        documents: StockDocumentStore,
        purchasing: PurchasingStore,
        inventory: InventoryStore,
        organization: InventoryOrganizationPort,
        procedureApproval: ProcedureApprovalPort,
      ) =>
        new MaterialProposalService(store, procedures, documents, purchasing, {
          inventory,
          organization,
          procedures: procedureApproval,
        }),
      inject: [
        MATERIAL_PROPOSAL_STORE,
        PROCEDURE_INSTANCE_READER,
        STOCK_DOCUMENT_STORE,
        PURCHASING_STORE,
        INVENTORY_STORE,
        INVENTORY_ORGANIZATION,
        PROCEDURE_APPROVAL,
      ],
    },
    {
      provide: INVENTORY_INSIGHT_STORE,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresInventoryInsightStore(references, pools),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    {
      provide: InventoryInsightService,
      useFactory: (store: InventoryInsightStore) => new InventoryInsightService(store),
      inject: [INVENTORY_INSIGHT_STORE],
    },
    {
      provide: InventoryApplication,
      useFactory: (
        store: InventoryStore,
        documents: StockDocumentStore,
        traceability: TraceabilityStore,
        organization: InventoryOrganizationPort,
        insight: InventoryInsightService,
        procedureApproval: ProcedureApprovalPort,
      ) => new InventoryApplication(store, documents, traceability, organization, insight, procedureApproval),
      inject: [
        INVENTORY_STORE,
        STOCK_DOCUMENT_STORE,
        TRACEABILITY_STORE,
        INVENTORY_ORGANIZATION,
        InventoryInsightService,
        PROCEDURE_APPROVAL,
      ],
    },
    { provide: INVENTORY_ORGANIZATION, useFactory: () => new HttpInventoryOrganizationReader() },
    {
      provide: StockDocumentService,
      useFactory: (documents: StockDocumentStore, store: InventoryStore, organization: InventoryOrganizationPort) =>
        new StockDocumentService(documents, store, organization),
      inject: [STOCK_DOCUMENT_STORE, INVENTORY_STORE, INVENTORY_ORGANIZATION],
    },
    {
      provide: STOCKTAKE_STORE,
      // Ghi sổ kiểm kê dùng chính kho chứng từ để tạo chứng từ điều chỉnh trên transaction của đợt.
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry, documents: PostgresStockDocumentStore) =>
        new PostgresStocktakeStore(references, pools, documents),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry, STOCK_DOCUMENT_STORE],
    },
    {
      provide: StocktakeService,
      useFactory: (stocktakes: StocktakeStore, documents: StockDocumentStore, store: InventoryStore) =>
        new StocktakeService(stocktakes, documents),
      inject: [STOCKTAKE_STORE, STOCK_DOCUMENT_STORE, INVENTORY_STORE],
    },
    {
      provide: TRACEABILITY_STORE,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresTraceabilityStore(references, pools),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    {
      provide: LotService,
      useFactory: (store: TraceabilityStore) => new LotService(store),
      inject: [TRACEABILITY_STORE],
    },
    {
      provide: SerialService,
      useFactory: (store: TraceabilityStore) => new SerialService(store),
      inject: [TRACEABILITY_STORE],
    },
    {
      provide: QualityService,
      useFactory: (store: TraceabilityStore) => new QualityService(store),
      inject: [TRACEABILITY_STORE],
    },
    {
      provide: INVENTORY_REPORT_STORE,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresInventoryReportStore(references, pools),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    {
      provide: InventoryReportService,
      useFactory: (store: InventoryReportStore) => new InventoryReportService(store),
      inject: [INVENTORY_REPORT_STORE],
    },
    {
      provide: AssetDocumentService,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new AssetDocumentService(references, pools),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    {
      provide: STOCK_MOVEMENT_STORE,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresStockMovementStore(references, pools),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    {
      provide: StockMovementService,
      useFactory: (store: StockMovementStore) => new StockMovementService(store),
      inject: [STOCK_MOVEMENT_STORE],
    },
    {
      provide: STORAGE_LOCATION_STORE,
      useFactory: (references: TenantDatabaseRegistry, pools: PostgresPoolRegistry) =>
        new PostgresStorageLocationStore(references, pools),
      inject: [TenantDatabaseRegistry, PostgresPoolRegistry],
    },
    {
      provide: StorageLocationService,
      useFactory: (store: StorageLocationStore) => new StorageLocationService(store),
      inject: [STORAGE_LOCATION_STORE],
    },
    // Cấp vật tư theo yêu cầu Quy trình (ISS-BE-031): hỏi Quy trình qua API nội bộ (PROCEDURE_API_URL).
    { provide: PROCEDURE_INSTANCE_READER, useFactory: () => new HttpProcedureInstanceReader() },
    {
      provide: RequisitionFulfilmentService,
      useFactory: (
        documents: StockDocumentStore,
        store: InventoryStore,
        inventory: InventoryApplication,
        procedures: ProcedureInstanceReader,
      ) => new RequisitionFulfilmentService(documents, store, inventory, procedures),
      inject: [STOCK_DOCUMENT_STORE, INVENTORY_STORE, InventoryApplication, PROCEDURE_INSTANCE_READER],
    },
    // Nhập mua theo hồ sơ mua của Quy trình: cùng đường hỏi Quy trình như cấp vật tư.
    {
      provide: PurchaseReceiptService,
      useFactory: (
        documents: StockDocumentStore,
        store: InventoryStore,
        inventory: InventoryApplication,
        stockDocuments: StockDocumentService,
        procedures: ProcedureInstanceReader,
        proposals: MaterialProposalService,
      ) => new PurchaseReceiptService(documents, store, inventory, stockDocuments, procedures, proposals),
      inject: [
        STOCK_DOCUMENT_STORE,
        INVENTORY_STORE,
        InventoryApplication,
        StockDocumentService,
        PROCEDURE_INSTANCE_READER,
        MaterialProposalService,
      ],
    },
  ],
  exports: [
    InventoryApplication,
    InventoryInsightService,
    StockDocumentService,
    StocktakeService,
    LotService,
    SerialService,
    QualityService,
    InventoryReportService,
    StockMovementService,
    StorageLocationService,
    RequisitionFulfilmentService,
    PurchaseReceiptService,
    AssetDocumentService,
    TenantDatabaseRegistry,
    PostgresPoolRegistry,
  ],
})
export class InventoryModule {}
