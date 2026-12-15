'use client';

import {
  mailFrameDocument,
  type MailFlagAction,
  type MailFolder,
  type MailListFilter,
  type MailMessageDetail,
  type MailSearchScope,
  type MailSignature,
  type MailStatus,
  type MailTemplate,
} from '@enterprise-platform/contracts-mail';
import { FilePreviewDialog, SearchableSelect, authFetch, downloadFromUrl, toast, type PreviewFile } from '@enterprise-platform/shared-ui';
import { ArrowLeft, Menu, Search, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { mailApi } from './mail-api';
import { MailCompose, type ComposeJob } from './mail-compose';
import { MailDialog, buttonClass, inputClass, primaryClass } from './mail-dialog';
import { MailLinkDialog } from './mail-link-dialog';
import { MailFolderPane } from './mail-folder-pane';
import { MailListPane, rowKey, type MailRow } from './mail-list-pane';
import { splitMailAddresses } from '@enterprise-platform/contracts-mail';
import { forwardSeed, fullDate, isPreviewable, replySeed, type ComposeSeed } from './mail-model';
import { savePrefs, type MailPrefs } from './mail-prefs';
import { MailReader } from './mail-reader';
import { MailRibbon } from './mail-ribbon';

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
const FILTERS: { id: MailListFilter | 'tome'; label: string }[] = [
  { id: 'all', label: 'Tất cả' },
  { id: 'unread', label: 'Chưa đọc' },
  { id: 'starred', label: 'Gắn cờ' },
  { id: 'attachments', label: 'Có đính kèm' },
  { id: 'tome', label: 'Gửi cho tôi' },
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

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 1023px)');
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return narrow;
}

const dateValue = (item: MailRow) => (item.date ? Date.parse(item.date) : 0);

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
  readonly onSettings: () => void;
  readonly onServerSettings: () => void;
  readonly prefs: MailPrefs;
  readonly onPrefs: (next: MailPrefs) => void;
}

/** Màn Mail chính: cột thư mục, danh sách thư, khung đọc, thanh lệnh, soạn thư nổi, thăm dò thư mới. */
export function MailWorkspace({ status, onSettings, onServerSettings, prefs, onPrefs }: WorkspaceProps) {
  const accounts = status.accounts;
  const multi = accounts.length > 1;
  const narrow = useNarrow();
  const defaultAccount = accounts.find((account) => account.isDefault) ?? accounts[0]!;
  const initialAccount = prefs.account === 'all' && multi ? 'all' : accounts.some((account) => account.id === prefs.account) ? prefs.account : defaultAccount.id;
  const [view, setView] = useState({ account: initialAccount, folder: prefs.folder });
  const [folders, setFolders] = useState<Record<string, MailFolder[] | undefined>>({});
  const [inboxUnseen, setInboxUnseen] = useState<Record<string, number | undefined>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set([initialAccount === 'all' ? defaultAccount.id : initialAccount]));
  const [rows, setRows] = useState<MailRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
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
  const [folderDialog, setFolderDialog] = useState<{ accountId: string; action: 'create' | 'rename' | 'delete'; folder?: MailFolder } | null>(null);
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

  // ----- nạp danh sách thư
  const fetchRows = useCallback(
    async (pageNumber: number): Promise<{ rows: MailRow[]; total: number }> => {
      const to = filter === 'tome' ? (byId.get(viewAccountId)?.email ?? '') : q.trim();
      const effectiveScope: MailSearchScope = filter === 'tome' ? 'to' : scope;
      const base = { folder: view.folder, filter: filter === 'tome' ? ('all' as const) : filter, q: to, scope: effectiveScope, since: since || undefined, before: before || undefined, page: pageNumber, pageSize: 30, preview: prefs.preview ? (1 as const) : undefined };
      const everywhere = view.account === 'all' || (searchAll && q.trim() !== '');
      if (everywhere) {
        const parts = await Promise.all(
          accounts.map((account) =>
            mailApi
              .list({ ...base, account: account.id, folder: view.account === 'all' ? 'INBOX' : view.folder })
              .then((result) => ({ account, result }))
              .catch(() => undefined),
          ),
        );
        const merged = parts.flatMap((part) => (part ? part.result.items.map((item) => ({ ...item, accountId: part.account.id })) : []));
        merged.sort((a, b) => dateValue(b) - dateValue(a));
        return { rows: merged, total: parts.reduce((sum, part) => sum + (part?.result.total ?? 0), 0) };
      }
      const result = await mailApi.list({ ...base, account: viewAccountId });
      return { rows: pinnedFirst(result.items.map((item) => ({ ...item, accountId: result.accountId }))), total: result.total };
    },
    [accounts, before, byId, filter, prefs.preview, q, scope, searchAll, since, view.account, view.folder, viewAccountId],
  );

  const everywhere = view.account === 'all' || (searchAll && q.trim() !== '');

  const reload = useCallback(async () => {
    setLoading(true);
    setListError('');
    try {
      const result = await fetchRows(1);
      setRows(result.rows);
      setTotal(result.total);
      setPage(1);
      setSelected(new Set());
    } catch (error) {
      setListError(error instanceof Error ? error.message : 'Không tải được danh sách thư.');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [fetchRows]);

  useEffect(() => {
    const handle = window.setTimeout(() => void reload(), q ? 350 : 0);
    return () => window.clearTimeout(handle);
  }, [reload, q]);

  const loadMore = async () => {
    setLoading(true);
    try {
      const result = await fetchRows(page + 1);
      // Tất cả hộp thư đến: gộp trang kế của MỌI hộp rồi sắp lại theo thời gian (không trùng).
      setRows((current) => {
        const next = [...current, ...result.rows.filter((row) => !current.some((item) => rowKey(item) === rowKey(row)))];
        return everywhere ? next.sort((a, b) => dateValue(b) - dateValue(a)) : next;
      });
      setPage(page + 1);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không tải thêm được.');
    } finally {
      setLoading(false);
    }
  };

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
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không chuyển được thư.');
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

  const openFolderAction = (accountId: string, action: 'create' | 'rename' | 'delete', folder?: MailFolder) => {
    setFolderName(action === 'rename' ? (folder?.name ?? '') : '');
    setFolderDialog({ accountId, action, ...(folder ? { folder } : {}) });
  };

  const runFolderAction = async () => {
    if (!folderDialog) return;
    const { accountId, action, folder } = folderDialog;
    const name = folderName.trim();
    try {
      if (action === 'create') {
        if (!name) return;
        await mailApi.createFolder(accountId, name);
      } else if (action === 'rename' && folder) {
        if (!name) return;
        // Giữ nguyên phần cha (nếu có) của đường dẫn cũ, chỉ đổi tên cuối.
        const delimiter = folder.delimiter || '/';
        const parent = folder.path.includes(delimiter) ? folder.path.slice(0, folder.path.lastIndexOf(delimiter) + delimiter.length) : '';
        await mailApi.renameFolder(accountId, folder.path, `${parent}${name}`);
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

  const withDetail = async (action: (message: MailMessageDetail, accountId: string) => void) => {
    const row = activeRow ?? targets()[0];
    if (!row) return;
    try {
      const message = detail && activeKey === rowKey(row) ? detail : await mailApi.read(row.accountId, row.folder, row.uid, { peek: true });
      action(message, row.accountId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không mở được thư.');
    }
  };

  const reply = (all: boolean) =>
    void withDetail((message, accountId) => {
      const account = byId.get(accountId)!;
      openCompose(replySeed(message, account.email, all, defaultSignature(signatures[accountId], account.signature, 'reply')), accountId);
    });
  const forward = () =>
    void withDetail((message, accountId) => {
      const account = byId.get(accountId)!;
      openCompose(forwardSeed(message, defaultSignature(signatures[accountId], account.signature, 'reply')), accountId);
    });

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

  // ----- phím tắt (không kích hoạt khi đang gõ)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]') || event.ctrlKey || event.metaKey || event.altKey)) return;
      const index = rows.findIndex((row) => rowKey(row) === activeKey);
      if (event.key === 'ArrowDown' || event.key === 'j') {
        const next = rows[index + 1];
        if (next) {
          event.preventDefault();
          setSelected(new Set([rowKey(next)]));
          void open(next);
        }
      } else if (event.key === 'ArrowUp' || event.key === 'k') {
        const previous = rows[index - 1];
        if (previous) {
          event.preventDefault();
          setSelected(new Set([rowKey(previous)]));
          void open(previous);
        }
      } else if (event.key === 'Delete' || event.key === '#') void moveTo(targets(), 'trash');
      else if (event.key === 'n' || event.key === 'c') {
        event.preventDefault();
        newMail();
      } else if (event.key === 'r') reply(false);
      else if (event.key === 'R') reply(true);
      else if (event.key === 'f') forward();
      else if (event.key === 'u') void setFlag(targets(), targets().every((row) => row.seen) ? 'unseen' : 'seen');
      else if (event.key === 's') void setFlag(targets(), targets().every((row) => row.flagged) ? 'unflag' : 'flag');
      else if (event.key === 'e') void moveTo(targets(), 'archive');
      else if (event.key === '/') {
        event.preventDefault();
        searchInput.current?.focus();
      } else if (event.key === 'Escape' && narrow) setActiveKey(null);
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
    setQ('');
    setFilter('all');
  };

  const focusedMode = prefs.focused && view.folder === 'INBOX' && !q.trim() && filter === 'all';
  const isFocused = (row: MailRow) => row.pinned || row.flagged || row.answered || row.categories.length > 0 || (row.from ? known.has(row.from.address.toLowerCase()) : false);
  const visibleRows = focusedMode ? rows.filter((row) => (focusTab === 'focused') === isFocused(row)) : rows;
  const chosen = targets();
  const showReader = prefs.readingPane !== 'off' && !narrow;
  const readerOpen = activeKey !== null;
  const paneClass = prefs.readingPane === 'bottom' ? 'flex-col' : 'flex-row';

  const listColumn = (
    <div className={`flex min-h-0 min-w-0 flex-col bg-white ${showReader ? (prefs.readingPane === 'bottom' ? 'h-2/5 border-b border-slate-200' : 'w-[360px] shrink-0 border-r border-slate-200') : 'flex-1'}`}>
      <div className="shrink-0 space-y-1.5 border-b border-slate-200 p-2">
        <div className="flex items-center gap-1.5">
          {narrow ? (
            <button type="button" aria-label="Thư mục" className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded hover:bg-slate-100" onClick={() => setDrawer(true)}>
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
              className="h-8 w-full rounded border border-slate-300 bg-white pl-8 pr-7 text-[13px] outline-none focus:border-blue-500"
            />
            {q ? (
              <button type="button" aria-label="Xoá tìm kiếm" className="absolute right-1.5 top-1.5 cursor-pointer text-slate-400 hover:text-slate-700" onClick={() => setQ('')}>
                <X size={14} />
              </button>
            ) : null}
          </div>
          <button type="button" className={`h-8 shrink-0 cursor-pointer rounded px-2 text-[12px] ${advanced ? 'bg-slate-200' : 'hover:bg-slate-100'}`} aria-pressed={advanced} onClick={() => setAdvanced((value) => !value)}>
            Bộ lọc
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
            <label className="flex items-center gap-1 text-[12px] text-slate-600">
              Từ ngày
              <input type="date" value={since} onChange={(event) => setSince(event.target.value)} className="h-7 min-w-0 flex-1 rounded border border-slate-300 px-1 text-[12px]" />
            </label>
            <label className="flex items-center gap-1 text-[12px] text-slate-600">
              Đến ngày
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
        <div className="flex gap-1 overflow-x-auto" role="group" aria-label="Lọc nhanh">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={filter === item.id}
              onClick={() => setFilter(item.id)}
              className={`h-6 shrink-0 cursor-pointer rounded-full border px-2.5 text-[12px] ${filter === item.id ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}
            >
              {item.label}
            </button>
          ))}
        </div>
        {selected.size > 1 ? <p className="text-[12px] text-slate-600">Đã chọn {selected.size} thư</p> : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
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
        />
        {rows.length < total ? (
          <button type="button" disabled={loading} className="m-2 h-8 w-[calc(100%-1rem)] cursor-pointer rounded border border-slate-300 text-[13px] text-slate-700 hover:bg-slate-50 disabled:opacity-50" onClick={() => void loadMore()}>
            Tải thêm ({total - rows.length} thư)
          </button>
        ) : null}
      </div>
    </div>
  );

  const readerColumn = (
    <div className="min-h-0 min-w-0 flex-1 bg-white">
      {narrow && readerOpen ? (
        <button type="button" className="flex h-9 w-full cursor-pointer items-center gap-1.5 border-b border-slate-200 px-3 text-[13px] text-blue-700" onClick={() => setActiveKey(null)}>
          <ArrowLeft size={15} /> Danh sách thư
        </button>
      ) : null}
      <div className={narrow && readerOpen ? 'h-[calc(100%-2.25rem)]' : 'h-full'}>
        <MailReader
          message={detail}
          account={activeAccount}
          loading={detailLoading}
          error={detailError}
          showImages={showImages}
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
    />
  );

  return (
    <div className="mail-root flex min-h-0 flex-col bg-white" data-testid="mail-workspace">
      <MailRibbon
        hasSelection={chosen.length > 0}
        hasMessage={!!activeRow || chosen.length === 1}
        canMove={chosen.length > 0}
        folders={folders[chosen[0]?.accountId ?? viewAccountId] ?? viewFolders}
        canConfigure={status.capabilities.canConfigure}
        flagged={chosen.length > 0 && chosen.every((row) => row.flagged)}
        allSeen={chosen.length > 0 && chosen.every((row) => row.seen)}
        onNew={newMail}
        onDelete={() => void moveTo(chosen, 'trash')}
        onArchive={() => void moveTo(chosen, 'archive')}
        onJunk={() => void moveTo(chosen, 'junk')}
        onMove={(path) => void moveTo(chosen, path)}
        onReply={() => reply(false)}
        onReplyAll={() => reply(true)}
        onForward={forward}
        onToggleSeen={() => void setFlag(chosen, chosen.every((row) => row.seen) ? 'unseen' : 'seen')}
        pinned={chosen.length > 0 && chosen.every((row) => row.pinned)}
        onPin={() => void setPin(chosen)}
        onBlockSender={() => void blockSender(chosen)}
        onLinkEntity={() => setLinking(true)}
        onCategory={(id) => void setCategory(chosen, id)}
        onToggleFlag={() => void setFlag(chosen, chosen.every((row) => row.flagged) ? 'unflag' : 'flag')}
        onPrint={print}
        onDownload={download}
        onRefresh={() => {
          void reload();
          void loadFolders(viewAccountId);
        }}
        onSettings={onSettings}
        onServerSettings={onServerSettings}
      />
      <div className="flex min-h-0 flex-1">
        {narrow ? null : <aside className="w-56 shrink-0 border-r border-slate-200 bg-slate-50">{folderPane}</aside>}
        {narrow && drawer ? (
          <div className="fixed inset-0 z-40 bg-slate-900/40" onMouseDown={(event) => event.target === event.currentTarget && setDrawer(false)}>
            <aside className="h-full w-72 max-w-[85vw] bg-slate-50 shadow-xl">{folderPane}</aside>
          </div>
        ) : null}
        <div className={`flex min-h-0 min-w-0 flex-1 ${showReader ? paneClass : 'flex-col'}`}>
          {narrow && readerOpen ? readerColumn : listColumn}
          {showReader ? readerColumn : !narrow && prefs.readingPane === 'off' && readerOpen ? <div className="fixed inset-3 z-30 overflow-hidden rounded-lg border border-slate-300 bg-white shadow-2xl">{readerColumn}</div> : null}
        </div>
      </div>
      {folderDialog ? (
        <MailDialog
          title={folderDialog.action === 'create' ? 'Thư mục mới' : folderDialog.action === 'rename' ? 'Đổi tên thư mục' : 'Xoá thư mục'}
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
      {composing.map((item, index) => (
        <div key={item.id} style={{ transform: `translateX(${-index * 24}px)` }}>
          <MailCompose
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
        </div>
      ))}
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


