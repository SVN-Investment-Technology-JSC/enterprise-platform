'use client';

import { CRM_NO_CAPABILITIES, parseReceivableRoute, receiptRouteSub, type CrmStatus, type CrmTaskList } from '@enterprise-platform/contracts-crm';
import { ModuleShell, useHashView, type ModuleNavItem } from '@enterprise-platform/feature-module-shell';
import {
  CalendarClock,
  ChartColumn,
  ClipboardCheck,
  FileSignature,
  FileText,
  LayoutDashboard,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Target,
  UserPlus,
  Users,
  Wallet,
} from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { errorMessage, getMyTasks, loadCrmStatus, loadTenantHomePath } from './crm-api';
import {
  CRM_ACCESS_DENIED_MESSAGE,
  CRM_DEFAULT_VIEW,
  CRM_PAGES,
  CRM_VIEWS,
  activeCrmSection,
  firstViewOfSection,
  inventoryButtonState,
  isCrmAccessDenied,
  resolveCrmView,
  sectionOfView,
  visibleCrmPages,
  visibleCrmSections,
  viewsInSection,
  type CrmPage,
  type CrmSectionId,
  type CrmView,
} from './crm-nav.model';
import { CrmInventoryButton, CrmSectionSwitcher } from './crm-sidebar';
import styles from './crm.module.scss';
import { CrmAntdProvider } from './components/crm-ui';
import { CrmDataProvider } from './crm-context';
import { CrmDashboard } from './dashboard/dashboard-page';
import { PriceListSyncBanner } from './pricing/price-list-sync-banner';
import salesStyles from './sales.module.scss';
import { AppIcon } from '@enterprise-platform/shared-ui';
import { PageHeader } from './ui';
import { parseQuoteSub } from './tasks/tasks.model';
import { lazyView } from './lazy-view';

// Màn hình chỉ tải khi được mở lần đầu (cách dùng không đổi so với import tĩnh).
const ActivityPanel = lazyView(() => import('./activities/activity-panel'), 'ActivityPanel');
const CustomerDetail = lazyView(() => import('./customers/customer-detail'), 'CustomerDetail');
const CustomerList = lazyView(() => import('./customers/customer-list'), 'CustomerList');
const LeadsPage = lazyView(() => import('./leads/leads-page'), 'LeadsPage');
const OpportunitiesPage = lazyView(() => import('./opportunities/opportunities-page'), 'OpportunitiesPage');
const QuoteEditor = lazyView(() => import('./quotes/quote-editor'), 'QuoteEditor');
const NewQuoteScreen = lazyView(() => import('./quotes/quotes-page'), 'NewQuoteScreen');
const QuotesPage = lazyView(() => import('./quotes/quotes-page'), 'QuotesPage');
const CrmSettingsPage = lazyView(() => import('./settings/crm-settings'), 'CrmSettingsPage');
const ContractDetail = lazyView(() => import('./contracts/contract-detail'), 'ContractDetail');
const ContractsPage = lazyView(() => import('./contracts/contracts-page'), 'ContractsPage');
const OrderDetail = lazyView(() => import('./orders/order-detail'), 'OrderDetail');
const OrdersPage = lazyView(() => import('./orders/orders-page'), 'OrdersPage');
const CustomerLedger = lazyView(() => import('./receivables/customer-ledger'), 'CustomerLedger');
const ReceivablesPage = lazyView(() => import('./receivables/receivables-page'), 'ReceivablesPage');
const WarrantyDetail = lazyView(() => import('./warranty/warranty-detail'), 'WarrantyDetail');
const WarrantyPage = lazyView(() => import('./warranty/warranty-page'), 'WarrantyPage');
const ReportsPage = lazyView(() => import('./reports/reports-page'), 'ReportsPage');
const TasksPage = lazyView(() => import('./tasks/tasks-page'), 'TasksPage');

const ICONS: Record<CrmView, ReactNode> = {
  overview: <AppIcon slot="nav.dashboard" fallback={LayoutDashboard} size={16} />,
  tasks: <AppIcon slot="sidebar.crm.tasks" fallback={ClipboardCheck} size={16} />,
  customers: <AppIcon slot="nav.users" fallback={Users} size={16} />,
  leads: <AppIcon slot="sidebar.crm.leads" fallback={UserPlus} size={16} />,
  opportunities: <AppIcon slot="sidebar.crm.opportunities" fallback={Target} size={16} />,
  activities: <AppIcon slot="sidebar.crm.activities" fallback={CalendarClock} size={16} />,
  quotes: <AppIcon slot="sidebar.crm.quotes" fallback={FileText} size={16} />,
  contracts: <AppIcon slot="sidebar.crm.contracts" fallback={FileSignature} size={16} />,
  orders: <AppIcon slot="sidebar.crm.orders" fallback={ShoppingCart} size={16} />,
  receivables: <AppIcon slot="sidebar.crm.receivables" fallback={Wallet} size={16} />,
  warranty: <AppIcon slot="sidebar.crm.warranty" fallback={ShieldCheck} size={16} />,
  reports: <AppIcon slot="nav.reports" fallback={ChartColumn} size={16} />,
  settings: <AppIcon slot="nav.settings" fallback={Settings} size={16} />,
};

/**
 * CRM, hai phần: Quản lý khách hàng (mặc định khi vào, không hash) và Bán hàng; Cài đặt dùng chung.
 * `id` hash của mọi trang giữ nguyên, mở `#quotes` thì bộ chuyển tự chọn phần Bán hàng. Menu ẩn hiện theo `capabilities` của `GET /api/crm/v1/status`
 * (quyền thật kiểm ở API). Đoạn hash thứ hai là id đang mở, ví dụ
 * `#customers/<id>`, `#opportunities/<id>`, `#activities/<id>` (liên kết từ
 * thông báo nhắc hạn), `#quotes/<id>` (thông báo duyệt báo giá), `#contracts/<id>` (hợp đồng sắp hết
 * hạn), `#orders/<id>` (giao trễ, mất phần giữ hàng). Người chưa có quyền
 * `crm.*` nào (status trả 403) chỉ thấy một thông báo, không có menu.
 */
export function CrmScreen() {
  const { view, sub, navigate } = useHashView<CrmView>({ views: CRM_VIEWS, fallback: CRM_DEFAULT_VIEW });
  const [homePath, setHomePath] = useState('/');
  const [status, setStatus] = useState<CrmStatus>();
  const [error, setError] = useState<string>();
  const [denied, setDenied] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(false);
  // Trang dùng chung (Cài đặt) giữ phần mà người dùng đang ở.
  const [lastSection, setLastSection] = useState<CrmSectionId>();
  /** Số việc "Chờ tôi duyệt" cho số đếm trên mục Việc cần xử lý; rỗng khi chưa tải hoặc lỗi. */
  const [awaitingCount, setAwaitingCount] = useState<number>();
  const onTasksLoaded = useCallback((list: CrmTaskList) => setAwaitingCount(list.awaitingMe.length), []);

  useEffect(() => {
    void loadTenantHomePath().then(setHomePath);
    loadCrmStatus()
      .then((next) => {
        setStatus(next);
        setError(undefined);
        setDenied(false);
      })
      .catch((cause) => {
        if (isCrmAccessDenied(cause)) setDenied(true);
        else setError(errorMessage(cause, 'Không tải được trạng thái phân hệ CRM.'));
      });
  }, []);

  const capabilities = status?.capabilities ?? CRM_NO_CAPABILITIES;
  const pages = visibleCrmPages(capabilities);
  const provisioning = Boolean(status && !status.tablesReady);
  // Trang bị ẩn (mở bằng link cũ khi không có quyền) thì rơi về trang đầu của phần mặc định.
  const current: CrmPage = CRM_PAGES.find((page) => page.id === resolveCrmView(view, capabilities)) ?? CRM_PAGES[0];
  const sections = visibleCrmSections(capabilities);
  const section = activeCrmSection(current.id, lastSection, capabilities);
  const sectionViews = viewsInSection(section);
  const ownSection = sectionOfView(current.id);

  useEffect(() => {
    if (ownSection) setLastSection(ownSection);
  }, [ownSection]);

  // Số đếm tải lại mỗi khi đổi trang (duyệt xong một báo giá rồi quay ra thì số giảm); lỗi thì không hiện số.
  const tablesReady = Boolean(status?.tablesReady);
  useEffect(() => {
    if (!tablesReady) return undefined;
    let alive = true;
    getMyTasks()
      .then((list) => alive && setAwaitingCount(list.awaitingMe.length))
      .catch(() => alive && setAwaitingCount(undefined));
    return () => {
      alive = false;
    };
  }, [tablesReady, current.id]);

  // Menu chỉ hiện khi đã biết quyền, để người không có quyền không thấy menu thoáng qua.
  const nav: readonly ModuleNavItem<CrmView>[] = CRM_PAGES.map((page) => ({
    id: page.id,
    label: page.label,
    group: page.group,
    icon: ICONS[page.id],
    badge: page.id === 'tasks' && awaitingCount ? awaitingCount : undefined,
    hidden: !status || !pages.includes(page) || !sectionViews.includes(page.id),
  }));

  // Trang nhúng trong trợ lý máy tính không có thanh bên lẫn bộ chuyển phần (`navSwitcher`): dải tab phải có ĐỦ mọi trang người dùng được thấy
  // (cả Quản lý khách hàng, Bán hàng, Giao dịch), không lọc theo phần đang chọn.
  const embedNav: readonly ModuleNavItem<CrmView>[] = nav.map((item) => ({
    ...item,
    hidden: !status || !pages.some((page) => page.id === item.id),
  }));

  return (
    <ModuleShell<CrmView>
      moduleKey="crm"
      appearance="light"
      title="Kinh doanh"
      nav={nav}
      view={current.id}
      onViewChange={navigate}
      homeHref={homePath}
      collapsible
      collapsed={railCollapsed}
      onCollapsedChange={setRailCollapsed}
      embedNav={embedNav}
      navSwitcher={
        status ? (
          <CrmSectionSwitcher
            sections={sections}
            active={section}
            collapsed={railCollapsed}
            onSelect={(next) => {
              const target = firstViewOfSection(next, capabilities);
              if (target) navigate(target);
            }}
          />
        ) : undefined
      }
      pinnedFooter={
        <CrmInventoryButton state={inventoryButtonState(status)} collapsed={railCollapsed} />
      }
      banner={
        <>
          {error ? (
            <p role="alert" className={styles.alert}>
              {error}
            </p>
          ) : null}
          {provisioning ? (
            <p className={styles.notice}>Dữ liệu CRM của tenant đang được khởi tạo.</p>
          ) : null}
          {tablesReady ? <PriceListSyncBanner canManage={capabilities.isTenantAdmin || capabilities.canManage} /> : null}
        </>
      }
    >
      {denied ? (
        <AccessDenied />
      ) : !status ? null : current.id === 'overview' && status.tablesReady ? (
        <CrmDashboard capabilities={capabilities} navigate={navigate} />
      ) : status.tablesReady ? (
        <CrmAntdProvider>
          <CrmDataProvider
            capabilities={capabilities}
            currentUserId={status.userId}
            canAccessInventory={inventoryButtonState(status) === 'enabled'}
            canViewFinanceVouchers={status.canViewFinanceVouchers === true}
          >
            <SalesView page={current} sub={sub} navigate={navigate} replace={replaceHash} onTasksLoaded={onTasksLoaded} />
          </CrmDataProvider>
        </CrmAntdProvider>
      ) : (
        <Placeholder page={current} />
      )}
    </ModuleShell>
  );
}

/**
 * Chuyển trang thay mục lịch sử hiện tại (nút Back của trình duyệt không quay lại trang cũ), ví dụ `quotes/new` sau khi
 * lập báo giá (plan 9.5). `location.replace` chỉ đổi hash nên vẫn phát `hashchange` như `navigate`.
 */
function replaceHash(view: CrmView, sub?: string) {
  if (typeof window === 'undefined') return;
  window.location.replace(`#${sub ? `${view}/${sub}` : view}`);
}

/** `quotes/new?customerId=…` hoặc `?opportunityId=…`: màn lập báo giá mới; trả rỗng khi `sub` là id báo giá. */
export function parseNewQuoteSub(sub: string | undefined): { customerId?: string; opportunityId?: string } | undefined {
  if (!sub) return undefined;
  const [head, query = ''] = sub.split('?');
  if (head !== 'new') return undefined;
  const params = new URLSearchParams(query);
  return { customerId: params.get('customerId') || undefined, opportunityId: params.get('opportunityId') || undefined };
}

/** Nội dung từng trang; trang không khớp hiện khung chờ. */
function SalesView({
  page,
  sub,
  navigate,
  replace,
  onTasksLoaded,
}: {
  page: CrmPage;
  sub: string | undefined;
  navigate: (view: CrmView, sub?: string) => void;
  replace: (view: CrmView, sub?: string) => void;
  onTasksLoaded?: (list: CrmTaskList) => void;
}) {
  const openCustomer = (id: string) => navigate('customers', id);
  const openOpportunity = (id: string) => navigate('opportunities', id);
  const openQuote = (id: string) => navigate('quotes', id);
  const openContract = (id: string) => navigate('contracts', id);
  const openOrder = (id: string) => navigate('orders', id);
  switch (page.id) {
    case 'customers':
      return sub ? (
        <CustomerDetail
          key={sub}
          customerId={sub}
          onBack={() => navigate('customers')}
          onOpenOpportunity={openOpportunity}
          onOpenQuote={openQuote}
          onOpenContract={openContract}
          onOpenOrder={openOrder}
          onOpenWarranty={(id) => navigate('warranty', id)}
        />
      ) : (
        <CustomerList onOpen={openCustomer} />
      );
    case 'leads':
      return <LeadsPage onOpenCustomer={openCustomer} onOpenOpportunity={openOpportunity} />;
    case 'opportunities':
      return (
        <OpportunitiesPage
          focusId={sub}
          onFocus={(id) => navigate('opportunities', id)}
          onOpenCustomer={openCustomer}
          onOpenQuote={openQuote}
          onOpenContract={openContract}
        />
      );
    case 'quotes': {
      const newQuote = parseNewQuoteSub(sub);
      if (newQuote) {
        return (
          <NewQuoteScreen
            key={sub}
            customerId={newQuote.customerId}
            opportunityId={newQuote.opportunityId}
            onBack={() => navigate('quotes')}
            onCreated={(id) => replace('quotes', id)}
          />
        );
      }
      const opened = sub ? parseQuoteSub(sub) : undefined;
      return opened ? (
        <QuoteEditor
          key={sub}
          quoteId={opened.quoteId}
          openPanel={opened.panel}
          onBack={() => navigate('quotes')}
          onBackToTasks={opened.fromTasks ? () => navigate('tasks') : undefined}
          onOpenCustomer={openCustomer}
          onOpenOpportunity={openOpportunity}
          onOpenOrder={openOrder}
          onOpenContract={openContract}
        />
      ) : (
        <QuotesPage onOpen={openQuote} onCreate={() => navigate('quotes', 'new')} />
      );
    }
    case 'tasks':
      return (
        <TasksPage
          onOpenQuote={openQuote}
          onOpenOrder={openOrder}
          onOpenContract={openContract}
          onOpenReceivables={(customerId) => navigate('receivables', customerId)}
          onOpenReceipt={(customerId, receiptId) => navigate('receivables', receiptRouteSub(customerId, receiptId))}
          onOpenOpportunity={openOpportunity}
          onLoaded={onTasksLoaded}
          focusId={sub}
        />
      );
    case 'contracts':
      return sub ? (
        <ContractDetail
          key={sub}
          contractId={sub}
          onBack={() => navigate('contracts')}
          onOpenCustomer={openCustomer}
          onOpenOrder={openOrder}
          onOpenQuote={openQuote}
        />
      ) : (
        <ContractsPage onOpen={openContract} />
      );
    case 'orders':
      return sub ? (
        <OrderDetail
          key={sub}
          orderId={sub}
          onBack={() => navigate('orders')}
          onOpenCustomer={openCustomer}
          onOpenContract={openContract}
          onOpenQuote={openQuote}
          onOpenReceivables={(customerId) => navigate('receivables', customerId)}
        />
      ) : (
        <OrdersPage onOpen={openOrder} />
      );
    case 'receivables': {
      // `#receivables/<khách>?receipt=<lần thu>` (thông báo lần thu, Việc cần xử lý): mở sổ của khách kèm hộp lần thu.
      const route = parseReceivableRoute(sub);
      return route ? (
        <CustomerLedger
          key={route.customerId}
          customerId={route.customerId}
          openReceiptId={route.receiptId}
          onReceiptClosed={route.receiptId ? () => replace('receivables', route.customerId) : undefined}
          onBack={() => navigate('receivables')}
          onOpenCustomer={openCustomer}
          onOpenOrder={openOrder}
        />
      ) : (
        <ReceivablesPage onOpenCustomer={(customerId) => navigate('receivables', customerId)} />
      );
    }
    case 'warranty':
      return sub ? (
        <WarrantyDetail
          key={sub}
          caseId={sub}
          onBack={() => navigate('warranty')}
          onOpenCustomer={openCustomer}
          onOpenOrder={openOrder}
        />
      ) : (
        <WarrantyPage onOpen={(id) => navigate('warranty', id)} />
      );
    case 'reports':
      return (
        <ReportsPage
          onOpenCustomer={(customerId) => navigate('receivables', customerId)}
          onOpenOrder={openOrder}
          onOpenAlert={(alert) =>
            alert.kind === 'QUOTE_PENDING' ? openQuote(alert.id) : alert.kind === 'CONTRACT_EXPIRING' ? openContract(alert.id) : openOrder(alert.id)
          }
        />
      );
    case 'activities':
      return <ActivitiesPage focusId={sub} />;
    case 'settings':
      return (
        <CrmSettingsPage
          tab={sub}
          onTab={(tab) => navigate('settings', tab === 'general' ? undefined : tab)}
          onOpenFlow={(id) => navigate('settings', id ? `approval-flows/${id}` : 'approval-flows')}
        />
      );
    default:
      return <Placeholder page={page} />;
  }
}

/**
 * Hoạt động trong phạm vi dữ liệu, mặc định đang mở; lọc trạng thái, người được giao ngay trên thanh lọc của bảng.
 * Hoạt động được thêm từ hồ sơ khách hàng hoặc dự án bán hàng nên trang không có nút thêm.
 */
function ActivitiesPage({ focusId }: { focusId?: string }) {
  const [total, setTotal] = useState<number>();
  return (
    <div className={salesStyles.page}>
      <PageHeader
        title="Hoạt động"
        count={total}
      />
      <ActivityPanel scope={{}} focusId={focusId} showTarget assigneeFilter defaultStatus="OPEN" onTotalChange={setTotal} />
    </div>
  );
}

/** Khung chờ khi dữ liệu Bán hàng của tenant chưa khởi tạo xong. */
function Placeholder({ page }: { page: CrmPage }) {
  return (
    <div className={styles.page}>
      <section className={styles.panel} aria-label={page.label}>
        <span className={styles.cardHead}>
          {ICONS[page.id]}
          <h2 className={styles.title}>{page.label}</h2>
        </span>
        <p className={styles.muted}>Trang sẽ mở khi dữ liệu CRM của tenant khởi tạo xong.</p>
      </section>
    </div>
  );
}

/** Người chưa có quyền `crm.*` nào: một thông báo rõ, không menu, không lỗi đỏ. */
function AccessDenied() {
  return (
    <div className={styles.page}>
      <section className={styles.panel} aria-label="Chưa được cấp quyền">
        <h2 className={styles.title}>Chưa được cấp quyền</h2>
        <p className={styles.muted}>{CRM_ACCESS_DENIED_MESSAGE}</p>
      </section>
    </div>
  );
}
