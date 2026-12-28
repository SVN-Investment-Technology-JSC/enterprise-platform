'use client';

import type { ChatGroupSettings, ChatNoteView, ChatPollView } from '@enterprise-platform/contracts-chat';
import type { ConnectPerson } from '@enterprise-platform/contracts-connect';
import { ConversationMenu, DeleteConversationDialog, type MenuItemSpec } from '@enterprise-platform/feature-chat';
import { Check, ImagePlus, MoreHorizontal, Pin, Plus, Trash2, UserCheck, UserPlus, UserX } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createGroupApi, staffApi, type ConnectBackend, type GroupInfo } from './connect-api';
import styles from './connect.module.css';
import { PersonPicker } from './staff-contact';
import { AddCustomersDialog } from './staff-group-manage';
import { ConnectIcon } from './connect-icon';
import { Avatar } from './ui-parts';

type GroupMember = GroupInfo['members'][number];

const ROLE_LABEL = { owner: 'Trưởng nhóm', deputy: 'Phó nhóm', member: '' } as const;
/** Thiết lập nhóm: nhãn ngắn, tắt thì chỉ trưởng/phó nhóm làm được. */
const SETTING_LABELS: ReadonlyArray<{ key: keyof ChatGroupSettings; label: string }> = [
  { key: 'membersEditInfo', label: 'Thành viên đổi tên, ảnh nhóm' },
  { key: 'membersPin', label: 'Thành viên ghim, ghi chú, bình chọn' },
  { key: 'membersPost', label: 'Thành viên gửi tin' },
  { key: 'joinApproval', label: 'Duyệt người vào nhóm' },
];

/** Các mục menu "⋯" của một thành viên; rỗng thì không có nút. */
export function memberMenuItems(input: {
  readonly member: Pick<GroupMember, 'userId' | 'type' | 'role'>;
  readonly meId: string;
  readonly isOwner: boolean;
  readonly canRemove: boolean;
  readonly canMessage: boolean;
  readonly onRole: (role: 'deputy' | 'member') => void;
  readonly onTransfer: () => void;
  readonly onRemove: () => void;
  readonly onMessage: () => void;
}): MenuItemSpec[] {
  const { member, meId } = input;
  const items: MenuItemSpec[] = [];
  const me = member.userId === meId;
  if (input.canMessage && member.type === 'customer' && !me) items.push({ id: 'message', label: 'Nhắn riêng', onSelect: input.onMessage });
  if (input.isOwner && member.role !== 'owner') {
    items.push({ id: 'role', label: member.role === 'deputy' ? 'Bỏ phó nhóm' : 'Làm phó nhóm', onSelect: () => input.onRole(member.role === 'deputy' ? 'member' : 'deputy') });
    items.push({ id: 'transfer', label: 'Nhường trưởng nhóm', onSelect: input.onTransfer });
  }
  if (input.canRemove && !me && member.role !== 'owner') items.push({ id: 'remove', label: 'Mời ra khỏi nhóm', danger: true, separatorBefore: items.length > 0, onSelect: input.onRemove });
  return items;
}

/**
 * Quản lý nhóm nâng cao cho CẢ khách và nhân viên (cùng đường dẫn API): đổi tên/ảnh (một hàng), thành viên (ảnh + tên một dòng + nhãn vai trò + MỘT nút "⋯" mở menu
 * Làm/Bỏ phó, Nhường trưởng, Nhắn riêng, Mời ra), thiết lập, duyệt vào nhóm, ghi chú, bình chọn. Nút nào không được phép thì ẩn (không hiện rồi báo lỗi).
 * `manageMembers` (chỉ nhân viên có quyền quản lý nhóm khách): thêm khách, thêm đồng nghiệp, mời ra khỏi nhóm.
 */
export function GroupPanel({ kind, conversationId, meId, people, backend, onChanged, manageMembers = false, onMessage }: {
  kind: 'customer' | 'staff';
  conversationId: string;
  meId: string;
  people: readonly ConnectPerson[];
  backend: ConnectBackend;
  onChanged?: () => void;
  manageMembers?: boolean;
  /** Nhân viên: "Nhắn riêng" với một khách trong nhóm (mục của menu ⋯). */
  onMessage?: (customerUserId: string) => void;
}) {
  const api = useMemo(() => createGroupApi(kind), [kind]);
  const [info, setInfo] = useState<GroupInfo>();
  const [notes, setNotes] = useState<ChatNoteView[]>([]);
  const [polls, setPolls] = useState<ChatPollView[]>([]);
  const [error, setError] = useState<string>();
  const [title, setTitle] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState('');
  const [pollOpen, setPollOpen] = useState(false);
  const [avatar, setAvatar] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState<'customer' | 'staff'>();
  const [removing, setRemoving] = useState<GroupMember>();
  const [menu, setMenu] = useState<{ member: GroupMember; x: number; y: number }>();
  const names = useMemo(() => new Map(people.map((p) => [p.id, p.displayName])), [people]);
  const canMembers = manageMembers && kind === 'staff';

  const load = useCallback(async () => {
    try {
      const [i, n, p] = await Promise.all([api.info(conversationId), api.notes(conversationId), api.polls(conversationId)]);
      setInfo(i);
      setNotes(n);
      setPolls(p);
      setError(undefined);
      api.avatarUrl(conversationId).then((a) => setAvatar(a.url)).catch(() => setAvatar(undefined));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được thông tin nhóm.');
    }
  }, [api, conversationId]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = (work: Promise<unknown>) => work.then(() => load()).then(() => onChanged?.()).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Thao tác không thành công.'));
  if (!info) return error ? <p className={styles.err} role="alert">{error}</p> : null;
  const allowed = (key: 'membersEditInfo' | 'membersPin') => info.canManage || info.settings[key];
  const nameOf = (m: Pick<GroupMember, 'userId'>) => (m.userId === meId ? 'Bạn' : (names.get(m.userId) ?? 'Thành viên'));
  const itemsFor = (m: GroupMember) =>
    memberMenuItems({
      member: m,
      meId,
      isOwner: info.isOwner,
      canRemove: canMembers,
      canMessage: Boolean(onMessage),
      onRole: (role) => void act(api.setRole(conversationId, m.userId, role)),
      onTransfer: () => void act(api.transferOwner(conversationId, m.userId)),
      onRemove: () => setRemoving(m),
      onMessage: () => onMessage?.(m.userId),
    });
  // Trưởng nhóm đứng đầu, rồi phó, rồi khách, rồi đồng nghiệp (giữ thứ tự máy chủ trong từng nhóm).
  const rank = (m: GroupMember) => (m.role === 'owner' ? 0 : m.role === 'deputy' ? 1 : m.type === 'customer' ? 2 : 3);
  const members = [...info.members].sort((a, b) => rank(a) - rank(b));

  return (
    <div style={{ display: 'grid', gap: 8 }} aria-label="Quản lý nhóm">
      {error ? <p className={styles.err} role="alert">{error}</p> : null}
      {allowed('membersEditInfo') || avatar ? (
        <div className={styles.groupEdit}>
          {avatar ? <img src={avatar} alt="Ảnh nhóm" width={32} height={32} className={styles.groupAvatar} /> : null}
          {allowed('membersEditInfo') ? (
            <>
              <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void act(backend.upload(conversationId, file).then((id) => api.setAvatar(conversationId, id)));
                if (fileInput.current) fileInput.current.value = '';
              }} />
              <button type="button" className={styles.iconBtn} aria-label="Đổi ảnh nhóm" title="Đổi ảnh nhóm" onClick={() => fileInput.current?.click()}><ImagePlus size={16} /></button>
              {avatar ? <button type="button" className={styles.iconBtn} aria-label="Gỡ ảnh nhóm" title="Gỡ ảnh nhóm" onClick={() => void act(api.removeAvatar(conversationId))}><Trash2 size={15} /></button> : null}
              <form className={styles.groupRename} onSubmit={(e) => { e.preventDefault(); if (title.trim()) void act(api.rename(conversationId, title.trim()).then(() => setTitle(''))); }}>
                <input className={styles.input} aria-label="Đổi tên nhóm" placeholder="Đổi tên nhóm" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
                <button type="submit" className={styles.iconBtn} aria-label="Lưu tên nhóm" title="Lưu tên nhóm" disabled={!title.trim()}><Check size={16} /></button>
              </form>
            </>
          ) : null}
        </div>
      ) : null}

      <div className={styles.memberHead}>
        <strong>Thành viên ({info.members.length})</strong>
        {canMembers ? (
          <span className={styles.memberAdd}>
            <button type="button" className={styles.chip} onClick={() => setAdding('customer')}><UserPlus size={12} /> Thêm khách</button>
            <button type="button" className={styles.chip} onClick={() => setAdding('staff')}><UserPlus size={12} /> Thêm đồng nghiệp</button>
          </span>
        ) : null}
      </div>
      <ul className={styles.memberList} aria-label="Thành viên nhóm">
        {members.map((m) => {
          const name = nameOf(m);
          const items = itemsFor(m);
          return (
            <li key={m.userId} className={styles.memberRow}>
              <Avatar seed={m.userId} name={m.userId === meId ? (names.get(m.userId) ?? name) : name} size={32} />
              <span className={styles.memberName} title={name}>{name}</span>
              {m.type === 'customer' ? <span className={styles.memberRole}>Khách</span> : null}
              {m.role !== 'member' ? <span className={`${styles.memberRole} ${styles.memberRoleStrong}`}>{ROLE_LABEL[m.role]}</span> : null}
              {items.length > 0 ? (
                <button
                  type="button"
                  className={styles.iconBtn}
                  aria-label={`Tuỳ chọn cho ${name}`}
                  aria-haspopup="menu"
                  aria-expanded={menu?.member.userId === m.userId}
                  onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ member: m, x: r.right - 4, y: r.bottom + 2 }); }}
                >
                  <ConnectIcon slot="connect.member.menu" icon={MoreHorizontal} />
                </button>
              ) : <span className={styles.memberMoreGap} aria-hidden="true" />}
            </li>
          );
        })}
      </ul>
      {menu ? <ConversationMenu x={menu.x} y={menu.y} label={`Tuỳ chọn cho ${nameOf(menu.member)}`} items={itemsFor(menu.member)} onClose={() => setMenu(undefined)} /> : null}

      {info.canManage ? (
        <>
          <strong>Thiết lập</strong>
          <div className={styles.settingList}>
            {SETTING_LABELS.map((s) => (
              <label key={s.key} className={styles.settingRow}>
                <input type="checkbox" checked={info.settings[s.key]} onChange={(e) => void act(api.settings(conversationId, { [s.key]: e.target.checked }))} /> <span>{s.label}</span>
              </label>
            ))}
          </div>
          {info.joinRequests.length > 0 ? <strong>Chờ duyệt ({info.joinRequests.length})</strong> : null}
          {info.joinRequests.map((r) => (
            <div key={r.userId} className={styles.memberRow}>
              <Avatar seed={r.userId} name={r.name} size={32} />
              <span className={styles.memberName} title={r.name}>{r.name}</span>
              <button type="button" className={styles.iconBtn} aria-label={`Duyệt ${r.name}`} title="Duyệt" onClick={() => void act(api.decideJoin(conversationId, r.userId, true))}><UserCheck size={15} /></button>
              <button type="button" className={styles.iconBtn} aria-label={`Từ chối ${r.name}`} title="Từ chối" onClick={() => void act(api.decideJoin(conversationId, r.userId, false))}><UserX size={15} /></button>
            </div>
          ))}
        </>
      ) : null}

      <strong>Ghi chú</strong>
      {notes.map((n) => (
        <div key={n.id} className={styles.bar} style={{ display: 'grid' }}>
          <span><strong>{n.title}</strong>{n.pinned ? <> <Pin size={11} /></> : null}</span>
          {n.body ? <span>{n.body}</span> : null}
          {allowed('membersPin') ? (
            <span className={styles.reactions}>
              <button type="button" className={styles.chip} onClick={() => void act(api.updateNote(conversationId, n.id, { pinned: !n.pinned }))}>{n.pinned ? 'Bỏ ghim' : 'Ghim'}</button>
              <button type="button" className={styles.chip} onClick={() => void act(api.deleteNote(conversationId, n.id))}>Xoá</button>
            </span>
          ) : null}
        </div>
      ))}
      {allowed('membersPin') ? (
        <div className={styles.reactions}>
          <input className={styles.input} aria-label="Ghi chú mới" placeholder="Ghi chú mới" value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} maxLength={120} style={{ flex: 1 }} />
          <button type="button" className={styles.btn} disabled={!noteDraft.trim()} onClick={() => void act(api.createNote(conversationId, { title: noteDraft.trim() }).then(() => setNoteDraft('')))}><Plus size={14} /></button>
        </div>
      ) : null}

      <strong>Bình chọn</strong>
      {polls.map((p) => (
        <div key={p.id} className={styles.bar} style={{ display: 'grid' }}>
          <strong>{p.question}{p.closed ? ' (đã đóng)' : ''}</strong>
          {p.options.map((o) => (
            <button key={o.id} type="button" className={styles.chip} disabled={p.closed} aria-pressed={o.voted} style={o.voted ? { borderColor: 'var(--c-brand)' } : undefined}
              onClick={() => void act(api.vote(conversationId, p.id, p.multiple ? (o.voted ? p.options.filter((x) => x.voted && x.id !== o.id).map((x) => x.id) : [...p.options.filter((x) => x.voted).map((x) => x.id), o.id]) : o.voted ? [] : [o.id]))}>
              {o.label} · {o.voteCount}
            </button>
          ))}
          {!p.closed && (info.canManage || p.createdBy === meId) ? <button type="button" className={styles.chip} onClick={() => void act(api.closePoll(conversationId, p.id))}>Đóng bình chọn</button> : null}
        </div>
      ))}
      {allowed('membersPin') && !pollOpen ? (
        <button type="button" className={styles.chip} style={{ justifySelf: 'start' }} onClick={() => setPollOpen(true)}><Plus size={12} /> Tạo bình chọn</button>
      ) : null}
      {allowed('membersPin') && pollOpen ? (
        <div style={{ display: 'grid', gap: 4 }}>
          <input className={styles.input} aria-label="Câu hỏi bình chọn" placeholder="Câu hỏi" value={pollQuestion} onChange={(e) => setPollQuestion(e.target.value)} maxLength={200} />
          <input className={styles.input} aria-label="Các lựa chọn" placeholder="Lựa chọn, cách nhau bằng dấu ;" value={pollOptions} onChange={(e) => setPollOptions(e.target.value)} />
          <span style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
            <button type="button" className={styles.btn} onClick={() => setPollOpen(false)}>Huỷ</button>
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} disabled={!pollQuestion.trim() || pollOptions.split(';').filter((x) => x.trim()).length < 2}
              onClick={() => void act(api.createPoll(conversationId, { question: pollQuestion.trim(), options: pollOptions.split(';').map((x) => x.trim()).filter(Boolean) }).then(() => { setPollQuestion(''); setPollOptions(''); setPollOpen(false); }))}>Tạo</button>
          </span>
        </div>
      ) : null}
      {adding === 'customer' ? (
        <AddCustomersDialog
          exclude={info.members.filter((m) => m.type === 'customer').map((m) => m.userId)}
          onConfirm={(ids) => staffApi.updateGroupMembers(conversationId, { addCustomerIds: ids }).then(() => load()).then(() => onChanged?.())}
          onClose={() => setAdding(undefined)}
        />
      ) : null}
      {adding === 'staff' ? (
        <PersonPicker
          meId={meId}
          title="Thêm đồng nghiệp vào nhóm"
                    multi
          confirmLabel="Thêm"
          exclude={info.members.filter((m) => m.type === 'staff').map((m) => m.userId)}
          onConfirm={(ids) => staffApi.updateGroupMembers(conversationId, { addStaffUserIds: ids }).then(() => load()).then(() => onChanged?.())}
          onClose={() => setAdding(undefined)}
        />
      ) : null}
      {removing ? (
        <DeleteConversationDialog
          title="Mời ra khỏi nhóm?"
          name={names.get(removing.userId) ?? 'Thành viên'}
          description="Có thể thêm lại sau."
          confirmLabel="Mời ra"
          busyLabel="Đang mời ra…"
          errorFallback="Không mời ra khỏi nhóm được."
          onConfirm={async () => {
            await staffApi.updateGroupMembers(conversationId, { removeMembers: [{ type: removing.type, id: removing.userId }] });
            await load();
            onChanged?.();
          }}
          onClose={() => setRemoving(undefined)}
        />
      ) : null}
    </div>
  );
}
