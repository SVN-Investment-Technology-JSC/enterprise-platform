'use client';

import {
  QUICK_REPLY_BODY_MAX,
  QUICK_REPLY_SHORTCUT_MAX,
  QUICK_REPLY_TITLE_MAX,
  QUICK_REPLY_VARIABLES,
  expandQuickReply,
  filterQuickReplies,
  normalizeQuickReplyShortcut,
  type ConnectQuickReply,
  type ConnectQuickReplyList,
  type QuickReplyVariable,
} from '@enterprise-platform/contracts-connect';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { connectJson } from './connect-api';
import type { ComposerTrigger } from './composer-trigger';
import { staffMessageApi } from './message-actions-api';
import mx from './message-actions.module.css';
import { Dialog, Hint } from './ui-parts';
import ui from './ui.module.css';

/* ------------------------------------- Bộ nhớ danh sách mẫu ------------------------------------- */

const LIST_TTL_MS = 60_000;
let cached: { at: number; value: ConnectQuickReplyList } | null = null;
let pending: Promise<ConnectQuickReplyList> | null = null;
let tenantName: string | null = null;

/** Danh sách mẫu của nhân viên (mẫu chung + mẫu riêng), nhớ 60 giây; `force` tải lại (sau khi sửa ở màn quản lý). */
export function loadQuickReplies(force = false): Promise<ConnectQuickReplyList> {
  if (!force && cached && Date.now() - cached.at < LIST_TTL_MS) return Promise.resolve(cached.value);
  if (!force && pending) return pending;
  pending = staffMessageApi
    .quickReplies()
    .then((value) => {
      cached = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** Bỏ bộ nhớ (kiểm thử, đổi công ty). */
export function resetQuickReplyCache(): void {
  cached = null;
  pending = null;
  tenantName = null;
}

async function companyName(): Promise<string> {
  if (tenantName !== null) return tenantName;
  try {
    tenantName = (await connectJson<{ tenantName?: string }>('staff', '/capabilities')).tenantName ?? '';
  } catch {
    tenantName = '';
  }
  return tenantName;
}

/* ------------------------------------ Bảng chọn khi gõ "/" ------------------------------------ */

export interface QuickReplyContext {
  /** Tên khách (hội thoại 1-1); nhóm: bỏ trống (thành "anh/chị"). */
  readonly customerName?: string | null;
  /** Tên của chính nhân viên. */
  readonly staffName?: string | null;
}

/**
 * Bảng chọn mẫu trả lời nhanh (mẫu màn 7: "gõ / để chèn mẫu"): lọc theo chữ sau "/", ↑ ↓ chọn, Enter/Tab chèn (đã thay biến), Esc đóng. Cuối bảng có
 * "Quản lý mẫu" mở hộp quản lý.
 */
export function QuickReplyPicker({ query, context, insert, close, bindKeys, onManage }: {
  query: string;
  context: QuickReplyContext;
  insert: (text: string) => void;
  close: () => void;
  bindKeys: (handler: ((key: string) => boolean) | null) => void;
  onManage?: () => void;
}) {
  const [list, setList] = useState<ConnectQuickReplyList>();
  const [error, setError] = useState<string>();
  const [index, setIndex] = useState(0);
  useEffect(() => {
    let alive = true;
    loadQuickReplies()
      .then((value) => alive && setList(value))
      .catch((cause: unknown) => alive && setError(cause instanceof Error ? cause.message : 'Không tải được mẫu trả lời.'));
    void companyName();
    return () => {
      alive = false;
    };
  }, []);
  const items = list ? filterQuickReplies(list.items, query, 8) : [];
  useEffect(() => setIndex(0), [query]);
  const choose = useCallback(
    async (item: ConnectQuickReply) => {
      const values: Partial<Record<QuickReplyVariable, string | null | undefined>> = {
        ten_khach: context.customerName, ten_nhan_vien: context.staffName, ten_cong_ty: await companyName(),
      };
      insert(expandQuickReply(item.body, values));
    },
    [context.customerName, context.staffName, insert],
  );
  const state = useRef({ items, index, choose });
  state.current = { items, index, choose };
  useEffect(() => {
    bindKeys((key) => {
      const { items: shown, index: at, choose: pick } = state.current;
      if (shown.length === 0) return false;
      if (key === 'ArrowDown') setIndex((at + 1) % shown.length);
      else if (key === 'ArrowUp') setIndex((at + shown.length - 1) % shown.length);
      else void pick(shown[Math.min(at, shown.length - 1)]);
      return true;
    });
    return () => bindKeys(null);
  }, [bindKeys]);
  return (
    <div className={mx.picker} role="listbox" aria-label="Mẫu trả lời nhanh" data-quick-reply-picker="">
      <div className={mx.pickerHead}>
        <span>Mẫu trả lời nhanh{query ? `: “${query}”` : ''}</span>
        <span style={{ display: 'flex', gap: 6 }}>
          {onManage ? (
            <button type="button" className={ui.link} onMouseDown={(event) => event.preventDefault()} onClick={() => { close(); onManage(); }}>
              Quản lý mẫu
            </button>
          ) : null}
        </span>
      </div>
      {error ? <div className={mx.pickerEmpty} role="alert">{error}</div> : null}
      {!list && !error ? <div className={mx.pickerEmpty}>Đang tải…</div> : null}
      {list && items.length === 0 ? (
        <div className={mx.pickerEmpty}>{list.items.length === 0 ? 'Chưa có mẫu nào. Bấm “Quản lý mẫu” để tạo mẫu đầu tiên.' : 'Không có mẫu khớp.'}</div>
      ) : null}
      {items.map((item, at) => (
        <button
          key={item.id}
          type="button"
          role="option"
          aria-selected={at === index}
          className={mx.pickerItem}
          // Giữ con trỏ ở ô soạn khi bấm chọn.
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => setIndex(at)}
          onClick={() => void choose(item)}
        >
          <span className={mx.pickerTitle}>
            {item.shortcut ? <code>/{item.shortcut}</code> : null}
            <span>{item.title}</span>
            <span className={mx.scope}>{item.scope === 'shared' ? 'Chung' : 'Riêng'}</span>
          </span>
          <span className={mx.pickerBody}>{item.body}</span>
        </button>
      ))}
    </div>
  );
}

/** Bảng "/" cho `ComposerTriggerZone` của nhân viên. */
export function quickReplyTrigger(context: QuickReplyContext, onManage?: () => void): ComposerTrigger {
  return {
    char: '/',
    render: ({ query, insert, close, bindKeys }) => <QuickReplyPicker query={query} context={context} insert={insert} close={close} bindKeys={bindKeys} onManage={onManage} />,
  };
}

/* -------------------------------------- Quản lý mẫu -------------------------------------- */

function TemplateForm({ initial, canShare, onSaved, onCancel }: { initial?: ConnectQuickReply; canShare: boolean; onSaved: () => void; onCancel: () => void }) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [shortcut, setShortcut] = useState(initial?.shortcut ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  // Thêm từ nhóm "Dùng chung" (người có quyền): mặc định là mẫu chung.
  const [shared, setShared] = useState(canShare);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const area = useRef<HTMLTextAreaElement>(null);
  const addVariable = (key: string) => {
    const element = area.current;
    const token = `{${key}}`;
    const start = element?.selectionStart ?? body.length;
    const end = element?.selectionEnd ?? body.length;
    setBody(body.slice(0, start) + token + body.slice(end));
    requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(start + token.length, start + token.length);
    });
  };
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const payload = { title, body, shortcut: shortcut.trim() ? shortcut : null };
      if (initial) await staffMessageApi.updateQuickReply(initial.id, payload);
      else await staffMessageApi.createQuickReply({ ...payload, shared });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được mẫu.');
    } finally {
      setBusy(false);
    }
  };
  const preview = normalizeQuickReplyShortcut(shortcut);
  return (
    <div className={mx.formGrid}>
      <label className={ui.field}>
        <span className={ui.label}>Tên mẫu</span>
        <input className={ui.input} value={title} maxLength={QUICK_REPLY_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} placeholder="Ví dụ: Chào khách" aria-label="Tên mẫu" />
      </label>
      <label className={ui.field}>
        <span className={ui.label}>Từ gõ tắt <Hint text="Gõ / rồi từ này trong khung chat để chèn nhanh. Không dấu, không khoảng trắng." /></span>
        <input className={ui.input} value={shortcut} maxLength={QUICK_REPLY_SHORTCUT_MAX + 1} onChange={(e) => setShortcut(e.target.value)} placeholder="chao" aria-label="Từ gõ tắt" />
        {shortcut.trim() ? <span className={ui.muted} style={{ fontSize: 12 }}>Gõ <b>/{preview ?? ''}</b> để chèn</span> : null}
      </label>
      <label className={ui.field}>
        <span className={ui.label}>Nội dung</span>
        <textarea ref={area} className={ui.input} rows={4} value={body} maxLength={QUICK_REPLY_BODY_MAX} onChange={(e) => setBody(e.target.value)} aria-label="Nội dung mẫu" />
      </label>
      <div className={mx.vars} aria-label="Chèn biến">
        {QUICK_REPLY_VARIABLES.map((variable) => (
          <button key={variable.key} type="button" className={`${ui.chip}`} onClick={() => addVariable(variable.key)} title={`Chèn {${variable.key}}`}>
            + {variable.label}
          </button>
        ))}
      </div>
      {!initial && canShare ? (
        <label className={ui.switchRow}>
          <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Dùng chung cho cả công ty
        </label>
      ) : null}
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      <div className={ui.actions}>
        <button type="button" className={ui.btn} onClick={onCancel}>Huỷ</button>
        <button type="button" className={`${ui.btn} ${ui.primary}`} disabled={busy || !title.trim() || !body.trim()} onClick={() => void save()}>
          {busy ? 'Đang lưu…' : 'Lưu mẫu'}
        </button>
      </div>
    </div>
  );
}

/**
 * Hộp "Mẫu trả lời nhanh" của nhân viên (Cài đặt Khách hàng / menu "Thêm" / "Quản lý mẫu" trong bảng "/"): hai nhóm Của tôi | Dùng chung; ai cũng tạo được
 * mẫu riêng, mẫu dùng chung cần quyền `connect.quick_reply.manage` (máy chủ kiểm lại).
 */
export function QuickRepliesManager({ onClose, initialTab = 'personal' }: { onClose: () => void; initialTab?: 'personal' | 'shared' }) {
  const [list, setList] = useState<ConnectQuickReplyList>();
  const [tab, setTab] = useState<'personal' | 'shared'>(initialTab);
  const [editing, setEditing] = useState<ConnectQuickReply | 'new' | null>(null);
  const [error, setError] = useState<string>();
  const reload = useCallback(() => {
    loadQuickReplies(true)
      .then((value) => {
        setList(value);
        setError(undefined);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được mẫu trả lời.'));
  }, []);
  useEffect(() => reload(), [reload]);
  const shown = (list?.items ?? []).filter((item) => item.scope === tab);
  let content: ReactNode;
  if (editing) {
    content = (
      <TemplateForm
        initial={editing === 'new' ? undefined : editing}
        canShare={Boolean(list?.canManageShared) && tab === 'shared'}
        onCancel={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          reload();
        }}
      />
    );
  } else {
    content = (
      <>
        <div className={ui.chips} role="tablist" aria-label="Nhóm mẫu" style={{ padding: 0 }}>
          <button type="button" role="tab" aria-selected={tab === 'personal'} className={ui.chip} onClick={() => setTab('personal')}>Của tôi</button>
          <button type="button" role="tab" aria-selected={tab === 'shared'} className={ui.chip} onClick={() => setTab('shared')}>Dùng chung</button>
        </div>
        {!list && !error ? <p className={ui.muted}>Đang tải…</p> : null}
        {list && shown.length === 0 ? <p className={ui.muted}>{tab === 'personal' ? 'Bạn chưa có mẫu riêng.' : 'Công ty chưa có mẫu dùng chung.'}</p> : null}
        <div>
          {shown.map((item) => (
            <div key={item.id} className={mx.templateRow}>
              <div style={{ minWidth: 0 }}>
                <b>{item.title}</b> {item.shortcut ? <code className={ui.muted}>/{item.shortcut}</code> : null}
                <div className={mx.pickerBody}>{item.body}</div>
              </div>
              {item.canEdit ? (
                <span style={{ display: 'flex', gap: 2 }}>
                  <button type="button" className={`${ui.icon} ${ui.iconMuted}`} aria-label={`Sửa mẫu ${item.title}`} onClick={() => setEditing(item)}><Pencil size={16} /></button>
                  <button
                    type="button"
                    className={`${ui.icon} ${ui.iconMuted}`}
                    aria-label={`Xoá mẫu ${item.title}`}
                    onClick={() => void staffMessageApi.deleteQuickReply(item.id).then(reload).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không xoá được mẫu.'))}
                  >
                    <Trash2 size={16} />
                  </button>
                </span>
              ) : null}
            </div>
          ))}
        </div>
        {tab === 'personal' || list?.canManageShared ? (
          <div className={ui.actions}>
            <button type="button" className={`${ui.btn} ${ui.primary}`} onClick={() => setEditing('new')}><Plus size={15} /> Thêm mẫu{tab === 'shared' ? ' dùng chung' : ''}</button>
          </div>
        ) : (
          <p className={ui.muted} style={{ fontSize: 12.5 }}>Chỉ người được cấp quyền “Quản lý mẫu trả lời nhanh dùng chung” mới thêm/sửa mẫu dùng chung.</p>
        )}
      </>
    );
  }
  return (
    <Dialog label="Mẫu trả lời nhanh" onClose={onClose} wide>
      <div className={ui.stack} style={{ padding: '0 16px 16px' }}>
        <p className={ui.muted} style={{ margin: 0, fontSize: 12.5 }}>Trong khung chat với khách, gõ <b>/</b> để chèn mẫu. Biến như {'{ten_khach}'} được thay bằng tên thật khi chèn.</p>
        {error ? <p className={ui.err} role="alert">{error}</p> : null}
        {content}
      </div>
    </Dialog>
  );
}
