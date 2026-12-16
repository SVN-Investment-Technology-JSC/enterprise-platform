'use client';

import { toast } from '@enterprise-platform/shared-ui';
import { AlertCircle, Check, CheckCircle2, RotateCw, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { chatApi } from '../chat-api';
import { useChat } from '../chat-context';
import { fold, matchesPerson } from '../chat-model';
import styles from '../chat.module.scss';
import { ConversationAvatar } from '../conversation-avatar';
import { Shell } from '../conversation-dialogs';
import { conversationTitle } from '../forward-dialog';
import { rankByName } from '../name-rank';
import { usePeople } from '../people-directory';
import { UserAvatar } from '../user-avatar';
import type { Meeting } from './meeting-api';
import {
  MEETING_SHARE_MAX_TARGETS,
  MEETING_SHARE_NOTE_MAX,
  meetingShareMessage,
  sentConversationCount,
  shareToTargets,
  type ShareResult,
  type ShareTarget,
} from './meeting-share-model';

const MAX_PEOPLE_SHOWN = 12;

/**
 * Hộp "Chia sẻ vào chat" của một phòng họp: chọn NHIỀU nơi nhận (hội thoại/nhóm sẵn có và từng người, tìm không dấu; người chưa có hội
 * thoại thì mở 1-1 rồi gửi), ghi chú tuỳ chọn, chủ phòng có thêm "Kèm link cho khách" (chỉ khi phòng đang bật khách, mặc định tắt).
 * Gửi lần lượt; nơi nào lỗi thì hiện lý do + "Thử lại" riêng, nơi đã gửi không gửi lại.
 */
export function MeetingShareDialog({ meeting, own, onClose }: { readonly meeting: Meeting; readonly own: boolean; readonly onClose: () => void }) {
  const { conversations, me } = useChat();
  const { people, byId } = usePeople();
  const [query, setQuery] = useState('');
  const [note, setNote] = useState('');
  const [includeGuest, setIncludeGuest] = useState(false);
  const [picked, setPicked] = useState<readonly ShareTarget[]>([]);
  const [results, setResults] = useState<ReadonlyMap<string, ShareResult>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const myId = me.userId.toLowerCase();
  const needle = fold(query.trim());
  const canGuest = own && Boolean(meeting.guestUrl);
  const body = meetingShareMessage(meeting, { note, includeGuest: canGuest && includeGuest, own });

  const nameOf = (id: string) => byId.get(id.toLowerCase())?.fullName ?? 'Người dùng';
  const rows = useMemo(
    () =>
      rankByName(
        conversations.map((conversation) => ({ conversation, title: conversationTitle(conversation, nameOf) })).filter((row) => !needle || fold(row.title).includes(needle)),
        query,
        (row) => [row.title],
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conversations, byId, needle, query],
  );
  const direct = useMemo(() => new Set(conversations.map((conversation) => conversation.peerUserId?.toLowerCase()).filter(Boolean)), [conversations]);
  const others = useMemo(
    () =>
      needle
        ? rankByName(
            people.filter((person) => person.id.toLowerCase() !== myId && !direct.has(person.id.toLowerCase()) && matchesPerson(person, query.trim())),
            query,
            (person) => [person.fullName],
          ).slice(0, MAX_PEOPLE_SHOWN)
        : [],
    [people, direct, myId, needle, query],
  );

  const statusOf = (key: string) => results.get(key);
  const isPicked = (key: string) => picked.some((target) => target.key === key);
  const toggle = (target: ShareTarget) => {
    setError(null);
    if (statusOf(target.key)?.status === 'sent') return;
    setPicked((current) => {
      if (current.some((entry) => entry.key === target.key)) return current.filter((entry) => entry.key !== target.key);
      if (current.length >= MEETING_SHARE_MAX_TARGETS) {
        setError(`Chia sẻ được tới tối đa ${MEETING_SHARE_MAX_TARGETS} nơi mỗi lần.`);
        return current;
      }
      return [...current, target];
    });
  };

  const pending = picked.filter((target) => statusOf(target.key)?.status !== 'sent');
  const failed = picked.filter((target) => statusOf(target.key)?.status === 'failed');

  const send = async (targets: readonly ShareTarget[]) => {
    if (targets.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    const next = await shareToTargets(targets, body, { direct: (userId) => chatApi.direct(userId), send: (id, text) => chatApi.send(id, { body: text }) }, results);
    setResults(next);
    setBusy(false);
    const stillFailed = picked.filter((target) => next.get(target.key)?.status === 'failed');
    if (stillFailed.length === 0 && picked.every((target) => next.get(target.key)?.status === 'sent')) {
      toast.success(`Đã chia sẻ vào ${sentConversationCount(next)} cuộc trò chuyện.`);
      onClose();
      return;
    }
    if (stillFailed.length > 0) toast.error(`Chưa gửi được tới ${stillFailed.map((target) => target.label).join(', ')}.`);
  };

  const preview = body.trim();
  const label = failed.length > 0 && failed.length === pending.length ? `Gửi lại nơi lỗi (${failed.length})` : pending.length > 0 ? `Gửi (${pending.length})` : 'Gửi';
  return (
    <Shell
      labelId="meeting-share"
      title="Chia sẻ vào chat"
      description={`Gửi link phòng "${meeting.title}" tới nhiều nhóm hoặc người.`}
      onClose={onClose}
      className={styles.meetingShareDialog}
      foot={
        <div className={styles.dialogFoot}>
          <span className={styles.meetingShareCount} aria-live="polite">
            {picked.length === 0 ? 'Chưa chọn nơi nhận' : `Đã chọn ${picked.length} nơi nhận`}
          </span>
          <button type="button" className={styles.ghost} onClick={onClose} disabled={busy}>
            {results.size > 0 ? 'Đóng' : 'Huỷ'}
          </button>
          <button type="button" className={styles.meetingPrimary} disabled={busy || pending.length === 0} onClick={() => void send(pending)}>
            {busy ? 'Đang gửi…' : label}
          </button>
        </div>
      }
    >
      <div className={`${styles.dialogBody} ${styles.meetingShareBody}`}>
        <blockquote className={`${styles.forwardPreview} ${styles.meetingSharePreview}`} aria-label="Nội dung tin" title={preview}>
          {preview}
        </blockquote>
        <div className={styles.meetingShareOptions}>
          <input
            className={styles.meetingInput}
            aria-label="Ghi chú thêm vào tin"
            placeholder="Ghi chú thêm vào tin (tuỳ chọn)"
            value={note}
            maxLength={MEETING_SHARE_NOTE_MAX}
            disabled={busy}
            onChange={(event) => setNote(event.target.value)}
          />
          {canGuest ? (
            <label className={styles.meetingShareGuest}>
              <input type="checkbox" checked={includeGuest} disabled={busy} onChange={(event) => setIncludeGuest(event.target.checked)} />
              Kèm link cho khách
            </label>
          ) : null}
        </div>
        {picked.length > 0 ? (
          <ul className={styles.meetingShareTargets} aria-label="Nơi nhận đã chọn">
            {picked.map((target) => {
              const result = statusOf(target.key);
              return (
                <li key={target.key} className={result?.status === 'failed' ? styles.meetingShareFailed : result?.status === 'sent' ? styles.meetingShareSent : undefined}>
                  {result?.status === 'sent' ? <CheckCircle2 aria-hidden="true" size={14} /> : result?.status === 'failed' ? <AlertCircle aria-hidden="true" size={14} /> : null}
                  <span className={styles.meetingShareName}>{target.label}</span>
                  {result?.status === 'sent' ? <small>Đã gửi</small> : null}
                  {result?.status === 'failed' ? (
                    <>
                      <small title={result.error}>Lỗi: {result.error}</small>
                      <button type="button" className={styles.meetingShareRetry} disabled={busy} aria-label={`Thử lại: ${target.label}`} onClick={() => void send([target])}>
                        <RotateCw aria-hidden="true" size={13} /> Thử lại
                      </button>
                    </>
                  ) : null}
                  {result?.status !== 'sent' ? (
                    <button type="button" className={styles.meetingShareRemove} disabled={busy} aria-label={`Bỏ ${target.label}`} onClick={() => toggle(target)}>
                      <X aria-hidden="true" size={13} />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        <input
          type="search"
          className={styles.meetingInput}
          value={query}
          placeholder="Tìm nhóm, cuộc trò chuyện hoặc người"
          aria-label="Tìm nơi nhận"
          autoFocus
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className={styles.meetingShareList} role="listbox" aria-multiselectable="true" aria-label="Nơi nhận">
          {rows.map(({ conversation, title }) => {
            const key = `c:${conversation.id}`;
            const on = isPicked(key);
            return (
              <button
                key={key}
                type="button"
                role="option"
                aria-selected={on}
                className={on ? `${styles.pickRow} ${styles.pickRowOn}` : styles.pickRow}
                disabled={busy}
                onClick={() => toggle({ key, label: title, conversationId: conversation.id })}
              >
                <ConversationAvatar conversation={conversation} size={30} />
                <span className={styles.pickInfo}>
                  <span className={styles.pickName}>{title}</span>
                  {conversation.kind === 'group' ? <small className={styles.pickEmail}>{conversation.memberCount} thành viên</small> : null}
                </span>
                {on ? <Check aria-hidden="true" className={styles.pickCheck} /> : null}
              </button>
            );
          })}
          {others.map((person) => {
            const key = `u:${person.id}`;
            const on = isPicked(key);
            return (
              <button
                key={key}
                type="button"
                role="option"
                aria-selected={on}
                className={on ? `${styles.pickRow} ${styles.pickRowOn}` : styles.pickRow}
                disabled={busy}
                onClick={() => toggle({ key, label: person.fullName, userId: person.id })}
              >
                <UserAvatar userId={person.id} name={person.fullName} size={30} />
                <span className={styles.pickInfo}>
                  <span className={styles.pickName}>{person.fullName}</span>
                  <small className={styles.pickEmail}>Chưa có cuộc trò chuyện: mở chat 1-1 rồi gửi</small>
                </span>
                {on ? <Check aria-hidden="true" className={styles.pickCheck} /> : null}
              </button>
            );
          })}
          {rows.length === 0 && others.length === 0 ? <p className={styles.emptyList}>{needle ? 'Không tìm thấy nơi nhận phù hợp.' : 'Chưa có cuộc trò chuyện nào. Gõ tên để tìm người.'}</p> : null}
        </div>
        {error ? (
          <p className={styles.formError} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Shell>
  );
}
