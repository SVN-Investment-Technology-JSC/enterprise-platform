'use client';

import {
  mailFrameDocument,
  type MailFlagAction,
  type MailFolder,
  type MailFolderMeta,
  type MailListFilter,
  type MailMessageDetail,
  type MailSearchScope,
  type MailSignature,
  type MailStatus,
  type MailTemplate,
} from '@enterprise-platform/contracts-mail';
import { FilePreviewDialog, SearchableSelect, authFetch, downloadFromUrl, toast, type PreviewFile } from '@enterprise-platform/shared-ui';
import { Menu, Search, SlidersHorizontal, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { mailApi } from './mail-api';
import { MailCompose, type ComposeJob } from './mail-compose';
import { MailDialog, buttonClass, inputClass, primaryClass } from './mail-dialog';
import { MailLinkDialog } from './mail-link-dialog';
import { MailContactsDialog } from './mail-contacts';
import { domainOf } from './mail-contacts-io';
import { MailQuickRuleDialog, subjectCore, type QuickRuleKind } from './mail-quick-rule';
import { MailFolderPane } from './mail-folder-pane';
import { MailListPane, rowKey, type MailRow } from './mail-list-pane';
import { ContextMenu, type MenuItem } from './mail-menu';
import { SHORTCUTS, accountMenu, folderMenu, listMenu, messageMenu, personMenu } from './mail-menus';
import { MailPager } from './mail-pager';
import { Resizer } from './mail-resizer';
import { useElementWidth } from './mail-hooks';
import styles from './mail.module.css';
import { splitMailAddresses } from '@enterprise-platform/contracts-mail';
import { FOLDER_WIDTH, LIST_WIDTH, clampColumns, forwardSeed, fullDate, isPreviewable, layoutMode, mergeNeed, mergePage, pageCount, replySeed, type ComposeSeed } from './mail-model';
import { orderQuickActions, savePrefs, type MailPrefs, type QuickId, type QuickStep } from './mail-prefs';
import { MailReader } from './mail-reader';
import { MailRibbon } from './mail-ribbon';
import type { FolderContextTarget } from './mail-folder-pane';

const SCOPES = [
  { value: 'all', label: 'Mọi trường' },
  { value: 'from', label: 'Người gửi' },
  { value: 'to', label: 'Người nhận' },
  { value: 'subject', label: 'Chủ đề' },
  { value: 'body', label: 'Nội dung' },
];
const SEARCH_ACCOUNTS = [
  { value: 'one', label: 'Hộp thư này' },
  { value: 'every', label: 'Tất cả hộp thư' },
];
const FILTERS: { id: MailListFilter | 'tome'; label: string; title: string }[] = [
  { id: 'all', label: 'Tất cả', title: 'Tất cả thư' },
  { id: 'unread', label: 'Chưa đọc', title: 'Thư chưa đọc' },
  { id: 'starred', label: 'Cờ', title: 'Thư gắn cờ' },
  { id: 'attachments', label: 'Đính kèm', title: 'Thư có đính kèm' },
  { id: 'tome', label: 'Gửi cho tôi', title: 'Thư gửi trực tiếp cho tôi' },
];
const POLL_MS = 60_000;
const UNDO_MS = 8_000;

interface Pending {
  readonly id: number;
  readonly job: ComposeJob;
  readonly started: number;
}

interface Composing {
  readonly id: number;
  readonly seed: ComposeSeed & { accountId: string };
}

function signatureHtml(signature: string): string {
  return signature.trim() ? `<p></p><div>-- </div>${signature}` : '';
}

/** Chữ ký mặc định của hộp thư cho thư mới hoặc thư trả lời/chuyển tiếp (chưa có chữ ký nhiều mẫu thì dùng chữ ký cũ của hộp). */
function defaultSignature(signatures: readonly MailSignature[] | undefined, legacy: string, kind: 'new' | 'reply'): string {
  const picked = (signatures ?? []).find((item) => (kind === 'new' ? item.defaultNew : item.defaultReply));
  return signatureHtml(picked ? picked.html : (signatures ?? []).length ? '' : legacy);
}

const pinnedFirst = (list: MailRow[]): MailRow[] => [...list.filter((row) => row.pinned), ...list.filter((row) => !row.pinned)];

export interface WorkspaceProps {
  readonly status: MailStatus;
  readonly onSettings: (tab?: 'ui' | 'account' | 'rules' | 'quick') => void;
  /** Số hộp thư đổi (ngắt kết nối): màn ngoài nạp lại trạng thái. */
  readonly onAccountsChanged: () => void;
  readonly onServerSettings: () => void;
  readonly prefs: MailPrefs;
  readonly onPrefs: (next: MailPrefs) => void;
}

/** Màn Mail chính: cột thư mục, danh sách thư, khung đọc, thanh lệnh, soạn thư nổi, thăm dò thư mới. */
export function MailWorkspace({ status, onSettings, onAccountsChanged, onServerSettings, prefs, onPrefs }: WorkspaceProps) {
  const accounts = status.accounts;
  const multi = accounts.length > 1;
  const rootRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(rootRef, 1200);
  const mode = layoutMode(width);
  const drawerMode = mode === 'compact' || mode === 'single';
  const [cols, setCols] = useState({ folder: prefs.folderWidth, list: prefs.listWidth });
  const listScroll = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[]; label: string } | null>(null);
  const [help, setHelp] = useState(false);
  const [folderInfo, setFolderInfo] = useState<MailFolder | null>(null);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [quickRule, setQuickRule] = useState<{ accountId: string; kind: QuickRuleKind; value: string; folder: string; preset?: string } | null>(null);
  const [moveNew, setMoveNew] = useState<{ rows: MailRow[]; name: string } | null>(null);
  const [folderMeta, setFolderMeta] = useState<Record<string, MailFolderMeta[] | undefined>>({});
  const [moveHint, setMoveHint] = useState<{ accountId: string; address: string; path: string; name: string } | null>(null);
  const defaultAccount = accounts.find((account) => account.isDefault) ?? accounts[0]!;
  const initialAccount = prefs.account === 'all' && multi ? 'all' : accounts.some((account) => account.id === prefs.account) ? prefs.account : defaultAccount.id;
  const [view, setView] = useState({ account: initialAccount, folder: prefs.folder });
  const [folders, setFolders] = useState<Record<string, MailFolder[] | undefined>>({});
  const [inboxUnseen, setInboxUnseen] = useState<Record<string, number | undefined>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set([initialAccount === 'all' ? defaultAccount.id : initialAccount]));
  const [rows, setRows] = useState<MailRow[]>([]);
  const [total, setTotal] = useState(0);
  const [approximate, setApproximate] = useState(false);
  const [pageMap, setPageMap] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [filter, setFilter] = useState<MailListFilter | 'tome'>('all');
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<MailSearchScope>('all');
  const [searchAll, setSearchAll] = useState(false);
  const [since, setSince] = useState('');
  const [before, setBefore] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<MailMessageDetail>();
  const [detailError, setDetailError] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const [showImages, setShowImages] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [composing, setComposing] = useState<Composing[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [signatures, setSignatures] = useState<Record<string, MailSignature[] | undefined>>({});
  const [templates, setTemplates] = useState<MailTemplate[]>([]);
  const [known, setKnown] = useState<ReadonlySet<string>>(new Set());
  const [focusTab, setFocusTab] = useState<'focused' | 'other'>('focused');
  const [linking, setLinking] = useState(false);
  const [previewing, setPreviewing] = useState<{ files: PreviewFile[]; index: number } | null>(null);
  const [folderDialog, setFolderDialog] = useState<{ accountId: string; action: 'create' | 'rename' | 'delete'; folder?: MailFolder; parent?: MailFolder } | null>(null);
  const [folderName, setFolderName] = useState('');
  const nextId = useRef(1);
  const anchor = useRef<string | null>(null);
  const lastPoll = useRef<{ uidNext: number; unseen: number } | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const timers = useRef(new Map<number, number>());

  const byId = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts]);
  const activeRow = rows.find((row) => rowKey(row) === activeKey);
  const activeAccount = activeRow ? byId.get(activeRow.accountId) : view.account === 'all' ? undefined : byId.get(view.account);
  const viewAccountId = view.account === 'all' ? defaultAccount.id : view.account;
  const viewFolders = folders[viewAccountId] ?? [];
  const suggestions = useMemo(() => {
    const seen = new Set<string>();
    for (const row of rows) {
      if (row.from) seen.add(row.from.address);
      for (const person of row.to) seen.add(person.address);
    }
    return [...seen].sort();
  }, [rows]);

  const updatePrefs = useCallback(
    (next: MailPrefs) => {
      onPrefs(next);
      savePrefs(next);
    },
    [onPrefs],
  );

  // ----- chữ ký, mẫu thư (tính năng mở rộng; tenant chưa cập nhật CSDL thì bỏ qua êm)
  const loadTemplates = useCallback(() => void mailApi.templates().then(setTemplates).catch(() => setTemplates([])), []);
  useEffect(() => {
    void mailApi
      .signatures()
      .then((list) => {
        const byAccount: Record<string, MailSignature[]> = {};
        for (const item of list) (byAccount[item.accountId] ??= []).push(item);
        setSignatures(byAccount);
      })
      .catch(() => setSignatures({}));
    loadTemplates();
  }, [loadTemplates]);

  // Tab Ưu tiên/Khác: địa chỉ mình đã từng gửi thư tới.
  useEffect(() => {
    if (!prefs.focused) return;
    void Promise.all(accounts.map((account) => mailApi.known(account.id).catch(() => [] as string[]))).then((lists) => setKnown(new Set(lists.flat().map((item) => item.toLowerCase()))));
  }, [accounts, prefs.focused]);

  // ----- nạp thư mục và huy hiệu
  const loadFolders = useCallback(async (accountId: string) => {
    try {
      const list = await mailApi.folders(accountId);
      setFolders((current) => ({ ...current, [accountId]: list }));
      void mailApi.folderMeta(accountId).then((items) => setFolderMeta((current) => ({ ...current, [accountId]: items }))).catch(() => undefined);
      const inbox = list.find((folder) => folder.role === 'inbox');
      if (inbox) setInboxUnseen((current) => ({ ...current, [accountId]: inbox.unseen }));
    } catch (error) {
      if (!(error instanceof Error && /Thử lại sau/.test(error.message))) setListError(error instanceof Error ? error.message : 'Không tải được thư mục.');
    }
  }, []);

  useEffect(() => {
    void loadFolders(viewAccountId);
  }, [loadFolders, viewAccountId]);

  useEffect(() => {
    for (const id of expanded) if (!folders[id]) void loadFolders(id);
  }, [expanded, folders, loadFolders]);

  // ----- nạp danh sách thư (phân trang đầy đủ; mỗi chế độ xem nhớ trang đang đứng)
  const pageSize = prefs.pageSize;
  const everywhere = view.account === 'all' || (searchAll && q.trim() !== '');
  const viewKey = JSON.stringify([view.account, view.folder, filter, q.trim(), scope, searchAll, since, before]);
  const page = pageMap[viewKey] ?? 1;
  const setPage = useCallback(
    (next: number) => {
      setPageMap((current) => {
        const copy = { ...current };
        if (next <= 1) delete copy[viewKey];
        else copy[viewKey] = next;
        return copy;
      });
      setSelected(new Set());
      if (listScroll.current) listScroll.current.scrollTop = 0;
    },
    [viewKey],
  );

  const fetchRows = useCallback(
    async (pageNumber: number): Promise<{ rows: MailRow[]; total: number; approximate: boolean }> => {
      const to = filter === 'tome' ? (byId.get(viewAccountId)?.email ?? '') : q.trim();
      const effectiveScope: MailSearchScope = filter === 'tome' ? 'to' : scope;
      const base = { folder: view.folder, filter: filter === 'tome' ? ('all' as const) : filter, q: to, scope: effectiveScope, since: since || undefined, before: before || undefined, preview: prefs.preview ? (1 as const) : undefined };
      if (everywhere) {
        // Gộp nhiều hộp theo thời gian: mỗi hộp phải tải đủ `trang x cỡ trang` thư mới nhất của nó, rồi mới cắt đúng trang gộp.
        const need = mergeNeed(pageNumber, pageSize);
        const chunk = Math.min(100, need);
        const chunks = Math.ceil(need / chunk);
        const parts = await Promise.all(
          accounts.map(async (account) => {
            try {
              const results = await Promise.all(
                Array.from({ length: chunks }, (_, index) => mailApi.list({ ...base, account: account.id, folder: view.account === 'all' ? 'INBOX' : view.folder, page: index + 1, pageSize: chunk })),
              );
              return { account, results };
            } catch {
              return undefined;
            }
          }),
        );
        const lists = parts.map((part) => (part ? part.results.flatMap((result) => result.items.map((item) => ({ ...item, accountId: part.account.id }))) : []));
        return {
          rows: mergePage(lists, pageNumber, pageSize),
          total: parts.reduce((sum, part) => sum + (part?.results[0]?.total ?? 0), 0),
          approximate: parts.some((part) => part?.results.some((result) => result.approximate)),
        };
      }
      const result = await mailApi.list({ ...base, account: viewAccountId, page: pageNumber, pageSize });
      return { rows: pinnedFirst(result.items.map((item) => ({ ...item, accountId: result.accountId }))), total: result.total, approximate: result.approximate === true };
    },
    [accounts, before, byId, everywhere, filter, pageSize, prefs.preview, q, scope, since, view.account, view.folder, viewAccountId],
  );

  const reload = useCallback(async () => {
    setLoading(true);
    setListError('');
    try {
      const result = await fetchRows(page);
      const last = pageCount(result.total, pageSize);
      if (page > last) {
        // Trang đang đứng không còn (xoá/chuyển bớt thư): lùi về trang cuối.
        setPage(last);
        return;
      }
      setRows(result.rows);
      setTotal(result.total);
      setApproximate(result.approximate);
    } catch (error) {
      setListError(error instanceof Error ? error.message : 'Không tải được danh sách thư.');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [fetchRows, page, pageSize, setPage]);

  useEffect(() => {
    const handle = window.setTimeout(() => void reload(), q ? 350 : 0);
    return () => window.clearTimeout(handle);
  }, [reload, q]);

  // ----- thăm dò thư mới (chỉ khi đang mở trang), hộp thư đang xem mỗi 60 giây, hộp thư khác chậm hơn
  useEffect(() => {
    lastPoll.current = null;
    let cancelled = false;
    const tick = async (accountId: string, folder: string, isView: boolean) => {
      if (document.visibilityState !== 'visible') return;
      try {
        const result = await mailApi.poll(accountId, folder);
        if (cancelled) return;
        if (folder === 'INBOX') setInboxUnseen((current) => ({ ...current, [accountId]: result.unseen }));
        if (!isView) return;
        const previous = lastPoll.current;
        lastPoll.current = { uidNext: result.uidNext, unseen: result.unseen };
        if (previous && (previous.uidNext !== result.uidNext || previous.unseen !== result.unseen)) {
          if (result.uidNext > previous.uidNext) {
            // Đang mở Mail thì worker không quét hộp thư này: chạy luật cho đúng các thư mới (UID từ mốc trước) rồi tải lại.
            await mailApi.runRules(accountId, folder, previous.uidNext).catch(() => undefined);
            const label = byId.get(accountId)?.email ?? '';
            toast.info(`Có thư mới${multi ? ` ở ${label}` : ''}.`);
            if (prefs.sound) playChime();
          }
          void reload();
          void loadFolders(accountId);
        }
      } catch {
        /* lỗi thăm dò không làm phiền người dùng; lần sau thử lại */
      }
    };
    const run = () => {
      if (view.account !== 'all') void tick(view.account, view.folder, true);
    };
    const first = window.setTimeout(run, 2_000);
    const timer = window.setInterval(run, POLL_MS);
    const slow = window.setInterval(() => {
      for (const account of accounts) if (account.id !== view.account && account.notify && account.status === 'ok') void tick(account.id, 'INBOX', false);
    }, 5 * POLL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
      window.clearInterval(slow);
    };
  }, [accounts, byId, loadFolders, multi, prefs.sound, reload, view.account, view.folder]);

  // ----- mở thư
  const open = useCallback(
    async (row: MailRow, images = false) => {
      setActiveKey(rowKey(row));
      setDetailLoading(true);
      setDetailError('');
      setShowImages(images);
      try {
        const message = await mailApi.read(row.accountId, row.folder, row.uid, { images });
        setDetail(message);
        if (!row.seen) {
          setRows((current) => current.map((item) => (rowKey(item) === rowKey(row) ? { ...item, seen: true } : item)));
          setInboxUnseen((current) => ({ ...current, [row.accountId]: Math.max(0, (current[row.accountId] ?? 1) - (row.folder === 'INBOX' ? 1 : 0)) }));
        }
      } catch (error) {
        setDetail(undefined);
        setDetailError(error instanceof Error ? error.message : 'Không mở được thư.');
      } finally {
        setDetailLoading(false);
      }
    },
    [],
  );

  const onOpen = (row: MailRow, event: { ctrl: boolean; shift: boolean }) => {
    const key = rowKey(row);
    if (event.shift && anchor.current) {
      const a = rows.findIndex((item) => rowKey(item) === anchor.current);
      const b = rows.findIndex((item) => item === row);
      const [from, to] = a < b ? [a, b] : [b, a];
      setSelected(new Set(rows.slice(from, to + 1).map(rowKey)));
      return;
    }
    anchor.current = key;
    if (event.ctrl) {
      setSelected((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      return;
    }
    setSelected(new Set([key]));
    void open(row);
  };

  const toggleSelect = (row: MailRow) => {
    const key = rowKey(row);
    anchor.current = key;
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const targets = useCallback((): MailRow[] => {
    const chosen = rows.filter((row) => selected.has(rowKey(row)));
    return chosen.length ? chosen : activeRow ? [activeRow] : [];
  }, [activeRow, rows, selected]);

  // ----- thao tác trên thư (gom theo hộp thư + thư mục)
  const groups = (list: MailRow[]) => {
    const map = new Map<string, { accountId: string; folder: string; uids: number[] }>();
    for (const row of list) {
      const key = `${row.accountId}\u0001${row.folder}`;
      const group = map.get(key) ?? { accountId: row.accountId, folder: row.folder, uids: [] };
      group.uids.push(row.uid);
      map.set(key, group);
    }
    return [...map.values()];
  };

  const removeRows = (list: MailRow[]) => {
    const keys = new Set(list.map(rowKey));
    setRows((current) => current.filter((row) => !keys.has(rowKey(row))));
    setTotal((current) => Math.max(0, current - list.length));
    setSelected(new Set());
    if (activeKey && keys.has(activeKey)) {
      setActiveKey(null);
      setDetail(undefined);
    }
  };

  const moveTo = async (list: MailRow[], role: 'trash' | 'archive' | 'junk' | string) => {
    if (!list.length) return;
    try {
      for (const group of groups(list)) {
        const available = folders[group.accountId] ?? (await mailApi.folders(group.accountId));
        const target = role === 'trash' ? undefined : (available.find((folder) => folder.role === role)?.path ?? (available.some((folder) => folder.path === role) ? role : null));
        if (target === null) {
          toast.error(role === 'archive' ? 'Hộp thư chưa có thư mục Lưu trữ.' : role === 'junk' ? 'Hộp thư chưa có thư mục Thư rác.' : 'Không tìm thấy thư mục đích.');
          continue;
        }
        await mailApi.move(group.accountId, group.folder, group.uids, target);
        removeRows(list.filter((row) => row.accountId === group.accountId && row.folder === group.folder));
        void loadFolders(group.accountId);
        if (target && role !== 'trash' && role !== 'archive' && role !== 'junk') trackManualMove(list.filter((row) => row.accountId === group.accountId && row.folder === group.folder), target, available);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không chuyển được thư.');
    }
  };

  // Gợi ý luật: chuyển tay hai thư cùng người gửi vào cùng một thư mục thì hỏi có chuyển các thư tương tự không (đếm theo trình duyệt).
  const trackManualMove = (moved: MailRow[], path: string, available: readonly MailFolder[]) => {
    if (!prefs.suggestRule) return;
    try {
      const key = 'ep-mail-move-counts';
      const counts = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, number>;
      for (const row of moved) {
        const address = row.from?.address.toLowerCase();
        if (!address) continue;
        const id = `${row.accountId}|${address}|${path}`;
        counts[id] = (counts[id] ?? 0) + 1;
        if (counts[id] === 2) setMoveHint({ accountId: row.accountId, address, path, name: available.find((folder) => folder.path === path)?.name ?? path });
      }
      const keys = Object.keys(counts);
      if (keys.length > 200) for (const old of keys.slice(0, keys.length - 200)) delete counts[old];
      localStorage.setItem(key, JSON.stringify(counts));
    } catch {
      /* không ghi được bộ đếm thì thôi, không gợi ý */
    }
  };

  const saveMeta = async (accountId: string, path: string, patch: { color?: string; favorite?: boolean }) => {
    const current = (folderMeta[accountId] ?? []).find((item) => item.path === path) ?? { path, color: '', favorite: false };
    const next: MailFolderMeta = { path, color: patch.color ?? current.color, favorite: patch.favorite ?? current.favorite };
    setFolderMeta((state) => ({ ...state, [accountId]: [...(state[accountId] ?? []).filter((item) => item.path !== path), ...(next.color || next.favorite ? [next] : [])] }));
    try {
      await mailApi.saveFolderMeta(accountId, next);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không lưu được.');
      void loadFolders(accountId);
    }
  };

  const moveToNewFolder = async () => {
    if (!moveNew || !moveNew.name.trim()) return;
    const first = moveNew.rows[0];
    if (!first) return;
    const name = moveNew.name.trim();
    try {
      await mailApi.createFolder(first.accountId, name);
      const fresh = await mailApi.folders(first.accountId);
      setFolders((current) => ({ ...current, [first.accountId]: fresh }));
      const created = fresh.find((folder) => folder.name === name) ?? fresh.find((folder) => folder.path.endsWith(`${folder.delimiter}${name}`) || folder.path === name);
      if (!created) return void toast.error('Đã tạo thư mục nhưng chưa thấy trên máy chủ. Thử lại sau giây lát.');
      const list = moveNew.rows;
      setMoveNew(null);
      await moveTo(list, created.path);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không tạo được thư mục.');
    }
  };

  const setFlag = async (list: MailRow[], action: MailFlagAction) => {
    if (!list.length) return;
    try {
      for (const group of groups(list)) await mailApi.flag(group.accountId, group.folder, group.uids, action);
      const keys = new Set(list.map(rowKey));
      setRows((current) =>
        current.map((row) =>
          keys.has(rowKey(row)) ? { ...row, ...(action === 'seen' ? { seen: true } : action === 'unseen' ? { seen: false } : action === 'flag' ? { flagged: true } : { flagged: false }) } : row,
        ),
      );
      if (action === 'seen' || action === 'unseen') for (const id of new Set(list.map((row) => row.accountId))) void loadFolders(id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không đánh dấu được.');
    }
  };

  const setCategory = async (list: MailRow[], category: number) => {
    if (!list.length) return;
    const on = !list.every((row) => row.categories.includes(category));
    try {
      for (const group of groups(list)) await mailApi.category(group.accountId, group.folder, group.uids, category, on);
      const keys = new Set(list.map(rowKey));
      setRows((current) =>
        current.map((row) =>
          keys.has(rowKey(row)) ? { ...row, categories: on ? [...new Set([...row.categories, category])].sort() : row.categories.filter((id) => id !== category) } : row,
        ),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không gắn được danh mục.');
    }
  };

  const openFolderAction = (accountId: string, action: 'create' | 'rename' | 'delete', folder?: MailFolder, parent?: MailFolder) => {
    setFolderName(action === 'rename' ? (folder?.name ?? '') : '');
    setFolderDialog({ accountId, action, ...(folder ? { folder } : {}), ...(parent ? { parent } : {}) });
  };

  const runFolderAction = async () => {
    if (!folderDialog) return;
    const { accountId, action, folder } = folderDialog;
    const name = folderName.trim();
    try {
      if (action === 'create') {
        if (!name) return;
        await mailApi.createFolder(accountId, folderDialog.parent ? `${folderDialog.parent.path}${folderDialog.parent.delimiter || '/'}${name}` : name);
      } else if (action === 'rename' && folder) {
        if (!name) return;
        // Giữ nguyên phần cha (nếu có) của đường dẫn cũ, chỉ đổi tên cuối.
        const delimiter = folder.delimiter || '/';
        const parent = folder.path.includes(delimiter) ? folder.path.slice(0, folder.path.lastIndexOf(delimiter) + delimiter.length) : '';
        const target = `${parent}${name}`;
        // Tên không đổi (bấm OK khi chưa sửa): chỉ đóng hộp thoại.
        if (target === folder.path) {
          setFolderDialog(null);
          return;
        }
        await mailApi.renameFolder(accountId, folder.path, target);
      } else if (action === 'delete' && folder) {
        await mailApi.deleteFolder(accountId, folder.path);
        if (view.account === accountId && view.folder === folder.path) select(accountId, 'INBOX');
      }
      setFolderDialog(null);
      void loadFolders(accountId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không thực hiện được.');
    }
  };

  const onDropMessages = (accountId: string, target: string, payload: string) => {
    try {
      const dropped = (JSON.parse(payload) as { accountId: string; folder: string; uid: number }[]).filter((item) => item.accountId === accountId);
      if (!dropped.length) return void toast.error('Chỉ chuyển được thư trong cùng một hộp thư.');
      const list = rows.filter((row) => dropped.some((item) => item.accountId === row.accountId && item.folder === row.folder && item.uid === row.uid));
      void moveTo(list, target);
    } catch {
      /* dữ liệu kéo không hợp lệ: bỏ qua */
    }
  };

  // ----- ghim, chặn người gửi, gắn hồ sơ
  const setPin = async (list: MailRow[]) => {
    if (!list.length) return;
    const on = !list.every((row) => row.pinned);
    try {
      for (const group of groups(list)) await mailApi.pin(group.accountId, group.folder, group.uids, on);
      const keys = new Set(list.map(rowKey));
      setRows((current) => pinnedFirst(current.map((row) => (keys.has(rowKey(row)) ? { ...row, pinned: on } : row))));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không ghim được.');
    }
  };

  const blockSender = async (list: MailRow[]) => {
    const row = list[0];
    if (!row?.from) return;
    if (!window.confirm(`Chặn ${row.from.address}? Thư của người này sẽ tự vào Thư rác (luật chạy khi hệ thống quét thư mới).`)) return;
    try {
      await mailApi.blockSender(row.accountId, row.from.address);
      await mailApi.runRules(row.accountId, row.folder).catch(() => undefined);
      toast.success('Đã chặn người gửi.');
      void reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không chặn được.');
    }
  };

  // ----- thao tác thư mục (menu chuột phải)
  const markAllRead = async (accountId: string, folder: string) => {
    try {
      for (let round = 0; round < 20; round++) {
        const result = await mailApi.list({ account: accountId, folder, filter: 'unread', page: 1, pageSize: 100 });
        if (!result.items.length) break;
        await mailApi.flag(accountId, folder, result.items.map((item) => item.uid), 'seen');
      }
      toast.success('Đã đánh dấu tất cả là đã đọc.');
      void loadFolders(accountId);
      if (view.account === accountId && view.folder === folder) void reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không đánh dấu được.');
    }
  };

  const emptyFolder = async (accountId: string, folder: MailFolder) => {
    if (!window.confirm(`Làm trống ${folder.name}? ${folder.role === 'trash' ? 'Thư bị xoá hẳn, không khôi phục được.' : 'Thư được chuyển vào Thùng rác.'}`)) return;
    try {
      for (let round = 0; round < 50; round++) {
        const result = await mailApi.list({ account: accountId, folder: folder.path, page: 1, pageSize: 100 });
        if (!result.items.length) break;
        await mailApi.move(accountId, folder.path, result.items.map((item) => item.uid));
      }
      toast.success(`Đã làm trống ${folder.name}.`);
      void loadFolders(accountId);
      if (view.account === accountId && view.folder === folder.path) void reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không làm trống được.');
    }
  };

  const disconnectAccount = async (accountId: string) => {
    const account = byId.get(accountId);
    if (!window.confirm(`Ngắt kết nối ${account?.email ?? 'hộp thư này'}? Mật khẩu đã lưu bị xoá; thư vẫn nằm trên máy chủ mail.`)) return;
    try {
      await mailApi.disconnect(accountId);
      onAccountsChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không ngắt kết nối được.');
    }
  };

  const openFolderMenu = (target: FolderContextTarget, x: number, y: number) => {
    if (target.kind === 'all') {
      setMenu({ x, y, label: 'Tất cả hộp thư đến', items: [{ id: 'refresh', label: 'Làm mới', onClick: () => void reload() }, { id: 'settings', label: 'Cài đặt Mail', onClick: () => onSettings() }] });
    } else if (target.kind === 'account') {
      const open = expanded.has(target.accountId) || accounts.length === 1;
      setMenu({
        x,
        y,
        label: 'Hộp thư',
        items: accountMenu(open, {
          refresh: () => void loadFolders(target.accountId),
          toggle: () => setExpanded((current) => { const next = new Set(current); if (next.has(target.accountId)) next.delete(target.accountId); else next.add(target.accountId); return next; }),
          settings: () => onSettings('account'),
          disconnect: () => void disconnectAccount(target.accountId),
        }),
      });
    } else {
      const { accountId, folder } = target;
      setMenu({
        x,
        y,
        label: 'Thư mục',
        items: folderMenu(folder, {
          markAllRead: () => void markAllRead(accountId, folder.path),
          refresh: () => void loadFolders(accountId),
          create: () => openFolderAction(accountId, 'create', undefined, folder),
          rename: () => openFolderAction(accountId, 'rename', folder),
          remove: () => openFolderAction(accountId, 'delete', folder),
          empty: () => void emptyFolder(accountId, folder),
          properties: () => setFolderInfo(folder),
          favorite: (on) => void saveMeta(accountId, folder.path, { favorite: on }),
          color: (hex) => void saveMeta(accountId, folder.path, { color: hex }),
        }, (folderMeta[accountId] ?? []).find((item) => item.path === folder.path) ?? { favorite: false, color: '' }),
      });
    }
  };

  // ----- bước nhanh
  const runQuickStep = async (step: QuickStep, list: MailRow[]) => {
    if (!list.length) return;
    let moved = false;
    for (const action of orderQuickActions(step.actions)) {
      if (moved) break;
      if (action.kind === 'flag') await setFlag(list, 'flag');
      else if (action.kind === 'seen') await setFlag(list, 'seen');
      else if (action.kind === 'category') {
        if (!list.every((row) => row.categories.includes(action.id))) await setCategory(list, action.id);
      } else if (action.kind === 'forward') forward(list[0], action.to);
      else {
        moved = true;
        await moveTo(list, action.kind === 'move' ? action.path : action.kind === 'archive' ? 'archive' : 'trash');
      }
    }
    toast.success(`Đã chạy bước nhanh "${step.name}".`);
  };

  const doQuick = (row: MailRow, id: QuickId) => {
    if (id === 'delete') void moveTo([row], 'trash');
    else if (id === 'archive') void moveTo([row], 'archive');
    else if (id === 'flag') void setFlag([row], row.flagged ? 'unflag' : 'flag');
    else if (id === 'seen') void setFlag([row], row.seen ? 'unseen' : 'seen');
    else void setPin([row]);
  };

  const openMessageMenu = (row: MailRow, x: number, y: number) => {
    const inSelection = selected.has(rowKey(row));
    const list = inSelection ? rows.filter((item) => selected.has(rowKey(item))) : [row];
    if (!inSelection) setSelected(new Set([rowKey(row)]));
    const accountFolders = folders[row.accountId] ?? [];
    const role = accountFolders.find((folder) => folder.path === row.folder)?.role ?? '';
    const one = list.length === 1 ? row : undefined;
    setMenu({
      x,
      y,
      label: 'Thư',
      items: messageMenu(list, accountFolders, role, prefs.quickSteps, {
        reply: (all) => reply(all, one),
        forward: () => forward(one),
        seen: (on) => void setFlag(list, on ? 'seen' : 'unseen'),
        flag: (on) => void setFlag(list, on ? 'flag' : 'unflag'),
        pin: () => void setPin(list),
        category: (id) => void setCategory(list, id),
        move: (path) => void moveTo(list, path),
        archive: () => void moveTo(list, 'archive'),
        remove: () => void moveTo(list, 'trash'),
        junk: (isJunk) => void moveTo(list, isJunk ? 'junk' : accountFolders.find((folder) => folder.role === 'inbox')?.path ?? 'INBOX'),
        block: () => void blockSender(list),
        rule: (kind) => row.from && setQuickRule({ accountId: row.accountId, kind, value: kind === 'sender' ? row.from.address : kind === 'domain' ? domainOf(row.from.address) : subjectCore(row.subject), folder: row.folder }),
        newFolderMove: () => setMoveNew({ rows: list, name: '' }),
        addContact: () => row.from && void addToContacts(row.from.name, row.from.address),
        link: () => {
          void open(row);
          setLinking(true);
        },
        print: () => {
          void open(row);
          window.setTimeout(print, 400);
        },
        download: () => downloadFromUrl(mailApi.rawUrl(row.accountId, row.folder, row.uid), `thu-${row.uid}.eml`),
        openWindow: () => window.open(`/mail?account=${encodeURIComponent(row.accountId)}&folder=${encodeURIComponent(row.folder)}&uid=${row.uid}`, '_blank', 'noopener'),
        quickStep: (step) => void runQuickStep(step, list),
      }),
    });
  };

  const addToContacts = async (name: string, address: string) => {
    try {
      const result = await mailApi.importContacts([{ name: name.trim() || address, emails: [address] }]);
      toast.success(result.created ? 'Đã thêm vào danh bạ.' : 'Liên hệ đã có trong danh bạ.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không thêm được vào danh bạ.');
    }
  };

  const openPersonMenu = (address: string, x: number, y: number) =>
    setMenu({
      x,
      y,
      label: address,
      items: personMenu({
        copy: () => {
          void navigator.clipboard?.writeText(address).then(() => toast.success('Đã sao chép địa chỉ.'), () => toast.error('Không sao chép được.'));
        },
        compose: () => openCompose({ to: [address], cc: [], subject: '', html: '' }),
        addContact: () => void addToContacts('', address),
        block: () => {
          const row = activeRow;
          if (row) void blockSender([{ ...row, from: { name: '', address } }]);
        },
      }),
    });

  // ----- soạn thư
  const openCompose = useCallback(
    (seed: ComposeSeed, accountId?: string) => {
      setComposing((current) => {
        if (current.length >= 3) {
          toast.error('Đang mở tối đa 3 thư. Gửi hoặc đóng bớt trước.');
          return current;
        }
        const id = accountId ?? (view.account === 'all' ? defaultAccount.id : view.account);
        return [...current, { id: nextId.current++, seed: { ...seed, accountId: id } }];
      });
    },
    [defaultAccount.id, view.account],
  );

  const newMail = () => {
    const account = byId.get(view.account === 'all' ? defaultAccount.id : view.account) ?? defaultAccount;
    openCompose({ to: [], cc: [], subject: '', html: defaultSignature(signatures[account.id], account.signature, 'new') }, account.id);
  };

  const withDetail = async (action: (message: MailMessageDetail, accountId: string) => void, given?: MailRow) => {
    const row = given ?? activeRow ?? targets()[0];
    if (!row) return;
    try {
      const message = detail && activeKey === rowKey(row) ? detail : await mailApi.read(row.accountId, row.folder, row.uid, { peek: true });
      action(message, row.accountId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không mở được thư.');
    }
  };

  const reply = (all: boolean, row?: MailRow) =>
    void withDetail((message, accountId) => {
      const account = byId.get(accountId)!;
      openCompose(replySeed(message, account.email, all, defaultSignature(signatures[accountId], account.signature, 'reply')), accountId);
    }, row);
  const forward = (row?: MailRow, to?: string) =>
    void withDetail((message, accountId) => {
      const account = byId.get(accountId)!;
      const seed = forwardSeed(message, defaultSignature(signatures[accountId], account.signature, 'reply'));
      openCompose(to ? { ...seed, to: splitMailAddresses(to) } : seed, accountId);
    }, row);

  const print = () =>
    void withDetail((message) => {
      const frame = window.open('', '_blank');
      if (!frame) return void toast.error('Trình duyệt chặn cửa sổ in. Cho phép cửa sổ bật lên rồi thử lại.');
      const body = message.html || `<pre>${message.text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`;
      const head = `<h2>${message.subject.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</h2><p>Từ: ${(message.from?.address ?? '').replace(/</g, '&lt;')}<br>Ngày: ${message.date ?? ''}</p><hr>`;
      frame.document.open();
      frame.document.write(mailFrameDocument(head + body, showImages));
      frame.document.close();
      frame.focus();
      frame.print();
    });

  const download = () =>
    void withDetail((message, accountId) => downloadFromUrl(mailApi.rawUrl(accountId, message.folder, message.uid), `thu-${message.uid}.eml`));

  // ----- gửi có hoàn tác
  const clearPending = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) window.clearTimeout(timer);
    timers.current.delete(id);
    setPending((current) => current.filter((item) => item.id !== id));
  }, []);

  const queueSend = (composeId: number, job: ComposeJob) => {
    setComposing((current) => current.filter((item) => item.id !== composeId));
    const id = nextId.current++;
    setPending((current) => [...current, { id, job, started: Date.now() }]);
    timers.current.set(
      id,
      window.setTimeout(async () => {
        clearPending(id);
        try {
          const result = await mailApi.send(job.payload, job.files);
          toast.success('Đã gửi thư.');
          void loadFolders(result.accountId);
        } catch (error) {
          toast.error(error instanceof Error ? error.message : 'Không gửi được thư.');
          openCompose(job.seed, job.payload.accountId);
        }
      }, UNDO_MS),
    );
  };

  const undoSend = (item: Pending) => {
    clearPending(item.id);
    openCompose(item.job.seed, item.job.payload.accountId);
  };

  useEffect(() => {
    const store = timers.current;
    return () => store.forEach((timer) => window.clearTimeout(timer));
  }, []);

  // ----- liên kết sâu: /mail?account=&folder=&uid= mở đúng thư (từ thông báo), /mail?compose=<địa chỉ>&subject= mở soạn thư (từ hồ sơ khách hàng)
  const deepLinked = useRef(false);
  useEffect(() => {
    if (deepLinked.current) return;
    deepLinked.current = true;
    const params = new URLSearchParams(window.location.search);
    const accountParam = params.get('account');
    const accountId = accounts.find((account) => account.id === accountParam)?.id ?? defaultAccount.id;
    const compose = params.get('compose');
    if (compose) {
      const account = byId.get(accountId) ?? defaultAccount;
      openCompose({ to: compose === 'new' ? [] : splitMailAddresses(compose), cc: [], subject: params.get('subject') ?? '', html: defaultSignature(signatures[account.id], account.signature, 'new') }, account.id);
    }
    const uid = Number(params.get('uid'));
    if (Number.isInteger(uid) && uid > 0) {
      const folder = params.get('folder') || 'INBOX';
      setView({ account: accountId, folder });
      void open({ accountId, uid, folder, subject: '', from: null, to: [], date: null, seen: true, flagged: false, answered: false, draft: false, hasAttachments: false, categories: [], pinned: false, size: 0 });
    }
  }, [accounts, byId, defaultAccount, open, openCompose, signatures]);

  // ----- phím tắt (không kích hoạt khi đang gõ hoặc đang mở hộp thoại/cửa sổ soạn)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && typeof target.closest === 'function' && target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]')) return;
      if (event.altKey) return;
      const index = rows.findIndex((row) => rowKey(row) === activeKey);
      const key = event.key;
      if (event.ctrlKey || event.metaKey) {
        const lower = key.toLowerCase();
        if (lower === 'a') {
          event.preventDefault();
          setSelected(new Set(rows.map(rowKey)));
        } else if (lower === 'r') {
          event.preventDefault();
          reply(event.shiftKey);
        } else if (lower === 'f' && !event.shiftKey) {
          event.preventDefault();
          forward();
        } else if (lower === 'n') {
          event.preventDefault();
          newMail();
        }
        return;
      }
      if (key === 'ArrowDown' || key === 'j') {
        const next = rows[index + 1];
        if (next) {
          event.preventDefault();
          setSelected(new Set([rowKey(next)]));
          void open(next);
        }
      } else if (key === 'ArrowUp' || key === 'k') {
        const previous = rows[index - 1];
        if (previous) {
          event.preventDefault();
          setSelected(new Set([rowKey(previous)]));
          void open(previous);
        }
      } else if (key === 'Delete' || key === 'Backspace' || key === '#') {
        event.preventDefault();
        void moveTo(targets(), 'trash');
      } else if (key === 'n' || key === 'c') {
        event.preventDefault();
        newMail();
      } else if (key === 'r') reply(false);
      else if (key === 'R') reply(true);
      else if (key === 'q') void setFlag(targets(), 'seen');
      else if (key === 'u') void setFlag(targets(), 'unseen');
      else if (key === 'f' || key === 's' || key === 'Insert') void setFlag(targets(), targets().every((row) => row.flagged) ? 'unflag' : 'flag');
      else if (key === 'e') void moveTo(targets(), 'archive');
      else if (key === '?') setHelp(true);
      else if (key === '/') {
        event.preventDefault();
        searchInput.current?.focus();
      } else if (key === 'Escape' && (mode === 'single' || mode === 'compact')) setActiveKey(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const select = (account: string, folder: string) => {
    setView({ account, folder });
    updatePrefs({ ...prefs, account, folder });
    setActiveKey(null);
    setDetail(undefined);
    setDrawer(false);
    setSelected(new Set());
    setQ('');
    setFilter('all');
  };

  const focusedMode = prefs.focused && view.folder === 'INBOX' && !q.trim() && filter === 'all';
  const isFocused = (row: MailRow) => row.pinned || row.flagged || row.answered || row.categories.length > 0 || (row.from ? known.has(row.from.address.toLowerCase()) : false);
  const visibleRows = focusedMode ? rows.filter((row) => (focusTab === 'focused') === isFocused(row)) : rows;
  const chosen = targets();
  const readerOpen = activeKey !== null;

  // Cách xếp khung đọc theo bề rộng thật: rộng = cột phải (hoặc dưới theo cài đặt); vừa/hẹp = nằm dưới danh sách và chỉ hiện khi đã chọn thư;
  // một cột (<600px) = danh sách HOẶC thư, có nút Quay lại.
  const paneOff = prefs.readingPane === 'off';
  const placement: 'side' | 'below' | 'list' | 'reader' =
    mode === 'single' ? (readerOpen ? 'reader' : 'list') : paneOff ? 'list' : mode === 'wide' && prefs.readingPane === 'right' ? 'side' : readerOpen || mode === 'wide' ? 'below' : 'list';
  const columns = clampColumns(width, cols.folder, cols.list);
  const folderWidth = mode === 'wide' || mode === 'medium' ? columns.folder : FOLDER_WIDTH.default;

  const dragFolder = (clientX: number) => {
    const left = rootRef.current?.getBoundingClientRect().left ?? 0;
    setCols((current) => ({ ...current, folder: clientX - left }));
  };
  const dragList = (clientX: number) => {
    const left = rootRef.current?.getBoundingClientRect().left ?? 0;
    setCols((current) => ({ ...current, list: clientX - left - columns.folder }));
  };
  const commitCols = () => updatePrefs({ ...prefs, folderWidth: Math.round(columns.folder), listWidth: Math.round(columns.list) });

  const listColumn = (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-white">
      <div className="shrink-0 space-y-1 border-b border-slate-200 p-2">
        <div className="flex items-center gap-1.5">
          {drawerMode ? (
            <button type="button" aria-label="Thư mục" title="Thư mục" className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded hover:bg-slate-100" onClick={() => setDrawer(true)}>
              <Menu size={16} />
            </button>
          ) : null}
          <div className="relative min-w-0 flex-1">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-2.5 text-slate-400" />
            <input
              ref={searchInput}
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="Tìm thư (phím /)"
              aria-label="Tìm thư"
              className="h-8 w-full min-w-0 rounded border border-slate-300 bg-white pl-8 pr-7 text-[13px] outline-none focus:border-blue-500"
            />
            {q ? (
              <button type="button" aria-label="Xoá tìm kiếm" className="absolute right-1.5 top-1.5 cursor-pointer text-slate-400 hover:text-slate-700" onClick={() => setQ('')}>
                <X size={14} />
              </button>
            ) : null}
          </div>
          <button type="button" title="Bộ lọc nâng cao" aria-label="Bộ lọc nâng cao" className={`grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded ${advanced ? 'bg-slate-200' : 'hover:bg-slate-100'}`} aria-pressed={advanced} onClick={() => setAdvanced((value) => !value)}>
            <SlidersHorizontal size={15} />
          </button>
        </div>
        {advanced ? (
          <div className="grid grid-cols-2 gap-1.5">
            <SearchableSelect options={SCOPES} value={scope} searchInDropdown hideDropdownSearch height={30} onChange={(value) => setScope(value as MailSearchScope)} />
            {multi ? (
              <SearchableSelect options={SEARCH_ACCOUNTS} value={searchAll ? 'every' : 'one'} searchInDropdown hideDropdownSearch height={30} onChange={(value) => setSearchAll(value === 'every')} />
            ) : (
              <span />
            )}
            <label className="flex min-w-0 items-center gap-1 text-[12px] text-slate-600">
              <span className="shrink-0">Từ</span>
              <input type="date" value={since} onChange={(event) => setSince(event.target.value)} className="h-7 min-w-0 flex-1 rounded border border-slate-300 px-1 text-[12px]" />
            </label>
            <label className="flex min-w-0 items-center gap-1 text-[12px] text-slate-600">
              <span className="shrink-0">Đến</span>
              <input type="date" value={before} onChange={(event) => setBefore(event.target.value)} className="h-7 min-w-0 flex-1 rounded border border-slate-300 px-1 text-[12px]" />
            </label>
          </div>
        ) : null}
        {focusedMode ? (
          <div role="tablist" aria-label="Hộp thư đến" className="flex gap-3 border-b border-slate-200 text-[13px]">
            {(['focused', 'other'] as const).map((tab) => (
              <button key={tab} type="button" role="tab" aria-selected={focusTab === tab} className={`-mb-px cursor-pointer border-b-2 px-1 pb-1 ${focusTab === tab ? 'border-blue-600 font-semibold text-slate-900' : 'border-transparent text-slate-500'}`} onClick={() => setFocusTab(tab)}>
                {tab === 'focused' ? 'Ưu tiên' : 'Khác'}
              </button>
            ))}
          </div>
        ) : null}
        <div className="flex flex-wrap gap-1" role="group" aria-label="Lọc nhanh">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              title={item.title}
              aria-pressed={filter === item.id}
              onClick={() => setFilter(item.id)}
              className={`h-6 shrink-0 cursor-pointer whitespace-nowrap rounded-full border px-2.5 text-[12px] ${filter === item.id ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}
            >
              {item.label}
            </button>
          ))}
          {selected.size > 1 ? <span className="flex h-6 items-center whitespace-nowrap text-[12px] text-slate-600">Đã chọn {selected.size}</span> : null}
        </div>
      </div>
      <div
        ref={listScroll}
        className={`${styles.scroll} min-h-0 flex-1`}
        onContextMenu={(event) => {
          if (event.defaultPrevented) return;
          event.preventDefault();
          setMenu({
            x: event.clientX,
            y: event.clientY,
            label: 'Danh sách thư',
            items: listMenu(prefs.groupByDate, prefs.preview, {
              refresh: () => void reload(),
              selectAll: () => setSelected(new Set(rows.map(rowKey))),
              toggleGroup: () => updatePrefs({ ...prefs, groupByDate: !prefs.groupByDate }),
              togglePreview: () => updatePrefs({ ...prefs, preview: !prefs.preview }),
              filters: () => setAdvanced(true),
            }),
          });
        }}
      >
        {listError ? (
          <p role="alert" className="m-3 rounded border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">
            {listError}
          </p>
        ) : null}
        <MailListPane
          rows={visibleRows}
          accounts={accounts}
          showAccount={multi}
          activeKey={activeKey}
          selected={selected}
          groupByDay={prefs.groupByDate}
          conversations={prefs.conversations}
          compact={prefs.compact}
          loading={loading}
          emptyText={q || filter !== 'all' ? 'Không có thư phù hợp.' : 'Thư mục trống.'}
          onOpen={onOpen}
          onToggle={toggleSelect}
          onFlag={(row) => void setFlag([row], row.flagged ? 'unflag' : 'flag')}
          onContext={openMessageMenu}
          quick={prefs.quick}
          onQuick={doQuick}
        />
      </div>
      <MailPager
        page={page}
        pageSize={pageSize}
        total={total}
        approximate={approximate}
        loading={loading}
        reserveRight={placement !== 'side'}
        onPage={setPage}
        onPageSize={(size) => {
          setPageMap({});
          updatePrefs({ ...prefs, pageSize: size });
        }}
      />
    </div>
  );

  const readerColumn = (
    <div className="h-full min-h-0 min-w-0 flex-1 bg-white">
      <MailReader
        message={detail}
        account={activeAccount}
        loading={detailLoading}
        error={detailError}
        showImages={showImages}
        onBack={placement === 'reader' ? () => setActiveKey(null) : undefined}
        onPersonMenu={openPersonMenu}
        onReply={() => reply(false)}
        onReplyAll={() => reply(true)}
        onForward={() => forward()}
        onBlockSender={() => void blockSender(activeRow ? [activeRow] : chosen)}
        onLinkEntity={() => setLinking(true)}
        onPrint={print}
        onDownload={download}
        onShowImages={() => activeRow && void open(activeRow, true)}
        onPreview={(file) => {
          if (!detail || !activeAccount) return;
          const files = detail.attachments.filter((item) => !item.inline && isPreviewable(item.contentType, item.filename)).map((item) => ({ id: item.part, fileName: item.filename, contentType: item.contentType, sizeBytes: item.size, part: item.part }));
          setPreviewing({ files, index: Math.max(0, files.findIndex((item) => item.id === file.part)) });
        }}
        onInviteReply={async (partstat) => {
          if (!detail || !activeAccount) return;
          try {
            await mailApi.inviteReply(activeAccount.id, detail.folder, detail.uid, partstat);
            toast.success(partstat === 'ACCEPTED' ? 'Đã chấp nhận và gửi phản hồi.' : partstat === 'DECLINED' ? 'Đã từ chối và gửi phản hồi.' : 'Đã tạm chấp nhận và gửi phản hồi.');
          } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Không gửi được phản hồi.');
          }
        }}
        onAddToCalendar={async () => {
          const invite = detail?.invite;
          if (!invite?.start) return;
          try {
            const response = await authFetch('/api/platform/v1/calendar/events', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json', 'x-csrf-token': decodeURIComponent(document.cookie.split('; ').find((item) => item.startsWith('ep_csrf='))?.split('=').slice(1).join('=') ?? '') },
              body: JSON.stringify({ title: invite.summary || 'Cuộc họp', startAt: invite.start, endAt: invite.end ?? new Date(Date.parse(invite.start) + 3_600_000).toISOString(), location: invite.location || null, description: `Lời mời từ ${invite.organizer}`, notify: false }),
            });
            if (!response.ok) throw new Error(response.status === 403 ? 'Bạn chưa có quyền tạo lịch ở Lịch biểu.' : 'Không thêm được vào Lịch biểu.');
            toast.success('Đã thêm vào Lịch biểu.');
          } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Không thêm được vào Lịch biểu.');
          }
        }}
      />
    </div>
  );

  const folderPane = (
    <MailFolderPane
      accounts={accounts}
      folders={folders}
      inboxUnseen={inboxUnseen}
      view={view}
      expanded={expanded}
      onToggle={(id) =>
        setExpanded((current) => {
          const next = new Set(current);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        })
      }
      onSelect={select}
      onDropMessages={onDropMessages}
      onFolderAction={openFolderAction}
      onContext={openFolderMenu}
      meta={folderMeta}
    />
  );

  return (
    <div ref={rootRef} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white" data-testid="mail-workspace" data-layout={mode}>
      <MailRibbon
        hasSelection={chosen.length > 0}
        canMove={chosen.length > 0}
        folders={folders[chosen[0]?.accountId ?? viewAccountId] ?? viewFolders}
        canConfigure={status.capabilities.canConfigure}
        flagged={chosen.length > 0 && chosen.every((row) => row.flagged)}
        allSeen={chosen.length > 0 && chosen.every((row) => row.seen)}
        pinned={chosen.length > 0 && chosen.every((row) => row.pinned)}
        onNew={newMail}
        onDelete={() => void moveTo(chosen, 'trash')}
        onArchive={() => void moveTo(chosen, 'archive')}
        onJunk={() => void moveTo(chosen, 'junk')}
        onMove={(path) => void moveTo(chosen, path)}
        onToggleSeen={() => void setFlag(chosen, chosen.every((row) => row.seen) ? 'unseen' : 'seen')}
        onToggleFlag={() => void setFlag(chosen, chosen.every((row) => row.flagged) ? 'unflag' : 'flag')}
        onPin={() => void setPin(chosen)}
        onCategory={(id) => void setCategory(chosen, id)}
        onRefresh={() => {
          void reload();
          void loadFolders(viewAccountId);
        }}
        onSettings={() => onSettings()}
        onServerSettings={onServerSettings}
        steps={prefs.quickSteps}
        onQuickStep={(step) => void runQuickStep(step, chosen)}
        onManageSteps={() => onSettings('quick')}
        onRule={(kind) => {
          const row = activeRow ?? chosen[0];
          if (row?.from) setQuickRule({ accountId: row.accountId, kind, value: kind === 'sender' ? row.from.address : kind === 'domain' ? domainOf(row.from.address) : subjectCore(row.subject), folder: row.folder });
        }}
        onManageRules={() => onSettings('rules')}
        onContacts={() => setContactsOpen(true)}
      />
      <div className="flex min-h-0 flex-1">
        {drawerMode ? null : (
          <>
            <aside style={{ width: folderWidth }} className="shrink-0 overflow-hidden border-r border-slate-200 bg-slate-50">
              {folderPane}
            </aside>
            <Resizer label="Độ rộng cột thư mục" onDrag={dragFolder} onNudge={(delta) => setCols((current) => ({ ...current, folder: columns.folder + delta }))} onCommit={commitCols} onReset={() => { setCols((current) => ({ ...current, folder: FOLDER_WIDTH.default })); updatePrefs({ ...prefs, folderWidth: FOLDER_WIDTH.default }); }} />
          </>
        )}
        {drawerMode && drawer ? (
          <div className="fixed inset-0 z-40 bg-slate-900/40" onMouseDown={(event) => event.target === event.currentTarget && setDrawer(false)}>
            <aside className="h-full w-72 max-w-[85vw] overflow-hidden bg-slate-50 shadow-xl">{folderPane}</aside>
          </div>
        ) : null}
        {placement === 'side' ? (
          <div className="flex min-h-0 min-w-0 flex-1">
            <div style={{ width: columns.list }} className="flex min-h-0 shrink-0 flex-col">
              {listColumn}
            </div>
            <Resizer label="Độ rộng danh sách thư" onDrag={dragList} onNudge={(delta) => setCols((current) => ({ ...current, list: columns.list + delta }))} onCommit={commitCols} onReset={() => { setCols((current) => ({ ...current, list: LIST_WIDTH.default })); updatePrefs({ ...prefs, listWidth: LIST_WIDTH.default }); }} />
            {readerColumn}
          </div>
        ) : placement === 'below' ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className={`flex min-h-0 flex-col border-b border-slate-200 ${readerOpen || mode === 'wide' ? 'h-[45%] min-h-[200px]' : 'flex-1'}`}>{listColumn}</div>
            {readerColumn}
          </div>
        ) : placement === 'reader' ? (
          readerColumn
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {listColumn}
            {paneOff && readerOpen ? <div className="fixed inset-3 z-30 overflow-hidden rounded-lg border border-slate-300 bg-white shadow-2xl">{readerColumn}</div> : null}
          </div>
        )}
      </div>
      {menu ? <ContextMenu x={menu.x} y={menu.y} label={menu.label} items={menu.items} onClose={() => setMenu(null)} /> : null}
      {help ? (
        <MailDialog title="Phím tắt" onClose={() => setHelp(false)} width={460}>
          <table className="w-full text-[13px]">
            <tbody>
              {SHORTCUTS.map((item) => (
                <tr key={item.keys} className="border-b border-slate-100 last:border-0">
                  <td className="py-1 pr-3 font-mono text-[12px] text-slate-700">{item.keys}</td>
                  <td className="py-1 text-slate-600">{item.label}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </MailDialog>
      ) : null}
      {folderInfo ? (
        <MailDialog title="Thuộc tính thư mục" onClose={() => setFolderInfo(null)} width={420}>
          <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-y-1.5 text-[13px]">
            <dt className="text-slate-500">Tên</dt>
            <dd className="truncate">{folderInfo.name}</dd>
            <dt className="text-slate-500">Đường dẫn</dt>
            <dd className="break-all">{folderInfo.path}</dd>
            <dt className="text-slate-500">Tổng số thư</dt>
            <dd>{folderInfo.total}</dd>
            <dt className="text-slate-500">Chưa đọc</dt>
            <dd>{folderInfo.unseen}</dd>
          </dl>
        </MailDialog>
      ) : null}
      {quickRule ? (
        <MailQuickRuleDialog
          accountId={quickRule.accountId}
          kind={quickRule.kind}
          value={quickRule.value}
          folders={folders[quickRule.accountId] ?? []}
          currentFolder={quickRule.folder}
          {...(quickRule.preset ? { presetFolder: quickRule.preset } : {})}
          onClose={() => setQuickRule(null)}
          onDone={() => {
            void reload();
            void loadFolders(quickRule.accountId);
          }}
        />
      ) : null}
      {contactsOpen ? (
        <MailContactsDialog
          onClose={() => setContactsOpen(false)}
          onCompose={(addresses) => openCompose({ to: addresses, cc: [], subject: '', html: '' })}
          onRecent={(address) => {
            setQ(address);
            setScope('all');
            setSearchAll(true);
            setFilter('all');
          }}
        />
      ) : null}
      {moveNew ? (
        <MailDialog title="Thư mục mới" onClose={() => setMoveNew(null)} width={400}>
          <input className={inputClass} autoFocus aria-label="Tên thư mục mới" placeholder="Tên thư mục (có dấu được)" maxLength={100} value={moveNew.name} onChange={(event) => setMoveNew({ ...moveNew, name: event.target.value })} onKeyDown={(event) => event.key === 'Enter' && void moveToNewFolder()} />
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className={buttonClass} onClick={() => setMoveNew(null)}>
              Huỷ
            </button>
            <button type="button" className={primaryClass} disabled={!moveNew.name.trim()} onClick={() => void moveToNewFolder()}>
              Tạo và chuyển {moveNew.rows.length > 1 ? `${moveNew.rows.length} thư` : 'thư'} vào
            </button>
          </div>
        </MailDialog>
      ) : null}
      {moveHint ? (
        <div role="status" className="fixed bottom-4 left-1/2 z-50 flex max-w-[92vw] -translate-x-1/2 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-slate-900 px-4 py-2 text-[13px] text-white shadow-xl">
          <span className="min-w-0">
            Chuyển các thư từ <b className="break-all">{moveHint.address}</b> vào <b>{moveHint.name}</b> từ giờ?
          </span>
          <button
            type="button"
            className="cursor-pointer font-semibold text-blue-300 hover:underline"
            onClick={() => {
              setQuickRule({ accountId: moveHint.accountId, kind: 'sender', value: moveHint.address, folder: view.folder, preset: moveHint.path });
              setMoveHint(null);
            }}
          >
            Tạo luật
          </button>
          <button type="button" className="cursor-pointer text-slate-300 hover:underline" onClick={() => setMoveHint(null)}>
            Để sau
          </button>
        </div>
      ) : null}
      {folderDialog ? (
        <MailDialog
          title={folderDialog.action === 'create' ? (folderDialog.parent ? `Thư mục con của ${folderDialog.parent.name}` : 'Thư mục mới') : folderDialog.action === 'rename' ? 'Đổi tên thư mục' : 'Xoá thư mục'}
          onClose={() => setFolderDialog(null)}
          width={400}
        >
          {folderDialog.action === 'delete' ? (
            <p className="text-[13px] text-slate-700">
              Xoá thư mục <b>{folderDialog.folder?.name}</b>? Thư trong thư mục này cũng bị xoá trên máy chủ mail.
            </p>
          ) : (
            <input className={inputClass} autoFocus aria-label="Tên thư mục" value={folderName} maxLength={100} onChange={(event) => setFolderName(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && void runFolderAction()} />
          )}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className={buttonClass} onClick={() => setFolderDialog(null)}>
              Huỷ
            </button>
            <button type="button" className={folderDialog.action === 'delete' ? `${buttonClass} text-red-700` : primaryClass} onClick={() => void runFolderAction()}>
              {folderDialog.action === 'delete' ? 'Xoá' : 'Lưu'}
            </button>
          </div>
        </MailDialog>
      ) : null}
      {linking && activeRow ? <MailLinkDialog accountId={activeRow.accountId} folder={activeRow.folder} uid={activeRow.uid} onClose={() => setLinking(false)} /> : null}
      {previewing && activeAccount && detail ? (
        <FilePreviewDialog
          files={previewing.files}
          index={previewing.index}
          onIndexChange={(index) => setPreviewing((current) => (current ? { ...current, index } : current))}
          onClose={() => setPreviewing(null)}
          resolveTicket={async (file) => ({ downloadUrl: `${mailApi.attachmentUrl(activeAccount.id, detail.folder, detail.uid, String(file.part))}&inline=1`, fileName: file.fileName, contentType: file.contentType })}
          onDownload={(file) => downloadFromUrl(mailApi.attachmentUrl(activeAccount.id, detail.folder, detail.uid, String(file.part)), file.fileName)}
        />
      ) : null}
      {pending.map((item) => (
        <div key={item.id} role="status" className="fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-lg bg-slate-900 px-4 py-2 text-[13px] text-white shadow-xl">
          Đang gửi thư...
          <button type="button" className="cursor-pointer font-semibold text-blue-300 hover:underline" onClick={() => undoSend(item)}>
            Hoàn tác
          </button>
        </div>
      ))}
      <div className={`${styles.dock} pointer-events-none fixed bottom-0 left-0 right-0 flex flex-row-reverse items-end gap-2 px-2 sm:left-auto sm:right-[88px] sm:max-w-[calc(100vw-104px)] sm:px-0`} data-testid="mail-compose-dock">
      {composing.map((item) => (
          <MailCompose
            key={item.id}
            seed={item.seed}
            accounts={accounts}
            maxAttachmentMb={status.limits.maxAttachmentMb}
            maxRecipients={status.limits.maxRecipients}
            suggestions={suggestions}
            signatures={signatures}
            templates={templates}
            lookup={(text, accountId) => mailApi.suggest(text, accountId)}
            onTemplatesChanged={loadTemplates}
            onSchedule={async (job, at) => {
              await mailApi.send({ ...job.payload, scheduleAt: at }, job.files);
              setComposing((current) => current.filter((entry) => entry.id !== item.id));
              toast.success(`Đã hẹn gửi lúc ${fullDate(at)}. Xem hoặc huỷ ở Cài đặt Mail → Hẹn giờ gửi.`);
            }}
            onSend={(job) => queueSend(item.id, job)}
            onClose={() => setComposing((current) => current.filter((entry) => entry.id !== item.id))}
            onDraftSaved={(accountId) => {
              if (view.folder !== 'INBOX') void loadFolders(accountId);
            }}
          />
      ))}
      </div>
    </div>
  );
}

/** Tiếng báo ngắn khi có thư mới (nếu người dùng bật). */
function playChime(): void {
  try {
    const context = new AudioContext();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = 880;
    gain.gain.value = 0.05;
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.15);
  } catch {
    /* trình duyệt chặn âm thanh: bỏ qua */
  }
}


