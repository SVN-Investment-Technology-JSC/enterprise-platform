import { Logger } from '@nestjs/common';
import type { PostgresPoolRegistry, TenantDatabaseRegistry } from '@enterprise-platform/adapter-database';
import { type InventoryClient, type OrderBalanceReader } from '../application/fulfillment.port.js';
import type { CreditApprovalService } from '../application/credit-limit.service.js';
import type { FinanceClient } from '../application/receivable-store.port.js';
import { vietnamToday } from '../application/pricing.service.js';
import { CrmDatabase } from './crm.database.js';
import { HttpInventoryClient } from './http-inventory-client.js';
import { HttpProcedureClient } from './http-procedure-client.js';
import { PostgresIntegrationRequests } from './integration-requests.js';
import {
  applyIssueRequestCancelled,
  applyReservationExpired,
  applyReservationReleased,
  applyStockIssued,
  applyStockReturned,
  INVENTORY_RESERVATION_EXPIRED,
  INVENTORY_RESERVATION_RELEASED,
  INVENTORY_STOCK_DOCUMENT_CANCELLED,
  INVENTORY_STOCK_ISSUED,
  type ReservationExpiredPayload,
  type StockDocumentCancelledPayload,
  type StockIssuedPayload,
  type StockReturnedPayload,
} from './inventory-events.js';
import { reconcileIssueRequests } from './issue-reconciliation.js';
import { PostgresContractStore } from './postgres-contract.store.js';
import { applyWarrantyIssued, applyWarrantyReturned, INVENTORY_STOCK_RETURNED, type WarrantyStockEventPayload } from './warranty-events.js';
import { PostgresQuoteStore } from './postgres-quote.store.js';
import { PostgresSalesOrderStore } from './postgres-sales-order.store.js';
import { notifyLateDeliveries } from '../application/delivery-late.job.js';
import { notifyTenderDeadlines } from '../application/tender-reminder.job.js';
import { PostgresTenderReminderStore } from './postgres-tender-reminder.store.js';
import {
  applyQuoteProcedureResult,
  applyQuoteProcedureReversed,
  PostgresApprovalLinks,
  reconcileRunningLinks,
  type ProcedureCompletedPayload,
  type ProcedureReversedPayload,
} from './quote-procedure-links.js';
import { HttpFinanceClient } from './http-finance-client.js';
import { applyTenderPlanProcedureResult, CRM_TENDER_PLAN_SOURCE_TYPE } from './postgres-tender.store.js';
import {
  applyBusinessPlanProcedureResult,
  applyBusinessPlanProcedureReversed,
  CRM_BUSINESS_PLAN_SOURCE_TYPE,
} from './postgres-business-plan.store.js';
import { HttpOrganizationScope } from './http-organization-scope.js';
import { HttpTestinghubClient, testinghubConfigFromEnv, type TestinghubClient, type TestinghubConfig } from './http-testinghub-client.js';
import { TestinghubSync } from './testinghub-sync.js';
import { TestinghubInbound } from './testinghub-inbound.js';
import { HttpInventoryCatalogReader } from './http-inventory-catalog-reader.js';
import { PostgresCustomerStore } from './postgres-customer.store.js';
import { applyConnectActivity, CONNECT_CRM_ACTIVITY_EVENT } from './crm-connect-activities.js';
import type { PeopleDirectory } from '../application/sales-store.port.js';
import { PostgresReceivableStore } from './postgres-receivable.store.js';
import { CRM_ORDER_CREDIT_SOURCE_TYPE } from '../application/receivable-store.port.js';
import { isCrmVoucherEvent, type FinanceVoucherEventPayload } from './finance-events.js';
import { createCreditApprovals, CRM_RECEIVABLE_BINDINGS, handleReceivableEvent, runReceivableJobs } from './receivable-events.js';

/** Hàng đợi của Bán hàng trên exchange `enterprise.events` (`apps/worker/src/main.ts`). */
export const CRM_INTEGRATION_QUEUE = 'crm.integrations.v1';

/** Quy trình phát khi hồ sơ kết thúc (duyệt, từ chối, huỷ), phân biệt bằng `status`. */
export const PROCEDURE_INSTANCE_COMPLETED = 'procedure.instance.completed';
/** Quy trình phát khi admin thu hồi (huỷ hiệu lực) hồ sơ đã hoàn tất (T3-19). */
export const PROCEDURE_INSTANCE_REVERSED = 'procedure.instance.reversed';

/**
 * Loại sự kiện worker bind vào hàng đợi của Bán hàng: kết quả duyệt báo giá từ
 * Quy trình (T3-13); kết quả xuất kho của đợt giao và giữ hàng hết hạn từ Kho
 * (T4-12, T4-13). Các giai đoạn sau thêm sự kiện của Tài chính vào đây.
 */
export const CRM_INTEGRATION_BINDINGS: readonly string[] = [
  PROCEDURE_INSTANCE_COMPLETED,
  // Quy trình thu hồi phiên duyệt báo giá (T3-19).
  PROCEDURE_INSTANCE_REVERSED,
  INVENTORY_STOCK_ISSUED,
  INVENTORY_RESERVATION_EXPIRED,
  // Phần giữ bị nhả ở Kho: hợp đồng, dòng đơn sang Đã nhả.
  INVENTORY_RESERVATION_RELEASED,
  // Kho huỷ chứng từ xuất nháp của đợt giao: đợt về Kế hoạch.
  INVENTORY_STOCK_DOCUMENT_CANCELLED,
  // Bảo hành (T6-04): nhập trả vào kho cách ly đã ghi sổ; đơn bán huỷ: phiếu nhập trả của đợt giao đã ghi sổ.
  INVENTORY_STOCK_RETURNED,
  // Công nợ (T5-07): phiếu thu nguồn Bán hàng được ghi sổ, trả lại, đảo.
  ...CRM_RECEIVABLE_BINDINGS,
  // ERP Connect: cuộc gọi / cuộc họp với khách → hoạt động trên dòng thời gian khách hàng.
  CONNECT_CRM_ACTIVITY_EVENT,
];

/**
 * Job hết hạn báo giá, hết hạn hợp đồng, báo giao trễ chạy mỗi phút; tạo phiên
 * Quy trình còn chờ và gửi lại lệnh sang Kho (nhả giữ hàng) mỗi 15 giây.
 */
const QUOTE_EXPIRY_INTERVAL_MS = 60_000;
const PROCEDURE_SYNC_INTERVAL_MS = 15_000;
/** Đối soát yêu cầu xuất kho chờ lâu với Kho (lỡ sự kiện xuất kho hay huỷ chứng từ). */
const ISSUE_RECONCILE_INTERVAL_MS = 15 * 60_000;
const jobLogger = new Logger('CrmJobs');
/** Số bản ghi tối đa mỗi lượt của job theo ngày (lượt sau làm tiếp). */
const QUOTE_EXPIRY_BATCH = 200;

/** Cùng hình dạng với bộ xử lý của Workspace, Mạng nội bộ để worker dùng chung `handleLinkEvent`. */
export interface CrmEventHandler {
  /** Bảng của phân hệ đã có ở tenant này chưa (migration đã chạy). */
  ready(tenantId: string): Promise<boolean>;
  /**
   * Sự kiện này thuộc loại phân hệ ĐÃ BIẾT xử lý (đúng loại và nguồn)? Worker dùng khi `ready` sai: sự kiện liên quan thì
   * ném lỗi tạm để thử lại (không đánh dấu inbox "xong"); sự kiện không liên quan thì bỏ qua như cũ.
   */
  relevant?(type: string, payload: unknown): boolean;
  handle(tenantId: string, type: string, payload: unknown): Promise<void>;
}

export { ModuleNotReadyError, requireReady } from './module-not-ready.js';
import { requireReady } from './module-not-ready.js';
import { CRM_CONTRACT_APPROVAL_SOURCE_TYPE, CRM_ORDER_APPROVAL_SOURCE_TYPE } from './approval-flow-attributes.js';
import { applyObjectApprovalResult } from './postgres-object-approval.store.js';

const WARRANTY_SOURCE = 'crm_warranty';
const DELIVERY_SOURCE = 'crm_delivery';

/** Bộ lọc thuần: sự kiện có thuộc phần Bán hàng xử lý không (cùng điều kiện các nhánh của `handle`). */
export function isCrmRelevantEvent(type: string, payload: unknown): boolean {
  const body = (payload ?? {}) as { sourceType?: string | null };
  switch (type) {
    case PROCEDURE_INSTANCE_COMPLETED:
      return (
        body.sourceType === 'crm_quote' ||
        body.sourceType === CRM_TENDER_PLAN_SOURCE_TYPE ||
        body.sourceType === CRM_BUSINESS_PLAN_SOURCE_TYPE ||
        body.sourceType === CRM_ORDER_CREDIT_SOURCE_TYPE ||
        body.sourceType === CRM_CONTRACT_APPROVAL_SOURCE_TYPE ||
        body.sourceType === CRM_ORDER_APPROVAL_SOURCE_TYPE
      );
    case PROCEDURE_INSTANCE_REVERSED:
      return body.sourceType === 'crm_quote' || body.sourceType === CRM_BUSINESS_PLAN_SOURCE_TYPE;
    case INVENTORY_STOCK_ISSUED:
    case INVENTORY_STOCK_RETURNED:
      return body.sourceType === DELIVERY_SOURCE || body.sourceType === WARRANTY_SOURCE;
    case INVENTORY_STOCK_DOCUMENT_CANCELLED:
      return body.sourceType === DELIVERY_SOURCE;
    case INVENTORY_RESERVATION_EXPIRED:
    case INVENTORY_RESERVATION_RELEASED:
      return body.sourceType === 'crm_order' || body.sourceType === 'crm_contract';
    default:
      return CRM_RECEIVABLE_BINDINGS.includes(type) && isCrmVoucherEvent(type, (payload ?? {}) as FinanceVoucherEventPayload);
  }
}

/** Việc định kỳ của Bán hàng chạy trong tick của worker. */
export interface CrmJobs {
  ready(tenantId: string): Promise<boolean>;
  /** Chạy các việc đến hạn của một tenant; phải chịu được chạy lại (idempotent). */
  run(tenantId: string): Promise<void>;
}

/**
 * Dựng bộ xử lý sự kiện của Bán hàng ngoài Nest (worker), dùng chung registry
 * DB của worker. Worker bọc mỗi lời gọi `handle` trong `IdempotentInbox` nên
 * sự kiện nhận trùng không chạy lại; handler vẫn phải kiểm trạng thái đích
 * trước khi ghi. Loại sự kiện chưa biết thì bỏ qua (ack).
 */
export function createCrmIntegrationEvents(
  references: TenantDatabaseRegistry,
  pools: PostgresPoolRegistry,
  options: {
    readonly balances?: OrderBalanceReader;
    readonly inventory?: InventoryClient;
    readonly finance?: FinanceClient;
    readonly procedures?: HttpProcedureClient;
  } = {},
): CrmEventHandler {
  const database = new CrmDatabase(references, pools);
  // Số còn phải thu đọc từ sổ công nợ (GĐ5): đơn giao đủ và hết nợ thì tự Hoàn tất (Q8).
  const balances = options.balances ?? new PostgresReceivableStore(database);
  let approvals: CreditApprovalService | undefined;
  const creditApprovals = () =>
    (approvals ??= createCreditApprovals(database, {
      inventory: options.inventory ?? new HttpInventoryClient(),
      finance: options.finance ?? new HttpFinanceClient(),
      procedures: options.procedures ?? new HttpProcedureClient(),
    }));
  return {
    ready: (tenantId) => crmTablesReady(references, pools, tenantId),
    relevant: isCrmRelevantEvent,
    handle: async (tenantId, type, payload) => {
      // ERP Connect: cuộc gọi / họp online với khách ghi thành hoạt động đã xong của khách hàng CRM.
      if (type === CONNECT_CRM_ACTIVITY_EVENT) {
        await applyConnectActivity(database, tenantId, payload);
        return;
      }
      // Phiếu thu Tài chính, duyệt vượt hạn mức trên Quy trình (GĐ5).
      if (await handleReceivableEvent(database, creditApprovals, tenantId, type, payload)) return;
      if (type === PROCEDURE_INSTANCE_COMPLETED) {
        const event = (payload ?? {}) as ProcedureCompletedPayload;
        // Duyệt phương án chào thầu qua Quy trình (GĐ E).
        if (event.sourceType === CRM_TENDER_PLAN_SOURCE_TYPE) {
          await requireReady(await tenderTablesReady(database, tenantId), tenantId, type, 'chào thầu (0023)');
          await applyTenderPlanProcedureResult(database, tenantId, event);
          return;
        }
        // PAKD trình riêng qua Quy trình (D3-30).
        if (event.sourceType === CRM_BUSINESS_PLAN_SOURCE_TYPE) {
          await requireReady(await quoteTablesReady(database, tenantId), tenantId, type, 'báo giá (0006)');
          await applyBusinessPlanProcedureResult(database, tenantId, event);
          return;
        }
        // Duyệt hợp đồng bán, đơn bán theo Quy trình duyệt của Kinh doanh (migration 0042).
        if (event.sourceType === CRM_CONTRACT_APPROVAL_SOURCE_TYPE || event.sourceType === CRM_ORDER_APPROVAL_SOURCE_TYPE) {
          await requireReady(await objectApprovalTablesReady(database, tenantId), tenantId, type, 'duyệt hợp đồng, đơn (0042)');
          await applyObjectApprovalResult(database, tenantId, event);
          return;
        }
        // Hồ sơ của phân hệ khác: bỏ qua nhanh, không mở transaction.
        if (event.sourceType !== 'crm_quote') return;
        await requireReady(await quoteTablesReady(database, tenantId), tenantId, type, 'báo giá (0006)');
        await applyQuoteProcedureResult(database, tenantId, event);
        return;
      }
      if (type === PROCEDURE_INSTANCE_REVERSED) {
        const event = (payload ?? {}) as ProcedureReversedPayload;
        if (event.sourceType === CRM_BUSINESS_PLAN_SOURCE_TYPE) {
          await requireReady(await quoteTablesReady(database, tenantId), tenantId, type, 'báo giá (0006)');
          await applyBusinessPlanProcedureReversed(database, tenantId, event);
          return;
        }
        if (event.sourceType !== 'crm_quote') return;
        await requireReady(await quoteTablesReady(database, tenantId), tenantId, type, 'báo giá (0006)');
        await applyQuoteProcedureReversed(database, tenantId, event);
        return;
      }
      if ((type === INVENTORY_STOCK_ISSUED || type === INVENTORY_STOCK_RETURNED) && (payload as WarrantyStockEventPayload | null)?.sourceType === 'crm_warranty') {
        // Chứng từ của yêu cầu bảo hành: nhập trả, xuất khác loại bỏ, xuất thay thế (T6-04, T6-06).
        await requireReady(await warrantyTablesReady(database, tenantId), tenantId, type, 'bảo hành (0010)');
        const event = payload as WarrantyStockEventPayload;
        if (type === INVENTORY_STOCK_RETURNED) await applyWarrantyReturned(database, tenantId, event);
        else await applyWarrantyIssued(database, tenantId, event);
        return;
      }
      if (type === INVENTORY_STOCK_ISSUED) {
        const event = (payload ?? {}) as StockIssuedPayload;
        // Chứng từ xuất không phải của đợt giao Bán hàng (xuất khác, bảo hành...): bỏ qua nhanh.
        if (event.sourceType !== 'crm_delivery') return;
        await requireReady(await salesTablesReady(database, tenantId), tenantId, type, 'đơn bán (0008)');
        await applyStockIssued(database, tenantId, event, balances);
        return;
      }
      if (type === INVENTORY_STOCK_RETURNED) {
        const event = (payload ?? {}) as StockReturnedPayload;
        // Phiếu nhập trả của đợt giao (đơn huỷ sau khi đã xuất); nguồn khác bỏ qua nhanh.
        if (event.sourceType !== 'crm_delivery') return;
        await requireReady(await salesTablesReady(database, tenantId), tenantId, type, 'đơn bán (0008)');
        await applyStockReturned(database, tenantId, event, balances);
        return;
      }
      if (type === INVENTORY_STOCK_DOCUMENT_CANCELLED) {
        const event = (payload ?? {}) as StockDocumentCancelledPayload;
        // Chứng từ của nguồn khác (bảo hành, quy trình...): bỏ qua nhanh.
        if (event.sourceType !== 'crm_delivery') return;
        await requireReady(await salesTablesReady(database, tenantId), tenantId, type, 'đơn bán (0008)');
        await applyIssueRequestCancelled(database, tenantId, event);
        return;
      }
      if (type === INVENTORY_RESERVATION_EXPIRED) {
        const event = (payload ?? {}) as ReservationExpiredPayload;
        if (event.sourceType !== 'crm_order' && event.sourceType !== 'crm_contract') return;
        await requireReady(await salesTablesReady(database, tenantId), tenantId, type, 'đơn bán (0008)');
        await applyReservationExpired(database, tenantId, event);
        return;
      }
      if (type === INVENTORY_RESERVATION_RELEASED) {
        const event = (payload ?? {}) as ReservationExpiredPayload;
        if (event.sourceType !== 'crm_order' && event.sourceType !== 'crm_contract') return;
        await requireReady(await salesTablesReady(database, tenantId), tenantId, type, 'đơn bán (0008)');
        await applyReservationReleased(database, tenantId, event);
      }
    },
  };
}

/**
 * Việc định kỳ của Bán hàng. Worker gọi mỗi tick (1 giây); module tự giãn nhịp:
 * - hết hạn báo giá (T3-11): báo giá Đã duyệt, Đã gửi khách quá hạn hiệu lực
 *   chuyển Hết hạn, nhật ký người làm là hệ thống, báo người phụ trách;
 * - tạo phiên Quy trình cho liên kết duyệt còn chờ hoặc lỗi tạm (T3-12), bổ sung thông tin nguồn cho hồ sơ đang
 *   chạy chưa có (plan mục 17.2);
 * - hết hạn hợp đồng (mục 5.3) và báo giao trễ một lần mỗi đợt (T4-14);
 * - gửi lại lệnh sang Kho đang chờ hoặc lỗi tạm (nhả giữ hàng khi huỷ).
 */
export function createCrmJobs(
  references: TenantDatabaseRegistry,
  pools: PostgresPoolRegistry,
  options: {
    readonly now?: () => Date;
    readonly procedures?: HttpProcedureClient;
    readonly inventory?: InventoryClient;
    readonly finance?: FinanceClient;
    /** Danh bạ ghi tên người phụ trách vào thông tin nguồn gửi Quy trình. */
    readonly people?: PeopleDirectory;
    /** Kết nối Testinghub; vắng thì đọc `TESTINGHUB_*`, `null` là tắt đồng bộ. */
    readonly testinghub?: { readonly config: TestinghubConfig; readonly client: TestinghubClient } | null;
  } = {},
): CrmJobs {
  const database = new CrmDatabase(references, pools);
  const quotes = new PostgresQuoteStore(database);
  const contracts = new PostgresContractStore(database);
  const orders = new PostgresSalesOrderStore(database, new PostgresReceivableStore(database));
  const tenderReminders = new PostgresTenderReminderStore(database);
  const procedures = options.procedures ?? new HttpProcedureClient();
  const inventory = options.inventory ?? new HttpInventoryClient();
  const finance = options.finance ?? new HttpFinanceClient();
  const links = new PostgresApprovalLinks(database, procedures, options.people ?? new HttpOrganizationScope());
  // Gửi lại lệnh sang Kho (nhả giữ hàng) và Tài chính (tạo phiếu thu, TC-INT-08).
  const requests = new PostgresIntegrationRequests(database, inventory, finance);
  let approvals: CreditApprovalService | undefined;
  const creditApprovals = () => (approvals ??= createCreditApprovals(database, { inventory, finance, procedures }));
  const now = options.now ?? (() => new Date());
  const balances = new PostgresReceivableStore(database);
  const lastRun = new Map<string, { expiry: number; sync: number; reconcile: number }>();
  const testinghub = testinghubSyncOf(database, quotes, options.testinghub, options.people ?? new HttpOrganizationScope());
  let testinghubLastRun = 0;
  return {
    ready: (tenantId) => crmTablesReady(references, pools, tenantId),
    run: async (tenantId) => {
      const at = now().getTime();
      // Đồng bộ báo giá với Testinghub (chỉ tenant đã cấu hình), mỗi 2 phút; lỗi ghi log, lượt sau làm lại.
      if (testinghub?.tenantId === tenantId.toLowerCase() && at - testinghubLastRun >= TESTINGHUB_SYNC_INTERVAL_MS) {
        testinghubLastRun = at;
        await testinghub.sync
          .run(tenantId)
          .then((result) => {
            if (result?.error) jobLogger.warn(`Đồng bộ Testinghub lỗi kết nối (tenant ${tenantId}): ${result.error}`);
            else if (result && (result.sent || result.rejected || result.statusChanges || result.received || result.receiveFailed)) {
              jobLogger.log(`Đồng bộ Testinghub (tenant ${tenantId}): ${JSON.stringify(result)}`);
            }
          })
          .catch((error: unknown) => jobLogger.warn(`Đồng bộ Testinghub lỗi (tenant ${tenantId}): ${(error as Error).message}`));
      }
      const last = lastRun.get(tenantId) ?? { expiry: 0, sync: 0, reconcile: 0 };
      const dueExpiry = at - last.expiry >= QUOTE_EXPIRY_INTERVAL_MS;
      const dueSync = at - last.sync >= PROCEDURE_SYNC_INTERVAL_MS;
      const dueReconcile = at - last.reconcile >= ISSUE_RECONCILE_INTERVAL_MS;
      if (!dueExpiry && !dueSync) return;
      if (!(await quoteTablesReady(database, tenantId))) return;
      // Đặt mốc trước khi chạy để một lần lỗi không làm tick gọi lại liên tục.
      lastRun.set(tenantId, {
        expiry: dueExpiry ? at : last.expiry,
        sync: dueSync ? at : last.sync,
        reconcile: dueExpiry && dueReconcile ? at : last.reconcile,
      });
      const today = vietnamToday(now());
      if (dueExpiry) await quotes.expireDue(tenantId, today, QUOTE_EXPIRY_BATCH);
      if (dueSync) await links.sync(tenantId);
      // Lỡ mất sự kiện kết quả: hỏi Quy trình các phiên chạy lâu (T3-20); Quy trình lỗi thì lượt sau hỏi lại.
      if (dueExpiry) await reconcileProcedureLinks(database, procedures, creditApprovals, tenantId).catch(() => undefined);
      if (!(await salesTablesReady(database, tenantId))) return;
      if (dueExpiry) {
        // Hợp đồng quá ngày kết thúc (mục 5.3), đợt giao quá ngày dự kiến chưa xuất (T4-14).
        await contracts.expireDue(tenantId, today, QUOTE_EXPIRY_BATCH);
        await notifyLateDeliveries(orders, tenantId, today, QUOTE_EXPIRY_BATCH);
        // Đợt thanh toán theo ngày, cảnh báo quá hạn và vượt hạn mức, đơn đã duyệt hạn mức chờ giữ hàng (GĐ5).
        await runReceivableJobs(database, creditApprovals, tenantId, today);
        // Nhắc hạn nộp thầu: trước hạn và quá hạn, một lần cho mỗi hạn (P2E-05).
        if (await tenderReminderReady(database, tenantId)) await notifyTenderDeadlines(tenderReminders, tenantId, now(), QUOTE_EXPIRY_BATCH);
        // Đợt chờ Kho xuất quá lâu: hỏi Kho trạng thái chứng từ (lỡ sự kiện); Kho lỗi thì lượt sau hỏi lại.
        if (dueReconcile) {
          await reconcileIssueRequests(database, inventory, tenantId, balances)
            .then((result) => {
              // Có đợt cần đối soát thì ghi một dòng tóm tắt, để biết việc này có chạy và đã sửa được gì.
              if (result.checked) jobLogger.log(`Đối soát xuất kho, nhập trả (tenant ${tenantId}): ${JSON.stringify(result)}`);
            })
            .catch((error: unknown) => {
              // Kho chưa sẵn sàng (vừa deploy, mạng chập) hay lỗi khác: ghi log, bỏ mốc để tick sau (1 phút) thử lại.
              jobLogger.warn(`Đối soát xuất kho, nhập trả lỗi (tenant ${tenantId}): ${(error as Error).message}`);
              const current = lastRun.get(tenantId);
              if (current) lastRun.set(tenantId, { ...current, reconcile: last.reconcile });
            });
        }
      }
      if (dueSync) await requests.dispatch(tenantId);
    },
  };
}

const TESTINGHUB_SYNC_INTERVAL_MS = 120_000;

function testinghubSyncOf(
  database: CrmDatabase,
  quotes: PostgresQuoteStore,
  option: { readonly config: TestinghubConfig; readonly client: TestinghubClient } | null | undefined,
  people: PeopleDirectory,
): { readonly tenantId: string; readonly sync: TestinghubSync } | null {
  if (option === null) return null;
  const config = option?.config ?? testinghubConfigFromEnv();
  if (!config) return null;
  const client = option?.client ?? new HttpTestinghubClient(config);
  // Chiều Testinghub → ERP: phiếu lập bên Testinghub thành báo giá (khách khớp tên, người phụ trách khớp email).
  const catalog = new HttpInventoryCatalogReader();
  const directory = new HttpOrganizationScope();
  const inbound = new TestinghubInbound({
    database,
    client,
    quotes,
    customers: new PostgresCustomerStore(database),
    materialsByCode: (tenantId, codes) => catalog.materialsByCode(tenantId, codes),
    createServices: (tenantId, services) => catalog.ensureServices(tenantId, { services, createdBy: 'Testinghub' }),
    userIdsByEmail: (tenantId) => directory.userIdsByEmail(tenantId),
    defaultOwnerId: process.env['TESTINGHUB_DEFAULT_OWNER_ID']?.trim().toLowerCase() || null,
  });
  return { tenantId: config.tenantId, sync: new TestinghubSync(database, client, config, people, inbound) };
}

/** Áp kết quả hồ sơ đã kết thúc mà chưa nhận được sự kiện, như consumer (T3-20). */
async function reconcileProcedureLinks(
  database: CrmDatabase,
  procedures: HttpProcedureClient,
  approvals: () => CreditApprovalService,
  tenantId: string,
): Promise<void> {
  for (const event of await reconcileRunningLinks(database, procedures, tenantId)) {
    if (event.sourceType === 'crm_quote') await applyQuoteProcedureResult(database, tenantId, event);
    else if (event.sourceType === CRM_TENDER_PLAN_SOURCE_TYPE) await applyTenderPlanProcedureResult(database, tenantId, event);
    else if (event.sourceType === CRM_BUSINESS_PLAN_SOURCE_TYPE) await applyBusinessPlanProcedureResult(database, tenantId, event);
    else if (event.sourceType === CRM_CONTRACT_APPROVAL_SOURCE_TYPE || event.sourceType === CRM_ORDER_APPROVAL_SOURCE_TYPE) await applyObjectApprovalResult(database, tenantId, event);
    else await handleReceivableEvent(database, approvals, tenantId, PROCEDURE_INSTANCE_COMPLETED, event);
  }
}

/** Migration đơn bán (0008) đã chạy chưa. */
async function salesTablesReady(database: CrmDatabase, tenantId: string): Promise<boolean> {
  const pool = await database.pool(tenantId);
  const result = await pool.query<{ ready: boolean }>(
    `SELECT to_regclass('crm_schema.delivery_issue_documents') IS NOT NULL AS ready`,
  );
  return result.rows[0]?.ready === true;
}

/** Migration bảo hành (0010) đã chạy chưa. */
async function warrantyTablesReady(database: CrmDatabase, tenantId: string): Promise<boolean> {
  const pool = await database.pool(tenantId);
  const result = await pool.query<{ ready: boolean }>(`SELECT to_regclass('crm_schema.warranty_documents') IS NOT NULL AS ready`);
  return result.rows[0]?.ready === true;
}

/** Migration duyệt hợp đồng, đơn bán (0042) đã chạy chưa. */
async function objectApprovalTablesReady(database: CrmDatabase, tenantId: string): Promise<boolean> {
  const pool = await database.pool(tenantId);
  const result = await pool.query<{ ready: boolean }>(`SELECT to_regclass('crm_schema.object_approvals') IS NOT NULL AS ready`);
  return result.rows[0]?.ready === true;
}

/** Migration chào thầu (0023) đã chạy chưa. */
async function tenderTablesReady(database: CrmDatabase, tenantId: string): Promise<boolean> {
  const pool = await database.pool(tenantId);
  const result = await pool.query<{ ready: boolean }>(`SELECT to_regclass('crm_schema.tender_plan_rounds') IS NOT NULL AS ready`);
  return result.rows[0]?.ready === true;
}

/** Migration nhắc hạn nộp thầu (0025) đã chạy chưa. */
async function tenderReminderReady(database: CrmDatabase, tenantId: string): Promise<boolean> {
  const pool = await database.pool(tenantId);
  const result = await pool.query<{ ready: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'crm_schema' AND table_name = 'tender_profiles'
                     AND column_name = 'deadline_overdue_notified_for') AS ready`,
  );
  return result.rows[0]?.ready === true;
}

/** Migration báo giá (0006) đã chạy chưa. */
async function quoteTablesReady(database: CrmDatabase, tenantId: string): Promise<boolean> {
  const pool = await database.pool(tenantId);
  const result = await pool.query<{ ready: boolean }>(
    `SELECT to_regclass('crm_schema.procedure_links') IS NOT NULL AS ready`,
  );
  return result.rows[0]?.ready === true;
}

async function crmTablesReady(
  references: TenantDatabaseRegistry,
  pools: PostgresPoolRegistry,
  tenantId: string,
): Promise<boolean> {
  const pool = await pools.forTenant(references.require(tenantId));
  const result = await pool.query<{ ready: boolean }>(
    `SELECT to_regclass('crm_schema.integration_requests') IS NOT NULL AS ready`,
  );
  return result.rows[0]?.ready === true;
}
