'use client';

import {
  assistantActionKeys,
  ModuleSettingsView,
  ModuleShell,
  useAssistantEnabled,
  useAssistantSaved,
  useHashView,
  type ModuleNavItem,
} from '@enterprise-platform/feature-module-shell';
import {
  WORKSPACE_ASSISTANT_ACTIONS,
  type ProjectSummary,
} from '@enterprise-platform/contracts-workspace';
import {
  BarChart3,
  ClipboardList,
  FileText,
  FolderKanban,
  FolderPlus,
  ListChecks,
  Plus,
  Settings,
  Upload,
  Users,
} from 'lucide-react';
import { AppIcon, initialReturnTarget, type ReturnTarget } from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useState } from 'react';
import {
  getProject,
  loadMyWork,
  loadCurrentUserId,
  loadTenantHomePath,
  loadWorkspaceStatus,
  type WorkspaceStatus,
  loadLabelSettings,
} from './workspace-api';
import { applyLabelSettings } from './workspace-labels';
import { MyWorkView } from './components/my-work-view';
import { QuickSearch, type QuickSearchTarget } from './components/quick-search';
import { QUICK_PROJECT_PARAM } from './components/use-quick-project';
import styles from './workspace.module.scss';
import { lazyView } from './lazy-view';

// Màn hình chỉ tải khi được mở lần đầu (cách dùng không đổi so với import tĩnh).
const DocumentPanel = lazyView(() => import('./components/document-panel'), 'DocumentPanel');
const ReportsHub = lazyView(() => import('./components/reports-hub'), 'ReportsHub');
const ProjectGroupSettings = lazyView(() => import('./components/project-group-settings'), 'ProjectGroupSettings');
const ProjectReportGroupSettings = lazyView(() => import('./components/project-report-group-settings'), 'ProjectReportGroupSettings');
const ProjectCodeSettings = lazyView(() => import('./components/project-code-settings'), 'ProjectCodeSettings');
const ProjectProposalSettings = lazyView(() => import('./components/project-proposal-settings'), 'ProjectProposalSettings');
const CustomReportSettings = lazyView(() => import('./components/custom-report-settings'), 'CustomReportSettings');
const ReportCenterSettings = lazyView(() => import('./components/report-center/report-center-settings'), 'ReportCenterSettings');
const LabelSettings = lazyView(() => import('./components/label-settings'), 'LabelSettings');
const GeneralSettings = lazyView(() => import('./components/general-settings'), 'GeneralSettings');
const ProjectRoleSettings = lazyView(() => import('./components/project-role-settings'), 'ProjectRoleSettings');
const TagSettings = lazyView(() => import('./components/tag-settings'), 'TagSettings');
const ProjectsView = lazyView(() => import('./components/projects-view'), 'ProjectsView');
const ProjectsListView = lazyView(() => import('./components/projects-list-view'), 'ProjectsListView');
const CustomersView = lazyView(() => import('./components/customers-view'), 'CustomersView');
const StandaloneTasksView = lazyView(() => import('./components/standalone-tasks-view'), 'StandaloneTasksView');

/**
 * Bốn khu vực của module.
 *
 * `projects` gộp ba màn cũ Dự án, Công việc và Lịch biểu: cột trái là cây dự
 * án, cột phải là các tab đổi theo node đang chọn.
 */
type Tab = 'my-work' | 'tasks' | 'projects' | 'customers' | 'documents' | 'reports' | 'settings';

/**
 * Mục điều hướng. Trang Dự án (dải hai tab Dự án / Khách hàng ở đầu trang) không có dòng riêng: bấm
 * tiêu đề "DỰ ÁN" của mục dự án bên dưới để mở; các dự án nằm thẳng trong mục đó.
 */
const NAV: readonly ModuleNavItem<Tab>[] = [
  {
    id: 'my-work',
    label: 'Công việc của tôi',
    group: 'Công việc',
    icon: <AppIcon slot="sidebar.workspace.my-work" fallback={ListChecks} size={16} />,
  },
  {
    id: 'tasks',
    label: 'Công việc khác',
    group: 'Công việc',
    icon: <AppIcon slot="sidebar.workspace.tasks" fallback={ClipboardList} size={16} />,
  },
  {
    id: 'projects',
    label: 'Dự án',
    group: 'Công việc',
    icon: <AppIcon slot="sidebar.workspace.projects" fallback={FolderKanban} size={16} />,
  },
  {
    id: 'documents',
    label: 'Tài liệu',
    group: 'Công việc',
    icon: <AppIcon slot="sidebar.workspace.documents" fallback={FileText} size={16} />,
  },
  { id: 'reports', label: 'Báo cáo', group: 'Công việc', icon: <AppIcon slot="nav.reports" fallback={BarChart3} size={16} /> },
  // Tab "Khách hàng" nằm trong khu vực Dự án (dải hai tab ở đầu trang), không có dòng riêng.
  { id: 'customers', label: 'Khách hàng', group: 'Công việc', icon: <AppIcon slot="nav.users" fallback={Users} size={16} />, hidden: true },
  // Mở bằng nút bánh răng ở góc dưới thanh bên, không có dòng riêng.
  { id: 'settings', label: 'Cài đặt', icon: <AppIcon slot="nav.settings" fallback={Settings} size={16} />, hidden: true },
];

const WORKSPACE_ACTION_KEYS = assistantActionKeys(WORKSPACE_ASSISTANT_ACTIONS);

const VIEWS = NAV.map((item) => item.id);

const TITLES: Record<Tab, string> = {
  'my-work': 'Công việc của tôi',
  tasks: 'Công việc khác',
  projects: 'Dự án',
  customers: 'Khách hàng',
  documents: 'Tài liệu',
  reports: 'Báo cáo',
  settings: 'Cài đặt',
};

/** Các mục trong trang Cài đặt; `#settings/<id>` mở thẳng mục đó. */
const SETTINGS_SECTIONS = [
  {
    id: 'general',
    label: 'Cấu hình chung',
    bare: true,
    render: () => <GeneralSettings />,
  },
  {
    id: 'project-roles',
    label: 'Vai trò trong dự án',
    render: () => <ProjectRoleSettings />,
  },
  {
    id: 'project-groups',
    label: 'Nhóm dự án',
    render: () => <ProjectGroupSettings />,
  },
  {
    id: 'project-report-groups',
    label: 'Nhóm báo cáo',
    render: () => <ProjectReportGroupSettings />,
  },
  {
    id: 'project-code',
    label: 'Mã dự án',
    render: () => <ProjectCodeSettings />,
  },
  {
    id: 'project-proposal',
    label: 'Tạo dự án từ hợp đồng',
    render: () => <ProjectProposalSettings />,
  },
  {
    id: 'labels',
    label: 'Trạng thái và ưu tiên',
    render: () => <LabelSettings />,
  },
  {
    id: 'tags',
    label: 'Nhãn',
    render: () => <TagSettings />,
  },
  {
    id: 'report-center',
    label: 'Trung tâm báo cáo',
    render: () => <ReportCenterSettings />,
  },
  {
    id: 'custom-reports',
    label: 'Báo cáo riêng',
    render: () => <CustomReportSettings />,
  },
] as const;

export function WorkspaceScreen() {
  const { view, sub, navigate } = useHashView<Tab>({ views: VIEWS, fallback: 'my-work' });
  const [homePath, setHomePath] = useState<string>('/');
  const [me, setMe] = useState('');
  /** Thanh bên thu về dải biểu tượng, nhường bề ngang cho bảng và cây. */
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [status, setStatus] = useState<WorkspaceStatus>();

  /**
   * Mở một chỗ trong trang Dự án từ trang khác: `?project=` chọn dự án, đoạn
   * hash sau `projects/` chọn node (`work-item/{id}`, `calendar/{id}`,
   * `chat/{loại}/{id}`) — cùng dạng với link trong thông báo.
   */
  const openInProject = useCallback((projectId: string, target: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set('project', projectId);
    // Việc và tab của dự án trước không áp sang dự án vừa chọn; khung xem nhanh của trang danh sách cũng đóng lại.
    url.searchParams.delete('item');
    url.searchParams.delete('tab');
    url.searchParams.delete(QUICK_PROJECT_PARAM);
    url.hash = `projects/${target}`;
    window.history.pushState(null, '', url);
    // pushState không phát `hashchange`, nên báo cho useHashView tự đọc lại.
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }, []);

  /** Mở một dự án ở tab Công việc. */
  const openProject = useCallback(
    (projectId: string) => openInProject(projectId, `project/${projectId}`),
    [openInProject],
  );
  /** Về trang Dự án: bỏ dự án đang chọn trên đường dẫn để hiện danh sách toàn bộ. */
  const openProjectList = useCallback(() => {
    const url = new URL(window.location.href);
    url.searchParams.delete('project');
    url.searchParams.delete('item');
    url.searchParams.delete('tab');
    url.searchParams.delete(QUICK_PROJECT_PARAM);
    url.hash = 'projects';
    window.history.pushState(null, '', url);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }, []);
  /**
   * Điều hướng từ thanh bên và breadcrumb: vào khu "Dự án" luôn mở trang danh
   * sách (không giữ lại dự án đang xem); các trang khác giữ nguyên.
   */
  const handleViewChange = useCallback(
    (next: Tab) => {
      if (next === 'projects') openProjectList();
      else navigate(next);
    },
    [navigate, openProjectList],
  );
  const [error, setError] = useState<string>();
  const [quickOpen, setQuickOpen] = useState(false);
  /** Mở từ trang khác kèm `?returnTo=`: hiện dải "xử lý xong sẽ tự quay về". Đọc sau khi gắn để khớp SSR. */
  const [returnTarget, setReturnTarget] = useState<ReturnTarget>();
  useEffect(() => setReturnTarget(initialReturnTarget()), []);
  /** Bản tóm tắt của dự án đang mở: tên trên breadcrumb, khách hàng chủ quản cho tab Khách hàng. */
  const [openProjectInfo, setOpenProjectInfo] = useState<ProjectSummary>();
  const onOpenProjectChange = useCallback(
    (_projectId: string | undefined, project?: ProjectSummary) => {
      if (project) setOpenProjectInfo(project);
    },
    [],
  );
  /**
   * Dự án ghi trên đường dẫn (`?project=`). Đây là nguồn quyết định hiện trang
   * danh sách dự án hay trang chi tiết: chưa có thì hiện danh sách, có thì mở
   * chi tiết (và tab Khách hàng thu về đúng khách hàng của dự án đó).
   */
  const [urlProjectId, setUrlProjectId] = useState<string>();
  useEffect(() => {
    const sync = () => {
      const next = new URLSearchParams(window.location.search).get('project') ?? undefined;
      setUrlProjectId(next);
    };
    sync();
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);

  // Vào thẳng tab Khách hàng của một dự án (link sâu) mà trang Dự án chưa từng
  // mở: nạp bản tóm tắt dự án để biết khách hàng chủ quản mà thu hẹp theo.
  useEffect(() => {
    if (view !== 'customers' || !urlProjectId) return;
    if (openProjectInfo?.id === urlProjectId) return;
    let active = true;
    void getProject(urlProjectId)
      .then((project) => {
        if (active) setOpenProjectInfo(project);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [view, urlProjectId, openProjectInfo]);
  /** Chỗ nút ở đầu trang, nơi trang Dự án đặt nút Trao đổi và "⋯" của dự án. */
  const [actionsSlot, setActionsSlot] = useState<HTMLDivElement | null>(null);
  /** Chỗ nút ở dòng tiêu đề khu vực Dự án, nơi trang danh sách dự án đặt Tải lại, Chuyển nhóm, Tạo dự án. */
  const [listActionsSlot, setListActionsSlot] = useState<HTMLDivElement | null>(null);
  /** Việc quá hạn và đến hạn hôm nay: con số cạnh "Công việc của tôi". */
  const [attention, setAttention] = useState(0);
  /** Bộ đếm lượt bấm "Giao việc" ở đầu trang Công việc ngoài dự án. */
  const [createTaskRequest, setCreateTaskRequest] = useState(0);
  const clearCreateTaskRequest = useCallback(() => setCreateTaskRequest(0), []);
  const openTask = useCallback(
    (taskId: string | undefined) => navigate('tasks', taskId),
    [navigate],
  );
  /** Lệnh từ hai nút đầu trang Tài liệu, chuyển xuống DocumentPanel. */
  const [documentRequest, setDocumentRequest] = useState<{
    kind: 'upload' | 'folder';
    nonce: number;
  }>();
  const openQuickSearch = useCallback(() => setQuickOpen(true), []);

  const onQuickPick = (target: QuickSearchTarget) => {
    if (target.kind === 'page') navigate(target.view);
    else if (target.kind === 'project') openInProject(target.projectId, `project/${target.projectId}`);
    else if (target.kind === 'work-item') {
      openInProject(target.projectId, `work-item/${target.workItemId}`);
    } else navigate('documents', target.documentId);
  };


  // Con số nhắc việc: đổi khi rời trang Công việc của tôi hay quay lại, và khi card Trợ lý vừa tạo việc.
  const refreshAttention = useCallback(() => {
    loadMyWork()
      .then((summary) => setAttention(summary.counters.overdueItems + summary.counters.dueToday))
      .catch(() => undefined);
  }, []);
  useEffect(() => refreshAttention(), [view, refreshAttention]);
  useAssistantSaved(WORKSPACE_ACTION_KEYS, refreshAttention);

  useEffect(() => {
    void loadTenantHomePath().then(setHomePath);
    void loadCurrentUserId().then(setMe);
  }, []);

  /**
   * Tên và màu trạng thái, ưu tiên của tenant: nạp xong mới hiện nội dung, để các bảng không nháy từ tên mặc định
   * sang tên tenant đặt. Không nạp được thì dùng mặc định.
   */
  const [labelsReady, setLabelsReady] = useState(false);
  useEffect(() => {
    loadLabelSettings()
      .then(applyLabelSettings)
      .catch(() => undefined)
      .finally(() => setLabelsReady(true));
  }, []);

  useEffect(() => {
    loadWorkspaceStatus()
      .then((next) => {
        setStatus(next);
        setError(undefined);
      })
      .catch((cause: { message?: string }) => {
        setError(cause?.message ?? 'Không tải được trạng thái Workspace.');
      });
  }, []);

  // Tenant đã bật module nhưng migration chưa tạo bảng: nói rõ đang chờ, thay
  // vì để người dùng nhìn màn hình trống và tưởng hỏng.
  const provisioning = status && !status.tablesReady;

  /**
   * Trang Tài liệu tổng quan gom kho của **mọi** dự án, nên chỉ mở cho người
   * được Platform cấp quyền ghi tài liệu — văn thư, quản trị. Thành viên dự án
   * vẫn có đủ tài liệu của mình ngay trong trang Dự án.
   *
   * Server chưa trả `capabilities` (bản cũ) thì giữ nguyên như trước, không tự
   * dưng giấu mất một trang đang dùng được.
   */
  const canSeeDocuments =
    !status?.capabilities ||
    status.capabilities.canReadDocuments ||
    status.capabilities.canWriteDocuments ||
    status.capabilities.isTenantAdmin;
  /**
   * Được GHI tài liệu (tải lên, tạo thư mục): quyền `workspace.document.write`, không lấy từ quyền xem. Người chỉ có
   * `workspace.document.read` xem và tải về được nhưng không thấy nút ghi (server vẫn kiểm lại). Server cũ chưa trả
   * `capabilities` thì giữ như trước.
   */
  const canWriteDocs =
    !status?.capabilities || status.capabilities.canWriteDocuments || status.capabilities.isTenantAdmin;
  const nav = NAV.filter((item) => item.id !== 'documents' || canSeeDocuments).map((item) =>
    item.id === 'my-work' && attention > 0 ? { ...item, badge: attention } : item,
  );


  /** Xoá tài liệu và thư mục: mặc định chỉ quản trị tenant. */
  const canDelete = Boolean(status?.capabilities?.canDeleteDocuments);
  /** Tenant bật Bán hàng: màn khách hàng chỉ đọc (D1); server cũng chặn ghi. */
  const customersManagedByCrm = Boolean(status?.capabilities?.customersManagedByCrm);
  // Quyền ghi theo server (`capabilities`); server cũ chưa trả thì giữ như trước (không ẩn). Server vẫn kiểm lại mọi lời gọi.
  const canWriteTasks = status?.capabilities?.canWriteTasks !== false;
  const canWriteCustomers = canWriteTasks && status?.capabilities?.canWriteCustomers !== false;
  const canDeleteCustomers = canWriteTasks && status?.capabilities?.canDeleteCustomers !== false;
  const canCreateProjects = canWriteTasks && status?.capabilities?.canCreateProjects !== false;
  // Tạo dự án từ hợp đồng nhờ Trợ lý đọc, nên chỉ có khi công ty bật Trợ lý.
  const assistantEnabled = useAssistantEnabled();

  /** Đang mở một dự án cụ thể (ở mục Dự án hoặc Khách hàng): công tắc khu vực nằm trong thẻ dự án thay vì hàng tiêu đề riêng. */
  const inOpenProject = (view === 'projects' || view === 'customers') && Boolean(urlProjectId);
  /** Công tắc "Dự án | Khách hàng" của khu vực Dự án (dùng ở hàng tiêu đề hoặc trong thẻ dự án). */
  const areaSwitch = (
    <div className={styles.segmented} role="tablist" aria-label="Khu vực Dự án">
      <button
        type="button"
        role="tab"
        aria-selected={view === 'projects'}
        className={view === 'projects' ? styles.segmentActive : styles.segment}
        onClick={() => navigate('projects')}
      >
        Dự án
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === 'customers'}
        className={view === 'customers' ? styles.segmentActive : styles.segment}
        onClick={() => navigate('customers')}
      >
        Khách hàng
      </button>
    </div>
  );

  return (
    <ModuleShell<Tab>
      moduleKey="workspace"
      appearance="light"
      // Tiêu đề của **module**, không phải của trang đang mở: breadcrumb là
      // "Trang chủ / Không gian làm việc / Dự án". Trước đây chỗ này truyền tên
      // trang nên nó lặp lại chính nó — "Trang chủ / Dự án / Dự án".
      title="Dự án & Công việc"
      nav={nav}
      view={view}
      onViewChange={handleViewChange}
      homeHref={homePath}
      collapsible
      collapsed={railCollapsed}
      onCollapsedChange={setRailCollapsed}
      onQuickSearch={openQuickSearch}
      settings={{
        label: 'Cài đặt',
        active: view === 'settings',
        onOpen: () => navigate('settings'),
      }}
      crumbs={
        (view === 'projects' || view === 'customers') && urlProjectId && openProjectInfo
          ? [openProjectInfo.name]
          : undefined
      }
      actions={
        (view === 'projects' || (view === 'customers' && urlProjectId)) && !provisioning ? (
          // Trang Dự án tự đặt nút Trao đổi và "⋯" của dự án đang mở vào đây.
          <div ref={setActionsSlot} className={styles.headActions} />
        ) : view === 'tasks' && !provisioning ? (
          <button
            type="button"
            className={styles.buttonPrimary}
            onClick={() => setCreateTaskRequest((count) => count + 1)}
          >
            <Plus size={15} /> Giao việc
          </button>
        ) : view === 'documents' && canSeeDocuments && !provisioning ? (
          <>
            {canWriteDocs ? (
              <>
                <button
                  type="button"
                  className={styles.buttonGhost}
                  onClick={() => setDocumentRequest({ kind: 'folder', nonce: Date.now() })}
                >
                  <FolderPlus size={15} /> Thư mục
                </button>
                <button
                  type="button"
                  className={styles.buttonPrimary}
                  onClick={() => setDocumentRequest({ kind: 'upload', nonce: Date.now() })}
                >
                  <Upload size={15} /> Tải lên
                </button>
              </>
            ) : null}
          </>
        ) : undefined
      }
      banner={
        <>
          {returnTarget ? (
            <p className={styles.notice} role="status">
              Mở từ Trang chủ · xử lý xong việc này sẽ tự quay về.{' '}
              <a href={returnTarget.path}>Về Trang chủ</a>
            </p>
          ) : null}
          {error ? (
            <p role="alert" className={styles.alert}>
              {error}
            </p>
          ) : null}
          {provisioning ? (
            <p className={styles.notice}>
              Dữ liệu Workspace của tenant đang được khởi tạo. Màn hình sẽ có dữ liệu sau khi
              quá trình này hoàn tất.
            </p>
          ) : null}
        </>
      }
    >
      {!labelsReady ? (
        <p className={styles.muted}>Đang tải…</p>
      ) : view === 'my-work' && !provisioning ? (
        <MyWorkView
          onOpen={openInProject}
          onOpenTask={openTask}
          target={sub}
          canWriteTasks={canWriteTasks}
          canCreateProjects={canCreateProjects}
          canProposeFromContract={canCreateProjects && assistantEnabled}
          customersManagedByCrm={customersManagedByCrm}
          canWriteCustomers={canWriteCustomers}
        />
      ) : view === 'tasks' && !provisioning ? (
        <StandaloneTasksView
          focusTaskId={sub}
          onFocusChange={openTask}
          createRequest={createTaskRequest}
          onCreateHandled={clearCreateTaskRequest}
        />
      ) : (view === 'projects' || view === 'customers') && !provisioning ? (
        <>
          {/* Dải hai tab ở đầu khu vực Dự án: "Dự án" giữ nguyên hành vi cũ,
              "Khách hàng" mở danh mục khách hàng và hợp đồng. */}
          {/* Đầu khu vực Dự án: tiêu đề, hai tab "Dự án" / "Khách hàng", và chỗ trang danh sách đặt nút thao tác.
              Khi đang mở một dự án thì hàng này nhập vào thẻ dự án (công tắc nằm ở góc thẻ), khỏi tốn thêm một hàng. */}
          {inOpenProject ? null : (
            <div className={`${styles.pageHead} ${styles.pageHeadSpaced}`}>
              {/* Tiêu đề và công tắc khu vực gộp thành một thẻ nhỏ có bóng. */}
              <div className={styles.pageHeadCard}>
                <h1 className={styles.pageTitle}>{view === 'projects' ? 'Dự án' : 'Khách hàng'}</h1>
                {areaSwitch}
              </div>
              <div ref={setListActionsSlot} className={styles.pageHeadEnd} />
            </div>
          )}
          {urlProjectId ? (
            // Trong một dự án, mục Dự án và mục Khách hàng dùng CHUNG một ProjectsView (không dựng lại khi đổi mục), nên thẻ
            // dự án đứng yên và đổi mục không giật bố cục. Mục Khách hàng chỉ hiện khách hàng của dự án đó.
            <ProjectsView
              viewSwitch={areaSwitch}
              area={view === 'customers' ? 'customers' : 'projects'}
              areaContent={
                view === 'customers' ? (
                  <CustomersView
                    scoped
                    scopeCustomerId={openProjectInfo?.customerId}
                    scopeProjectId={urlProjectId}
                    onOpenProject={openProject}
                    customersReadOnly={customersManagedByCrm}
                    canWriteCustomers={canWriteCustomers}
                    canDeleteCustomers={canDeleteCustomers}
                  />
                ) : undefined
              }
              canDelete={canDelete}
              canCancelProjects={status?.capabilities?.canCancelProjects}
              canReverseWorkItems={status?.capabilities?.canReverseWorkItems}
              canWriteDocuments={canWriteDocs}
              notificationTarget={sub}
              onOpenProjectChange={onOpenProjectChange}
              onOpenProject={openProject}
              onProjectGone={openProjectList}
              actionsSlot={actionsSlot}
            />
          ) : view === 'projects' ? (
            <ProjectsListView
              currentUserId={me}
              onOpenProject={openProject}
              onOpenWorkItem={(projectId, workItemId) => openInProject(projectId, `work-item/${workItemId}`)}
              actionsSlot={listActionsSlot}
              canCreateProjects={canCreateProjects}
              canProposeFromContract={canCreateProjects && assistantEnabled}
              customersManagedByCrm={customersManagedByCrm}
              canWriteCustomers={canWriteCustomers}
              canWriteDocuments={canWriteDocs}
              canDeleteDocuments={canDelete}
              canViewProjectTrash={Boolean(
                status?.capabilities?.isTenantAdmin || status?.capabilities?.canAdminProjects,
              )}
            />
          ) : (
            <CustomersView
              onOpenProject={openProject}
              customersReadOnly={customersManagedByCrm}
              canWriteCustomers={canWriteCustomers}
              canDeleteCustomers={canDeleteCustomers}
            />
          )}
        </>
      ) : view === 'reports' && !provisioning ? (
        <ReportsHub
          onOpenItem={(projectId, workItemId) => openInProject(projectId, `work-item/${workItemId}`)}
          canExport={status?.capabilities?.canExportReports !== false}
        />
      ) : view === 'settings' && !provisioning ? (
        <ModuleSettingsView
          sections={SETTINGS_SECTIONS}
          activeSectionId={sub}
          onSectionChange={(id) => navigate('settings', id)}
        />
      ) : view === 'documents' && !provisioning ? (
        // Trang Tài liệu không giới hạn theo dự án: hiện cả kho cấp đơn vị
        // lẫn tài liệu của những dự án người dùng tham gia.
        <DocumentPanel
          canWrite={Boolean(canWriteDocs)}
          canDelete={canDelete}
          currentUserId={me}
          focusDocumentId={sub}
          request={documentRequest}
        />
      ) : (
        <section className={styles.placeholder}>
          <h2>{TITLES[view]}</h2>
        </section>
      )}
      <QuickSearch open={quickOpen} onClose={() => setQuickOpen(false)} onPick={onQuickPick} />
    </ModuleShell>
  );
}
