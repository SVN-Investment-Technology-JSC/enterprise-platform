'use client';

import {
  CHAT_MAX_GROUP_MEMBERS,
  type ChatConversationView,
  type ChatGroupInfo,
  type ChatGroupMemberView,
  type ChatMemberRole,
  type ChatPerson,
} from '@enterprise-platform/contracts-chat';
import { MoreHorizontal, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { chatApi } from './chat-api';
import styles from './chat.module.scss';
import { DeleteConversationDialog } from './conversation-dialogs';
import { ConversationMenu } from './conversation-menu';
import type { MenuItemSpec } from './conversation-prefs';
import { mayRemoveMember, roleLabel, sortMembers } from './group-model';
import info from './group-info.module.scss';
import { DialogFrame } from './group-ui';
import { GroupMembers } from './group-members';
import { MemberPicker } from './member-picker';
import { UserAvatar } from './user-avatar';

type Pending =
  | { readonly kind: 'remove'; readonly userId: string }
  | { readonly kind: 'transfer'; readonly userId: string }
  | null;

/** Chữ bỏ dấu để tìm thành viên không phân biệt dấu/hoa thường. */
function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();
}

/**
 * "Thành viên nhóm" như Zalo: ô tìm, trưởng nhóm và phó nhóm xếp đầu kèm nhãn, nút "Thêm thành viên", menu "…" mỗi người
 * (Nhắn tin, bổ nhiệm/gỡ phó nhóm, nhường quyền trưởng nhóm, mời ra khỏi nhóm theo cấp bậc). Thêm người dùng bộ chọn thành viên có sẵn;
 * nhóm bật "duyệt thành viên mới" thì thành viên thường chỉ gửi được yêu cầu chờ duyệt (máy chủ quyết định, hộp báo lại).
 */
export function GroupMembersDialog({
  conversation,
  groupInfo,
  nameOf,
  people,
  me,
  startAdding = false,
  onClose,
  onConversation,
  onGroupInfo,
  onOpenDirect,
}: {
  conversation: ChatConversationView;
  groupInfo: ChatGroupInfo | null;
  nameOf: (userId: string) => string;
  people: readonly ChatPerson[];
  me: string;
  startAdding?: boolean;
  onClose: () => void;
  onConversation: (conversation: ChatConversationView) => void;
  onGroupInfo: (info: ChatGroupInfo) => void;
  onOpenDirect: (userId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(startAdding);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; userId: string } | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const myRole = conversation.myRole;
  const myId = me.toLowerCase();

  // Chưa tải được thông tin nhóm thì dựng tạm từ danh sách cuộc (mọi người là thành viên thường, người của mình theo `myRole`).
  const members: readonly ChatGroupMemberView[] = useMemo(
    () => groupInfo?.members ?? conversation.memberIds.map((userId) => ({ userId, role: (userId.toLowerCase() === myId && myRole ? myRole : 'member') as ChatMemberRole, joinedAt: '' })),
    [conversation.memberIds, groupInfo, myId, myRole],
  );
  const roleOf = (userId: string): ChatMemberRole => members.find((member) => member.userId.toLowerCase() === userId.toLowerCase())?.role ?? 'member';
  const memberSet = useMemo(() => new Set(members.map((member) => member.userId.toLowerCase())), [members]);
  const shown = useMemo(() => {
    const needle = fold(query.trim());
    return sortMembers(members, nameOf).filter((member) => !needle || fold(nameOf(member.userId)).includes(needle));
  }, [members, nameOf, query]);

  const run = async (work: () => Promise<void>, fallback = 'Không thực hiện được.') => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : fallback);
    } finally {
      setBusy(false);
    }
  };

  const itemsFor = (userId: string): MenuItemSpec[] => {
    const target = roleOf(userId);
    const items: MenuItemSpec[] = [{ id: 'dm', label: 'Nhắn tin', onSelect: () => onOpenDirect(userId) }];
    if (myRole === 'owner' && target !== 'owner') {
      items.push(
        target === 'deputy'
          ? { id: 'demote', label: 'Gỡ vai trò phó nhóm', onSelect: () => void run(async () => onGroupInfo(await chatApi.setMemberRole(conversation.id, userId, 'member'))) }
          : { id: 'promote', label: 'Bổ nhiệm làm phó nhóm', onSelect: () => void run(async () => onGroupInfo(await chatApi.setMemberRole(conversation.id, userId, 'deputy'))) },
        { id: 'transfer', label: 'Nhường quyền trưởng nhóm', onSelect: () => setPending({ kind: 'transfer', userId }) },
      );
    }
    if (mayRemoveMember(myRole, target)) {
      items.push({ id: 'remove', label: 'Mời ra khỏi nhóm', danger: true, separatorBefore: true, onSelect: () => setPending({ kind: 'remove', userId }) });
    }
    return items;
  };

  const room = Math.max(0, CHAT_MAX_GROUP_MEMBERS - conversation.memberCount);
  const submitAdd = () =>
    run(async () => {
      const before = conversation.memberCount;
      const next = await chatApi.addMembers(conversation.id, [...selected]);
      onConversation(next);
      if (next.memberCount === before) setNotice('Đã gửi yêu cầu, chờ trưởng nhóm hoặc phó nhóm duyệt.');
      else onGroupInfo(await chatApi.groupInfo(conversation.id));
      setSelected([]);
      setAdding(false);
    }, 'Không thêm được thành viên.');

  return (
    <>
      <DialogFrame
        labelId="chat-group-members"
        title={adding ? 'Thêm thành viên' : 'Thành viên nhóm'}
        subtitle={adding ? `Còn chỗ cho ${room} người` : `${conversation.memberCount} thành viên`}
        onClose={onClose}
        foot={
          adding ? (
            <>
              <span className={styles.footInfo}>{selected.length > 0 ? `Đã chọn ${selected.length} người` : 'Chưa chọn ai'}</span>
              <button
                type="button"
                className={styles.ghost}
                disabled={busy}
                onClick={() => {
                  setSelected([]);
                  setAdding(false);
                }}
              >
                Huỷ
              </button>
              <button type="button" className={styles.primary} disabled={busy || selected.length === 0} onClick={() => void submitAdd()}>
                {busy ? 'Đang thêm…' : 'Thêm'}
              </button>
            </>
          ) : undefined
        }
      >
        {adding ? (
          <MemberPicker people={people} me={me} locked={memberSet} selected={selected} onChange={setSelected} maxSelected={room} />
        ) : (
          <>
            <div className={info.searchBox}>
              <Search aria-hidden="true" />
              <input type="search" value={query} placeholder="Tìm thành viên" aria-label="Tìm thành viên" onChange={(event) => setQuery(event.target.value)} />
            </div>
            <button type="button" className={styles.ghost} onClick={() => setAdding(true)} disabled={room === 0}>
              Thêm thành viên
            </button>
            {notice ? <p className={styles.dialogText}>{notice}</p> : null}
            {shown.length === 0 ? (
              <p className={styles.emptyList}>Không có thành viên nào khớp.</p>
            ) : (
              <GroupMembers
                memberIds={shown.map((member) => member.userId)}
                me={me}
                nameOf={nameOf}
                canRemove={false}
                renderRemove={() => null}
                renderRow={(userId, position) => {
                  const role = roleOf(userId);
                  const label = roleLabel(role);
                  const own = userId.toLowerCase() === myId;
                  return (
                    <div className={info.memberLine}>
                      <UserAvatar userId={userId} size={34} />
                      <span className={info.memberLineText}>
                        <strong>
                          {nameOf(userId)}
                          {own ? ' (bạn)' : ''}
                        </strong>
                        {label ? <small className={info.roleTag}>{label}</small> : position ? <small>{position}</small> : null}
                      </span>
                      {!own ? (
                        <button
                          type="button"
                          className={styles.iconButton}
                          aria-label={`Tuỳ chọn ${nameOf(userId)}`}
                          aria-haspopup="menu"
                          onClick={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            setMenu(menu?.userId === userId ? null : { x: rect.right, y: rect.bottom + 4, userId });
                          }}
                        >
                          <MoreHorizontal aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  );
                }}
              />
            )}
          </>
        )}
        {error ? (
          <p className={styles.formError} role="alert">
            {error}
          </p>
        ) : null}
      </DialogFrame>
      {menu ? <ConversationMenu x={menu.x} y={menu.y} label={`Tuỳ chọn ${nameOf(menu.userId)}`} items={itemsFor(menu.userId)} onClose={() => setMenu(null)} /> : null}
      {pending?.kind === 'remove' ? (
        <DeleteConversationDialog
          title="Mời ra khỏi nhóm?"
          name={nameOf(pending.userId)}
          description="Người này sẽ không còn xem và gửi tin trong nhóm."
          confirmLabel="Mời ra"
          busyLabel="Đang mời ra…"
          errorFallback="Không mời được người này ra khỏi nhóm."
          onConfirm={async () => {
            onConversation(await chatApi.removeMember(conversation.id, pending.userId));
            onGroupInfo(await chatApi.groupInfo(conversation.id));
          }}
          onClose={() => setPending(null)}
        />
      ) : null}
      {pending?.kind === 'transfer' ? (
        <DeleteConversationDialog
          title="Nhường quyền trưởng nhóm?"
          name={nameOf(pending.userId)}
          description="Bạn sẽ trở thành thành viên thường và không thể tự lấy lại quyền trưởng nhóm."
          confirmLabel="Nhường quyền"
          busyLabel="Đang nhường quyền…"
          errorFallback="Không nhường được quyền trưởng nhóm."
          onConfirm={async () => {
            onGroupInfo(await chatApi.transferOwner(conversation.id, pending.userId));
            onConversation(await chatApi.conversation(conversation.id));
          }}
          onClose={() => setPending(null)}
        />
      ) : null}
    </>
  );
}

