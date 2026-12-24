'use client';

import type { ChatGroupSettings, ChatNoteView, ChatPollView } from '@enterprise-platform/contracts-chat';
import type { ConnectPerson } from '@enterprise-platform/contracts-connect';
import { DeleteConversationDialog } from '@enterprise-platform/feature-chat';
import { Crown, ImagePlus, Pencil, Pin, Plus, Trash2, UserCheck, UserPlus, UserX, Vote } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createGroupApi, staffApi, type ConnectBackend, type GroupInfo } from './connect-api';
import styles from './connect.module.css';
import { Hint, PersonPicker } from './staff-contact';
import { AddCustomersDialog } from './staff-group-manage';

type GroupMember = GroupInfo['members'][number];

const ROLE_LABEL = { owner: 'Trưởng nhóm', deputy: 'Phó nhóm', member: '' } as const;
const SETTING_LABELS: ReadonlyArray<{ key: keyof ChatGroupSettings; label: string; hint: string }> = [
  { key: 'membersEditInfo', label: 'Thành viên đổi tên, ảnh nhóm', hint: 'Tắt: chỉ trưởng/phó nhóm đổi.' },
  { key: 'membersPin', label: 'Thành viên ghim, ghi chú, bình chọn', hint: 'Tắt: chỉ trưởng/phó nhóm tạo.' },
  { key: 'membersPost', label: 'Thành viên gửi tin', hint: 'Tắt: chỉ trưởng/phó nhóm gửi tin.' },
  { key: 'joinApproval', label: 'Duyệt người vào nhóm', hint: 'Người vào bằng link phải được trưởng/phó nhóm duyệt.' },
];

/**
 * Quản lý nhóm nâng cao cho CẢ khách và nhân viên (cùng đường dẫn API): thành viên và vai trò, thiết lập, duyệt vào nhóm, ghi chú, bình chọn, đổi tên/ảnh.
 * Nút nào không được phép thì ẩn (không hiện rồi báo lỗi). `manageMembers` (chỉ nhân viên có quyền quản lý nhóm khách): thêm khách, thêm đồng nghiệp, mời ra khỏi nhóm.
 */
export function GroupPanel({ kind, conversationId, meId, people, backend, onChanged, manageMembers = false }: { kind: 'customer' | 'staff'; conversationId: string; meId: string; people: readonly ConnectPerson[]; backend: ConnectBackend; onChanged?: () => void; manageMembers?: boolean }) {
  const api = useMemo(() => createGroupApi(kind), [kind]);
  const [info, setInfo] = useState<GroupInfo>();
  const [notes, setNotes] = useState<ChatNoteView[]>([]);
  const [polls, setPolls] = useState<ChatPollView[]>([]);
  const [error, setError] = useState<string>();
  const [title, setTitle] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState('');
  const [avatar, setAvatar] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState<'customer' | 'staff'>();
  const [removing, setRemoving] = useState<GroupMember>();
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

  return (
    <div style={{ display: 'grid', gap: 8 }} aria-label="Quản lý nhóm">
      {error ? <p className={styles.err} role="alert">{error}</p> : null}
      <div className={styles.reactions} style={{ alignItems: 'center' }}>
        {avatar ? <img src={avatar} alt="Ảnh nhóm" width={40} height={40} style={{ borderRadius: 8, objectFit: 'cover' }} /> : null}
        {allowed('membersEditInfo') ? (
          <>
            <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void act(backend.upload(conversationId, file).then((id) => api.setAvatar(conversationId, id)));
              if (fileInput.current) fileInput.current.value = '';
            }} />
            <button type="button" className={styles.btn} onClick={() => fileInput.current?.click()}><ImagePlus size={14} /> Ảnh nhóm</button>
            {avatar ? <button type="button" className={styles.iconBtn} aria-label="Gỡ ảnh nhóm" onClick={() => void act(api.removeAvatar(conversationId))}><Trash2 size={14} /></button> : null}
            <input className={styles.input} aria-label="Đổi tên nhóm" placeholder="Tên mới" value={title} onChange={(e) => setTitle(e.target.value)} style={{ maxWidth: '8rem', padding: '4px 8px' }} />
            <button type="button" className={styles.btn} disabled={!title.trim()} onClick={() => void act(api.rename(conversationId, title.trim()).then(() => setTitle('')))}><Pencil size={14} /></button>
          </>
        ) : null}
      </div>

      <div className={styles.reactions} style={{ alignItems: 'center' }}>
        <strong style={{ flex: 1 }}>Thành viên ({info.members.length})</strong>
        {canMembers ? (
          <>
            <button type="button" className={styles.chip} onClick={() => setAdding('customer')}><UserPlus size={12} /> Thêm khách</button>
            <button type="button" className={styles.chip} onClick={() => setAdding('staff')}><UserPlus size={12} /> Thêm đồng nghiệp</button>
          </>
        ) : null}
      </div>
      {info.members.map((m) => (
        <div key={m.userId} className={styles.bar} style={{ flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            {m.userId === meId ? 'Bạn' : (names.get(m.userId) ?? 'Thành viên')} {m.type === 'customer' ? <span className={styles.tag}>Khách</span> : null} {m.role !== 'member' ? <span className={styles.tag}><Crown size={11} /> {ROLE_LABEL[m.role]}</span> : null}
          </span>
          {info.isOwner && m.role !== 'owner' ? (
            <>
              <button type="button" className={styles.chip} onClick={() => void act(api.setRole(conversationId, m.userId, m.role === 'deputy' ? 'member' : 'deputy'))}>{m.role === 'deputy' ? 'Gỡ phó' : 'Làm phó'}</button>
              <button type="button" className={styles.chip} onClick={() => void act(api.transferOwner(conversationId, m.userId))}>Nhường trưởng</button>
            </>
          ) : null}
          {canMembers && m.userId !== meId && m.role !== 'owner' ? (
            <button type="button" className={styles.chip} aria-label={`Mời ${names.get(m.userId) ?? 'thành viên'} ra khỏi nhóm`} onClick={() => setRemoving(m)}>Mời ra</button>
          ) : null}
        </div>
      ))}

      {info.canManage ? (
        <>
          <strong>Thiết lập</strong>
          {SETTING_LABELS.map((s) => (
            <label key={s.key} className={styles.reactions}>
              <input type="checkbox" checked={info.settings[s.key]} onChange={(e) => void act(api.settings(conversationId, { [s.key]: e.target.checked }))} /> {s.label} <Hint text={s.hint} />
            </label>
          ))}
          {info.joinRequests.length > 0 ? <strong>Chờ duyệt ({info.joinRequests.length})</strong> : null}
          {info.joinRequests.map((r) => (
            <div key={r.userId} className={styles.bar}>
              <span style={{ flex: 1 }}>{r.name}</span>
              <button type="button" className={styles.iconBtn} aria-label={`Duyệt ${r.name}`} onClick={() => void act(api.decideJoin(conversationId, r.userId, true))}><UserCheck size={14} /></button>
              <button type="button" className={styles.iconBtn} aria-label={`Từ chối ${r.name}`} onClick={() => void act(api.decideJoin(conversationId, r.userId, false))}><UserX size={14} /></button>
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

      <strong><Vote size={14} /> Bình chọn</strong>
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
      {allowed('membersPin') ? (
        <div style={{ display: 'grid', gap: 4 }}>
          <input className={styles.input} aria-label="Câu hỏi bình chọn" placeholder="Câu hỏi" value={pollQuestion} onChange={(e) => setPollQuestion(e.target.value)} maxLength={200} />
          <input className={styles.input} aria-label="Các lựa chọn" placeholder="Lựa chọn, cách nhau bằng dấu ;" value={pollOptions} onChange={(e) => setPollOptions(e.target.value)} />
          <button type="button" className={styles.btn} disabled={!pollQuestion.trim() || pollOptions.split(';').filter((x) => x.trim()).length < 2}
            onClick={() => void act(api.createPoll(conversationId, { question: pollQuestion.trim(), options: pollOptions.split(';').map((x) => x.trim()).filter(Boolean) }).then(() => { setPollQuestion(''); setPollOptions(''); }))}>Tạo bình chọn</button>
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
          description="Đồng nghiệp được thêm xem được lịch sử nhóm và nhắn với khách trong nhóm."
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
          description={removing.type === 'customer' ? 'Khách không còn xem và nhắn trong nhóm này nữa. Có thể thêm lại sau.' : 'Đồng nghiệp không còn xem và nhắn trong nhóm này nữa. Có thể thêm lại sau.'}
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
