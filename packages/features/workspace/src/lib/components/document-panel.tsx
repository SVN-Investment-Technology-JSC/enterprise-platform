'use client';

import {
  ALLOWED_DOCUMENT_CONTENT_TYPES,
  DOCUMENT_MAX_BYTES,
  type DocumentBrowsePage,
  type DocumentDetail,
  type DocumentFolder,
  type DocumentFolderNode,
  type DocumentLinkEntityType,
  type DocumentSummary,
  type DocumentVersion,
  type WorkItem,
} from '@enterprise-platform/contracts-workspace';
import {
  Download,
  Eye,
  FilePlus2,
  Folder,
  FolderKanban,
  House,
  Link2,
  Lock,
  LockOpen,
  ListFilter,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import * as api from '../workspace-api';
import { formatDate, formatDateTime } from '../workspace-labels';
import styles from '../workspace.module.scss';
import { ErrorToast } from './error-toast';
import { FilePicker } from './file-picker';
import { Choice } from './choice';
import { useFillViewportHeight } from './use-fill-viewport';
import { ContextMenu, type ContextAction } from './project-tree';
import { Dialog, Field } from './dialog';
import { DocumentPreview, isPreviewable, type PreviewTarget } from './document-preview';
import { FolderTree } from './folder-tree';
import { DocumentPager, useStoredPageSize } from './document-pager';
import { RemoteChoice, type RemoteOption } from './remote-choice';
import { useDebounced } from './use-debounced';
import { useDirectory } from './use-directory';
import { Confirm, ConfirmBox } from './confirm-box';
import { Tooltip } from './tooltip';
import { ReorderableTh, ResetColumnLayoutButton } from './reorderable-th';
import { explicitTableStyle, useColumnOrder, useColumnWidths } from '../column-order';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';

import { documentDragProps, downloadFromUrl, useDocumentDrop } from '@enterprise-platform/shared-ui';
import { useKeepInViewport } from './use-keep-in-viewport';
/** Cột có thể đổi chỗ của bảng tài liệu, theo thứ tự mặc định; cột Thao tác luôn đứng cuối. */
const DOC_COLUMNS = ['name', 'location', 'version', 'links', 'updated'] as const;
const DOC_COLUMN_DEFAULTS: readonly string[] = DOC_COLUMNS;
const DOC_COLUMN_PINNED: readonly string[] = ['name'];
/** Độ rộng cột Thao tác (khớp `.docColActions`), cộng thêm vào bề rộng bảng khi người dùng đã chỉnh độ rộng cột. */
const DOC_ACTIONS_WIDTH = 92;
const DOC_COLUMN_LABELS: Record<string, string> = {
  name: 'Tên',
  location: 'Nơi lưu',
  version: 'Bản',
  links: 'Gắn với',
  updated: 'Cập nhật',
};
const DOC_COLUMN_CLASS: Record<string, string | undefined> = {
  version: styles.docColVersion,
  links: styles.docColLinks,
  updated: styles.docColUpdated,
};

export interface DocumentPanelProps {
  /** Rỗng nghĩa là trang Tài liệu chung: cả tài liệu dự án lẫn cấp đơn vị. */
  readonly projectId?: string;
  /** Có giá trị thì chỉ hiện tài liệu đã gắn vào thực thể đó. */
  readonly linkedTo?: { entityType: DocumentLinkEntityType; entityId: string };
  readonly canWrite: boolean;
  /**
   * Được xoá tài liệu và thư mục.
   *
   * Mặc định tắt: chỉ quản trị tenant, hoặc người được Platform cấp
   * `workspace.document.delete`, mới thấy nút xoá. Server vẫn kiểm lại — đây
   * chỉ là chuyện ẩn hiện.
   */
  readonly canDelete?: boolean;
  readonly currentUserId: string;
  /** Ẩn cây thư mục khi nhúng làm tab trong trang Dự án. */
  readonly compact?: boolean;
  /**
   * Công việc của dự án, để hiện tên nơi tài liệu đang gắn và cho gắn thêm.
   * Vắng (trang Tài liệu chung) thì chỉ hiện mã thực thể, không cho gắn.
   */
  readonly workItems?: readonly WorkItem[];
  /** Mở sẵn khối thông tin của tài liệu này, ví dụ khi chọn từ ô Tìm nhanh. */
  readonly focusDocumentId?: string;
  /**
   * Lệnh từ nút ở đầu trang (Tải lên, Thư mục). Trang Tài liệu đặt hai nút
   * này cạnh breadcrumb của khung module, nên chúng báo vào đây bằng một
   * `nonce` mới mỗi lần bấm.
   */
  readonly request?: { readonly kind: 'upload' | 'folder'; readonly nonce: number };
  /** Báo số tài liệu của phạm vi (chưa lọc theo ô tìm hay thư mục) mỗi lần nạp xong; tab dùng làm số đếm. */
  readonly onCount?: (count: number) => void;
}

/**
 * Kho tài liệu.
 *
 * Dùng chung cho trang Tài liệu và tab Tài liệu trong trang Dự án — cùng dữ
 * liệu, chỉ khác phạm vi lọc, nên không có lý do dựng hai component.
 *
 * **Tệp không bao giờ đi qua API server.** Tạo tài liệu trả về một URL ký
 * trước; trình duyệt tự `PUT` thẳng lên kho lưu trữ.
 */
export function DocumentPanel({
  projectId,
  linkedTo,
  canWrite,
  canDelete = false,
  currentUserId,
  compact = false,
  workItems,
  focusDocumentId,
  request,
  onCount,
}: DocumentPanelProps) {
  const directory = useDirectory();
  const columns = useColumnOrder('documents', currentUserId, DOC_COLUMN_DEFAULTS, DOC_COLUMN_PINNED);
  const sizing = useColumnWidths('documents', currentUserId, DOC_COLUMN_DEFAULTS);
  // Tab trong dự án/công việc (`compact`): danh sách thư mục phẳng của dự án (nhỏ). Trang Tài liệu đầy đủ KHÔNG tải cả cây:
  // cây nạp theo cấp, bên phải là một trang do máy chủ cắt (`browse`).
  const [folders, setFolders] = useState<readonly DocumentFolder[]>([]);
  const [documents, setDocuments] = useState<readonly DocumentSummary[]>([]);
  const [browse, setBrowse] = useState<DocumentBrowsePage>();
  const [pageNo, setPageNo] = useState(1);
  const [pageSize, setPageSize] = useStoredPageSize();
  const [sortKey, setSortKey] = useState<'updated' | 'name'>('updated');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  /** Tăng để cây nạp lại các cấp đang mở (sau khi đổi thư mục hoặc tài liệu). */
  const [treeVersion, setTreeVersion] = useState(0);
  /** Tên/đường dẫn thư mục đã gặp (cây, trang đang xem, chi tiết), để nhãn và hộp thoại không phải tải cả cây. */
  const placeNames = useRef(new Map<string, string>());
  const folderInfo = useRef(new Map<string, DocumentFolderNode>());
  const [folderId, setFolderId] = useState<string>();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<DocumentDetail>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [uploadOpen, setUploadOpen] = useState(false);
  /** Tệp kéo từ Windows thả vào bảng tài liệu: mở hộp tải lên với các tệp này đã chọn sẵn. */
  const [droppedFiles, setDroppedFiles] = useState<File[]>([]);
  const [folderOpen, setFolderOpen] = useState(false);
  /** Cha mặc định của "Thư mục mới": thư mục bấm "+" trên cây, hay thư mục đang mở. */
  const [folderParent, setFolderParent] = useState<string>();
  /** Menu chuột phải trên cây thư mục. */
  const [folderMenu, setFolderMenu] = useState<{ folder: DocumentFolder; x: number; y: number }>();
  /** Menu chuột phải trên một tài liệu đã tải lên. */
  const [docMenu, setDocMenu] = useState<{ document: DocumentSummary; x: number; y: number }>();
  /** Thư mục đang đổi tên, chuyển chỗ hay xoá. */
  const [folderEdit, setFolderEdit] = useState<FolderEdit>();
  /** Hộp thoại "Thêm vào thư mục…" của tài liệu đang mở. */
  const [refOpen, setRefOpen] = useState(false);
  const [newVersionFor, setNewVersionFor] = useState<DocumentDetail>();
  const [attachOpen, setAttachOpen] = useState(false);
  const [linkTarget, setLinkTarget] = useState('');
  /** Nhóm dự án đang mở (thư mục gốc trùng tên của nhiều dự án). */
  /** Dự án đang mở ở gốc kho (chọn dòng dự án có nhiều thư mục). */
  const [projectScope, setProjectScope] = useState<string>();
  /* --- Bộ lọc của trang Tài liệu tổng quan (bản đủ, không dùng ở tab dự án) --- */
  const [projectItems, setProjectItems] = useState<readonly WorkItem[]>([]);
  const [filterWorkItemId, setFilterWorkItemId] = useState('');
  const [filterKind, setFilterKind] = useState('');
  const [onlyMine, setOnlyMine] = useState(false);
  /**
   * Gắn tài liệu vào công việc từ trang Tài liệu chung.
   *
   * Tab trong trang Dự án được truyền sẵn `workItems`; trang chung thì không,
   * nên phải tự nạp công việc của dự án chứa tài liệu đang mở — tài liệu ở
   * kho dùng chung (không thuộc dự án nào) thì chọn dự án trước.
   */
  const [linkProjectId, setLinkProjectId] = useState('');
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkItems, setLinkItems] = useState<readonly WorkItem[]>([]);
  const linkCandidates = workItems ?? linkItems;
  const workItemById = useMemo(
    () => new Map([...(workItems ?? []), ...linkItems].map((item) => [item.id, item])),
    [workItems, linkItems],
  );
  // Đang xem tài liệu của một công việc: cho gắn tài liệu đã có sẵn trong dự án.
  const attachTo = linkedTo?.entityType === 'work_item' && projectId ? linkedTo : undefined;

  const countRef = useRef(onCount);
  countRef.current = onCount;

  const debouncedSearch = useDebounced(search, 300);
  const reloadTicket = useRef(0);
  /** Dự án đang xem: nhóm dự án đang mở, hoặc dự án của thư mục đang mở (theo đường dẫn máy chủ trả về). */
  const activeProjectId =
    projectScope ?? browse?.path.find((step) => step.kind === 'project')?.projectId;

  const reload = useCallback(async () => {
    setLoading(true);
    const ticket = ++reloadTicket.current;
    try {
      if (!compact) {
        // Trang Tài liệu đầy đủ: MỘT lời gọi lấy đúng một trang của vị trí đang mở (thư mục con rồi tài liệu, hoặc danh
        // sách phẳng khi tìm/lọc). Máy chủ lọc theo phạm vi người xem và cắt trang; không còn tải cả kho rồi lọc ở đây.
        const page = await api.browseDocuments({
          parentId: folderId,
          projectId: folderId ? undefined : projectScope,
          search: debouncedSearch.trim() || undefined,
          kind: filterKind || undefined,
          mine: onlyMine || undefined,
          linkedType: filterWorkItemId ? 'work_item' : undefined,
          linkedId: filterWorkItemId || undefined,
          sort: sortKey,
          dir: sortDir,
          offset: (pageNo - 1) * pageSize,
          limit: pageSize,
        });
        if (ticket !== reloadTicket.current) return;
        // Trang cuối bị rút ngắn (xoá bớt, đổi bộ lọc): quay về trang cuối còn dữ liệu.
        if (page.total > 0 && page.documents.length + page.folders.length === 0 && pageNo > 1) {
          setPageNo(Math.max(1, Math.ceil(page.total / pageSize)));
          return;
        }
        let trail = '';
        for (const step of page.path) {
          trail = trail ? `${trail} / ${step.name}` : step.name;
          if (step.kind === 'folder') placeNames.current.set(step.id, trail);
        }
        for (const node of page.folders) folderInfo.current.set(node.id, node);
        for (const document of page.documents) {
          if (!placeNames.current.has(document.folderId) && document.folderName) {
            placeNames.current.set(document.folderId, document.folderName);
          }
        }
        setBrowse(page);
        setDocuments(page.documents);
        setError(undefined);
        return;
      }

      // Tab trong dự án/công việc: phạm vi đã cố định từ props, danh sách nhỏ nên lấy hết một lượt.
      const linked = linkedTo ?? (filterWorkItemId
        ? { entityType: 'work_item' as DocumentLinkEntityType, entityId: filterWorkItemId }
        : undefined);
      const [folderList, documentList] = await Promise.all([
        api.listFolders(projectId),
        api.listDocuments({
          projectId,
          folderId,
          search: debouncedSearch.trim() || undefined,
          linkedType: linked?.entityType,
          linkedId: linked?.entityId,
        }),
      ]);
      if (ticket !== reloadTicket.current) return;
      setFolders(folderList.items);
      setDocuments(documentList.items);
      setError(undefined);
      if (!debouncedSearch.trim() && !folderId) countRef.current?.(documentList.items.length);
    } catch (cause) {
      if (ticket !== reloadTicket.current) return;
      setError((cause as { message?: string })?.message ?? 'Không tải được tài liệu.');
    } finally {
      if (ticket === reloadTicket.current) setLoading(false);
    }
  }, [
    projectId,
    folderId,
    projectScope,
    debouncedSearch,
    linkedTo?.entityType,
    linkedTo?.entityId,
    compact,
    filterKind,
    onlyMine,
    filterWorkItemId,
    sortKey,
    sortDir,
    pageNo,
    pageSize,
  ]);

  // Đổi vị trí, từ khoá, bộ lọc, cỡ trang hay cách sắp xếp thì về trang 1.
  useEffect(() => {
    setPageNo(1);
  }, [folderId, projectScope, debouncedSearch, filterKind, onlyMine, filterWorkItemId, pageSize, sortKey, sortDir]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /**
   * Đổi chỗ đứng thì đóng khối thông tin tài liệu.
   *
   * Khối đó mô tả một tệp cụ thể; sang thư mục khác mà nó còn nằm đó thì người
   * dùng tưởng tệp ấy thuộc thư mục mới.
   */
  useEffect(() => {
    setSelected(undefined);
  }, [folderId, projectScope, filterWorkItemId]);

  const open = async (documentId: string) => {
    try {
      const detail = await api.getDocument(documentId);
      // Đường dẫn đọc được do máy chủ trả kèm: khối "Có mặt trong" không cần cả cây thư mục.
      if (detail.folderPath) placeNames.current.set(detail.folderId, detail.folderPath);
      for (const ref of detail.folderRefs ?? []) {
        if (ref.path) placeNames.current.set(ref.folderId, ref.path);
      }
      setSelected(detail);
      setError(undefined);
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không mở được tài liệu.');
    }
  };

  // Đặt sau hiệu ứng đóng khối ở trên, để lần chạy đầu không bị nó xoá mất.
  useEffect(() => {
    if (focusDocumentId) void open(focusDocumentId);
  }, [focusDocumentId]);

  const act = async (operation: () => Promise<unknown>, fallback: string) => {
    setError(undefined);
    try {
      await operation();
      setTreeVersion((value) => value + 1);
      await reload();
      if (selected) await open(selected.id);
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? fallback);
    }
  };

  /** Tệp đang mở trong khung xem trước. */
  const [preview, setPreview] = useState<PreviewTarget>();

  const download = async (documentId: string, versionId?: string) => {
    setError(undefined);
    try {
      const ticket = await api.getDownloadTicket(documentId, versionId);
      // URL đã ký tự mang quyền và buộc tải xuống: lưu thẳng về máy, không mở tab kho.
      downloadFromUrl(ticket.downloadUrl, ticket.fileName);
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không tải xuống được.');
    }
  };

  /* ------------------------------------------------- Bộ lọc trang tổng quan */

  // Công việc của dự án đang lọc, để lọc tiếp theo công việc.
  useEffect(() => {
    if (compact || !activeProjectId) {
      setProjectItems([]);
      setFilterWorkItemId('');
      return;
    }
    let alive = true;
    api
      .listWorkItems(activeProjectId)
      .then((tree) => alive && setProjectItems(tree.items))
      .catch(() => alive && setProjectItems([]));
    return () => {
      alive = false;
    };
  }, [compact, activeProjectId]);

  useEffect(() => {
    setLinkTarget('');
    setLinkOpen(false);
    setLinkProjectId(selected?.projectId ?? '');
  }, [selected?.id, selected?.projectId]);

  useEffect(() => {
    if (workItems || !linkProjectId) {
      setLinkItems([]);
      return;
    }
    let alive = true;
    api
      .listWorkItems(linkProjectId)
      .then((tree) => alive && setLinkItems(tree.items))
      .catch(() => alive && setLinkItems([]));
    return () => {
      alive = false;
    };
  }, [workItems, linkProjectId]);

  const visibleFolders = useMemo(() => folders.filter((folder) => folder.isActive), [folders]);

  /**
   * Tab trong dự án (`compact`): lọc nốt loại tệp và "chỉ của tôi" ở trình duyệt vì danh sách nhỏ và đã tải trọn. Trang
   * Tài liệu đầy đủ lọc hai thứ này ở máy chủ (cùng bộ lọc với phân trang), nên ở đó danh sách giữ nguyên.
   */
  const visibleDocuments = useMemo(() => {
    if (!compact) return documents;
    let rows = documents;
    if (filterKind) {
      rows = rows.filter((document) => kindOf(document) === filterKind);
    }
    if (onlyMine) {
      rows = rows.filter(
        (document) =>
          document.createdBy === currentUserId || document.lockedByUserId === currentUserId,
      );
    }
    return rows;
  }, [compact, documents, filterKind, onlyMine, currentUserId]);

  // Lệnh đã xử lý; lấy giá trị lúc mở trang để quay lại trang này không tự
  // bật lại hộp thoại của lần bấm trước.
  const handledRequest = useRef(request?.nonce);
  useEffect(() => {
    if (!request || request.nonce === handledRequest.current) return;
    handledRequest.current = request.nonce;
    if (request.kind === 'folder') {
      setFolderParent(folderId);
      setFolderOpen(true);
    } else if (compact && !projectId && visibleFolders.length === 0) {
      // Tab không thuộc dự án mà chưa có thư mục nào: tải lên cần chọn một thư mục có sẵn. Trong một dự án thì không cần:
      // hộp thoại tự tạo thư mục riêng của dự án (`autoPath`), như khi đính kèm tệp từ khung trao đổi.
      setError('Cần có ít nhất một thư mục trước khi tải tài liệu lên.');
    } else {
      setUploadOpen(true);
    }
  }, [request, visibleFolders.length, projectId, compact]);

  /**
   * Nhãn "Kho / Thư mục" của một thư mục đã gặp: tab trong dự án tra từ danh sách thư mục phẳng; trang đầy đủ tra từ những gì
   * đã nạp (cây, vị trí đang mở, chi tiết tài liệu) vì không giữ cả cây trong bộ nhớ.
   */
  const pathOf = useMemo(() => {
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    return (targetId: string): string => {
      const known = placeNames.current.get(targetId);
      if (known) return known;
      if (!compact) return folderInfo.current.get(targetId)?.name ?? '—';
      const names: string[] = [];
      const seen = new Set<string>();
      let cursor = byId.get(targetId);
      while (cursor && !seen.has(cursor.id)) {
        seen.add(cursor.id);
        names.unshift(cursor.name);
        cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
      }
      return names.join(' / ') || '—';
    };
    // `browse` đổi nghĩa là đã có thêm tên thư mục để tra.
  }, [folders, compact, browse, selected]);

  /** Lọc tài liệu là câu hỏi về **tài liệu** nên hễ có bộ lọc nào bật thì khung bên phải chuyển sang danh sách phẳng. */
  const flatSearch =
    !compact &&
    (debouncedSearch.trim().length > 0 ||
      filterWorkItemId.length > 0 ||
      filterKind.length > 0 ||
      onlyMine);
  const listedDocuments = visibleDocuments;
  const folderRows = !compact && !flatSearch ? (browse?.folders ?? []) : [];

  /**
   * Bên trong thư mục còn bao nhiêu mục (thư mục con cộng tài liệu) — quyết định nút xoá có bấm được không. Số liệu lấy từ
   * nút đã nạp (máy chủ đã đếm gộp, chỉ tính phần người xem thấy); máy chủ vẫn chặn xoá thư mục còn nội dung.
   */
  const countInside = (folder: DocumentFolder): number => {
    if (compact) {
      return (
        visibleFolders.filter((item) => item.parentId === folder.id).length +
        documents.filter((document) => document.folderId === folder.id).length
      );
    }
    const node = folderInfo.current.get(folder.id);
    return node ? node.childCount + node.documentCount : 0;
  };

  /** Đường dẫn từ gốc tới thư mục đang mở (tab trong dự án), cho khối "Có mặt trong". */
  const placeOf = pathOf;

  /** Thanh vị trí: các cấp máy chủ trả về (kho đơn vị, dự án, thư mục trong dự án) — chỉ gồm cấp người xem thấy. */
  const crumbs = !compact ? (browse?.path ?? []) : [];

  /** Mở một nhóm dự án: chỉ một thư mục cấp dự án thì vào thẳng thư mục đó. */
  const openProjectNode = (node: DocumentFolderNode) => {
    if (node.onlyFolderId) {
      setProjectScope(undefined);
      setFolderId(node.onlyFolderId);
    } else {
      setFolderId(undefined);
      setProjectScope(node.id);
    }
  };

  /** Phiên bản hiện hành của tài liệu đang mở: bản trỏ tới, hoặc bản mới nhất. */
  const currentVersion = selected
    ? (selected.versions.find((version) => version.id === selected.currentVersionId) ??
      selected.versions.reduce<DocumentVersion | undefined>(
        (best, version) => (!best || version.versionNo > best.versionNo ? version : best),
        undefined,
      ))
    : undefined;

  const detailPanel = selected ? (
        <aside className={styles.documentDetail} aria-label={`Chi tiết ${selected.name}`}>
          <div className={styles.documentHead}>
            <FileTile fileName={currentVersion?.fileName ?? selected.name} large />
            <div className={styles.documentHeadText}>
              <h3>{selected.name}</h3>
              <p className={styles.muted}>
                {[
                  currentVersion ? `Bản ${currentVersion.versionNo}` : null,
                  currentVersion?.sizeBytes == null
                    ? 'Chưa tải lên xong'
                    : formatBytes(currentVersion.sizeBytes),
                  (selected.folderPath ?? pathOf(selected.folderId)).split(' / ').pop(),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <Tooltip content="Đóng">
              <Button variant="ghost" size="icon-sm"
                type="button"
                aria-label="Đóng chi tiết tài liệu"
                onClick={() => setSelected(undefined)}
              >
                <X size={15} />
              </Button>
            </Tooltip>
          </div>

          {selected.description ? (
            <p className={styles.documentDesc}>{selected.description}</p>
          ) : null}

          {/* Ba việc người dùng tới đây để làm, nằm ngay dưới tên tệp. */}
          <div className={styles.documentActions}>
            <Tooltip content={currentVersion?.sizeBytes == null ? 'Phiên bản này chưa tải lên xong' : undefined}>
              <span className={styles.tooltipAnchor}>
                <Button
                  type="button"
                  disabled={currentVersion?.sizeBytes == null}
                  onClick={() => void download(selected.id)}
                >
                  <Download size={14} /> Tải xuống
                </Button>
              </span>
            </Tooltip>
            {currentVersion &&
            currentVersion.sizeBytes != null &&
            isPreviewable(currentVersion.contentType, currentVersion.fileName) ? (
              <Button variant="outline"
                type="button"
                onClick={() =>
                  setPreview({
                    documentId: selected.id,
                    title: selected.name,
                    subtitle: `Bản ${currentVersion.versionNo}`,
                    fileName: currentVersion.fileName,
                    contentType: currentVersion.contentType,
                    sizeBytes: currentVersion.sizeBytes,
                  })
                }
              >
                <Eye size={14} /> Xem trước
              </Button>
            ) : null}
            {canWrite ? (
              <>
                <Tooltip
                  content={
                    selected.lockedByUserId === currentUserId
                      ? undefined
                      : 'Phải đang giữ khoá mới tạo được phiên bản mới.'
                  }
                >
                  <span className={styles.tooltipAnchor}>
                    <Button variant="outline"
                      type="button"
                      disabled={selected.lockedByUserId !== currentUserId}
                      onClick={() => setNewVersionFor(selected)}
                    >
                      <FilePlus2 size={14} /> Bản mới
                    </Button>
                  </span>
                </Tooltip>
                {selected.lockedByUserId ? (
                  <Button variant="outline"
                    type="button"
                    onClick={() =>
                      void act(() => api.unlockDocument(selected.id), 'Không mở khoá được.')
                    }
                  >
                    <LockOpen size={14} /> Mở khoá
                  </Button>
                ) : (
                  <Button variant="outline"
                    type="button"
                    onClick={() => void act(() => api.lockDocument(selected.id), 'Không khoá được.')}
                  >
                    <Lock size={14} /> Khoá để sửa
                  </Button>
                )}
              </>
            ) : null}
          </div>
          {selected.lockedByUserId ? (
            <p className={styles.documentLockNote}>
              <Lock size={12} /> Đang khoá để sửa bởi {directory.nameOf(selected.lockedByUserId)}
              {selected.lockedAt ? ` từ ${formatDateTime(selected.lockedAt)}` : ''}
            </p>
          ) : null}

          {/* Thư mục gốc và các thư mục tham chiếu: cùng một tài liệu, không
              nhân bản tệp, nên bản mới hay khoá ở đâu cũng là một. */}
          <h4 className={styles.detailHeading}>Có mặt trong</h4>
          <ul className={styles.placeList}>
            <li>
              <Folder size={14} className={styles.placeIcon} aria-hidden />
              <Tooltip content={`Mở ${placeOf(selected.folderId)}`}>
                <button
                  type="button"
                  className={styles.placeName}
                  onClick={() => {
                    setProjectScope(undefined);
                    setFolderId(selected.folderId);
                  }}
                >
                  {placeOf(selected.folderId)}
                </button>
              </Tooltip>
              <span className={styles.muted}>Thư mục gốc</span>
            </li>
            {(selected.folderRefs ?? []).map((ref) => (
              <li key={ref.id}>
                <Link2 size={14} className={styles.placeIcon} aria-hidden />
                <Tooltip content={`Mở ${placeOf(ref.folderId)}`}>
                  <button
                    type="button"
                    className={styles.placeName}
                    onClick={() => {
                      setProjectScope(undefined);
                      setFolderId(ref.folderId);
                    }}
                  >
                    {placeOf(ref.folderId)}
                  </button>
                </Tooltip>
                {canWrite ? (
                  <Confirm
                    title="Bạn có chắc chắn muốn gỡ tài liệu khỏi thư mục này?"
                    description="Tài liệu vẫn ở thư mục gốc; chỉ không hiện ở thư mục này nữa."
                    okText="Gỡ"
                    okType="danger"
                    onConfirm={() =>
                      act(
                        () => api.removeFolderRef(selected.id, ref.id),
                        'Không gỡ được khỏi thư mục.',
                      )
                    }
                  >
                    <Button variant="link" size="xs" type="button" >
                      Gỡ
                    </Button>
                  </Confirm>
                ) : null}
              </li>
            ))}
          </ul>
          {canWrite && selected.status === 'active' ? (
            <Button variant="ghost" size="xs" type="button"  onClick={() => setRefOpen(true)}>
              + Thêm vào thư mục…
            </Button>
          ) : null}

          <h4 className={styles.detailHeading}>Gắn với</h4>
          <div className={styles.linkChips}>
            {selected.links.length === 0 ? (
              <span className={styles.muted}>Chưa gắn với dự án, công việc hay sự kiện nào.</span>
            ) : null}
            {selected.links.map((link) => (
              <Tooltip key={link.id} content={`Gắn lúc ${formatDateTime(link.createdAt)}`}>
              <span className={styles.linkChip}>
                {linkLabel(link.entityType, link.entityId, workItemById)}
                {/* Liên kết Công việc khác giữ tệp riêng của việc; server không cho gỡ. */}
                {canWrite && link.entityType !== 'standalone_task' ? (
                  <Tooltip content="Gỡ liên kết">
                    <span className={styles.tooltipAnchor}>
                      <Confirm
                        title="Bạn có chắc chắn muốn gỡ liên kết này?"
                        description="Tài liệu vẫn còn trong kho; chỉ bỏ liên kết với nơi này."
                        okText="Gỡ"
                        okType="danger"
                        onConfirm={() =>
                          act(() => api.unlinkDocument(selected.id, link.id), 'Không gỡ được liên kết.')
                        }
                      >
                        <button type="button" aria-label="Gỡ liên kết">
                          <X size={12} />
                        </button>
                      </Confirm>
                    </span>
                  </Tooltip>
                ) : null}
              </span>
              </Tooltip>
            ))}
            {canWrite && !linkOpen ? (
              <Button variant="ghost" size="xs" type="button"  onClick={() => setLinkOpen(true)}>
                + Gắn việc
              </Button>
            ) : null}
          </div>
          {canWrite && linkOpen ? (
            <div className={styles.linkForm}>
              {!workItems && !selected.projectId ? (
                <RemoteChoice
                  label="Dự án của công việc cần gắn"
                  value={linkProjectId}
                  placeholder="Chọn dự án trước"
                  search={async (text) =>
                    // Ô chọn chỉ chào mời dự án đang thực hiện.
                    (await api.listProjects({ search: text || undefined, status: 'active', archived: 'exclude', pageSize: 30 })).items.map((project) => ({
                      value: project.id,
                      label: `${project.code} · ${project.name}`,
                    }))
                  }
                  onChange={(option) => {
                    setLinkProjectId(option?.value ?? '');
                    setLinkTarget('');
                  }}
                />
              ) : null}
              {linkCandidates.length > 0 ? (
                <Choice
                  label="Gắn vào công việc"
                  value={linkTarget}
                  emptyOption="— Chọn công việc —"
                  options={linkCandidates
                    .filter(
                      (item) =>
                        !selected.links.some(
                          (link) => link.entityType === 'work_item' && link.entityId === item.id,
                        ),
                    )
                    .map((item) => ({ value: item.id, label: `${item.code} · ${item.title}` }))}
                  onChange={setLinkTarget}
                />
              ) : linkProjectId || selected.projectId || workItems ? (
                <span className={styles.muted}>Dự án này chưa có công việc nào để gắn.</span>
              ) : null}
              <div className={styles.linkFormActions}>
                <Button variant="outline" type="button"  onClick={() => setLinkOpen(false)}>
                  Đóng
                </Button>
                <Button
                  type="button"
                  disabled={!linkTarget}
                  onClick={() =>
                    void act(async () => {
                      await api.linkDocument(selected.id, {
                        entityType: 'work_item',
                        entityId: linkTarget,
                      });
                      setLinkTarget('');
                      setLinkOpen(false);
                    }, 'Không gắn được tài liệu.')
                  }
                >
                  <Link2 size={14} /> Gắn
                </Button>
              </div>
            </div>
          ) : null}

          <h4 className={styles.detailHeading}>Các bản</h4>
          <ul className={styles.versionList}>
            {selected.versions.map((version) => (
              <li key={version.id}>
                <b className={styles.versionNo}>v{version.versionNo}</b>
                <span className={styles.versionText}>
                  <span>{version.changeNote || version.fileName}</span>
                  <span className={styles.muted}>
                    {directory.nameOf(version.uploadedBy)} · {formatDateTime(version.createdAt)}
                  </span>
                </span>
                {version.sizeBytes != null && isPreviewable(version.contentType, version.fileName) ? (
                  <Tooltip content="Xem trước">
                    <Button variant="ghost" size="icon-sm"
                      type="button"
                      aria-label={`Xem trước phiên bản ${version.versionNo}`}
                      onClick={() =>
                        setPreview({
                          documentId: selected.id,
                          versionId: version.id,
                          title: selected.name,
                          subtitle: `Bản ${version.versionNo}`,
                          fileName: version.fileName,
                          contentType: version.contentType,
                          sizeBytes: version.sizeBytes,
                        })
                      }
                    >
                      <Eye size={14} />
                    </Button>
                  </Tooltip>
                ) : null}
                {version.sizeBytes == null ? (
                  <span className={styles.badgeWarn}>Chưa tải lên xong</span>
                ) : (
                  <Tooltip content={`Tải ${version.fileName}`}>
                    <Button variant="ghost" size="icon-sm"
                      type="button"
                      aria-label={`Tải xuống phiên bản ${version.versionNo}`}
                      onClick={() => void download(selected.id, version.id)}
                    >
                      <Download size={14} />
                    </Button>
                  </Tooltip>
                )}
              </li>
            ))}
          </ul>

          {/* Xóa = đưa vào lưu trữ: tài liệu biến khỏi mọi danh sách đang dùng, tệp gốc vẫn giữ. Chỉ người có quyền xoá mới thấy nút này. */}
          {canWrite && canDelete ? (
            <Confirm
              title={`Bạn có chắc chắn muốn xóa ${selected.name}?`}
              description="Tài liệu sẽ biến khỏi danh sách của dự án và công việc. Tệp gốc vẫn được giữ trên kho lưu trữ."
              okText="Xóa tài liệu"
              okType="danger"
              onConfirm={() => {
                const id = selected.id;
                setSelected(undefined);
                return act(() => api.archiveDocument(id), 'Không xóa được tài liệu.');
              }}
            >
              <Button variant="ghost" size="xs" className="text-destructive hover:text-destructive" type="button" >
                Xóa tài liệu
              </Button>
            </Confirm>
          ) : null}
        </aside>
  ) : null;

  // Bảng tài liệu (cả trang Tài liệu lẫn tab Tài liệu trong dự án) và cây thư mục chiếm đúng phần cao còn lại của màn hình;
  // quá dài thì chỉ cuộn trong bảng/cây.
  const listRef = useRef<HTMLDivElement>(null);
  // Danh sách tài liệu của một công việc nằm giữa các khối khác trong hộp chi tiết: không kéo dài tới đáy màn hình.
  const inlineList = compact && Boolean(linkedTo);
  const treeRef = useRef<HTMLElement>(null);

  // Bộ lọc gom trong một nút "Bộ lọc" (bảng nổi); đóng khi bấm ra ngoài hoặc nhấn Esc.
  const [panelOpen, setPanelOpen] = useState(false);
  const panelBox = useRef<HTMLDivElement>(null);
  useKeepInViewport(panelBox, panelOpen);
  useEffect(() => {
    if (!panelOpen) return undefined;
    const close = (event: MouseEvent) => {
      if (!panelBox.current?.contains(event.target as Node)) setPanelOpen(false);
    };
    document.addEventListener('mousedown', close, true);
    return () => document.removeEventListener('mousedown', close, true);
  }, [panelOpen]);
  const filterCount =
    (filterKind ? 1 : 0) +
    (onlyMine ? 1 : 0) +
    (compact ? (folderId ? 1 : 0) : (activeProjectId ? 1 : 0) + (filterWorkItemId ? 1 : 0));
  const resetFilters = () => {
    setFilterKind('');
    setOnlyMine(false);
    setFilterWorkItemId('');
    if (compact) setFolderId(undefined);
    else {
      setProjectScope(undefined);
      setFolderId(undefined);
    }
  };

  // Cây thư mục | vạch kéo | bảng: độ rộng cây nhớ theo trình duyệt, kéo vạch hoặc dùng phím mũi tên để đổi.
  const [treeWidth, setTreeWidth] = useState(TREE_DEFAULT_PX);
  const explorerRef = useRef<HTMLDivElement>(null);
  const treeDragging = useRef(false);
  const treeWidthLive = useRef(TREE_DEFAULT_PX);
  useEffect(() => {
    try {
      const saved = Number(window.localStorage.getItem(TREE_STORAGE));
      if (Number.isFinite(saved) && saved > 0) {
        const width = Math.min(TREE_MAX_PX, Math.max(TREE_MIN_PX, saved));
        treeWidthLive.current = width;
        setTreeWidth(width);
      }
    } catch {
      // localStorage có thể bị chặn; dùng mặc định.
    }
  }, []);
  const saveTree = (width: number) => {
    try {
      window.localStorage.setItem(TREE_STORAGE, String(width));
    } catch {
      // bỏ qua nếu không ghi được.
    }
  };
  const clampTree = (value: number) => {
    const total = explorerRef.current?.getBoundingClientRect().width ?? 0;
    const max = total > 0 ? total - TABLE_MIN_PX : TREE_MAX_PX;
    return Math.round(Math.max(TREE_MIN_PX, Math.min(TREE_MAX_PX, value, max)));
  };
  const onTreeHandleDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    treeDragging.current = true;
  };
  const onTreeHandleMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = explorerRef.current?.getBoundingClientRect();
    if (!treeDragging.current || !box) return;
    const next = clampTree(event.clientX - box.left);
    treeWidthLive.current = next;
    setTreeWidth(next);
  };
  const onTreeHandleUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!treeDragging.current) return;
    treeDragging.current = false;
    event.currentTarget.releasePointerCapture(event.pointerId);
    saveTree(treeWidthLive.current);
  };
  const onTreeHandleKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === 'ArrowRight' ? TREE_STEP_PX : event.key === 'ArrowLeft' ? -TREE_STEP_PX : 0;
    if (!delta) return;
    event.preventDefault();
    const next = clampTree(treeWidth + delta);
    treeWidthLive.current = next;
    setTreeWidth(next);
    saveTree(next);
  };
  const resetTreeWidth = () => {
    treeWidthLive.current = TREE_DEFAULT_PX;
    setTreeWidth(TREE_DEFAULT_PX);
    saveTree(TREE_DEFAULT_PX);
  };
  const fillKey = `${compact ? 'tab' : 'page'}:${loading ? 'wait' : 'ok'}`;
  useFillViewportHeight(listRef, 320, fillKey);
  useFillViewportHeight(treeRef, 320, fillKey);

  // Thả tệp từ Windows thẳng vào tab Tài liệu: mở hộp tải lên với tệp đã chọn (không nhận tài liệu kéo từ nơi khác ở đây).
  const dropZone = useDocumentDrop({
    // Hộp tải lên và hộp phiên bản mới có ô thả riêng (sự kiện thả nổi lên qua cổng portal): khi chúng mở, vùng này nhường.
    disabled: !canWrite || uploadOpen || Boolean(newVersionFor),
    documents: false,
    onFiles: (dropped) => {
      if (!projectId && visibleFolders.length === 0) {
        setError('Cần có ít nhất một thư mục trước khi tải tài liệu lên.');
        return;
      }
      setDroppedFiles(dropped);
      setUploadOpen(true);
    },
    onDocument: () => undefined,
  });

  const body = (
    <>
      {dropZone.over ? <div className={styles.docDropOverlay}>Thả để đính kèm</div> : null}
      {/* Thẻ lọc, thông báo và danh sách chung một cột; khung chi tiết đứng
          riêng cột bên phải từ trên xuống, để bảng giữ đủ bề ngang. */}
      <div className={selected ? styles.documentSplit : undefined}>
      <div className={styles.documentColumn}>
      <div className={styles.filterBar}>
        <label className={styles.searchField}>
          <Search size={14} aria-hidden />
          <Input
            className="pl-8"
            type="search"
            value={search}
            placeholder={compact ? 'Tìm theo tên tài liệu' : 'Tìm tài liệu trong mọi thư mục…'}
            aria-label="Tìm tài liệu"
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>

        <div ref={panelBox} className={styles.timelinePanelBox}>
          <Button variant={filterCount > 0 || panelOpen ? 'secondary' : 'outline'} size="sm"
            type="button"
            aria-haspopup="dialog"
            aria-expanded={panelOpen}
            onClick={() => setPanelOpen((value) => !value)}
          >
            <ListFilter size={13} aria-hidden />
            Bộ lọc
            {filterCount > 0 ? <span className={styles.countBadge}>{filterCount}</span> : null}
          </Button>
          {panelOpen ? (
            <div
              className={`${styles.timelinePanel} ${styles.reqPanel}`}
              role="dialog"
              aria-label="Bộ lọc tài liệu"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  setPanelOpen(false);
                }
              }}
            >
              <div className={styles.reqPanelGrid}>
                {compact ? (
                  <div className={styles.filterField}>
                    <span className={styles.filterLabel}>Thư mục</span>
                    <Choice
                      label="Lọc theo thư mục"
                      selectOnly
                      value={folderId ?? ''}
                      emptyOption="Tất cả thư mục"
                      options={folderOptions(visibleFolders, visibleFolders)}
                      onChange={(value) => setFolderId(value || undefined)}
                    />
                  </div>
                ) : null}
                <div className={styles.filterField}>
                  <span className={styles.filterLabel}>Loại tệp</span>
                  <Choice
                    label="Loại tệp"
                    selectOnly
                    value={filterKind}
                    emptyOption="Tất cả loại"
                    options={KIND_CHIPS.filter((kind) => kind.value).map((kind) => ({
                      value: kind.value,
                      label: kind.label,
                    }))}
                    onChange={setFilterKind}
                  />
                </div>
                {/* Kho của trang tổng quan gom mọi dự án nên cần thu hẹp nhanh theo dự án và công việc; tab trong
                    trang Dự án thì phạm vi đã cố định. */}
                {compact ? null : (
                  <>
                    <div className={styles.filterField}>
                      <span className={styles.filterLabel}>Dự án</span>
                      {/* Tìm dự án ở máy chủ khi gõ: không tải cả danh sách dự án chỉ để đổ vào ô chọn. */}
                      <RemoteChoice
                        label="Lọc theo dự án"
                        value={activeProjectId ?? ''}
                        selectedLabel={browse?.path.find((step) => step.kind === 'project')?.name}
                        emptyOption="Mọi dự án"
                        search={async (text) =>
                          (await api.listProjects({ search: text || undefined, pageSize: 30 })).items.map((project) => ({
                            value: project.id,
                            label: `${project.code} · ${project.name}`,
                          }))
                        }
                        onChange={(option) => {
                          setFolderId(undefined);
                          setProjectScope(option?.value || undefined);
                        }}
                      />
                    </div>
                    <div className={styles.filterField}>
                      <span className={styles.filterLabel}>Công việc</span>
                      <Choice
                        label="Lọc theo công việc"
                        selectOnly
                        value={filterWorkItemId}
                        emptyOption={activeProjectId ? 'Mọi công việc' : 'Chọn dự án trước'}
                        disabled={!activeProjectId}
                        options={projectItems.map((item) => ({
                          value: item.id,
                          label: `${item.code} · ${item.title}`,
                        }))}
                        onChange={setFilterWorkItemId}
                      />
                    </div>
                  </>
                )}
              </div>
              <div className={styles.reqPanelFoot}>
                <label className={styles.checkbox}>
                  <Checkbox checked={onlyMine} onCheckedChange={(checked) => setOnlyMine(checked)} />
                  Chỉ của tôi
                </label>
                <Button variant="outline" type="button"  disabled={filterCount === 0} onClick={resetFilters}>
                  Xoá bộ lọc
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        {/* Trang Tài liệu đặt Tải lên và Thư mục ở đầu trang; tab trong trang
            Dự án không có đầu trang riêng nên giữ nút ở đây. */}
        {compact && canWrite ? (
          <>
            <span className={styles.filterSpacer} />
            <Tooltip
              content={
                !projectId && visibleFolders.length === 0
                  ? 'Cần có ít nhất một thư mục trước khi tải tài liệu lên.'
                  : undefined
              }
            >
              <span className={styles.tooltipAnchor}>
                <Button
                  type="button"
                  // Trong một dự án luôn tải lên được kể cả khi chưa có thư mục: hộp thoại tự tạo thư mục riêng của dự án.
                  disabled={!projectId && visibleFolders.length === 0}
                  onClick={() => setUploadOpen(true)}
                >
                  <FilePlus2 size={14} /> Tải lên
                </Button>
              </span>
            </Tooltip>
            {attachTo ? (
              <Button variant="outline"
                type="button"
                onClick={() => setAttachOpen(true)}
              >
                <Link2 size={14} /> Gắn tài liệu có sẵn
              </Button>
            ) : null}
          </>
        ) : null}
      </div>

      <ErrorToast message={error} />

      <div
        ref={inlineList ? undefined : listRef}
        className={`${styles.documentList} ${styles.documentListFill} ${inlineList ? styles.documentListInline : ''}`}
      >
        <div className={styles.documentListHead}>
          {/* Đang đứng ở đâu trong kho; bấm một cấp để quay lại cấp đó. */}
          {compact ? (
            <span className={styles.documentListTitle}>
              {folderId ? pathOf(folderId) : 'Tất cả thư mục'}
            </span>
          ) : (
            <nav className={styles.explorerPath} aria-label="Vị trí trong kho tài liệu">
              <Tooltip content="Tất cả tài liệu">
                <button
                  type="button"
                  className={styles.explorerPathHome}
                  aria-label="Tất cả tài liệu"
                  onClick={() => {
                    setProjectScope(undefined);
                    setFolderId(undefined);
                  }}
                >
                  <House size={14} />
                  {crumbs.length > 0 ? null : <span>Tất cả tài liệu</span>}
                </button>
              </Tooltip>
              {/* Sâu hơn hai cấp thì gộp các cấp giữa thành "…", để thư mục đang mở luôn còn chỗ hiện đủ tên. */}
              {crumbs.length > 3 ? (
                <Tooltip content={crumbs.slice(0, -3).map((step) => step.name).join(' › ')}>
                  <span>
                    <span className={styles.explorerPathSep} aria-hidden>
                      ›
                    </span>
                    <span className={styles.explorerPathMore}>…</span>
                  </span>
                </Tooltip>
              ) : null}
              {crumbs.slice(-3).map((step) => (
                <span key={`${step.kind}:${step.id}`}>
                  <span className={styles.explorerPathSep} aria-hidden>
                    ›
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (step.kind === 'project') {
                        setFolderId(undefined);
                        setProjectScope(step.id);
                      } else {
                        setProjectScope(undefined);
                        setFolderId(step.id);
                      }
                    }}
                  >
                    {step.name}
                  </button>
                </span>
              ))}
            </nav>
          )}
          <span className={styles.documentListCount}>
            {compact || !browse
              ? `${listedDocuments.length} tài liệu`
              : flatSearch
                ? `${browse.documentsTotal.toLocaleString('vi-VN')} tài liệu`
                : [
                    browse.foldersTotal > 0 ? `${browse.foldersTotal.toLocaleString('vi-VN')} thư mục` : '',
                    browse.documentsTotal > 0 || browse.foldersTotal === 0
                      ? `${browse.documentsTotal.toLocaleString('vi-VN')} tài liệu`
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
          </span>
          <ResetColumnLayoutButton order={columns} sizing={sizing} />
          <Tooltip content="Tải lại">
            <Button variant="ghost" size="icon-sm"
              type="button"
              aria-label="Tải lại"
              onClick={() => void reload()}
            >
              <RefreshCw size={14} />
            </Button>
          </Tooltip>
        </div>

      {listedDocuments.length === 0 && folderRows.length === 0 ? (
        <p className={styles.muted}>
          {loading
            ? 'Đang tải…'
            : flatSearch
              ? 'Không có tài liệu nào khớp bộ lọc.'
              : 'Thư mục này chưa có gì.'}
        </p>
      ) : (
        <div className={styles.tableScroll}>
        <table
          className={`${styles.table} ${styles.docTable}${sizing.customized ? ` ${styles.columnsResized}` : ''}`}
          style={(() => {
            const explicit = explicitTableStyle(
              columns.order.filter((id) => id !== 'location' || flatSearch),
              sizing.widths,
            );
            return explicit
              ? {
                  ...explicit,
                  width: explicit.width + DOC_ACTIONS_WIDTH,
                  minWidth: explicit.minWidth + DOC_ACTIONS_WIDTH,
                }
              : undefined;
          })()}
        >
          <thead>
            <tr>
              {columns.order
                .filter((id) => id !== 'location' || flatSearch)
                .map((id) => (
                  <ReorderableTh
                    key={id}
                    tableKey="documents"
                    id={id}
                    order={columns.order}
                    pinned={DOC_COLUMN_PINNED}
                    onMove={columns.move}
                    label={DOC_COLUMN_LABELS[id]}
                    className={DOC_COLUMN_CLASS[id]}
                    sizing={sizing}
                    // Sắp xếp ở máy chủ (cùng lúc với phân trang) cho hai cột có chỉ mục: Tên và Cập nhật.
                    sortDirection={!compact && sortKey === id ? sortDir : undefined}
                    onSort={
                      !compact && (id === 'name' || id === 'updated')
                        ? () => {
                            if (sortKey === id) setSortDir((dir) => (dir === 'asc' ? 'desc' : 'asc'));
                            else {
                              setSortKey(id);
                              setSortDir(id === 'name' ? 'asc' : 'desc');
                            }
                          }
                        : undefined
                    }
                  >
                    {DOC_COLUMN_LABELS[id]}
                  </ReorderableTh>
                ))}
              <th
                className={styles.docColActions}
                style={{ width: DOC_ACTIONS_WIDTH, minWidth: DOC_ACTIONS_WIDTH }}
                aria-label="Thao tác"
              />
            </tr>
          </thead>
          <tbody>
            {/* Thư mục con đứng trước tệp, đúng thói quen của trình quản lý tệp. */}
            {folderRows.map((node) =>
              node.kind === 'project' ? (
                <tr key={`project:${node.id}`} className={styles.explorerFolderRow}>
                  <td>
                    <button
                      type="button"
                      className={styles.docName}
                      data-folder-row={`project:${node.id}`}
                      onClick={() => openProjectNode(node)}
                    >
                      <span className={styles.folderTile} aria-hidden>
                        <FolderKanban size={15} />
                      </span>
                      <span className={styles.docNameText}>{node.name}</span>
                    </button>
                  </td>
                  <td colSpan={3} className={styles.muted}>
                    {`Dự án · ${node.childCount} thư mục · ${node.documentCount.toLocaleString('vi-VN')} tài liệu`}
                  </td>
                  <td />
                </tr>
              ) : (
                <tr key={node.id} className={styles.explorerFolderRow}>
                  <td>
                    <button
                      type="button"
                      className={styles.docName}
                      data-folder-row={node.id}
                      onClick={() => {
                        setProjectScope(undefined);
                        setFolderId(node.id);
                      }}
                    >
                      <span className={styles.folderTile} aria-hidden>
                        <Folder size={15} />
                      </span>
                      <span className={styles.docNameText}>{node.name}</span>
                    </button>
                  </td>
                  <td colSpan={3} className={styles.muted}>
                    {[
                      node.projectCode ? `Thư mục · ${node.projectCode}` : 'Thư mục cấp đơn vị',
                      node.childCount > 0 ? `${node.childCount} thư mục` : '',
                      node.documentCount > 0 ? `${node.documentCount.toLocaleString('vi-VN')} tài liệu` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </td>
                  <td>
                    {(node.projectId ? canWrite : canDelete) && node.childCount + node.documentCount > 0 ? (
                      // Nói trước lý do thay vì để người dùng bấm rồi nhận lỗi.
                      <Tooltip
                        content={`Thư mục còn ${node.childCount + node.documentCount} mục bên trong. Dọn hết rồi mới xoá được.`}
                      >
                        <span className={styles.tooltipAnchor}>
                          <Button variant="ghost" size="icon-sm"
                            type="button"
                            aria-label={`Không xoá được thư mục ${node.name}`}
                            disabled
                          >
                            <Trash2 size={14} />
                          </Button>
                        </span>
                      </Tooltip>
                    ) : (node.projectId ? canWrite : canDelete) ? (
                      <Tooltip content="Xoá thư mục">
                        <span className={styles.tooltipAnchor}>
                          <Confirm
                            title={`Bạn có chắc chắn muốn xoá thư mục "${node.name}"?`}
                            description="Chỉ xoá được thư mục rỗng. Thư mục biến khỏi cây, tài liệu đã lưu trữ vẫn tra ngược được."
                            okText="Xoá thư mục"
                            okType="danger"
                            onConfirm={() => act(() => api.removeFolder(node.id), 'Không xoá được thư mục.')}
                          >
                            <Button variant="ghost" size="icon-sm"
                              type="button"
                              aria-label={`Xoá thư mục ${node.name}`}
                            >
                              <Trash2 size={14} />
                            </Button>
                          </Confirm>
                        </span>
                      </Tooltip>
                    ) : null}
                  </td>
                </tr>
              ),
            )}

            {listedDocuments.map((document) => {
              // `sizeBytes` rỗng nghĩa là chặng 2 chưa hoàn tất: server không
              // bao giờ được kho lưu trữ báo lại, nên đây là tín hiệu duy nhất.
              const pending = document.currentVersion?.sizeBytes == null;
              return (
                <tr
                  key={document.id}
                  className={selected?.id === document.id ? styles.rowSelected : undefined}
                  // Kéo dòng tài liệu sang ô soạn chat để đính kèm (chat công việc theo tham chiếu, chat nội bộ tải về rồi gửi). Chưa tải lên xong thì không kéo.
                  {...documentDragProps(
                    pending
                      ? null
                      : {
                          projectId: document.projectId ?? '',
                          documentId: document.id,
                          name: document.currentVersion?.fileName ?? document.name,
                          contentType: document.currentVersion?.contentType,
                          sizeBytes: document.currentVersion?.sizeBytes ?? undefined,
                        },
                  )}
                  onContextMenu={
                    canWrite
                      ? (event) => {
                          event.preventDefault();
                          setFolderMenu(undefined);
                          setDocMenu({ document, x: event.clientX, y: event.clientY });
                        }
                      : undefined
                  }
                >
                  {columns.order.map((id) => {
                    switch (id) {
                      case 'name':
                        return (
                        <td key="name">
                          <Tooltip content={document.currentVersion?.fileName ?? document.name}>
                          <button
                            type="button"
                            className={styles.docName}
                            onClick={() => void open(document.id)}
                          >
                            <FileTile fileName={document.currentVersion?.fileName ?? document.name} />
                            <span className={styles.docNameText}>{document.name}</span>
                            {!flatSearch && folderId && document.folderId !== folderId ? (
                              <Tooltip content={`Tham chiếu — bản gốc ở ${document.folderName ?? pathOf(document.folderId)}`}>
                                <span className={styles.refMark}>
                                  <Link2 size={12} aria-label="Tham chiếu" />
                                </span>
                              </Tooltip>
                            ) : null}
                            {pending ? (
                              <span className={styles.badgeWarn}>Chưa tải lên xong</span>
                            ) : document.lockedByUserId ? (
                              <Tooltip content={`Đang khoá để sửa bởi ${directory.nameOf(document.lockedByUserId)}`}>
                                <span className={styles.badgeLocked}>
                                  <Lock size={11} /> {shortName(directory.nameOf(document.lockedByUserId))}
                                </span>
                              </Tooltip>
                            ) : null}
                            {document.audience === 'customer' ? (
                              <span className={styles.badgeCustomer}>Khách hàng</span>
                            ) : null}
                          </button>
                          </Tooltip>
                        </td>
                        );
                      case 'location':
                        return flatSearch ? (
                        <td key="location" className={styles.muted}>
                          {[document.projectName, document.folderName].filter(Boolean).join(' / ') || pathOf(document.folderId)}
                        </td>
                        ) : null;
                      case 'version':
                        return (
                        <td key="version" className={styles.docVersion}>
                          <Tooltip content={`${document.versionCount} phiên bản`}>
                            <span>v{document.currentVersion?.versionNo ?? 1}</span>
                          </Tooltip>
                        </td>
                        );
                      case 'links':
                        return (
                        <td key="links" className={styles.docLinks}>
                          {(document.linkedWorkItems ?? []).slice(0, 1).map((item) => (
                            <Tooltip key={item.id} content={`${item.code} · ${item.title}`}>
                              <span className={styles.docLinkChip}>{item.code}</span>
                            </Tooltip>
                          ))}
                          {(document.linkedWorkItems?.length ?? 0) > 1 ? (
                            <Tooltip
                              content={(document.linkedWorkItems ?? [])
                                .slice(1)
                                .map((item) => `${item.code} · ${item.title}`)
                                .join('\n')}
                            >
                              <span className={styles.muted}>
                                +{(document.linkedWorkItems?.length ?? 0) - 1}
                              </span>
                            </Tooltip>
                          ) : null}
                        </td>
                        );
                      case 'updated':
                        return (
                        <td key="updated" className={styles.docUpdated}>
                          <Tooltip
                            content={`${directory.nameOf(document.currentVersion?.uploadedBy ?? document.createdBy)} · ${formatDateTime(document.updatedAt)}`}
                          >
                            <span>
                              {directory.nameOf(document.currentVersion?.uploadedBy ?? document.createdBy)} ·{' '}
                              {formatDate(document.updatedAt).slice(0, 5)}
                            </span>
                          </Tooltip>
                        </td>
                        );
                      default:
                        return null;
                    }
                  })}
                  <td className={styles.docRowActions}>
                    {!pending &&
                    isPreviewable(document.currentVersion?.contentType, document.currentVersion?.fileName) ? (
                      <Tooltip content="Xem trước">
                        <Button variant="ghost" size="icon-sm"
                          type="button"
                          aria-label={`Xem trước ${document.name}`}
                          onClick={() =>
                            setPreview({
                              documentId: document.id,
                              title: document.name,
                              subtitle: `Bản ${document.currentVersion?.versionNo ?? 1}`,
                              fileName: document.currentVersion?.fileName,
                              contentType: document.currentVersion?.contentType,
                              sizeBytes: document.currentVersion?.sizeBytes,
                            })
                          }
                        >
                          <Eye size={14} />
                        </Button>
                      </Tooltip>
                    ) : null}
                    <Tooltip content={pending ? 'Phiên bản này chưa tải lên xong' : 'Tải xuống'}>
                      <span className={styles.tooltipAnchor}>
                        <Button variant="ghost" size="icon-sm"
                          type="button"
                          aria-label={`Tải xuống ${document.name}`}
                          disabled={pending}
                          onClick={() => void download(document.id)}
                        >
                          <Download size={14} />
                        </Button>
                      </span>
                    </Tooltip>
                    {canWrite && canDelete ? (
                      <Tooltip content="Xóa tài liệu">
                        <span className={styles.tooltipAnchor}>
                          <Confirm
                            title={`Bạn có chắc chắn muốn xóa "${document.name}"?`}
                            description="Tài liệu sẽ biến khỏi danh sách của dự án và công việc. Tệp gốc vẫn được giữ trên kho lưu trữ."
                            okText="Xóa tài liệu"
                            okType="danger"
                            onConfirm={() => {
                              if (selected?.id === document.id) setSelected(undefined);
                              return act(() => api.archiveDocument(document.id), 'Không xóa được tài liệu.');
                            }}
                          >
                            <Button variant="ghost" size="icon-sm"
                              type="button"
                              aria-label={`Xóa tài liệu ${document.name}`}
                            >
                              <Trash2 size={14} />
                            </Button>
                          </Confirm>
                        </span>
                      </Tooltip>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      )}
      {/* Thanh phân trang đứng cố định ở đáy khung; bảng ở trên cuộn trong khung, trang không cuộn. */}
      {!compact && browse && browse.total > 0 ? (
        <DocumentPager
          total={browse.total}
          offset={browse.offset}
          pageSize={pageSize}
          loading={loading}
          onPage={setPageNo}
          onPageSize={setPageSize}
        />
      ) : null}
      </div>
      </div>
      {detailPanel}
      </div>

      <UploadDialog
        open={uploadOpen}
        folders={visibleFolders}
        remote={!compact}
        defaultFolder={!compact && folderId ? { value: folderId, label: pathOf(folderId) } : undefined}
        defaultFolderId={folderId}
        linkedTo={linkedTo}
        // Đang xem tài liệu của một công việc: xếp tệp theo dự án và công việc.
        autoPath={
          projectId
            ? {
                projectId,
                workItemId:
                  linkedTo?.entityType === 'work_item' ? linkedTo.entityId : undefined,
              }
            : undefined
        }
        initialFiles={droppedFiles}
        onClose={() => {
          setUploadOpen(false);
          setDroppedFiles([]);
        }}
        onDone={() => void reload()}
      />

      {attachTo ? (
        <AttachDialog
          open={attachOpen}
          projectId={projectId as string}
          entityId={attachTo.entityId}
          alreadyLinked={documents.map((document) => document.id)}
          onClose={() => setAttachOpen(false)}
          onDone={() => void reload()}
        />
      ) : null}

      <DocumentPreview
        target={preview}
        onClose={() => setPreview(undefined)}
        onDownload={(documentId, versionId) => void download(documentId, versionId)}
      />

      <NewVersionDialog
        document={newVersionFor}
        onClose={() => setNewVersionFor(undefined)}
        onDone={() => {
          void reload();
          if (newVersionFor) void open(newVersionFor.id);
        }}
      />

      <FolderDialog
        open={folderOpen}
        projectId={projectId}
        folders={visibleFolders}
        remote={!compact}
        defaultParentId={folderParent}
        defaultParentLabel={folderParent ? pathOf(folderParent) : undefined}
        defaultParentProjectId={
          folderParent
            ? (folderInfo.current.get(folderParent)?.projectId ??
              browse?.path.find((step) => step.id === folderParent)?.projectId)
            : undefined
        }
        onClose={() => setFolderOpen(false)}
        onDone={() => {
          setTreeVersion((value) => value + 1);
          void reload();
        }}
      />

      <FolderEditDialog
        edit={folderEdit}
        folders={visibleFolders}
        remote={!compact}
        pathOf={pathOf}
        onClose={() => setFolderEdit(undefined)}
        onDone={(removedId) => {
          if (removedId && removedId === folderId) setFolderId(undefined);
          setTreeVersion((value) => value + 1);
          void reload();
        }}
      />

      <AddToFolderDialog
        document={refOpen ? selected : undefined}
        folders={visibleFolders}
        remote={!compact}
        placeOf={placeOf}
        onClose={() => setRefOpen(false)}
        onDone={() => {
          setTreeVersion((value) => value + 1);
          void reload();
          if (selected) void open(selected.id);
        }}
      />

      {folderMenu ? (
        <ContextMenu
          x={folderMenu.x}
          y={folderMenu.y}
          actions={folderActions(folderMenu.folder, countInside(folderMenu.folder))}
          onClose={() => setFolderMenu(undefined)}
          onPick={(actionId) => {
            const target = folderMenu.folder;
            setFolderMenu(undefined);
            if (actionId === 'new-child') {
              setFolderParent(target.id);
              setFolderOpen(true);
            } else {
              setFolderEdit({ mode: actionId as FolderEdit['mode'], folder: target });
            }
          }}
        />
      ) : null}

      {docMenu ? (
        <ContextMenu
          x={docMenu.x}
          y={docMenu.y}
          actions={documentActions(docMenu.document)}
          onClose={() => setDocMenu(undefined)}
          onPick={(actionId) => {
            const target = docMenu.document;
            setDocMenu(undefined);
            if (actionId === 'audience') {
              const next = target.audience === 'customer' ? 'internal' : 'customer';
              void act(
                () => api.setDocumentAudience(target.id, next),
                'Không đổi được phân loại tài liệu.',
              );
            }
          }}
        />
      ) : null}
    </>
  );

  // Tab Tài liệu trong trang Dự án không có cây thư mục: cây dự án đã chiếm
  // cột trái, thư mục chọn bằng ô lọc ngay trên danh sách.
  if (compact) {
    return (
      <div className={`${styles.tabBody} ${styles.docDropZone}`} {...dropZone.handlers}>
        {body}
      </div>
    );
  }

  return (
    <div
      ref={explorerRef}
      className={`${styles.explorer} ${styles.docDropZone}`}
      style={{ '--doc-tree-width': `${treeWidth}px` } as CSSProperties}
      {...dropZone.handlers}
    >
      <aside ref={treeRef} className={styles.explorerTree} aria-label="Cây thư mục">
        <FolderTree
          selected={
            folderId
              ? { kind: 'folder', id: folderId }
              : projectScope
                ? { kind: 'project', projectId: projectScope }
                : { kind: 'root' }
          }
          onSelect={(target) => {
            setProjectScope(target.kind === 'project' ? target.projectId : undefined);
            setFolderId(target.kind === 'folder' ? target.id : undefined);
          }}
          refreshKey={treeVersion}
          revealPath={browse?.path}
          onNodes={(nodes) => {
            for (const node of nodes) {
              if (node.kind === 'folder') folderInfo.current.set(node.id, node);
            }
          }}
          onAddChild={
            canWrite
              ? (folder) => {
                  setFolderParent(folder.id);
                  setFolderOpen(true);
                }
              : undefined
          }
          onFolderMenu={canWrite ? (folder, x, y) => setFolderMenu({ folder, x, y }) : undefined}
        />
      </aside>
      <Tooltip content="Kéo để đổi độ rộng cây thư mục. Bấm đúp để về mặc định." side="top">
        <div
          className={`${styles.myWorkSideHandle} ${styles.explorerHandle}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="Kéo để đổi độ rộng cây thư mục"
          aria-valuenow={treeWidth}
          aria-valuemin={TREE_MIN_PX}
          aria-valuemax={TREE_MAX_PX}
          tabIndex={0}
          onPointerDown={onTreeHandleDown}
          onPointerMove={onTreeHandleMove}
          onPointerUp={onTreeHandleUp}
          onPointerCancel={onTreeHandleUp}
          onKeyDown={onTreeHandleKey}
          onDoubleClick={resetTreeWidth}
        />
      </Tooltip>
      <div className={styles.explorerMain}>{body}</div>
    </div>
  );
}

/**
 * Luồng tải lên hai bước nhìn từ phía người dùng.
 *
 * Bước 1 gọi API để ghi siêu dữ liệu và lấy URL ký trước; bước 2 đẩy tệp
 * thẳng lên kho. Bước 2 hỏng thì bản ghi phiên bản vẫn tồn tại với
 * `sizeBytes` rỗng, và danh sách hiện nhãn "Chưa tải lên xong".
 */
/** Số tệp tối đa trong một lượt tải lên. */
const UPLOAD_BATCH_MAX = 10;

export function UploadDialog({
  open,
  folders,
  remote = false,
  defaultFolder,
  defaultFolderId,
  linkedTo,
  autoPath,
  initialFiles,
  onClose,
  onDone,
}: {
  open: boolean;
  folders: readonly DocumentFolder[];
  /** Trang Tài liệu đầy đủ: không có sẵn danh sách thư mục, chọn nơi lưu bằng ô tìm ở máy chủ. */
  remote?: boolean;
  defaultFolder?: RemoteOption;
  defaultFolderId?: string;
  linkedTo?: { entityType: DocumentLinkEntityType; entityId: string };
  /**
   * Tự xếp tệp vào `<thư mục đã chọn>/<dự án>/<công việc>`.
   *
   * Người dùng chỉ chọn thư mục gốc — thường là một thư mục dùng chung như
   * "Hợp đồng" — còn hai cấp phân loại do server tạo nếu thiếu. Vắng prop này
   * thì tệp nằm thẳng trong thư mục đã chọn, như trước.
   */
  autoPath?: { projectId: string; workItemId?: string };
  /** Tệp chọn sẵn khi mở (kéo từ Windows thả vào bảng tài liệu); tệp sai loại hoặc quá lớn bị bỏ và báo lỗi. */
  initialFiles?: readonly File[];
  onClose: () => void;
  /**
   * Gọi sau khi có tài liệu tải xong, với id của các tài liệu vừa tạo (theo thứ tự chọn). Tải được một phần rồi lỗi
   * thì vẫn gọi với phần đã xong; lần thử lại gọi tiếp với phần còn lại.
   */
  onDone: (documentIds: string[]) => void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [folderId, setFolderId] = useState('');
  const [folderLabel, setFolderLabel] = useState<string>();
  const [files, setFiles] = useState<File[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  /**
   * Thư mục được phép chọn.
   *
   * Khi hệ thống tự xếp đường dẫn, người dùng chỉ chọn **kho gốc dùng chung**
   * ("Hợp đồng", "Hồ sơ pháp lý"…) — hai cấp sau là dự án và công việc, do
   * server tạo. Bày cả thư mục con ở đây là mời người dùng chọn một chỗ mà
   * đằng nào cũng bị thay bằng đường dẫn tự sinh.
   */
  const targets = useMemo(
    () => (autoPath ? folders.filter((folder) => !folder.parentId && !folder.projectId) : folders),
    [autoPath, folders],
  );

  useEffect(() => {
    if (!open) return;
    setName('');
    setDescription('');
    // Chỉ điền sẵn thư mục đang mở khi nó nằm trong danh sách chọn được; với
    // đường dẫn tự sinh thì danh sách chỉ có kho gốc.
    if (remote) {
      setFolderId(defaultFolder?.value ?? '');
      setFolderLabel(defaultFolder?.label);
    } else {
      const preset = targets.some((folder) => folder.id === defaultFolderId)
        ? defaultFolderId
        : undefined;
      setFolderId(preset ?? targets[0]?.id ?? '');
    }
    const wanted = initialFiles ?? [];
    const accepted = wanted
      .filter((file) => (!file.type || ALLOWED_DOCUMENT_CONTENT_TYPES.includes(file.type)) && file.size <= DOCUMENT_MAX_BYTES)
      .slice(0, UPLOAD_BATCH_MAX);
    setFiles(accepted);
    setProgress(undefined);
    setError(accepted.length < wanted.length ? 'Một số tệp bị bỏ: loại chưa được hỗ trợ, quá lớn hoặc vượt số tệp tối đa mỗi lượt.' : undefined);
    setSubmitting(false);
  }, [open, defaultFolderId, defaultFolder?.value, remote, targets, initialFiles]);

  const submit = async () => {
    if (files.length === 0) {
      setError('Hãy chọn ít nhất một tệp.');
      return;
    }
    if (!autoPath && !folderId) {
      setError('Hãy chọn thư mục.');
      return;
    }
    setError(undefined);
    setSubmitting(true);
    const total = files.length;
    const done: string[] = [];
    let remaining = [...files];
    let current: File | undefined;
    try {
      // Dọn đường dẫn một lần cho cả lượt: server trả về thư mục lá đã sẵn sàng, và
      // gọi lại cho cùng công việc thì vẫn ra đúng thư mục cũ.
      const target = autoPath
        ? (
            await api.ensureFolderPath({
              // Rỗng: thư mục riêng của dự án ở cấp gốc kho.
              rootFolderId: folderId || undefined,
              projectId: autoPath.projectId,
              workItemId: autoPath.workItemId,
            })
          ).id
        : folderId;
      // Lần lượt từng tệp: lỗi giữa chừng thì phần đã xong vẫn giữ, người dùng thử lại phần còn lại.
      for (const file of files) {
        current = file;
        setProgress({ done: done.length, total });
        const created = await api.createDocument({
          folderId: target,
          // Tên hiển thị chỉ đặt tay được khi tải đúng một tệp; nhiều tệp thì mỗi tệp lấy theo tên tệp.
          name: total === 1 ? name.trim() || file.name : file.name,
          fileName: file.name,
          contentType: file.type,
          sizeBytes: file.size,
          description: description.trim() || undefined,
          linkTo: linkedTo,
        });
        await api.uploadToStorage(created.uploadUrl, file, file.type);
        // Chỉ báo xong SAU khi PUT thành công; PUT hỏng thì phiên bản ở lại
        // trạng thái "Chưa tải lên xong" và không ai tải xuống được một tệp rỗng.
        await api.completeUpload(created.document.id, created.version.id, { sizeBytes: file.size });
        done.push(created.document.id);
        remaining = remaining.slice(1);
      }
      onDone(done);
      onClose();
    } catch (cause) {
      const reason = (cause as { message?: string })?.message ?? 'Không tải tài liệu lên được.';
      if (done.length > 0) {
        onDone(done);
        setFiles(remaining);
      }
      setError(
        total === 1
          ? reason
          : `Đã tải lên ${done.length}/${total} tệp. Tệp "${current?.name ?? ''}" lỗi: ${reason}`,
      );
      setSubmitting(false);
    } finally {
      setProgress(undefined);
    }
  };

  return (
    <Dialog
      open={open}
      title="Tải tài liệu lên"
      submitLabel={files.length > 1 ? `Tải lên ${files.length} tệp` : 'Tải lên'}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <Field
        label={autoPath ? 'Thư mục gốc' : 'Thư mục'}
        hint={
          autoPath
            ? 'Tự xếp vào <thư mục gốc>/<dự án>/<công việc>.'
            : undefined
        }
      >
        {remote ? (
          <RemoteChoice
            label="Thư mục"
            value={folderId}
            selectedLabel={folderLabel}
            placeholder="Gõ để tìm thư mục…"
            required
            search={async (text) =>
              (await api.searchFolders({ search: text || undefined, limit: 30 })).items.map((hit) => ({
                value: hit.id,
                label: hit.path,
              }))
            }
            onChange={(option) => {
              setFolderId(option?.value ?? '');
              setFolderLabel(option?.label);
            }}
          />
        ) : (
          <Choice
            label={autoPath ? 'Thư mục gốc' : 'Thư mục'}
            value={folderId}
            // Tự xếp đường dẫn thì luôn có lựa chọn "thư mục riêng của dự án":
            // tenant chưa dựng kho chung nào vẫn tải tệp lên được.
            emptyOption={autoPath ? 'Thư mục riêng của dự án' : undefined}
            required={!autoPath}
            options={folderOptions(targets, folders)}
            onChange={setFolderId}
          />
        )}
      </Field>

      <Field
        label="Tệp"
        hint={`Tối đa ${UPLOAD_BATCH_MAX} tệp, mỗi tệp ${Math.round(DOCUMENT_MAX_BYTES / 1024 / 1024)} MB.`}
      >
        <FilePicker
          files={files}
          onChange={setFiles}
          accept={ALLOWED_DOCUMENT_CONTENT_TYPES}
          maxBytes={DOCUMENT_MAX_BYTES}
          maxFiles={UPLOAD_BATCH_MAX}
          disabled={submitting}
        />
        {progress ? (
          <span className={styles.fieldHint} role="status">
            Đang tải lên {Math.min(progress.done + 1, progress.total)}/{progress.total}…
          </span>
        ) : null}
      </Field>

      {files.length <= 1 ? (
        <Field label="Tên hiển thị" hint="Để trống thì lấy theo tên tệp.">
          <Input value={name} maxLength={255} onChange={(event) => setName(event.target.value)} />
        </Field>
      ) : null}

      <Field label="Mô tả">
        <textarea
          rows={2}
          className="min-h-16 w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-[13px] outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </Field>
    </Dialog>
  );
}

/** Phiên bản mới. Ghi chú thay đổi bắt buộc từ phiên bản 2 trở đi. */
function NewVersionDialog({
  document: target,
  onClose,
  onDone,
}: {
  document?: DocumentDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const [file, setFile] = useState<File>();
  const [changeNote, setChangeNote] = useState('');
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!target) return;
    setFile(undefined);
    setChangeNote('');
    setError(undefined);
    setSubmitting(false);
  }, [target]);

  const submit = async () => {
    if (!target) return;
    if (!file) {
      setError('Hãy chọn một tệp.');
      return;
    }
    setError(undefined);
    setSubmitting(true);
    try {
      const ticket = await api.createDocumentVersion(target.id, {
        fileName: file.name,
        contentType: file.type,
        sizeBytes: file.size,
        changeNote: changeNote.trim(),
      });
      await api.uploadToStorage(ticket.uploadUrl, file, file.type);
      await api.completeUpload(target.id, ticket.version.id, { sizeBytes: file.size });
      onDone();
      onClose();
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không tạo được phiên bản mới.');
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={Boolean(target)}
      title={`Phiên bản mới — ${target?.name ?? ''}`}
      submitLabel="Tải lên phiên bản"
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <Field label="Tệp">
        <FilePicker
          files={file ? [file] : []}
          onChange={(picked) => setFile(picked[0])}
          accept={ALLOWED_DOCUMENT_CONTENT_TYPES}
          maxBytes={DOCUMENT_MAX_BYTES}
          disabled={submitting}
        />
      </Field>
      <Field label="Ghi chú thay đổi" required>
        <textarea
          rows={2}
          className="min-h-16 w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-[13px] outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50"
          value={changeNote}
          required
          maxLength={500}
          onChange={(event) => setChangeNote(event.target.value)}
        />
      </Field>
    </Dialog>
  );
}

function FolderDialog({
  open,
  projectId,
  folders,
  remote = false,
  defaultParentId,
  defaultParentLabel,
  defaultParentProjectId,
  onClose,
  onDone,
}: {
  open: boolean;
  /** Tab Tài liệu của một dự án: thư mục mới luôn thuộc dự án này. */
  projectId?: string;
  folders: readonly DocumentFolder[];
  /** Trang Tài liệu đầy đủ: cha và dự án chọn bằng ô tìm ở máy chủ thay vì danh sách tải sẵn. */
  remote?: boolean;
  defaultParentId?: string;
  defaultParentLabel?: string;
  defaultParentProjectId?: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState('');
  const [parentLabel, setParentLabel] = useState<string>();
  /** Dự án của thư mục cha đã chọn (thư mục con luôn cùng dự án với cha). */
  const [parentProject, setParentProject] = useState<string>();
  const [scopeProjectId, setScopeProjectId] = useState('');
  const [scopeProjectLabel, setScopeProjectLabel] = useState<string>();
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName('');
    setParentId(defaultParentId ?? '');
    setParentLabel(defaultParentLabel);
    setParentProject(defaultParentProjectId);
    setScopeProjectId(projectId ?? '');
    setScopeProjectLabel(undefined);
    setError(undefined);
    setSubmitting(false);
  }, [open, defaultParentId, defaultParentLabel, defaultParentProjectId, projectId]);

  const parent = folders.find((folder) => folder.id === parentId);
  const parentProjectId = remote ? (parentId ? parentProject : undefined) : parent?.projectId;
  // Thư mục con theo dự án của cha. Cha là kho đơn vị hoặc là gốc thì chọn
  // được dự án: thư mục chung của dự án được nằm trong kho đơn vị.
  const effectiveProjectId = parentProjectId ?? (scopeProjectId || undefined);

  const submit = async () => {
    setError(undefined);
    setSubmitting(true);
    try {
      await api.createFolder({
        projectId: effectiveProjectId,
        parentId: parentId || undefined,
        name: name.trim(),
      });
      onDone();
      onClose();
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không tạo được thư mục.');
      setSubmitting(false);
    }
  };

  // Cây tối đa 5 cấp; thư mục ở cấp sâu nhất không còn chỗ cho con. Trong tab
  // của một dự án chỉ chọn được thư mục của dự án đó hoặc kho đơn vị.
  const eligibleParents = folders.filter(
    (folder) =>
      folder.depth < 4 && (!projectId || !folder.projectId || folder.projectId === projectId),
  );

  return (
    <Dialog
      open={open}
      title="Thư mục mới"
      subtitle={
        effectiveProjectId
          ? `Dự án ${scopeProjectLabel ?? parentLabel?.split(' / ')[0] ?? 'đã chọn'}`
          : 'Thư mục cấp đơn vị'
      }
      submitLabel="Tạo thư mục"
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <Field label="Tên thư mục">
        <Input
          value={name}
          required
          maxLength={180}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field label="Thư mục cha" hint="Cây tối đa 5 cấp.">
        {remote ? (
          <RemoteChoice
            label="Thư mục cha"
            value={parentId}
            selectedLabel={parentLabel}
            emptyOption="Không có — thư mục gốc"
            search={async (text) =>
              // Cây tối đa 5 cấp: thư mục sâu nhất không còn chỗ cho con.
              (await api.searchFolders({ search: text || undefined, maxDepth: 3, limit: 30 })).items.map((hit) => ({
                value: hit.id,
                label: hit.path,
                projectId: hit.projectId,
              }))
            }
            onChange={(option) => {
              setParentId(option?.value ?? '');
              setParentLabel(option?.label);
              setParentProject(option?.projectId);
            }}
          />
        ) : (
          <Choice
            label="Thư mục cha"
            value={parentId}
            emptyOption="Không có — thư mục gốc"
            options={folderOptions(eligibleParents, folders)}
            onChange={setParentId}
          />
        )}
      </Field>
      {remote && !projectId && !parentProjectId ? (
        <Field label="Thuộc dự án">
          {remote ? (
            <RemoteChoice
              label="Thuộc dự án"
              value={scopeProjectId}
              selectedLabel={scopeProjectLabel}
              emptyOption="Kho cấp đơn vị — dùng chung"
              search={async (text) =>
                // Ô chọn chỉ chào mời dự án đang thực hiện.
                (await api.listProjects({ search: text || undefined, status: 'active', archived: 'exclude', pageSize: 30 })).items.map((project) => ({
                  value: project.id,
                  label: `${project.code} · ${project.name}`,
                }))
              }
              onChange={(option) => {
                setScopeProjectId(option?.value ?? '');
                setScopeProjectLabel(option?.label);
              }}
            />
          ) : null}
        </Field>
      ) : null}
    </Dialog>
  );
}

/** Thao tác trên một thư mục, mở từ menu chuột phải của cây. */
interface FolderEdit {
  readonly mode: 'rename' | 'move' | 'delete';
  readonly folder: DocumentFolder;
}

/** Các mục của menu chuột phải trên một thư mục. */
function folderActions(folder: DocumentFolder, itemsInside: number): readonly ContextAction[] {
  return [
    { id: 'new-child', label: 'Thư mục con mới', disabled: folder.depth >= 4 },
    { id: 'rename', label: 'Đổi tên' },
    { id: 'move', label: 'Chuyển đến…' },
    {
      id: 'delete',
      // Chỉ xoá được thư mục rỗng; nói luôn lý do trên nhãn thay vì để báo lỗi.
      label: itemsInside > 0 ? `Xoá thư mục (còn ${itemsInside} mục bên trong)` : 'Xoá thư mục',
      danger: true,
      disabled: itemsInside > 0,
      separatorBefore: true,
    },
  ];
}

/** Các mục của menu chuột phải trên một tài liệu đã tải lên. */
function documentActions(document: DocumentSummary): readonly ContextAction[] {
  return [
    {
      id: 'audience',
      label:
        document.audience === 'customer'
          ? 'Đổi về nội bộ'
          : 'Đổi sang tài liệu khách hàng',
    },
  ];
}

/**
 * Đổi tên, chuyển chỗ hoặc xoá một thư mục.
 *
 * Chuyển chỗ chỉ liệt kê những cha hợp lệ — cùng phạm vi (thư mục dự án được
 * vào kho đơn vị, không ngược lại), không phải chính nó hay con cháu của nó,
 * và cả nhánh đi theo vẫn trong giới hạn 5 cấp. Server kiểm lại đủ cả.
 */
function FolderEditDialog({
  edit,
  folders,
  remote = false,
  pathOf,
  onClose,
  onDone,
}: {
  edit?: FolderEdit;
  folders: readonly DocumentFolder[];
  /** Trang Tài liệu đầy đủ: nơi chuyển tới chọn bằng ô tìm ở máy chủ. */
  remote?: boolean;
  pathOf: (folderId: string) => string;
  onClose: () => void;
  /** Báo id thư mục vừa xoá, để khung bên phải không còn đứng trong nó. */
  onDone: (removedId?: string) => void;
}) {
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState('');
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!edit) return;
    setName(edit.folder.name);
    setParentId(edit.folder.parentId ?? '');
    setError(undefined);
    setSubmitting(false);
  }, [edit]);

  const targets = useMemo(() => {
    if (!edit || edit.mode !== 'move') return [];
    const moving = edit.folder;
    const branch = new Set([moving.id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const folder of folders) {
        if (folder.parentId && branch.has(folder.parentId) && !branch.has(folder.id)) {
          branch.add(folder.id);
          grew = true;
        }
      }
    }
    const height =
      Math.max(
        moving.depth,
        ...folders.filter((folder) => branch.has(folder.id)).map((folder) => folder.depth),
      ) - moving.depth;
    return folders.filter((folder) => {
      if (branch.has(folder.id)) return false;
      if (folder.depth + 1 + height > 4) return false;
      const parentScope = folder.projectId ?? null;
      const childScope = moving.projectId ?? null;
      return parentScope === childScope || (parentScope === null && childScope !== null);
    });
  }, [edit, folders]);

  if (!edit) return null;
  const { mode, folder } = edit;

  const submit = async () => {
    setError(undefined);
    setSubmitting(true);
    try {
      if (mode === 'rename') await api.updateFolder(folder.id, { name: name.trim() });
      else if (mode === 'move') await api.updateFolder(folder.id, { parentId: parentId || null });
      else await api.removeFolder(folder.id);
      onDone(mode === 'delete' ? folder.id : undefined);
      onClose();
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không lưu được thư mục.');
      setSubmitting(false);
    }
  };

  if (mode === 'delete') {
    return (
      <ConfirmBox
        open
        title={`Bạn có chắc chắn muốn xoá thư mục ${pathOf(folder.id)}?`}
        message="Thư mục biến khỏi cây. Chỉ xoá được thư mục rỗng; tài liệu chỉ được tham chiếu vào đây vẫn còn nguyên ở thư mục gốc của chúng."
        confirmLabel="Xoá thư mục"
        busy={submitting}
        error={error}
        onConfirm={() => void submit()}
        onCancel={onClose}
      />
    );
  }

  return (
    <Dialog
      open
      title={mode === 'rename' ? 'Đổi tên thư mục' : 'Chuyển thư mục'}
      subtitle={pathOf(folder.id)}
      submitLabel={mode === 'rename' ? 'Lưu' : 'Chuyển'}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      {mode === 'rename' ? (
        <Field label="Tên thư mục">
          <Input
            value={name}
            required
            maxLength={180}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
      ) : (
        <Field label="Chuyển vào" hint="Cả các thư mục con đi theo. Cây tối đa 5 cấp.">
          {remote ? (
            <RemoteChoice
              label="Chuyển vào"
              value={parentId}
              selectedLabel={parentId ? pathOf(parentId) : undefined}
              emptyOption="Gốc của kho"
              scopeKey={folder.id}
              search={async (text) =>
                // Thư mục dự án chuyển được vào thư mục cùng dự án hoặc kho đơn vị; thư mục đơn vị chỉ vào kho đơn vị. Loại
                // chính nó và nhánh con; giới hạn 5 cấp do máy chủ kiểm lại khi lưu.
                (
                  await api.searchFolders({
                    search: text || undefined,
                    projectId: folder.projectId,
                    sharedOnly: !folder.projectId,
                    excludeBranchOf: folder.id,
                    maxDepth: 3,
                    limit: 30,
                  })
                ).items.map((hit) => ({ value: hit.id, label: hit.path }))
              }
              onChange={(option) => setParentId(option?.value ?? '')}
            />
          ) : (
            <Choice
              label="Chuyển vào"
              value={parentId}
              emptyOption="Gốc của kho"
              options={targets.map((target) => ({ value: target.id, label: pathOf(target.id) }))}
              onChange={setParentId}
            />
          )}
        </Field>
      )}
    </Dialog>
  );
}

/**
 * Cho tài liệu hiện thêm ở một thư mục khác — không tải lại, không nhân bản
 * tệp. Liệt kê mọi thư mục trừ thư mục gốc, các thư mục cha của nó (tài liệu
 * đã nằm trong nhánh đó rồi) và những nơi đã có tham chiếu.
 */
function AddToFolderDialog({
  document,
  folders,
  remote = false,
  placeOf,
  onClose,
  onDone,
}: {
  document?: DocumentDetail;
  folders: readonly DocumentFolder[];
  /** Trang Tài liệu đầy đủ: tìm thư mục ở máy chủ thay vì liệt kê hết. */
  remote?: boolean;
  placeOf: (folderId: string) => string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [folderId, setFolderId] = useState('');
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setFolderId('');
    setError(undefined);
    setSubmitting(false);
  }, [document?.id]);

  if (!document) return null;
  const taken = new Set([
    document.folderId,
    ...(document.folderRefs ?? []).map((ref) => ref.folderId),
  ]);
  // Thư mục cha của thư mục gốc: "TÂN ÂN" khi tài liệu nằm ở "TÂN ÂN / ASTRO
  // CHUNG". Thêm tham chiếu vào đó chỉ làm tài liệu hiện hai lần trong một nhánh.
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const seen = new Set<string>();
  for (
    let cursor = byId.get(document.folderId)?.parentId;
    cursor && !seen.has(cursor);
    cursor = byId.get(cursor)?.parentId
  ) {
    seen.add(cursor);
    taken.add(cursor);
  }
  // Tài liệu của một dự án chỉ thêm vào thư mục của chính dự án đó hoặc kho
  // đơn vị; tài liệu dùng chung thì vào đâu cũng được.
  const options = folders
    .filter((folder) => !taken.has(folder.id))
    .filter(
      (folder) =>
        !document.projectId || !folder.projectId || folder.projectId === document.projectId,
    )
    .map((folder) => ({ value: folder.id, label: placeOf(folder.id) }))
    .sort((left, right) => left.label.localeCompare(right.label, 'vi'));

  const submit = async () => {
    setError(undefined);
    setSubmitting(true);
    try {
      await api.addFolderRef(document.id, { folderId });
      onDone();
      onClose();
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không thêm được vào thư mục.');
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      title="Thêm vào thư mục"
      subtitle={`"${document.name}" · vẫn là một tài liệu, thay đổi áp cho mọi nơi`}
      submitLabel="Thêm"
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => {
        if (!folderId) {
          setError('Chọn một thư mục.');
          return;
        }
        void submit();
      }}
    >
      <Field label="Thư mục">
        {remote ? (
          <RemoteChoice
            label="Thư mục"
            value={folderId}
            placeholder="Gõ để tìm thư mục…"
            scopeKey={document.id}
            search={async (text) =>
              // Tài liệu của một dự án chỉ thêm vào thư mục của chính dự án đó hoặc kho đơn vị; bỏ nơi đã có mặt.
              (
                await api.searchFolders({
                  search: text || undefined,
                  projectId: document.projectId,
                  limit: 30,
                })
              ).items
                .filter((hit) => !taken.has(hit.id))
                .map((hit) => ({ value: hit.id, label: hit.path }))
            }
            onChange={(option) => setFolderId(option?.value ?? '')}
          />
        ) : (
          <Choice
            label="Thư mục"
            value={folderId}
            placeholder="Chọn thư mục"
            options={options}
            onChange={setFolderId}
          />
        )}
      </Field>
    </Dialog>
  );
}

/** Tên dễ đọc của nơi tài liệu đang gắn; công việc lạ thì rơi về mã thô. */
function linkLabel(
  entityType: DocumentLinkEntityType,
  entityId: string,
  workItems: ReadonlyMap<string, WorkItem>,
): string {
  if (entityType === 'project') return 'Cả dự án';
  if (entityType === 'calendar_event') return `Sự kiện lịch · ${entityId.slice(0, 8)}`;
  if (entityType === 'standalone_task') return `Công việc khác · ${entityId.slice(0, 8)}`;
  const item = workItems.get(entityId);
  return item ? `Công việc ${item.code} · ${item.title}` : `Công việc · ${entityId.slice(0, 8)}`;
}

/**
 * Gắn một tài liệu đã có trong dự án vào công việc đang chọn.
 *
 * Không tải lại tệp: cùng một tài liệu gắn được vào nhiều công việc, và mọi
 * phiên bản vẫn chỉ nằm một chỗ.
 */
function AttachDialog({
  open,
  projectId,
  entityId,
  alreadyLinked,
  onClose,
  onDone,
}: {
  open: boolean;
  projectId: string;
  entityId: string;
  alreadyLinked: readonly string[];
  onClose: () => void;
  onDone: () => void;
}) {
  // Mảng dựng mới mỗi lần render; so theo chuỗi để effect không chạy lại vô cớ.
  const linkedKey = alreadyLinked.join(',');
  const [candidates, setCandidates] = useState<readonly DocumentSummary[]>();
  const [documentId, setDocumentId] = useState('');
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDocumentId('');
    setError(undefined);
    setSubmitting(false);
    setCandidates(undefined);
    const skip = new Set(linkedKey ? linkedKey.split(',') : []);
    api
      .listDocuments({ projectId })
      .then((response) => setCandidates(response.items.filter((document) => !skip.has(document.id))))
      .catch((cause) => {
        setCandidates([]);
        setError((cause as { message?: string })?.message ?? 'Không tải được tài liệu của dự án.');
      });
  }, [open, projectId, linkedKey]);

  const submit = async () => {
    if (!documentId) {
      setError('Hãy chọn một tài liệu.');
      return;
    }
    setSubmitting(true);
    try {
      await api.linkDocument(documentId, { entityType: 'work_item', entityId });
      onDone();
      onClose();
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không gắn được tài liệu.');
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="Gắn tài liệu có sẵn"
      submitLabel="Gắn"
      centered
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <Field label="Tài liệu">
        <Choice
          label="Tài liệu"
          value={documentId}
          emptyOption={
            candidates === undefined
              ? 'Đang tải…'
              : candidates.length === 0
                ? 'Không còn tài liệu nào chưa gắn'
                : '— Chọn —'
          }
          options={(candidates ?? []).map((document) => ({
            value: document.id,
            label: `${document.name}${
              document.currentVersion ? ` (${document.currentVersion.fileName})` : ''
            }`,
          }))}
          onChange={setDocumentId}
        />
      </Field>
    </Dialog>
  );
}

/** Nhóm loại tệp cho bộ lọc: đọc từ content-type của phiên bản hiện hành. */
/** Nút lọc loại tệp; giá trị rỗng là "Tất cả". */
/** Cây thư mục kéo được: độ rộng mặc định (15rem), giới hạn, bước phím mũi tên và bề ngang tối thiểu của bảng bên cạnh. */
const TREE_DEFAULT_PX = 240;
const TREE_MIN_PX = 180;
const TREE_MAX_PX = 520;
const TREE_STEP_PX = 24;
const TABLE_MIN_PX = 520;
const TREE_STORAGE = 'workspace.documents.tree-width.v1';

const KIND_CHIPS: readonly { value: string; label: string; title?: string }[] = [
  { value: '', label: 'Tất cả' },
  { value: 'pdf', label: 'PDF' },
  { value: 'office', label: 'Office', title: 'Word, Excel, PowerPoint' },
  { value: 'image', label: 'Ảnh' },
  { value: 'archive', label: 'Nén, văn bản', title: 'Văn bản, CSV, tệp nén' },
  { value: 'other', label: 'Khác' },
];

function kindOf(document: DocumentSummary): string {
  const type = document.currentVersion?.contentType ?? '';
  const name = document.currentVersion?.fileName ?? '';
  if (type.includes('pdf') || name.endsWith('.pdf')) return 'pdf';
  if (type.startsWith('image/')) return 'image';
  if (/word|excel|powerpoint|officedocument|opendocument|msword/.test(type)) return 'office';
  if (/zip|compressed|csv|json|xml|text\/plain/.test(type)) return 'archive';
  return 'other';
}

/** Màu ô loại tệp theo đuôi: bảng tính xanh lá, văn bản xanh dương, PDF đỏ… */
const TILE_TONE: Readonly<Record<string, string>> = {
  xls: 'green', xlsx: 'green', csv: 'green', ods: 'green',
  doc: 'blue', docx: 'blue', odt: 'blue', txt: 'blue',
  pdf: 'red',
  ppt: 'orange', pptx: 'orange', odp: 'orange',
  dwg: 'purple', dxf: 'purple',
  png: 'pink', jpg: 'pink', jpeg: 'pink', gif: 'pink', webp: 'pink', svg: 'pink',
};

/** Ô vuông nhỏ ghi đuôi tệp, đứng trước tên tài liệu. */
export function FileTile({ fileName, large = false }: { fileName: string; large?: boolean }) {
  const dot = fileName.lastIndexOf('.');
  const ext = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : '';
  return (
    <span
      className={large ? `${styles.fileTile} ${styles.fileTileLarge}` : styles.fileTile}
      data-tone={TILE_TONE[ext] ?? 'gray'}
      aria-hidden
    >
      {(ext || 'tệp').slice(0, 4).toUpperCase()}
    </span>
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} MB`;
}

/**
 * Tên ngắn cho nhãn khoá trên dòng: "Phạm Văn Dũng" → "Phạm D". Tên đầy đủ nằm
 * trong chú thích của nhãn.
 */
function shortName(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return name;
  return `${words[0]} ${words[words.length - 1].charAt(0)}`;
}

/**
 * Lựa chọn thư mục cho ô chọn: nhãn là đường dẫn đầy đủ ("Kỹ thuật / SCADA nhà
 * máy Tân Ân / Thiết kế"), xếp theo đường dẫn. Trước đây nhãn là tên thụt bằng
 * gạch ngang ("— — Thiết kế"): trong danh sách đã lọc hay ô hẹp thì không biết
 * thư mục ấy nằm đâu, và hai thư mục cùng tên trông y hệt nhau.
 */
function folderOptions(
  targets: readonly DocumentFolder[],
  all: readonly DocumentFolder[],
): { value: string; label: string }[] {
  const byId = new Map(all.map((folder) => [folder.id, folder]));
  const pathLabel = (folder: DocumentFolder): string => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (let cursor: DocumentFolder | undefined = folder; cursor && !seen.has(cursor.id); ) {
      seen.add(cursor.id);
      names.unshift(cursor.name);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    return names.join(' / ');
  };
  return targets
    .map((folder) => ({ value: folder.id, label: pathLabel(folder) }))
    .sort((left, right) => left.label.localeCompare(right.label, 'vi'));
}
