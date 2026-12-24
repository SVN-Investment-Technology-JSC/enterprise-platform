'use client';

import type { ChatConversationView, ChatGroupInfo, ChatGroupSettings } from '@enterprise-platform/contracts-chat';
import { toast } from '@enterprise-platform/shared-ui';
import { ChevronLeft, Copy, Crown, RefreshCw, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { chatApi } from './chat-api';
import styles from './chat.module.scss';
import { DeleteConversationDialog } from './conversation-dialogs';
import { groupSettingsOf, inviteUrl, sortMembers } from './group-model';
import info from './group-info.module.scss';
import { DialogFrame, Switch } from './group-ui';
import { UserAvatar } from './user-avatar';

const SETTING_ROWS: readonly { readonly key: keyof ChatGroupSettings; readonly label: string }[] = [
  { key: 'membersEditInfo', label: 'Thay đổi tên & ảnh đại diện của nhóm' },
  { key: 'membersPin', label: 'Ghim tin nhắn, ghi chú, bình chọn lên đầu hội thoại' },
  { key: 'membersPost', label: 'Gửi tin nhắn' },
];

/**
 * "Quản lý nhóm" (trưởng nhóm và phó nhóm), như Zalo: những việc thành viên được làm, chế độ phê duyệt thành viên mới kèm danh sách chờ
 * duyệt, link tham gia nhóm; trưởng nhóm có thêm "Chuyển quyền trưởng nhóm" và "Giải tán nhóm".
 */
export function GroupManageDialog({
  conversation,
  groupInfo,
  nameOf,
  me,
  onGroupInfo,
  onConversation,
  onDissolved,
  onClose,
}: {
  conversation: ChatConversationView;
  groupInfo: ChatGroupInfo | null;
  nameOf: (userId: string) => string;
  me: string;
  onGroupInfo: (info: ChatGroupInfo) => void;
  onConversation: (conversation: ChatConversationView) => void;
  onDissolved: () => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<'main' | 'transfer'>('main');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'dissolve' | { userId: string } | null>(null);
  const owner = conversation.myRole === 'owner';
  const settings = groupInfo?.settings ?? groupSettingsOf(conversation);
  const token = groupInfo?.inviteToken ?? null;
  const requests = groupInfo?.joinRequests ?? [];
  const candidates = useMemo(
    () => sortMembers((groupInfo?.members ?? []).filter((member) => member.userId.toLowerCase() !== me.toLowerCase()), nameOf),
    [groupInfo, me, nameOf],
  );

  const run = async (work: () => Promise<void>, fallback: string) => {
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

  const setSetting = (key: keyof ChatGroupSettings, value: boolean) =>
    run(async () => {
      const next = await chatApi.updateGroupSettings(conversation.id, { [key]: value });
      onGroupInfo(next);
      onConversation({ ...conversation, groupSettings: next.settings });
    }, 'Không đổi được thiết lập nhóm.');

  const copy = async () => {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(inviteUrl(token));
      toast.success('Đã sao chép link tham gia nhóm.');
    } catch {
      toast.error('Không sao chép được link.');
    }
  };

  if (view === 'transfer') {
    return (
      <>
        <DialogFrame labelId="chat-group-transfer" title="Chuyển quyền trưởng nhóm" onClose={onClose}>
          <button type="button" className={info.miniButton} style={{ alignSelf: 'flex-start' }} onClick={() => setView('main')}>
            <ChevronLeft aria-hidden="true" /> Quay lại
          </button>
          <div role="list" aria-label="Thành viên">
            {candidates.map((member) => (
              <div key={member.userId} role="listitem" className={info.memberLine}>
                <UserAvatar userId={member.userId} size={34} />
                <span className={info.memberLineText}>
                  <strong>{nameOf(member.userId)}</strong>
                </span>
                <button type="button" className={info.miniButton} onClick={() => setConfirm({ userId: member.userId })}>
                  Chọn
                </button>
              </div>
            ))}
          </div>
        </DialogFrame>
        {confirm && confirm !== 'dissolve' ? (
          <DeleteConversationDialog
            title="Chuyển quyền trưởng nhóm?"
            name={nameOf(confirm.userId)}
            description="Bạn sẽ trở thành thành viên thường và không thể tự lấy lại quyền trưởng nhóm."
            confirmLabel="Chuyển quyền"
            busyLabel="Đang chuyển…"
            errorFallback="Không chuyển được quyền trưởng nhóm."
            onConfirm={async () => {
              onGroupInfo(await chatApi.transferOwner(conversation.id, confirm.userId));
              onConversation(await chatApi.conversation(conversation.id));
              onClose();
            }}
            onClose={() => setConfirm(null)}
          />
        ) : null}
      </>
    );
  }

  return (
    <>
      <DialogFrame labelId="chat-group-manage" title="Quản lý nhóm" onClose={onClose}>
        <div className={info.manageGroup}>
          <p className={info.manageTitle}>Cho phép các thành viên trong nhóm:</p>
          {/* Nhóm chung công ty: tên/ảnh chỉ người có quyền quản lý cuộc chung hoặc trưởng nhóm đổi (máy chủ bỏ qua thiết lập này). */}
          {SETTING_ROWS.filter((row) => !(conversation.companyWide && row.key === 'membersEditInfo')).map((row) => (
            <div key={row.key} className={info.manageRow}>
              <span>{row.label}</span>
              <Switch checked={settings[row.key]} label={row.label} disabled={busy} onChange={(value) => void setSetting(row.key, value)} />
            </div>
          ))}
        </div>

        <div className={info.manageGroup}>
          <div className={info.manageRow}>
            <span>Chế độ phê duyệt thành viên mới</span>
            <Switch checked={settings.joinApproval} label="Chế độ phê duyệt thành viên mới" disabled={busy} onChange={(value) => void setSetting('joinApproval', value)} />
          </div>
          {requests.length > 0 ? (
            <>
              <p className={info.manageTitle}>Chờ duyệt ({requests.length})</p>
              {requests.map((request) => (
                <div key={request.userId} className={info.requestLine}>
                  <UserAvatar userId={request.userId} size={30} />
                  <span className={info.memberLineText}>
                    <strong>{nameOf(request.userId)}</strong>
                    {request.requestedBy.toLowerCase() !== request.userId.toLowerCase() ? <small>{nameOf(request.requestedBy)} thêm</small> : null}
                  </span>
                  <button
                    type="button"
                    className={info.miniButton}
                    disabled={busy}
                    onClick={() => void run(async () => onGroupInfo(await chatApi.rejectJoin(conversation.id, request.userId)), 'Không từ chối được.')}
                  >
                    Từ chối
                  </button>
                  <button
                    type="button"
                    className={info.miniButton}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        onGroupInfo(await chatApi.approveJoin(conversation.id, request.userId));
                        onConversation(await chatApi.conversation(conversation.id));
                      }, 'Không duyệt được.')
                    }
                  >
                    Duyệt
                  </button>
                </div>
              ))}
            </>
          ) : null}
        </div>

        <div className={info.manageGroup}>
          <div className={info.manageRow}>
            <span>Cho phép dùng link tham gia nhóm</span>
            <Switch
              checked={token !== null}
              label="Cho phép dùng link tham gia nhóm"
              disabled={busy}
              onChange={(value) => void run(async () => onGroupInfo(value ? await chatApi.createInvite(conversation.id) : await chatApi.revokeInvite(conversation.id)), 'Không đổi được link tham gia nhóm.')}
            />
          </div>
          {token ? (
            <>
              <div className={info.linkRow}>
                <code title={inviteUrl(token)}>{inviteUrl(token)}</code>
                <button type="button" className={styles.iconButton} aria-label="Sao chép link" title="Sao chép link" onClick={() => void copy()}>
                  <Copy aria-hidden="true" />
                </button>
              </div>
              <button type="button" className={info.manageButton} disabled={busy} onClick={() => void run(async () => onGroupInfo(await chatApi.createInvite(conversation.id)), 'Không tạo được link mới.')}>
                <RefreshCw aria-hidden="true" /> Tạo link mới (link cũ hết hiệu lực)
              </button>
            </>
          ) : null}
        </div>

        {owner ? (
          <div className={info.manageGroup}>
            <button type="button" className={info.manageButton} disabled={candidates.length === 0} onClick={() => setView('transfer')}>
              <Crown aria-hidden="true" /> Chuyển quyền trưởng nhóm
            </button>
            {/* Nhóm chung công ty không giải tán được (máy chủ cũng chặn). */}
            {conversation.companyWide ? null : (
              <button type="button" className={`${info.manageButton} ${info.manageDanger}`} onClick={() => setConfirm('dissolve')}>
                <Trash2 aria-hidden="true" /> Giải tán nhóm
              </button>
            )}
          </div>
        ) : null}
        {error ? (
          <p className={styles.formError} role="alert">
            {error}
          </p>
        ) : null}
      </DialogFrame>
      {confirm === 'dissolve' ? (
        <DeleteConversationDialog
          title="Giải tán nhóm?"
          name={conversation.title ?? 'Nhóm'}
          description="Mọi thành viên sẽ rời nhóm và không mở lại được. Hành động này không hoàn tác được."
          confirmLabel="Giải tán nhóm"
          busyLabel="Đang giải tán…"
          errorFallback="Không giải tán được nhóm."
          onConfirm={async () => {
            await chatApi.dissolveGroup(conversation.id);
            onDissolved();
          }}
          onClose={() => setConfirm(null)}
        />
      ) : null}
    </>
  );
}
