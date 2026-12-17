'use client';

import {
  buildNasLink,
  formatBytes,
  nasLinkTrail,
  type SharedNasEntry,
  type SharedNasLinkPreview,
  type SharedNasLinkTarget,
  type SharedNasListing,
  type SharedNasOverview,
  type SharedNasSearchResult,
  type SharedNasShare,
} from '@enterprise-platform/contracts-shared';
import { Popconfirm, copyTextToClipboard, toast } from '@enterprise-platform/shared-ui';
import { Download, File, Folder, FolderOpen, FolderUp, House, Link2, MoreHorizontal, Search, Upload, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { createPortal } from 'react-dom';
import { draggingFiles, guardWindowFileDrop, readDrop } from '../file-drop';
import { pickedFiles, type PickedEntry } from '../folder-upload.model';
import { planNasUpload } from '../nas-upload.model';
import * as api from '../shared-api';
import styles from '../shared.module.scss';
import { ContextMenu, anchorFromElement, anchorFromMouse, type MenuAnchor } from './context-menu';
import type { MenuEntry } from '../context-menu.model';
import { ConfirmDialog, type ConfirmRequest } from './confirm-dialog';
import { Dialog, Field } from './dialog';

const PREVIEWABLE = /\.(pdf|jpe?g|png|gif|webp)$/i;
/** Kiểu dữ liệu khi kéo một dòng trong Kho NAS (chuyển mục), phân biệt với kéo tệp từ máy. */
const ENTRY_TYPE = 'application/x-erp-nas-entry';
const UPLOAD_CONCURRENCY = 3;
const SEARCH_MIN_LENGTH = 2;
const SEARCH_DEBOUNCE_MS = 450;

/** Bề ngang dưới mức này thì các nút của từng dòng gom vào một nút "…" (menu), cột thao tác không tràn. */
const NARROW_QUERY = '(max-width: 720px)';

type RowAction = 'open' | 'link' | 'download' | 'rename' | 'delete';

/** Thông báo trên đầu khung khi mở từ một liên kết: không có quyền, không còn ở vị trí cũ, tệp được trỏ tới. */
interface LinkNotice {
  readonly text: string;
  readonly tone: 'info' | 'warn';
  readonly action?: { readonly label: string; readonly run: () => void };
}

type NameDialog = { readonly kind: 'folder' } | { readonly kind: 'rename'; readonly entry: SharedNasEntry };

const parentOf = (path: string) => path.split('/').slice(0, -1).join('/');

/** Thư mục mở sẵn khi vào: thư mục chia sẻ đầu tiên; chỉ có "Thư mục của tôi" thì mở nó. */
const firstShare = (overview: SharedNasOverview) => overview.shares.find((item) => !item.personal) ?? overview.shares[0];

/** Màn hẹp (điện thoại, cửa sổ nhỏ): theo `matchMedia`, không có thì coi là rộng. */
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return narrow;
}
const draggingEntry = (event: ReactDragEvent) => Array.from(event.dataTransfer.types).includes(ENTRY_TYPE);

/**
 * Kho NAS: các thư mục chia sẻ của NAS công ty hiện thẳng trong ERP, đọc ghi trực tiếp
 * trên NAS (không sao chép). Mỗi người chỉ thấy thư mục mà tài khoản NAS của họ được
 * vào; nút ghi chỉ hiện khi NAS cho ghi.
 *
 * Kéo tệp, thư mục từ máy thả vào bảng (thư mục đang mở), vào một dòng thư mục hay một
 * đoạn đường dẫn để tải lên đúng chỗ đó; kéo một dòng thả vào thư mục khác để chuyển.
 */
export function NasView({
  canDownload = false,
  link,
  onLinkHandled,
}: {
  readonly canDownload?: boolean;
  /** Liên kết Kho NAS đang mở (`?share=…&path=…`): vào đúng thư mục chia sẻ, thư mục, và bôi sáng/mở tệp. Máy chủ kiểm quyền người xem. */
  readonly link?: SharedNasLinkTarget;
  /** Gọi một lần khi đã xử lý xong liên kết (để trang gỡ tham số khỏi thanh địa chỉ). */
  readonly onLinkHandled?: () => void;
}) {
  const [overview, setOverview] = useState<SharedNasOverview>();
  const [error, setError] = useState<string>();
  const [share, setShare] = useState<SharedNasShare>();
  const [path, setPath] = useState('');
  const [listing, setListing] = useState<SharedNasListing>();
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string>();
  const [progress, setProgress] = useState<string>();
  const [dropTarget, setDropTarget] = useState<string>();
  const [dialog, setDialog] = useState<NameDialog>();
  const [dialogName, setDialogName] = useState('');
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string>();
  const [preview, setPreview] = useState<{ entry: SharedNasEntry; url: string; image: boolean }>();
  const [query, setQuery] = useState('');
  const [searchAll, setSearchAll] = useState(false);
  const [found, setFound] = useState<SharedNasSearchResult>();
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string>();
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest>();
  const [linkNotice, setLinkNotice] = useState<LinkNotice>();
  const [linkedPath, setLinkedPath] = useState<string>();
  const [rowMenu, setRowMenu] = useState<{ readonly entry: SharedNasEntry; readonly anchor: MenuAnchor }>();
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const linkHandled = useRef(false);
  const narrow = useNarrow();

  useEffect(() => guardWindowFileDrop(), []);

  useEffect(() => {
    api
      .loadNasOverview()
      .then((next) => {
        setOverview(next);
        // Mở từ liên kết thì chờ xử lý liên kết chọn thư mục chia sẻ (khỏi nạp thư mục đầu tiên rồi nạp lại); liên kết lỗi thì mới về thư mục đầu.
        setShare((current) => current ?? (link ? undefined : firstShare(next)));
      })
      .catch((cause) => setError(api.errorMessage(cause, 'Không tải được Kho NAS.')));
    // Chỉ nạp một lần khi vào; `link` đổi sau đó không nạp lại.
  }, []);

  /** `offset` > 0 là tải thêm, nối vào danh sách đang có. */
  const load = useCallback(async (target: SharedNasShare, folder: string, offset = 0) => {
    setLoading(true);
    setListError(undefined);
    try {
      const next = await api.listNasEntries(target.name, folder, offset);
      setListing((current) => (offset > 0 && current ? { ...next, entries: [...current.entries, ...next.entries] } : next));
    } catch (cause) {
      setListError(api.errorMessage(cause, 'Không đọc được thư mục trên NAS.'));
      if (offset === 0) setListing(undefined);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (share) void load(share, path);
  }, [share, path, load]);

  /** Tìm theo tên trong thư mục đang mở (hoặc cả thư mục chia sẻ), tự chạy sau khi ngừng gõ một lúc. */
  const term = query.trim().replace(/\s+/g, ' ');
  const inSearch = term.length >= SEARCH_MIN_LENGTH;
  useEffect(() => {
    setFound(undefined);
    setSearchError(undefined);
    if (!share || !inSearch) {
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(() => {
      api
        .searchNasEntries(share.name, searchAll ? '' : path, term, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) setFound(result);
        })
        .catch((cause) => {
          if (!controller.signal.aborted) setSearchError(api.errorMessage(cause, 'Không tìm được trên NAS.'));
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [share, path, searchAll, term, inSearch]);

  /** Mở một tệp để xem (PDF, ảnh) trong hộp xem trước, theo thư mục chia sẻ `shareName` (liên kết mở trước khi `share` kịp cập nhật). */
  const previewFile = useCallback(async (shareName: string, entry: SharedNasEntry) => {
    const ticket = await api.nasDownloadTicket(shareName, entry.path, 'preview');
    setPreview({ entry, url: ticket.downloadUrl, image: ticket.contentType.startsWith('image/') });
  }, []);

  /** Xử lý liên kết: hỏi máy chủ (kiểm quyền người xem) rồi vào đúng thư mục chia sẻ, thư mục, tệp. Chỉ chạy một lần. */
  useEffect(() => {
    if (!link || !overview || linkHandled.current) return;
    linkHandled.current = true;
    const fallback = () => setShare((current) => current ?? firstShare(overview));
    const finish = () => onLinkHandled?.();
    if (!overview.enabled || !overview.account || overview.shares.length === 0) {
      finish();
      return;
    }
    const openFolder = (shareName: string, folder: string) => {
      const target = overview.shares.find((item) => item.name === shareName);
      if (!target) return false;
      setQuery('');
      setSearchAll(false);
      setShare(target);
      setPath(folder);
      return true;
    };
    api
      .previewNasLink(link.share, link.path)
      .then(async (result: SharedNasLinkPreview) => {
        if (result.status === 'ok' && result.share !== undefined && openFolder(result.share, result.folderPath ?? '')) {
          if (!result.isDir && result.path && result.name) {
            const entry: SharedNasEntry = { name: result.name, path: result.path, isDir: false, sizeBytes: result.sizeBytes, modifiedAt: result.modifiedAt };
            setLinkedPath(entry.path);
            if (PREVIEWABLE.test(entry.name)) {
              await previewFile(result.share, entry).catch((cause) => toast.error(api.errorMessage(cause, 'Không mở được tệp.')));
            } else {
              const where = nasLinkTrail(result.shareLabel ?? result.share, result.folderPath ?? '');
              setLinkNotice({ tone: 'info', text: `Tệp được liên kết: ${entry.name}${entry.sizeBytes !== undefined ? ` (${formatBytes(entry.sizeBytes)})` : ''} · ${where}` });
            }
          }
          return;
        }
        fallback();
        if (result.status === 'missing' && result.share !== undefined) {
          const nearest = result.nearestFolder ?? '';
          setLinkNotice({
            tone: 'warn',
            text: result.message ?? 'Tệp hoặc thư mục này không còn ở vị trí cũ.',
            action: { label: 'Mở thư mục cha gần nhất', run: () => { openFolder(result.share as string, nearest); setLinkNotice(undefined); } },
          });
        } else {
          setLinkNotice({ tone: 'warn', text: result.message ?? 'Bạn không có quyền xem mục này.' });
        }
      })
      .catch((cause) => {
        fallback();
        setLinkNotice({ tone: 'warn', text: api.errorMessage(cause, 'Không mở được liên kết Kho NAS.') });
      })
      .finally(finish);
  }, [link, overview, previewFile, onLinkHandled]);

  // Tệp được liên kết: cuộn tới dòng của nó khi danh sách thư mục đã nạp.
  useEffect(() => {
    if (!linkedPath || !listing || !listing.entries.some((entry) => entry.path === linkedPath)) return;
    const row = Array.from(document.querySelectorAll<HTMLElement>('[data-nas-path]')).find((node) => node.dataset['nasPath'] === linkedPath);
    row?.scrollIntoView?.({ block: 'center' });
  }, [linkedPath, listing]);

  // Ô chọn thư mục: `webkitdirectory` chưa có trong kiểu của React.
  const folderInputRef = useCallback((node: HTMLInputElement | null) => {
    folderInput.current = node;
    node?.setAttribute('webkitdirectory', '');
  }, []);

  if (error) return <p className={styles.alert}>{error}</p>;
  if (!overview) return <p className={styles.muted}>Đang tải…</p>;
  if (!overview.enabled) return <p className={styles.notice}>Kho NAS chưa được bật.</p>;
  if (!overview.account) {
    return (
      <div className={styles.notice} role="status">
        <strong>Chưa liên kết tài khoản NAS</strong>
        <p className={styles.muted}>Quản trị ghép tài khoản NAS cho bạn ở Dung lượng → Kết nối NAS.</p>
      </div>
    );
  }
  if (overview.shares.length === 0) {
    return <p className={styles.notice}>{link ? 'Bạn không có quyền xem mục này.' : 'Bạn chưa được cấp quyền thư mục nào trên NAS.'}</p>;
  }

  // Đang mở từ liên kết: chờ máy chủ cho biết thư mục chia sẻ, thư mục (khỏi hiện khung trống rồi nhảy).
  if (link && !share) return <p className={styles.muted}>Đang mở liên kết…</p>;

  const canWrite = Boolean(listing?.canWrite);
  const segments = path ? path.split('/') : [];
  const entries = [...(inSearch ? (found?.entries ?? []) : (listing?.entries ?? []))].sort((left, right) => Number(right.isDir) - Number(left.isDir));
  const enter = (folder: string) => {
    setQuery('');
    setSearchAll(false);
    setPath(folder);
  };
  const refresh = () => share && void load(share, path);

  /* ---------------------------------------------------------- tải lên */

  const upload = async (picked: readonly PickedEntry[], target: string) => {
    if (!share || picked.length === 0) return;
    const plan = planNasUpload(picked, target);
    if (plan.jobs.length === 0 && plan.emptyFolders.length === 0) return;
    let done = 0;
    let existing = 0;
    const failures: string[] = [];
    for (const folder of plan.emptyFolders) {
      const name = folder.split('/').pop() ?? folder;
      await api.createNasFolder(share.name, parentOf(folder), name).catch((cause: api.SharedApiError) => {
        if (cause?.code !== 'NAS_CONFLICT') failures.push(`${folder}: ${api.errorMessage(cause, 'không tạo được')}`);
      });
    }
    const total = plan.jobs.length;
    const queue = [...plan.jobs];
    const report = () => setProgress(`Đang tải lên ${done}/${total} tệp (${formatBytes(plan.totalBytes)})…`);
    report();
    const worker = async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        try {
          await api.uploadToNas(share.name, job.folder, job.file, job.name);
        } catch (cause) {
          const failure = cause as api.SharedApiError;
          if (failure?.code === 'NAS_CONFLICT') existing += 1;
          else failures.push(`${job.name}: ${api.errorMessage(cause, 'không tải lên được')}`);
        }
        done += 1;
        report();
      }
    };
    await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, total) }, worker));
    setProgress(undefined);
    const uploaded = total - existing - failures.length;
    if (uploaded > 0) toast.success(`Đã tải lên ${uploaded} tệp.`);
    if (existing > 0) toast.info(`${existing} tệp đã có cùng tên trong thư mục, bỏ qua.`);
    if (failures.length > 0) toast.error(`${failures.length} mục lỗi. ${failures[0]}`);
    refresh();
  };

  const pick = (input: HTMLInputElement | null) => {
    const files = input?.files ? [...input.files] : [];
    if (input) input.value = '';
    void upload(pickedFiles(files), path);
  };

  /* ---------------------------------------------------------- kéo thả */

  /**
   * Một chỗ nhận thả: thư mục `target` (đường dẫn trong thư mục chia sẻ). `key` để tô
   * sáng đúng chỗ đang kéo ngang qua. Nhận tệp từ máy, hoặc một dòng của Kho NAS.
   */
  const dropZone = <T extends HTMLElement>(key: string, target: string) => ({
    'data-drop': dropTarget === key ? 'true' : undefined,
    onDragOver: (event: ReactDragEvent<T>) => {
      if (!canWrite || !(draggingFiles(event) || draggingEntry(event))) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = draggingEntry(event) ? 'move' : 'copy';
      if (dropTarget !== key) setDropTarget(key);
    },
    onDragLeave: (event: ReactDragEvent<T>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setDropTarget((current) => (current === key ? undefined : current));
    },
    onDrop: (event: ReactDragEvent<T>) => {
      if (!canWrite) return;
      const moved = event.dataTransfer.getData(ENTRY_TYPE);
      if (!moved && !draggingFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setDropTarget(undefined);
      if (moved) {
        void move(JSON.parse(moved) as string[], target);
        return;
      }
      // Phải đọc ngay trong sự kiện thả, trước lần `await` đầu tiên.
      void readDrop(event.dataTransfer).then((picked) => upload(picked, target));
    },
  });

  const dragRow = (entry: SharedNasEntry) =>
    canWrite
      ? {
          draggable: true,
          onDragStart: (event: ReactDragEvent<HTMLTableRowElement>) => {
            event.dataTransfer.setData(ENTRY_TYPE, JSON.stringify([entry.path]));
            event.dataTransfer.effectAllowed = 'move';
          },
          onDragEnd: () => setDropTarget(undefined),
        }
      : {};

  const move = async (paths: readonly string[], target: string) => {
    if (!share) return;
    if (paths.some((item) => target === item || target.startsWith(`${item}/`))) return;
    if (paths.every((item) => parentOf(item) === target)) return;
    try {
      const result = await api.moveNasEntries(share.name, paths, target);
      if (result.moved > 0) toast.success(`Đã chuyển vào ${target ? target.split('/').pop() : share.label}.`);
      refresh();
    } catch (cause) {
      toast.error(api.errorMessage(cause, 'Không chuyển được.'));
    }
  };

  /* ---------------------------------------------------------- thao tác */

  const openEntry = async (entry: SharedNasEntry) => {
    if (!share) return;
    if (entry.isDir) {
      enter(entry.path);
      return;
    }
    try {
      if (PREVIEWABLE.test(entry.name)) {
        const ticket = await api.nasDownloadTicket(share.name, entry.path, 'preview');
        setPreview({ entry, url: ticket.downloadUrl, image: ticket.contentType.startsWith('image/') });
      } else if (canDownload) {
        await api.openNasFile(share.name, entry.path);
      }
    } catch (cause) {
      toast.error(api.errorMessage(cause, 'Không mở được tệp.'));
    }
  };

  const download = async (entry: SharedNasEntry) => {
    if (!share) return;
    try {
      await api.openNasFile(share.name, entry.path);
    } catch (cause) {
      toast.error(api.errorMessage(cause, 'Không tải được tệp.'));
    }
  };

  const remove = async (entry: SharedNasEntry) => {
    if (!share) return;
    try {
      await api.deleteNasEntry(share.name, entry.path);
      toast.success(`Đã xoá ${entry.name}.`);
      refresh();
    } catch (cause) {
      toast.error(api.errorMessage(cause, 'Không xoá được.'));
    }
  };

  /** Chép liên kết (đọc được, dán vào chat hay công việc): người nhận mở thì tới đúng mục nếu có quyền trong thư mục chia sẻ đó. */
  const copyLink = async (folderOrFile: string) => {
    if (!share) return;
    const ok = await copyTextToClipboard(buildNasLink(window.location.origin, { share: share.name, path: folderOrFile }));
    if (ok) toast.success('Đã sao chép liên kết');
    else toast.error('Không sao chép được liên kết. Hãy thử lại hoặc chép từ thanh địa chỉ.');
  };

  const rowMenuEntries = (entry: SharedNasEntry): MenuEntry<RowAction>[] => {
    const rowCanOpen = entry.isDir || canDownload || PREVIEWABLE.test(entry.name);
    const items: MenuEntry<RowAction>[] = [
      { kind: 'item', id: 'open', label: entry.isDir ? 'Mở thư mục' : 'Mở', ...(rowCanOpen ? {} : { disabledReason: 'Bạn không có quyền tải tệp này' }) },
      { kind: 'item', id: 'link', label: 'Sao chép liên kết' },
    ];
    if (!entry.isDir && canDownload) items.push({ kind: 'item', id: 'download', label: 'Tải về' });
    if (canWrite && !inSearch) {
      items.push({ kind: 'separator' }, { kind: 'item', id: 'rename', label: 'Đổi tên' });
      if (listing?.canDelete) items.push({ kind: 'item', id: 'delete', label: entry.isDir ? 'Xoá thư mục' : 'Xoá tệp', danger: true });
    }
    return items;
  };

  const pickRowAction = (action: RowAction, entry: SharedNasEntry) => {
    setRowMenu(undefined);
    if (action === 'open') void openEntry(entry);
    else if (action === 'link') void copyLink(entry.path);
    else if (action === 'download') void download(entry);
    else if (action === 'rename') openDialog({ kind: 'rename', entry });
    else {
      setConfirmRequest({
        title: `Xoá ${entry.isDir ? 'thư mục' : 'tệp'}`,
        message: `Xoá ${entry.isDir ? 'thư mục' : 'tệp'} “${entry.name}”? Thư mục chia sẻ bật Thùng rác thì vẫn khôi phục được trên NAS.`,
        confirmLabel: 'Xoá',
        danger: true,
        onConfirm: () => remove(entry),
      });
    }
  };

  const openDialog = (next: NameDialog) => {
    setDialog(next);
    setDialogName(next.kind === 'rename' ? next.entry.name : '');
    setDialogError(undefined);
  };

  const submitDialog = async () => {
    if (!share || !dialog) return;
    setDialogBusy(true);
    setDialogError(undefined);
    try {
      if (dialog.kind === 'folder') await api.createNasFolder(share.name, path, dialogName);
      else await api.renameNasEntry(share.name, dialog.entry.path, dialogName);
      setDialog(undefined);
      refresh();
    } catch (cause) {
      setDialogError(api.errorMessage(cause, 'Không lưu được.'));
    } finally {
      setDialogBusy(false);
    }
  };

  return (
    <div className={styles.nasView}>
      <aside className={`${styles.panel} ${styles.nasShares}`} aria-label="Thư mục chia sẻ">
        <div className={styles.sectionTitle}>
          <h3>{overview.label}</h3>
        </div>
        {overview.shares.map((item) => (
          <button
            key={item.name}
            type="button"
            className={styles.nasShare}
            data-active={item.name === share?.name}
            data-personal={item.personal ? 'true' : undefined}
            title={item.personal ? `${item.label} (${overview.account})` : item.label}
            onClick={() => {
              setShare(item);
              setQuery('');
              setSearchAll(false);
              setPath('');
            }}
          >
            {item.personal ? <House size={15} /> : <Folder size={15} />}
            <span>{item.label}</span>
          </button>
        ))}
      </aside>

      <section className={`${styles.panel} ${styles.nasMain}`} aria-label="Nội dung thư mục" {...dropZone<HTMLElement>('panel', path)}>
        <div className={styles.nasToolbar}>
          <nav className={styles.nasCrumbs} aria-label="Đường dẫn">
            <button type="button" onClick={() => enter('')} {...dropZone<HTMLButtonElement>('crumb:', '')}>
              {share?.label}
            </button>
            {segments.map((segment, index) => {
              const target = segments.slice(0, index + 1).join('/');
              return (
                <span key={target}>
                  <span aria-hidden="true">›</span>
                  <button type="button" onClick={() => enter(target)} {...dropZone<HTMLButtonElement>(`crumb:${target}`, target)}>
                    {segment}
                  </button>
                </span>
              );
            })}
            <button type="button" className={styles.nasCrumbLink} title="Sao chép liên kết thư mục này" aria-label="Sao chép liên kết thư mục này" onClick={() => void copyLink(path)}>
              <Link2 size={14} />
            </button>
          </nav>
          <div className={styles.nasSearch} role="search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={query}
              maxLength={100}
              placeholder={path && !searchAll ? `Tìm tệp, thư mục trong ${segments[segments.length - 1]}…` : `Tìm tệp, thư mục trong ${share?.label ?? 'kho'}…`}
              aria-label="Tìm tệp, thư mục theo tên"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setQuery('');
              }}
            />
            {query ? (
              <button type="button" className={styles.nasSearchClear} aria-label="Xoá từ khoá" onClick={() => setQuery('')}>
                <X size={14} />
              </button>
            ) : null}
          </div>
          <div className={styles.storageActions}>
            <button type="button" className={styles.buttonGhost} disabled={loading} onClick={refresh}>
              Làm mới
            </button>
            {canWrite ? (
              <>
                <button type="button" className={styles.buttonGhost} onClick={() => openDialog({ kind: 'folder' })}>
                  Thư mục mới
                </button>
                <button type="button" className={styles.buttonGhost} disabled={Boolean(progress)} onClick={() => folderInput.current?.click()}>
                  <FolderUp size={15} /> Tải thư mục
                </button>
                <button type="button" className={styles.buttonPrimary} disabled={Boolean(progress)} onClick={() => fileInput.current?.click()}>
                  <Upload size={15} /> Tải tệp
                </button>
                <input ref={fileInput} type="file" multiple hidden aria-label="Chọn tệp tải lên" onChange={(event) => pick(event.target)} />
                <input ref={folderInputRef} type="file" hidden aria-label="Chọn thư mục tải lên" onChange={(event) => pick(event.target)} />
              </>
            ) : null}
          </div>
        </div>

        {linkNotice ? (
          <div className={styles.nasLinkBar} data-tone={linkNotice.tone} role="status">
            <span>{linkNotice.text}</span>
            {linkNotice.action ? (
              <button type="button" className={styles.buttonSmall} onClick={linkNotice.action.run}>
                {linkNotice.action.label}
              </button>
            ) : null}
            {linkedPath && !linkNotice.action && canDownload && !PREVIEWABLE.test(linkedPath) && share ? (
              <button
                type="button"
                className={styles.buttonSmall}
                onClick={() => void api.openNasFile(share.name, linkedPath).catch((cause) => toast.error(api.errorMessage(cause, 'Không tải được tệp.')))}
              >
                Tải về
              </button>
            ) : null}
            <button type="button" className={styles.nasSearchClear} aria-label="Đóng thông báo" onClick={() => setLinkNotice(undefined)}>
              <X size={14} />
            </button>
          </div>
        ) : null}
        {progress ? <p role="status">{progress}</p> : null}
        {inSearch ? (
          <div className={styles.nasSearchBar} role="status">
            <span>
              {searching
                ? `Đang tìm “${term}”…`
                : found
                  ? `${found.entries.length}${found.truncated ? '+' : ''} kết quả cho “${found.query}” trong ${found.path ? found.path.split('/').pop() : share?.label}`
                  : null}
            </span>
            {path ? (
              <button type="button" className={styles.buttonSmall} onClick={() => setSearchAll((current) => !current)}>
                {searchAll ? `Chỉ tìm trong ${segments[segments.length - 1]}` : `Tìm trong cả ${share?.label}`}
              </button>
            ) : null}
            <button type="button" className={styles.buttonSmall} onClick={() => setQuery('')}>
              Xong, về thư mục
            </button>
          </div>
        ) : null}
        {inSearch && found?.truncated && !searching ? (
          <p className={styles.notice}>Chưa hiện hết kết quả. Gõ thêm từ khoá hoặc mở thư mục con rồi tìm lại để thu hẹp.</p>
        ) : null}
        {searchError ? <p className={styles.alert}>{searchError}</p> : null}
        {listError && !inSearch ? <p className={share?.personal ? styles.notice : styles.alert}>{listError}</p> : null}

        <div className={styles.tableScroll}>
          <table className={styles.storageTable}>
            <thead>
              <tr>
                <th>Tên</th>
                {inSearch ? <th>Vị trí</th> : null}
                <th>Sửa đổi</th>
                <th className={styles.number}>Dung lượng</th>
                <th aria-label="Thao tác" />
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr
                  key={entry.path}
                  className={styles.nasRow}
                  data-nas-path={entry.path}
                  data-linked={entry.path === linkedPath ? 'true' : undefined}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setRowMenu({ entry, anchor: anchorFromMouse(event) });
                  }}
                  {...(inSearch ? {} : dragRow(entry))}
                  {...(entry.isDir && !inSearch ? dropZone<HTMLTableRowElement>(`row:${entry.path}`, entry.path) : {})}
                >
                  <td>
                    <button type="button" className={styles.nasEntry} disabled={!entry.isDir && !canDownload && !PREVIEWABLE.test(entry.name)} onClick={() => void openEntry(entry)} title={entry.name}>
                      {entry.isDir ? <Folder size={15} /> : <File size={15} />}
                      <span>{entry.name}</span>
                    </button>
                  </td>
                  {inSearch ? (
                    <td className={styles.nasLocation} title={parentOf(entry.path) || share?.label}>
                      {parentOf(entry.path) || share?.label}
                    </td>
                  ) : null}
                  <td>{entry.modifiedAt ? new Date(entry.modifiedAt).toLocaleString('vi-VN') : ''}</td>
                  <td className={styles.number}>{entry.isDir || entry.sizeBytes === undefined ? '' : formatBytes(entry.sizeBytes)}</td>
                  <td>
                    <div className={styles.nasRowActions}>
                      {narrow ? (
                        <button
                          type="button"
                          className={styles.buttonSmall}
                          aria-label="Thêm thao tác"
                          aria-haspopup="menu"
                          onClick={(event) => setRowMenu({ entry, anchor: anchorFromElement(event.currentTarget) })}
                        >
                          <MoreHorizontal size={14} />
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            className={styles.buttonSmall}
                            title="Sao chép liên kết"
                            aria-label="Sao chép liên kết"
                            onClick={() => void copyLink(entry.path)}
                          >
                            <Link2 size={13} />
                          </button>
                          {inSearch && !entry.isDir ? (
                            <button type="button" className={styles.buttonSmall} title="Mở thư mục chứa tệp này" onClick={() => enter(parentOf(entry.path))}>
                              <FolderOpen size={13} /> Mở vị trí
                            </button>
                          ) : null}
                          {!entry.isDir && canDownload ? (
                            <button type="button" className={styles.buttonSmall} onClick={() => void download(entry)}>
                              Tải về
                            </button>
                          ) : null}
                          {canWrite && !inSearch ? (
                            <>
                              <button type="button" className={styles.buttonSmall} onClick={() => openDialog({ kind: 'rename', entry })}>
                                Đổi tên
                              </button>
                              {listing?.canDelete ? (
                                <Popconfirm
                                  title={`Xoá ${entry.isDir ? 'thư mục' : 'tệp'} ${entry.name}?`}
                                  description="Thư mục chia sẻ bật Thùng rác thì vẫn khôi phục được trên NAS."
                                  okText="Xoá"
                                  onConfirm={() => void remove(entry)}
                                >
                                  <button type="button" className={styles.buttonSmall}>
                                    Xoá
                                  </button>
                                </Popconfirm>
                              ) : null}
                            </>
                          ) : null}
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {inSearch && !searching && !searchError && found && entries.length === 0 ? (
                <tr>
                  <td colSpan={5} className={styles.nasEmpty}>
                    Không thấy tệp hay thư mục nào có tên chứa “{found.query}”. Thử gõ ngắn hơn, hoặc bấm “Tìm trong cả {share?.label}”.
                  </td>
                </tr>
              ) : null}
              {!inSearch && !loading && entries.length === 0 && !listError ? (
                <tr>
                  <td colSpan={4} className={styles.nasEmpty}>
                    {canWrite ? 'Thư mục trống. Kéo thả tệp hoặc thư mục vào đây để tải lên.' : 'Thư mục trống.'}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {loading && !inSearch ? <p className={styles.muted}>Đang tải…</p> : null}
        {!inSearch && listing && listing.offset + listing.entries.length < listing.total && share ? (
          <button type="button" className={styles.buttonGhost} disabled={loading} onClick={() => void load(share, path, listing.entries.length)}>
            Xem thêm ({listing.total - listing.entries.length} mục)
          </button>
        ) : null}
      </section>

      {rowMenu ? (
        <ContextMenu<RowAction>
          anchor={rowMenu.anchor}
          entries={rowMenuEntries(rowMenu.entry)}
          label={`Thao tác với ${rowMenu.entry.name}`}
          onClose={() => setRowMenu(undefined)}
          onPick={(action) => pickRowAction(action, rowMenu.entry)}
        />
      ) : null}
      <ConfirmDialog request={confirmRequest} onClose={() => setConfirmRequest(undefined)} />

      <Dialog
        open={Boolean(dialog)}
        title={dialog?.kind === 'rename' ? 'Đổi tên' : 'Thư mục mới'}
        submitLabel={dialog?.kind === 'rename' ? 'Đổi tên' : 'Tạo'}
        submitting={dialogBusy}
        error={dialogError}
        onClose={() => setDialog(undefined)}
        onSubmit={() => void submitDialog()}
      >
        <Field label="Tên" required>
          <input value={dialogName} maxLength={255} autoFocus onChange={(event) => setDialogName(event.target.value)} />
        </Field>
      </Dialog>

      {preview
        ? createPortal(
            <div className={styles.overlay} role="presentation" onMouseDown={() => setPreview(undefined)}>
              <div
                className={styles.preview}
                role="dialog"
                aria-modal="true"
                aria-label={preview.entry.name}
                onMouseDown={(event) => event.stopPropagation()}
              >
                <header className={styles.previewHead}>
                  <h3 title={preview.entry.name}>{preview.entry.name}</h3>
                  {canDownload ? (
                    <button type="button" className={styles.buttonGhost} onClick={() => void download(preview.entry)}>
                      <Download size={15} /> Tải xuống
                    </button>
                  ) : null}
                  <button type="button" className={styles.iconButton} aria-label="Đóng" onClick={() => setPreview(undefined)}>
                    <X size={15} />
                  </button>
                </header>
                <div className={styles.previewBody}>
                  {preview.image ? <img src={preview.url} alt={preview.entry.name} /> : <iframe src={preview.url} title={preview.entry.name} />}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
