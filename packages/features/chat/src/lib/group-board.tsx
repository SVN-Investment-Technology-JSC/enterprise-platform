'use client';

import {
  CHAT_NOTE_BODY_MAX,
  CHAT_NOTE_TITLE_MAX,
  CHAT_POLL_MAX_OPTIONS,
  CHAT_POLL_OPTION_MAX,
  CHAT_POLL_QUESTION_MAX,
  type ChatNoteView,
  type ChatPollView,
  type CreateChatPollRequest,
  type SaveChatNoteRequest,
} from '@enterprise-platform/contracts-chat';
import { Popconfirm } from '@enterprise-platform/shared-ui';
import { BarChart3, Lock, NotebookPen, Pin, PinOff, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { chatApi } from './chat-api';
import { dateTimeLabel, type NameOf } from './chat-model';
import styles from './chat.module.scss';
import { pollDeadline, pollPercent } from './group-model';
import info from './group-info.module.scss';
import { DialogFrame } from './group-ui';

/**
 * Đường ghi chú/bình chọn của một nhóm. Mặc định là API chat nội bộ; nơi khác dựng nhóm cùng kiểu (nhóm khách ERP Connect) truyền bộ của mình.
 * `deletePoll` vắng thì không có nút xoá bình chọn.
 */
export interface ChatBoardApi {
  readonly createNote: (conversationId: string, body: SaveChatNoteRequest) => Promise<ChatNoteView>;
  readonly updateNote: (conversationId: string, noteId: string, body: SaveChatNoteRequest) => Promise<ChatNoteView>;
  readonly deleteNote: (conversationId: string, noteId: string) => Promise<void>;
  readonly createPoll: (conversationId: string, body: CreateChatPollRequest) => Promise<ChatPollView>;
  readonly votePoll: (conversationId: string, pollId: string, optionIds: readonly string[]) => Promise<ChatPollView>;
  readonly addPollOption: (conversationId: string, pollId: string, label: string) => Promise<ChatPollView>;
  readonly closePoll: (conversationId: string, pollId: string) => Promise<ChatPollView>;
  readonly deletePoll?: (conversationId: string, pollId: string) => Promise<void>;
}

const CORE_BOARD_API: ChatBoardApi = {
  createNote: (id, body) => chatApi.createNote(id, body),
  updateNote: (id, noteId, body) => chatApi.updateNote(id, noteId, body),
  deleteNote: (id, noteId) => chatApi.deleteNote(id, noteId),
  createPoll: (id, body) => chatApi.createPoll(id, body),
  votePoll: (id, pollId, optionIds) => chatApi.votePoll(id, pollId, optionIds),
  addPollOption: (id, pollId, label) => chatApi.addPollOption(id, pollId, label),
  closePoll: (id, pollId) => chatApi.closePoll(id, pollId),
  deletePoll: (id, pollId) => chatApi.deletePoll(id, pollId),
};

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

function excerpt(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/* ---------------------------- Thanh ở đầu hội thoại ---------------------------- */

/**
 * Ghi chú đã ghim và bình chọn đang mở của nhóm, hiện dưới tiêu đề như Zalo. Bấm một dòng để mở ghi chú / bình chọn.
 */
export function BoardBar({
  notes,
  polls,
  onOpenNotes,
  onOpenPolls,
}: {
  notes: readonly ChatNoteView[];
  polls: readonly ChatPollView[];
  onOpenNotes: () => void;
  onOpenPolls: () => void;
}) {
  const pinned = notes.filter((note) => note.pinned);
  const open = polls.filter((poll) => !poll.closed);
  if (pinned.length === 0 && open.length === 0) return null;
  return (
    <section className={info.boardBar} aria-label="Bảng tin nhóm">
      {pinned.slice(0, 1).map((note) => (
        <button key={note.id} type="button" className={info.boardItem} onClick={onOpenNotes} title={note.body}>
          <NotebookPen aria-hidden="true" />
          <strong>{note.title || 'Ghi chú'}</strong>
          <span>{excerpt(note.body)}</span>
        </button>
      ))}
      {open.slice(0, 1).map((poll) => (
        <button key={poll.id} type="button" className={info.boardItem} onClick={onOpenPolls} title={poll.question}>
          <BarChart3 aria-hidden="true" />
          <strong>Bình chọn</strong>
          <span>{poll.question}</span>
        </button>
      ))}
    </section>
  );
}

/* --------------------------------- Ghi chú --------------------------------- */

export function NotesDialog({
  conversationId,
  notes,
  canWrite,
  isAdmin,
  me,
  nameOf,
  onChange,
  onClose,
  api = CORE_BOARD_API,
}: {
  conversationId: string;
  notes: readonly ChatNoteView[];
  /** Tạo, sửa, ghim ghi chú (theo thiết lập nhóm). */
  canWrite: boolean;
  isAdmin: boolean;
  me: string;
  nameOf: NameOf;
  /** Báo danh sách mới (đã áp thay đổi) cho nơi giữ trạng thái. */
  onChange: (notes: readonly ChatNoteView[]) => void;
  onClose: () => void;
  api?: ChatBoardApi;
}) {
  const [editing, setEditing] = useState<{ id: string | null; title: string; body: string; pinned: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sorted = (list: readonly ChatNoteView[]) =>
    [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));

  const run = async (work: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(errorText(cause, fallback));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      if (!editing) return;
      const body = { title: editing.title.trim(), body: editing.body.trim(), pinned: editing.pinned };
      const saved = editing.id ? await api.updateNote(conversationId, editing.id, body) : await api.createNote(conversationId, body);
      onChange(sorted([...notes.filter((note) => note.id !== saved.id), saved]));
      setEditing(null);
    }, 'Không lưu được ghi chú.');

  const togglePin = (note: ChatNoteView) =>
    run(async () => {
      const saved = await api.updateNote(conversationId, note.id, { pinned: !note.pinned });
      onChange(sorted(notes.map((item) => (item.id === saved.id ? saved : item))));
    }, 'Không ghim được ghi chú.');

  const remove = (note: ChatNoteView) =>
    run(async () => {
      await api.deleteNote(conversationId, note.id);
      onChange(notes.filter((item) => item.id !== note.id));
    }, 'Không xoá được ghi chú.');

  if (editing) {
    return (
      <DialogFrame
        labelId="chat-note-edit"
        title={editing.id ? 'Sửa ghi chú' : 'Tạo ghi chú'}
        onClose={() => setEditing(null)}
        closeOnOutside={false}
        foot={
          <>
            <button type="button" className={styles.ghost} disabled={busy} onClick={() => setEditing(null)}>
              Huỷ
            </button>
            <button type="button" className={styles.primary} disabled={busy || !editing.body.trim()} onClick={() => void save()}>
              {busy ? 'Đang lưu…' : 'Lưu'}
            </button>
          </>
        }
      >
        <div className={styles.field}>
          <label htmlFor="chat-note-title">Tiêu đề</label>
          <input id="chat-note-title" value={editing.title} maxLength={CHAT_NOTE_TITLE_MAX} placeholder="Không bắt buộc" onChange={(event) => setEditing({ ...editing, title: event.target.value })} />
        </div>
        <div className={styles.field}>
          <label htmlFor="chat-note-body">Nội dung</label>
          <textarea
            id="chat-note-body"
            rows={7}
            maxLength={CHAT_NOTE_BODY_MAX}
            style={{ height: 'auto', padding: 10, resize: 'vertical' }}
            value={editing.body}
            onChange={(event) => setEditing({ ...editing, body: event.target.value })}
            autoFocus
          />
        </div>
        <label className={info.checkLine}>
          <input type="checkbox" checked={editing.pinned} onChange={(event) => setEditing({ ...editing, pinned: event.target.checked })} />
          Ghim lên đầu hội thoại
        </label>
        {error ? (
          <p className={styles.formError} role="alert">
            {error}
          </p>
        ) : null}
      </DialogFrame>
    );
  }

  return (
    <DialogFrame
      labelId="chat-notes"
      title="Ghi chú"
      onClose={onClose}
      foot={
        canWrite ? (
          <button type="button" className={styles.primary} onClick={() => setEditing({ id: null, title: '', body: '', pinned: false })}>
            <Plus aria-hidden="true" size={15} /> Tạo ghi chú
          </button>
        ) : undefined
      }
    >
      {notes.length === 0 ? <p className={styles.emptyList}>Chưa có ghi chú nào.</p> : null}
      {notes.map((note) => {
        const mine = note.createdBy.toLowerCase() === me.toLowerCase();
        return (
          <article key={note.id} className={info.noteCard}>
            <div className={info.cardHead}>
              <h4>{note.title || 'Ghi chú'}</h4>
              {note.pinned ? <Pin aria-label="Đã ghim" size={14} /> : null}
            </div>
            <p className={info.noteBody}>{note.body}</p>
            <span className={info.cardMeta}>
              {nameOf(note.updatedBy)} · {dateTimeLabel(note.updatedAt)}
            </span>
            {canWrite || isAdmin || mine ? (
              <div className={info.cardActions}>
                {canWrite ? (
                  <>
                    <button type="button" className={info.miniButton} disabled={busy} onClick={() => setEditing({ id: note.id, title: note.title, body: note.body, pinned: note.pinned })}>
                      Sửa
                    </button>
                    <button type="button" className={info.miniButton} disabled={busy} onClick={() => void togglePin(note)}>
                      {note.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
                      {note.pinned ? 'Bỏ ghim' : 'Ghim'}
                    </button>
                  </>
                ) : null}
                {isAdmin || mine ? (
                  <Popconfirm title="Xoá ghi chú?" okText="Xoá" okType="danger" placement="top" onConfirm={() => remove(note)}>
                    <button type="button" className={`${info.miniButton} ${info.miniDanger}`} disabled={busy}>
                      <Trash2 aria-hidden="true" /> Xoá
                    </button>
                  </Popconfirm>
                ) : null}
              </div>
            ) : null}
          </article>
        );
      })}
      {error ? (
        <p className={styles.formError} role="alert">
          {error}
        </p>
      ) : null}
    </DialogFrame>
  );
}

/* --------------------------------- Bình chọn --------------------------------- */

function PollCard({
  conversationId,
  poll,
  canManage,
  nameOf,
  onChange,
  onRemove,
  api,
}: {
  conversationId: string;
  poll: ChatPollView;
  /** Khoá, xoá: người tạo, trưởng nhóm, phó nhóm. */
  canManage: boolean;
  nameOf: NameOf;
  onChange: (poll: ChatPollView) => void;
  onRemove: (pollId: string) => void;
  api: ChatBoardApi;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const deadline = pollDeadline(poll);
  const deletePoll = api.deletePoll;

  const run = async (work: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(errorText(cause, fallback));
    } finally {
      setBusy(false);
    }
  };

  const vote = (optionId: string) => {
    if (poll.closed) return;
    const mine = poll.options.filter((option) => option.voted).map((option) => option.id);
    const next = poll.multiple ? (mine.includes(optionId) ? mine.filter((id) => id !== optionId) : [...mine, optionId]) : mine.includes(optionId) ? [] : [optionId];
    return run(async () => onChange(await api.votePoll(conversationId, poll.id, next)), 'Không bình chọn được.');
  };

  return (
    <article className={info.pollCard}>
      <div className={info.cardHead}>
        <h4>{poll.question}</h4>
        {poll.closed ? <Lock aria-label="Đã khoá" size={14} /> : null}
      </div>
      <span className={info.cardMeta}>
        {nameOf(poll.createdBy)} · {poll.voterCount} người bình chọn
        {poll.anonymous ? ' · Ẩn danh' : ''}
        {poll.multiple ? ' · Chọn nhiều' : ''}
        {deadline ? ` · ${deadline}` : ''}
      </span>
      {poll.options.map((option) => (
        <button
          key={option.id}
          type="button"
          className={info.option}
          aria-pressed={option.voted}
          disabled={busy || poll.closed}
          title={!poll.anonymous && option.voterIds.length > 0 ? option.voterIds.map(nameOf).join(', ') : undefined}
          onClick={() => void vote(option.id)}
        >
          <span className={info.optionBar} style={{ width: `${pollPercent(poll, option.voteCount)}%` }} aria-hidden="true" />
          <span className={info.optionMark} data-multi={poll.multiple ? 'true' : 'false'} data-on={option.voted ? 'true' : 'false'} aria-hidden="true" />
          <span className={info.optionLabel}>{option.label}</span>
          <span className={info.optionCount}>{option.voteCount}</span>
        </button>
      ))}
      {!poll.closed && (poll.allowAddOptions || canManage) && poll.options.length < CHAT_POLL_MAX_OPTIONS ? (
        <form
          className={info.addOption}
          onSubmit={(event) => {
            event.preventDefault();
            const text = label.trim();
            if (!text) return;
            void run(async () => {
              onChange(await api.addPollOption(conversationId, poll.id, text));
              setLabel('');
            }, 'Không thêm được lựa chọn.');
          }}
        >
          <input value={label} maxLength={CHAT_POLL_OPTION_MAX} placeholder="Thêm lựa chọn" aria-label="Thêm lựa chọn" onChange={(event) => setLabel(event.target.value)} />
          <button type="submit" className={info.miniButton} disabled={busy || !label.trim()}>
            Thêm
          </button>
        </form>
      ) : null}
      {canManage ? (
        <div className={info.cardActions}>
          {!poll.closed ? (
            <Popconfirm title="Khoá bình chọn?" okText="Khoá" placement="top" onConfirm={() => run(async () => onChange(await api.closePoll(conversationId, poll.id)), 'Không khoá được bình chọn.')}>
              <button type="button" className={info.miniButton} disabled={busy}>
                <Lock aria-hidden="true" /> Khoá bình chọn
              </button>
            </Popconfirm>
          ) : null}
          {deletePoll ? (
            <Popconfirm
              title="Xoá bình chọn?"
              okText="Xoá"
              okType="danger"
              placement="top"
              onConfirm={() =>
                run(async () => {
                  await deletePoll(conversationId, poll.id);
                  onRemove(poll.id);
                }, 'Không xoá được bình chọn.')
              }
            >
              <button type="button" className={`${info.miniButton} ${info.miniDanger}`} disabled={busy}>
                <Trash2 aria-hidden="true" /> Xoá
              </button>
            </Popconfirm>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p className={styles.formError} role="alert">
          {error}
        </p>
      ) : null}
    </article>
  );
}

interface PollDraft {
  question: string;
  options: string[];
  multiple: boolean;
  allowAddOptions: boolean;
  anonymous: boolean;
  endsAt: string;
}

const EMPTY_DRAFT: PollDraft = { question: '', options: ['', ''], multiple: false, allowAddOptions: false, anonymous: false, endsAt: '' };

export function PollsDialog({
  conversationId,
  polls,
  canCreate,
  isAdmin,
  me,
  nameOf,
  onChange,
  onClose,
  api = CORE_BOARD_API,
}: {
  conversationId: string;
  polls: readonly ChatPollView[];
  canCreate: boolean;
  isAdmin: boolean;
  me: string;
  nameOf: NameOf;
  onChange: (polls: readonly ChatPollView[]) => void;
  onClose: () => void;
  api?: ChatBoardApi;
}) {
  const [draft, setDraft] = useState<PollDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const replace = (poll: ChatPollView) => onChange(polls.map((item) => (item.id === poll.id ? poll : item)));
  const filled = draft ? draft.options.map((option) => option.trim()).filter(Boolean) : [];
  const canSubmit = Boolean(draft && draft.question.trim() && new Set(filled.map((option) => option.toLowerCase())).size >= 2);

  const create = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api.createPoll(conversationId, {
        question: draft.question.trim(),
        options: filled,
        multiple: draft.multiple,
        allowAddOptions: draft.allowAddOptions,
        anonymous: draft.anonymous,
        endsAt: draft.endsAt ? new Date(draft.endsAt).toISOString() : null,
      });
      onChange([created, ...polls]);
      setDraft(null);
    } catch (cause) {
      setError(errorText(cause, 'Không tạo được bình chọn.'));
    } finally {
      setBusy(false);
    }
  };

  if (draft) {
    return (
      <DialogFrame
        labelId="chat-poll-create"
        title="Tạo bình chọn"
        onClose={() => setDraft(null)}
        closeOnOutside={false}
        foot={
          <>
            <button type="button" className={styles.ghost} disabled={busy} onClick={() => setDraft(null)}>
              Huỷ
            </button>
            <button type="button" className={styles.primary} disabled={busy || !canSubmit} onClick={() => void create()}>
              {busy ? 'Đang tạo…' : 'Tạo bình chọn'}
            </button>
          </>
        }
      >
        <div className={styles.field}>
          <label htmlFor="chat-poll-question">Chủ đề bình chọn</label>
          <input id="chat-poll-question" value={draft.question} maxLength={CHAT_POLL_QUESTION_MAX} onChange={(event) => setDraft({ ...draft, question: event.target.value })} autoFocus />
        </div>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>Các lựa chọn</span>
          {draft.options.map((option, index) => (
            <div key={index} className={info.optionEdit}>
              <input
                value={option}
                maxLength={CHAT_POLL_OPTION_MAX}
                aria-label={`Lựa chọn ${index + 1}`}
                placeholder={`Lựa chọn ${index + 1}`}
                onChange={(event) => setDraft({ ...draft, options: draft.options.map((value, at) => (at === index ? event.target.value : value)) })}
              />
              {draft.options.length > 2 ? (
                <button type="button" className={styles.iconButton} aria-label={`Bỏ lựa chọn ${index + 1}`} onClick={() => setDraft({ ...draft, options: draft.options.filter((_, at) => at !== index) })}>
                  <Trash2 aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ))}
          {draft.options.length < CHAT_POLL_MAX_OPTIONS ? (
            <button type="button" className={info.miniButton} style={{ alignSelf: 'flex-start' }} onClick={() => setDraft({ ...draft, options: [...draft.options, ''] })}>
              <Plus aria-hidden="true" /> Thêm lựa chọn
            </button>
          ) : null}
        </div>
        <label className={info.checkLine}>
          <input type="checkbox" checked={draft.multiple} onChange={(event) => setDraft({ ...draft, multiple: event.target.checked })} />
          Chọn nhiều phương án
        </label>
        <label className={info.checkLine}>
          <input type="checkbox" checked={draft.allowAddOptions} onChange={(event) => setDraft({ ...draft, allowAddOptions: event.target.checked })} />
          Cho phép thêm phương án
        </label>
        <label className={info.checkLine}>
          <input type="checkbox" checked={draft.anonymous} onChange={(event) => setDraft({ ...draft, anonymous: event.target.checked })} />
          Ẩn người bình chọn
        </label>
        <div className={styles.field}>
          <label htmlFor="chat-poll-ends">Hạn chót</label>
          <input id="chat-poll-ends" type="datetime-local" value={draft.endsAt} onChange={(event) => setDraft({ ...draft, endsAt: event.target.value })} />
        </div>
        {error ? (
          <p className={styles.formError} role="alert">
            {error}
          </p>
        ) : null}
      </DialogFrame>
    );
  }

  return (
    <DialogFrame
      labelId="chat-polls"
      title="Bình chọn"
      onClose={onClose}
      foot={
        canCreate ? (
          <button type="button" className={styles.primary} onClick={() => setDraft({ ...EMPTY_DRAFT, options: ['', ''] })}>
            <Plus aria-hidden="true" size={15} /> Tạo bình chọn
          </button>
        ) : undefined
      }
    >
      {polls.length === 0 ? <p className={styles.emptyList}>Chưa có bình chọn nào.</p> : null}
      {polls.map((poll) => (
        <PollCard
          key={poll.id}
          conversationId={conversationId}
          poll={poll}
          canManage={isAdmin || poll.createdBy.toLowerCase() === me.toLowerCase()}
          nameOf={nameOf}
          onChange={replace}
          onRemove={(pollId) => onChange(polls.filter((item) => item.id !== pollId))}
          api={api}
        />
      ))}
    </DialogFrame>
  );
}
