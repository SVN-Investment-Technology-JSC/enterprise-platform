'use client';

import {
  CHAT_MAX_ATTACHMENT_BYTES,
  CHAT_MAX_ATTACHMENTS_PER_MESSAGE,
  CHAT_MAX_BODY_LENGTH,
  CHAT_MENTION_ALL_ID,
  isChatAllowedType,
  suggestChatStickers,
  type ChatAttachmentView,
  type ChatMessageView,
  type ChatPerson,
  type ChatReplyAttachment,
  type SendChatLocation,
} from '@enterprise-platform/contracts-chat';
import { useDocumentDrop, type DraggedDocument } from '@enterprise-platform/shared-ui';
import { AtSign, File as FileIcon, ImagePlus, Paperclip, Plus, SendHorizontal, Smile, X } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { chatFileContentType } from './chat-file-type';
import { compressChatImage, worthCompressing } from './chat-image-compress';
import { chatApi } from './chat-api';
import { ReplyThumb } from './attachments';
import { COMPOSER_DROP_ATTR } from './thread-drop';
import { decideDraftSync, messageRefOf, type DraftKind, type DraftMessageRef } from './chat-draft';
import { useChatDraftStore } from './chat-draft-react';
import { holdReload } from './web-build-reload';
import {
  applyMention,
  composerSegments,
  filesOf,
  findMentionQuery,
  formatBytes,
  matchesMentionAll,
  mentionIdsOf,
  namePastedFile,
  replyPreviewOf,
  replyQuoteLine,
  suggestPeople,
  type MentionQuery,
  type NameOf,
} from './chat-model';
import styles from './chat.module.scss';
import { LocationButton } from './location/location-button';
import { ScreenshotButton } from './screenshot/screenshot-button';
import { EmojiPicker, EMOJI_TOGGLE_ATTR } from './emoji-picker';
import { suggestShortcodes, type EmojiEntry } from './emoji/emoji-model';
import { expandEmoticonAt, expandTrailingEmoticon, findClosedShortcode, findShortcodeQuery, replaceRange, type ShortcodeQuery } from './emoji/emoji-shortcuts';
import { useEmojiCatalog } from './emoji/use-emoji-catalog';
import emojiStyles from './emoji-sticker.module.scss';
import { LottieSticker } from './stickers/lottie-sticker';
import { UserAvatar } from './user-avatar';
import { fetchWorkDocumentFile } from './work-forward';

/** Nút "Gửi ảnh" của chat nội bộ: chọn được cả ảnh lẫn video (máy chủ nhận mp4, mov, webm). Chat công việc truyền `imageAccept` riêng. */
const CHAT_MEDIA_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif,video/mp4,video/quicktime,video/webm,video/3gpp,.mov,.m4v,.heic';

/** Mục đầu danh sách gợi ý khi gõ `@`: nhắc tất cả mọi người trong nhóm. */
const ALL_OPTION = { all: true } as const;
type MentionOption = ChatPerson | typeof ALL_OPTION;

export interface ComposerSubmit {
  readonly body: string;
  readonly mentions: string[];
  readonly attachments: ChatAttachmentView[];
  readonly replyTo: ChatMessageView | null;
  /** Ảnh/tệp cụ thể của `replyTo` đang được trả lời (một ảnh trong album); vắng là trả lời cả tin. */
  readonly replyAttachmentId?: string | null;
  /** Tin nhãn dán (id trong `CHAT_STICKERS`): `body` rỗng, không kèm tệp. */
  readonly sticker?: string;
}

interface PendingFile {
  readonly key: string;
  readonly file: File;
  readonly preview: string | null;
  readonly state: 'uploading' | 'done' | 'error';
  readonly attachment?: ChatAttachmentView;
  readonly error?: string;
  /** Đính kèm theo THAM CHIẾU một tài liệu đã có (kéo từ tab Tài liệu): không phải tệp mình tải lên nên không được dọn khi bỏ. */
  readonly referenced?: boolean;
  /** Tên và dung lượng hiển thị khi `file` chỉ là chỗ giữ chỗ (tài liệu tham chiếu). */
  readonly label?: { readonly name: string; readonly size?: number };
}

export interface ComposerHandle {
  focus(): void;
  addFiles(files: readonly File[]): void;
  /** Đính kèm một tài liệu Workspace được kéo thả vào khung cuộc trò chuyện. */
  addDocument(document: DraggedDocument): void;
  /**
   * Thay đoạn chữ `[start, end)` của ô soạn bằng `value` rồi đặt con trỏ ngay sau (chèn mẫu trả lời nhanh khi gõ "/", gắn chứng từ khi gõ "#" của ERP Connect).
   * Vị trí theo chữ hiện có trong ô (đọc từ `textarea`); ngoài khoảng thì kẹp lại. Có lưu nháp như khi gõ.
   */
  replaceText(start: number, end: number, value: string): void;
}

export interface ComposerProps {
  readonly conversationId: string;
  readonly me: string;
  /** Người nhắc được (thành viên cuộc; cuộc chung: mọi người). */
  readonly people: readonly ChatPerson[];
  readonly nameOf: NameOf;
  /**
   * Cho phép thẻ `@all` (nhắc cả nhóm): nhóm có từ 2 người và cuộc chung toàn công ty. Chat 1-1 không cho.
   * Máy chủ vẫn kiểm lại, thẻ không hợp lệ bị bỏ qua êm.
   */
  readonly allowMentionAll?: boolean;
  readonly replyTo: ChatMessageView | null;
  /** Ảnh/tệp cụ thể của `replyTo` đang được trả lời (một ảnh trong album); vắng/null là cả tin. */
  readonly replyAttachmentId?: string | null;
  /**
   * URL ảnh thu nhỏ cho khung "Đang trả lời". Có thì khung hiện ảnh/tệp được trả lời (ảnh thu nhỏ đúng ảnh đã chọn, "Ảnh 2/5" hoặc chữ kèm,
   * tệp: biểu tượng + tên); vắng thì khung chỉ có chữ như cũ (trao đổi công việc: tệp là tài liệu dự án).
   */
  readonly replyThumbUrl?: (attachment: ChatReplyAttachment) => Promise<string>;
  readonly editing: ChatMessageView | null;
  readonly onCancelContext: () => void;
  readonly onSubmit: (value: ComposerSubmit) => Promise<void> | void;
  readonly onSaveEdit: (message: ChatMessageView, body: string, mentions: string[]) => Promise<void> | void;
  readonly onTyping: (typing: boolean) => void;
  /** Có thì hiện nút "Chia sẻ vị trí" (chat nội bộ; trao đổi công việc không có). Gửi xong hộp tự đóng; lỗi ném ra để hộp báo. */
  readonly onSendLocation?: (location: SendChatLocation) => Promise<void> | void;
  /**
   * Có thì bảng emoji có thêm tab "Nhãn dán" và hiện gợi ý nhãn dán khi gõ từ khoá; bấm một nhãn dán là gửi ngay (chat nội bộ; trao đổi công
   * việc không có). `replyAttachmentId` chỉ truyền khi đang trả lời riêng một ảnh.
   */
  readonly onSendSticker?: (stickerId: string, replyTo: ChatMessageView | null, replyAttachmentId?: string) => Promise<void> | void;
  /** Cho chia sẻ vị trí TRỰC TIẾP (không dùng ở cuộc chung toàn công ty). */
  readonly allowLiveLocation?: boolean;
  /**
   * Cách tải một tệp lên (mặc định: tệp chat của cuộc này). Trao đổi công việc tải tệp lên kho tài liệu của dự án và trả về
   * `id` của tài liệu làm `id` đính kèm.
   */
  readonly uploadFile?: (file: File) => Promise<ChatAttachmentView>;
  /** Kiểm tệp trước khi tải (trả lý do nếu không nhận); mặc định theo loại tệp và dung lượng của chat nội bộ. */
  readonly validateFile?: (file: File) => string | null;
  /** Số tệp tối đa mỗi tin (mặc định theo chat nội bộ). */
  readonly maxFiles?: number;
  /** Có lý do thì chưa đính kèm được (nút tắt, dán/kéo thả báo lý do này). */
  readonly attachDisabledReason?: string | null;
  /**
   * Có lý do thì không TẢI TỆP MỚI lên được (nút ảnh/tệp/chụp màn hình tắt, dán/kéo thả tệp báo lý do này) nhưng vẫn đính kèm được tài liệu
   * đã có theo tham chiếu (`addDocument`), ví dụ dự án đã lưu trữ chặn ghi tài liệu nhưng vẫn cho nhắn tin.
   */
  readonly uploadDisabledReason?: string | null;
  /** Loại tệp nút "Gửi ảnh" cho chọn (mặc định PNG, JPEG, WebP, GIF). */
  readonly imageAccept?: string;
  /** Tên hội thoại cho gợi ý ô nhập "Nhập tin nhắn tới {tên hội thoại}" (chuẩn thao tác chat, mục 5); đang sửa thì "Sửa tin nhắn…". */
  readonly conversationTitle?: string;
  /** Thay gợi ý ô nhập (chỉ dùng khi không có tên hội thoại). */
  readonly placeholder?: string;
  readonly ariaLabel?: string;
  /**
   * Một tệp đã tải lên nhưng không đi cùng tin nào (bấm "Bỏ", đổi cuộc hoặc đóng khung soạn): nơi dùng dọn nó khỏi kho
   * (trao đổi công việc xoá tài liệu vừa tải lên, không để tệp mồ côi). Chat nội bộ không cần (tệp dở tự dọn sau một ngày).
   */
  /** Có tệp tải lỗi thì chưa gửi được cho tới khi bỏ tệp đó (để không lặng lẽ mất tệp); mặc định vẫn gửi phần còn lại. */
  readonly blockSendOnFileError?: boolean;
  readonly onDiscardUpload?: (attachment: ChatAttachmentView) => void;
  /**
   * Thả một TÀI LIỆU của Workspace (kéo từ tab Tài liệu, chi tiết công việc...) vào ô soạn: trả về đính kèm theo tham chiếu (không tải
   * lại tệp) hoặc `null` nếu không tham chiếu được (khác dự án, chat nội bộ...). `null` thì ô soạn tải tệp về rồi gửi như tệp kéo từ
   * Windows, giữ nguyên tên gốc. Vắng prop này là luôn tải về.
   */
  readonly attachDocument?: (document: DraggedDocument) => Promise<ChatAttachmentView | null>;
  /**
   * Bật lưu bản nháp theo từng cuộc (xem `chat-draft.ts`). Vắng prop này thì ô soạn không lưu gì (như trước).
   */
  readonly draftKind?: DraftKind;
  /**
   * Nháp đã lưu kèm tin đang trả lời / đang sửa: ô soạn nhờ nơi dùng (giữ state `replyTo`/`editing`) dựng lại ngữ cảnh đó.
   * `replyAttachmentId`: nháp trả lời riêng một ảnh của tin.
   */
  readonly onRestoreContext?: (context: { replyTo: ChatMessageView | null; editing: ChatMessageView | null; replyAttachmentId?: string }) => void;
  /** Nút thêm của nơi dùng đặt cạnh các nút đính kèm (ví dụ "Ghi âm" ở cổng khách ERP Connect). Vắng thì hàng nút như cũ. */
  readonly extraTools?: ReactNode;
  /**
   * Nút đặt NGAY TRƯỚC nút Gửi (luôn hiện, kể cả màn hẹp: không gom vào khay "+"), ví dụ "Ghi âm" của cổng khách. Vắng thì hàng nút như cũ.
   */
  readonly trailingTools?: ReactNode;
  /**
   * Ảnh của một người trong gợi ý nhắc tên (@). Vắng thì dùng ảnh danh bạ chat nội bộ (`UserAvatar`); nơi không có danh bạ nội bộ (cổng khách
   * ERP Connect) truyền ảnh của mình để không gọi API danh bạ của nhân viên.
   */
  readonly renderMentionAvatar?: (person: ChatPerson) => ReactNode;
}

let keySeed = 0;

/** Gợi ý ô nhập ở mọi khung chat: "Nhập tin nhắn tới {tên hội thoại}"; đang sửa tin: "Sửa tin nhắn…". */
export function composerPlaceholder(conversationTitle: string | undefined, editing: boolean, fallback?: string): string {
  if (editing) return 'Sửa tin nhắn…';
  const title = conversationTitle?.trim();
  if (title) return `Nhập tin nhắn tới ${title}`;
  return fallback ?? 'Nhập tin nhắn…';
}

/**
 * Tệp chờ gửi (File) không lưu bền được, nhưng giữ trong bộ nhớ theo từng cuộc trò chuyện để đổi khung chat trong CÙNG phiên
 * không làm mất; tải lại trang thì mất (chấp nhận). Tối đa vài cuộc để không phình bộ nhớ.
 */
const FILE_STASH_MAX = 20;
const fileStash = new Map<string, readonly PendingFile[]>();

function stashFiles(key: string, files: readonly PendingFile[]): void {
  fileStash.delete(key);
  if (files.length === 0) return;
  fileStash.set(key, files);
  while (fileStash.size > FILE_STASH_MAX) {
    const oldest = fileStash.keys().next().value as string;
    for (const entry of fileStash.get(oldest) ?? []) if (entry.preview) URL.revokeObjectURL(entry.preview);
    fileStash.delete(oldest);
  }
}

function takeStashedFiles(key: string): readonly PendingFile[] {
  const files = fileStash.get(key) ?? [];
  fileStash.delete(key);
  return files;
}

/** Dựng lại tin (chỉ phần Ô soạn cần: mã, người gửi, nội dung rút gọn) từ nháp đã lưu. */
function viewOfRef(conversationId: string, ref: DraftMessageRef): ChatMessageView {
  return {
    id: ref.id,
    conversationId,
    senderId: ref.senderId,
    kind: 'text',
    body: ref.excerpt,
    mentions: [],
    replyTo: null,
    attachments: [],
    reactions: [],
    systemEvent: null,
    clientId: null,
    isEdited: false,
    isDeleted: false,
    createdAt: '',
    updatedAt: '',
  };
}

function problemOf(file: File): string | null {
  if (!isChatAllowedType(chatFileContentType(file))) return `${file.name || 'Tệp'}: loại tệp này không gửi được qua chat.`;
  if (file.size > CHAT_MAX_ATTACHMENT_BYTES) return `${file.name}: vượt quá ${Math.round(CHAT_MAX_ATTACHMENT_BYTES / 1024 / 1024)} MB.`;
  return null;
}

/**
 * Ô soạn tin: Enter gửi, Shift+Enter xuống dòng; "@" gợi ý người để nhắc tên; dán ảnh (Ctrl+V) hay kéo thả tệp vào
 * là đính kèm ngay; bảng biểu tượng cảm xúc chèn tại con trỏ. Tệp được tải lên ngay khi chọn, nút gửi chờ tải xong.
 */
export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(props, ref) {
  const { conversationId, me, people, nameOf, replyTo, editing, attachDisabledReason } = props;
  /** Ảnh/tệp đang được trả lời riêng (chỉ có nghĩa khi đang trả lời một tin). */
  const replyAttachmentId = replyTo ? (props.replyAttachmentId ?? null) : null;
  const replyThumbUrl = props.replyThumbUrl;
  // Khung "Đang trả lời" có ảnh/tệp (chỉ khi nơi dùng lấy được ảnh thu nhỏ): dựng như trích dẫn của máy chủ, nhớ theo tin + ảnh đang chọn.
  const richReply = Boolean(replyThumbUrl);
  const replyPreview = useMemo(() => (replyTo && richReply ? replyPreviewOf(replyTo, replyAttachmentId) : null), [replyTo, replyAttachmentId, richReply]);
  const validate = props.validateFile ?? problemOf;
  const maxFiles = props.maxFiles ?? CHAT_MAX_ATTACHMENTS_PER_MESSAGE;
  const attachBlocked = Boolean(editing) || Boolean(attachDisabledReason);
  /** Lý do không tải tệp mới lên được (chặn đính kèm nói chung, hoặc chỉ chặn tải lên). */
  const uploadReason = attachDisabledReason || props.uploadDisabledReason || null;
  const uploadBlocked = Boolean(editing) || Boolean(uploadReason);
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<ReadonlyMap<string, string>>(new Map());
  const [mention, setMention] = useState<MentionQuery | null>(null);
  const [active, setActive] = useState(0);
  const [emoji, setEmoji] = useState(false);
  /**
   * Khay công cụ ở màn hẹp (≤ 480px, CSS `.toolsToggle`/`.tools`): các nút ảnh, tệp, vị trí, chụp màn hình và `extraTools` gom vào MỘT nút "+" để ô nhập đủ rộng.
   * Màn rộng: nút "+" ẩn, khay là `display: contents` nên hàng nút y như cũ. Đóng khi bấm ra ngoài, Esc, hoặc chọn một công cụ.
   */
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);
  const toolsToggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!toolsOpen) return undefined;
    const down = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (target && (toolsRef.current?.contains(target) || toolsToggle.current?.contains(target))) return;
      setToolsOpen(false);
    };
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setToolsOpen(false);
      toolsToggle.current?.focus();
    };
    // Chọn một công cụ trong khay thì thu khay lại (nghe ở DOM để gồm cả nút của nơi dùng trong `extraTools`).
    const tray = toolsRef.current;
    const pick = (event: MouseEvent) => {
      if ((event.target as HTMLElement | null)?.closest('button')) setToolsOpen(false);
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('touchstart', down);
    window.addEventListener('keydown', key, true);
    tray?.addEventListener('click', pick);
    return () => {
      tray?.removeEventListener('click', pick);
      document.removeEventListener('mousedown', down);
      document.removeEventListener('touchstart', down);
      window.removeEventListener('keydown', key, true);
    };
  }, [toolsOpen]);
  const [shortcode, setShortcode] = useState<ShortcodeQuery | null>(null);
  const [shortcodeActive, setShortcodeActive] = useState(0);
  /** Chữ mà người dùng đã tắt gợi ý nhãn dán (Esc); gõ thêm thì gợi ý lại. */
  const [dismissedSticker, setDismissedSticker] = useState<string | null>(null);
  const catalog = useEmojiCatalog(shortcode !== null);
  const [files, setFiles] = useState<readonly PendingFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  // Ô nhập hiện thanh cuộn (cao quá 200px) thì chữ thật hẹp đi đúng bằng bề rộng thanh cuộn: lớp tô màu chừa cùng bề rộng để hai lớp xuống dòng giống nhau.
  useEffect(() => {
    const field = textarea.current;
    const layer = mirror.current;
    if (!field || !layer) return;
    layer.style.paddingRight = `${Math.max(0, field.offsetWidth - field.clientWidth)}px`;
    layer.scrollTop = field.scrollTop;
  }, [text]);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const typingSent = useRef(0);
  /** Khoá các tệp đã bỏ khi còn đang tải lên: tải xong thì dọn luôn, không để thành tệp mồ côi. */
  const droppedKeys = useRef(new Set<string>());
  const discardUpload = useRef(props.onDiscardUpload);
  discardUpload.current = props.onDiscardUpload;

  /** Bỏ các tệp chờ gửi chưa nằm trong tin nào: trả lại ảnh xem trước và báo nơi dùng dọn tệp đã tải lên. */
  const discardFiles = useCallback((entries: readonly PendingFile[]) => {
    for (const entry of entries) {
      if (entry.preview) URL.revokeObjectURL(entry.preview);
      if (entry.state === 'done' && entry.attachment && !entry.referenced) discardUpload.current?.(entry.attachment);
      else if (entry.state === 'uploading') droppedKeys.current.add(entry.key);
    }
  }, []);
  const previews = useRef<readonly PendingFile[]>([]);

  // --- Bản nháp ---
  const draftKind = props.draftKind;
  const store = useChatDraftStore(me);
  const textRef = useRef(text);
  textRef.current = text;
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  const replyRef = useRef(replyTo);
  replyRef.current = replyTo;
  const replyFileRef = useRef(replyAttachmentId);
  replyFileRef.current = replyAttachmentId;
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const restoreContext = useRef(props.onRestoreContext);
  restoreContext.current = props.onRestoreContext;
  /** Có thay đổi của người dùng chưa kịp ghi (chỉ khi đó mới ghi lúc rời ô/đổi tab, tránh ghi đè nháp bằng ô trống lúc vừa mở). */
  const dirty = useRef(false);
  const localEditedAt = useRef(0);
  /** Nội dung thường đang cất đi khi vào chế độ sửa tin (nháp thường không bị ghi đè bởi chữ của tin đang sửa). */
  const normalBackup = useRef<{ text: string; picked: ReadonlyMap<string, string> } | null>(null);
  /** Nháp sửa vừa khôi phục, đang chờ nơi dùng dựng lại `editing`. */
  const pendingEdit = useRef<DraftMessageRef | null>(null);
  const seenEditId = useRef<string | null>(null);

  const saveDraft = useCallback(() => {
    if (!draftKind) return;
    const current = editingRef.current;
    const editRef = current ? messageRefOf(current) : pendingEdit.current;
    const mentions = [...pickedRef.current.entries()] as [string, string][];
    if (editRef) {
      // Chưa đổi gì so với tin gốc thì không cần giữ nháp sửa.
      if (current && textRef.current === current.body) store.remove(draftKind, conversationId, true);
      else store.write(draftKind, conversationId, { text: textRef.current, mentions, message: editRef }, true);
    }
    else store.write(draftKind, conversationId, { text: textRef.current, mentions, message: replyRef.current ? messageRefOf(replyRef.current, replyFileRef.current) : null });
    dirty.current = false;
  }, [draftKind, store, conversationId]);
  const saveDraftRef = useRef(saveDraft);
  saveDraftRef.current = saveDraft;
  const flushDraft = useCallback(() => {
    if (dirty.current) saveDraftRef.current();
  }, []);
  const markDirty = () => {
    dirty.current = true;
    localEditedAt.current = Date.now();
  };

  // Đổi cuộc trò chuyện (hoặc mở ô soạn): bắt đầu lại ô soạn, điền lại nháp và tệp chờ gửi đã giữ của cuộc này.
  useEffect(() => {
    const stashKey = `${me}|${draftKind ?? ''}|${conversationId}`;
    setPicked(new Map());
    setError(null);
    setMention(null);
    // Chỉ chat nội bộ và chat với khách giữ tệp chờ gửi qua lần đổi khung (tệp dở của chat tự dọn sau 1 ngày); trao đổi công việc đã đưa tệp lên kho tài liệu của dự án nên vẫn dọn khi rời khung, để không sinh tài liệu mồ côi.
    const keepFiles = draftKind === 'chat' || draftKind === 'connect';
    setFiles(keepFiles ? [...takeStashedFiles(stashKey)] : []);
    let restore: ReturnType<typeof setTimeout> | undefined;
    let restored = '';
    dirty.current = false;
    normalBackup.current = null;
    pendingEdit.current = null;
    seenEditId.current = null;
    const normal = draftKind ? store.read(draftKind, conversationId) : null;
    const edit = draftKind ? store.read(draftKind, conversationId, true) : null;
    const pairs = (list: readonly (readonly [string, string])[]) => new Map<string, string>(list.map(([id, name]) => [id, name]));
    if (edit?.message) {
      // Đang sửa dở một tin: nháp sửa vào ô, nháp thường cất đi để trả lại khi xong.
      normalBackup.current = { text: normal?.text ?? '', picked: pairs(normal?.mentions ?? []) };
      pendingEdit.current = edit.message;
      restored = edit.text;
      textRef.current = edit.text;
      pickedRef.current = pairs(edit.mentions);
      setText(edit.text);
      setPicked(pairs(edit.mentions));
      const view = viewOfRef(conversationId, edit.message);
      // Hoãn một nhịp: nơi dùng tự xoá `replyTo`/`editing` ngay khi mở cuộc, ta phải đặt lại SAU việc đó.
      restore = setTimeout(() => restoreContext.current?.({ replyTo: null, editing: view }), 0);
    } else if (normal) {
      restored = normal.text;
      // Cập nhật ref ngay: effect khác trong cùng lần vẽ (vào chế độ sửa) cần đọc đúng nội dung vừa khôi phục.
      textRef.current = normal.text;
      pickedRef.current = pairs(normal.mentions);
      setText(normal.text);
      setPicked(pairs(normal.mentions));
      if (normal.message) {
        const view = viewOfRef(conversationId, normal.message);
        const file = normal.message.attachmentId;
        restore = setTimeout(() => restoreContext.current?.({ replyTo: view, editing: null, ...(file ? { replyAttachmentId: file } : {}) }), 0);
      }
    } else {
      textRef.current = '';
      pickedRef.current = new Map();
      setText('');
    }
    if (restored) {
      requestAnimationFrame(() => {
        textarea.current?.focus();
        textarea.current?.setSelectionRange(restored.length, restored.length);
      });
    }
    return () => {
      if (restore) clearTimeout(restore);
      if (dirty.current) saveDraftRef.current();
      const list = previews.current;
      if (keepFiles) {
        // Tệp đã tải xong (hoặc lỗi) giữ lại trong bộ nhớ theo cuộc; tệp đang tải dở thì bỏ như trước.
        discardFiles(list.filter((entry) => entry.state === 'uploading'));
        stashFiles(stashKey, list.filter((entry) => entry.state !== 'uploading'));
      } else discardFiles(list);
    };
  }, [conversationId, draftKind, me, store, discardFiles]);

  // Ghi nháp sau khi ngừng gõ ~300ms (đổi chữ, người được nhắc, tin/ảnh đang trả lời, tin đang sửa).
  useEffect(() => {
    if (!draftKind) return;
    const timer = setTimeout(() => saveDraftRef.current(), 300);
    return () => clearTimeout(timer);
  }, [draftKind, text, picked, replyTo, replyAttachmentId, editing]);

  // Rời ô soạn / đổi tab trình duyệt / đóng hay tải lại trang: ghi ngay phần còn dở.
  useEffect(() => {
    if (!draftKind) return;
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushDraft();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flushDraft);
    window.addEventListener('beforeunload', flushDraft);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flushDraft);
      window.removeEventListener('beforeunload', flushDraft);
    };
  }, [draftKind, flushDraft]);

  // Tab khác của cùng người dùng đổi nháp của cuộc này: lấy bản mới, trừ khi đang gõ ở tab này.
  useEffect(() => {
    if (!draftKind) return;
    return store.subscribe((change) => {
      if (!change.external || change.kind !== draftKind || change.edit) return;
      if (change.conversationId !== '' && change.conversationId !== conversationId) return;
      if (editingRef.current || pendingEdit.current) return;
      const incoming = store.read(draftKind, conversationId);
      const focused = typeof document !== 'undefined' && document.activeElement === textarea.current && document.hasFocus();
      const action = decideDraftSync({
        current: { text: textRef.current, mentions: [], message: null, updatedAt: dirty.current ? localEditedAt.current : 0 },
        incoming,
        focused,
      });
      if (action.type !== 'apply') return;
      dirty.current = false;
      setText(action.draft?.text ?? '');
      setPicked(new Map((action.draft?.mentions ?? []).map(([id, name]) => [id, name])));
    });
  }, [draftKind, store, conversationId]);

  // Vào chế độ sửa: đưa nội dung tin cũ vào ô soạn (cất nội dung thường); sửa xong/huỷ: trả nội dung thường lại.
  useEffect(() => {
    const id = editing?.id ?? null;
    if (id === seenEditId.current) return;
    const left = seenEditId.current;
    seenEditId.current = id;
    if (!editing) {
      if (left && draftKind) store.remove(draftKind, conversationId, true);
      pendingEdit.current = null;
      const back = normalBackup.current;
      normalBackup.current = null;
      if (back) {
        setText(back.text);
        setPicked(back.picked);
      }
      return;
    }
    if (pendingEdit.current?.id === editing.id) {
      // Nháp sửa đã khôi phục sẵn chữ và người nhắc: giữ nguyên, chỉ đặt con trỏ.
      pendingEdit.current = null;
      requestAnimationFrame(() => textarea.current?.setSelectionRange(textRef.current.length, textRef.current.length));
      return;
    }
    normalBackup.current = { text: textRef.current, picked: pickedRef.current };
    if (draftKind) store.write(draftKind, conversationId, { text: textRef.current, mentions: [...pickedRef.current.entries()] as [string, string][], message: null });
    setText(editing.body);
    setPicked(new Map(editing.mentions.map((mentionId) => [mentionId, nameOf(mentionId)])));
    markDirty();
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(editing.body.length, editing.body.length);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ chạy khi đổi tin đang sửa (không theo `nameOf`, đổi mỗi lần vẽ)
  }, [editing]);

  useEffect(() => {
    if (replyTo) textarea.current?.focus();
  }, [replyTo]);

  // Ô soạn mặc định cao 2 dòng và tự cao theo nội dung (tối đa khoảng 9 dòng); Enter gửi, Shift+Enter xuống dòng.
  useEffect(() => {
    const element = textarea.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
  }, [text]);

  // Ảnh xem trước tạo bằng URL tạm của trình duyệt; dọn khi gỡ ô soạn nằm ở effect đổi cuộc phía trên.
  previews.current = files;

  const allowAll = Boolean(props.allowMentionAll);
  const suggestions = useMemo<MentionOption[]>(() => {
    if (!mention) return [];
    const list: MentionOption[] = suggestPeople(people, mention.query, { excludeId: me, limit: 8 });
    return allowAll && matchesMentionAll(mention.query) ? [ALL_OPTION, ...list.slice(0, 7)] : list;
  }, [mention, people, me, allowAll]);

  const shortcodeOptions = useMemo<EmojiEntry[]>(() => (catalog && shortcode ? suggestShortcodes(catalog, shortcode.query) : []), [catalog, shortcode]);
  const stickerSuggestions = useMemo<string[]>(
    () =>
      props.onSendSticker && !editing && !emoji && files.length === 0 && suggestions.length === 0 && shortcodeOptions.length === 0 && text.trim() !== dismissedSticker
        ? suggestChatStickers(text)
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ cần biết có hàm gửi nhãn dán hay không
    [Boolean(props.onSendSticker), editing, emoji, files.length, suggestions.length, shortcodeOptions.length, text, dismissedSticker],
  );

  /** `original`: nút "Đính kèm tệp" gửi đúng bản gốc; mọi đường khác (nút ảnh, dán, kéo thả, chụp màn hình) nén ảnh trước khi tải lên. */
  const upload = useCallback(
    (incoming: readonly File[], original = false) => {
      if (editing) return;
      if (uploadReason) {
        setError(uploadReason);
        return;
      }
      const problems: string[] = [];
      const room = maxFiles - files.length;
      const accepted: PendingFile[] = [];
      incoming.forEach((raw, index) => {
        const file = namePastedFile(raw, index);
        const problem = validate(file);
        if (problem) problems.push(problem);
        else if (accepted.length < room)
          accepted.push({
            key: `f${(keySeed += 1)}`,
            file,
            preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
            state: 'uploading',
          });
        else problems.push(`Mỗi tin gửi kèm tối đa ${maxFiles} tệp.`);
      });
      setError(problems.length > 0 ? [...new Set(problems)].join(' ') : null);
      if (accepted.length === 0) return;
      setFiles((current) => [...current, ...accepted]);
      const start = (file: File) => (props.uploadFile ? props.uploadFile(file) : chatApi.upload(conversationId, file));
      for (const item of accepted) {
        (original || !worthCompressing(item.file) ? start(item.file) : compressChatImage(item.file).then(start))
          .then((attachment) => {
            // Đã bỏ tệp này trong lúc đang tải lên: dọn luôn tệp vừa lên kho thay vì để mồ côi.
            if (droppedKeys.current.delete(item.key)) {
              discardUpload.current?.(attachment);
              return;
            }
            setFiles((current) => current.map((entry) => (entry.key === item.key ? { ...entry, state: 'done', attachment } : entry)));
          })
          .catch((cause: unknown) =>
            setFiles((current) =>
              current.map((entry) =>
                entry.key === item.key ? { ...entry, state: 'error', error: cause instanceof Error ? cause.message : 'Tải lên lỗi' } : entry,
              ),
            ),
          );
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `uploadFile`/`validateFile` do nơi dùng truyền vào, đổi theo mỗi lần vẽ
    [conversationId, editing, files.length, uploadReason, maxFiles],
  );

  /**
   * Thả một tài liệu Workspace: đính kèm theo tham chiếu nếu nơi dùng cho phép, không thì tải về rồi đưa vào đường tải tệp thường (giữ
   * nguyên tên). Có chỗ giữ chỗ "Đang tải lên…" ngay để người dùng thấy đã nhận.
   */
  const dropDocument = useCallback(
    (doc: DraggedDocument) => {
      if (editing) return;
      if (attachDisabledReason) {
        setError(attachDisabledReason);
        return;
      }
      if (files.length >= maxFiles) {
        setError(`Mỗi tin gửi kèm tối đa ${maxFiles} tệp.`);
        return;
      }
      const name = doc.name || 'Tài liệu';
      const key = `f${(keySeed += 1)}`;
      setError(null);
      setFiles((current) => [
        ...current,
        { key, file: new File([], name, { type: doc.contentType ?? '' }), preview: null, state: 'uploading', label: { name, size: doc.sizeBytes } },
      ]);
      const fail = (message: string) =>
        setFiles((current) => current.map((entry) => (entry.key === key ? { ...entry, state: 'error', error: message } : entry)));
      void (async () => {
        try {
          const attachment = (await props.attachDocument?.(doc)) ?? null;
          if (attachment) {
            if (droppedKeys.current.delete(key)) return;
            setFiles((current) =>
              current.map((entry) =>
                entry.key === key ? { ...entry, state: 'done', attachment, referenced: true, label: { name: attachment.fileName, size: attachment.sizeBytes } } : entry,
              ),
            );
            return;
          }
          const fetched = await fetchWorkDocumentFile(doc.documentId);
          if (!fetched.file) {
            fail(`${fetched.name}: không lấy được tệp (đã xoá, không còn quyền xem hoặc quá lớn).`);
            return;
          }
          // Có tệp thật rồi: bỏ chỗ giữ chỗ, đưa vào đường tải lên như tệp kéo từ Windows (kiểm loại và dung lượng như mọi tệp).
          if (droppedKeys.current.delete(key)) return;
          setFiles((current) => current.filter((entry) => entry.key !== key));
          upload([fetched.file]);
        } catch (cause) {
          fail(cause instanceof Error ? cause.message : 'Không đính kèm được tài liệu.');
        }
      })();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `attachDocument` do nơi dùng truyền vào, đổi theo mỗi lần vẽ
    [editing, attachDisabledReason, maxFiles, files.length, upload],
  );

  const drop = useDocumentDrop({ disabled: attachBlocked, onFiles: (dropped) => upload(filesOf(dropped)), onDocument: dropDocument });

  // Chỉ dùng ref và hàm đặt trạng thái nên giữ một tham chiếu ổn định (markDirty chỉ ghi ref).
  const replaceText = useCallback((start: number, end: number, value: string) => {
    const current = textRef.current;
    const from = Math.min(Math.max(0, start), current.length);
    const to = Math.min(Math.max(from, end), current.length);
    const next = current.slice(0, from) + value + current.slice(to);
    setText(next);
    markDirty();
    setMention(null);
    setShortcode(null);
    const caret = from + value.length;
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(caret, caret);
    });
  }, []);
  useImperativeHandle(ref, () => ({ focus: () => textarea.current?.focus(), addFiles: upload, addDocument: dropDocument, replaceText }), [upload, dropDocument, replaceText]);

  const announceTyping = (value: string) => {
    const now = Date.now();
    if (value.trim()) {
      if (now - typingSent.current > 3_000) {
        typingSent.current = now;
        props.onTyping(true);
      }
    } else if (typingSent.current) {
      typingSent.current = 0;
      props.onTyping(false);
    }
  };

  const change = (value: string, caret: number) => {
    let next = value;
    let at = caret;
    // Gõ xong `:tên:` thì đổi ngay thành emoji (danh mục đã tải khi gõ `:tên`).
    const closed = catalog ? findClosedShortcode(next, at, (code) => catalog.byShortcode.get(code)?.char ?? null) : null;
    if (closed) {
      next = closed.text;
      at = closed.caret;
      requestAnimationFrame(() => textarea.current?.setSelectionRange(at, at));
    }
    setText(next);
    markDirty();
    setMention(findMentionQuery(next, at));
    setShortcode(closed ? null : findShortcodeQuery(next, at));
    setActive(0);
    setShortcodeActive(0);
    announceTyping(next);
  };

  const suggestBar = useRef<HTMLDivElement>(null);
  /** Phím mũi tên trong hàng gợi ý nhãn dán: trái/phải đổi ô, xuống hoặc Esc về ô soạn. */
  const onSuggestKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...(suggestBar.current?.querySelectorAll('button') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      buttons[Math.min(buttons.length - 1, Math.max(0, at + (event.key === 'ArrowRight' ? 1 : -1)))]?.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      textarea.current?.focus();
    }
  };

  const pickShortcode = (entry: EmojiEntry) => {
    const element = textarea.current;
    if (!shortcode || !element) return;
    const next = replaceRange(text, shortcode.start, shortcode.end, entry.char);
    setText(next.text);
    markDirty();
    setShortcode(null);
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(next.caret, next.caret);
    });
  };

  /** Gửi một nhãn dán (từ bảng hoặc từ hàng gợi ý). Gợi ý theo chữ đã gõ thì xoá chữ đó (như Zalo). */
  const sendSticker = async (stickerId: string, fromSuggestion: boolean) => {
    if (!props.onSendSticker || editing) return;
    try {
      await (replyTo && replyAttachmentId ? props.onSendSticker(stickerId, replyTo, replyAttachmentId) : props.onSendSticker(stickerId, replyTo));
      setError(null);
      if (fromSuggestion) {
        if (draftKind) store.remove(draftKind, conversationId);
        dirty.current = false;
        setText('');
        setPicked(new Map());
        textarea.current?.focus();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không gửi được nhãn dán.');
    }
  };

  const pickMention = (option: MentionOption) => {
    const element = textarea.current;
    if (!mention || !element) return;
    const person = 'all' in option ? null : option;
    const next = applyMention(text, mention, element.selectionStart ?? text.length, person ? person.fullName : 'all');
    setText(next.text);
    markDirty();
    // @all không có người cụ thể: lúc gửi tính từ chữ `@all` còn trong nội dung (xem `mentionIdsOf`).
    if (person) setPicked((current) => new Map(current).set(person.id, person.fullName));
    setMention(null);
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(next.caret, next.caret);
    });
  };

  const insertText = (value: string) => {
    const element = textarea.current;
    const start = element?.selectionStart ?? text.length;
    const end = element?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + value + text.slice(end);
    setText(next);
    markDirty();
    requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(start + value.length, start + value.length);
    });
  };

  const uploading = files.some((file) => file.state === 'uploading');
  // Tệp đang tải lên hoặc đã đính kèm chờ gửi: trang không được tự tải lại (mất tệp).
  const holdsFiles = files.length > 0;
  useEffect(() => (holdsFiles ? holdReload() : undefined), [holdsFiles]);
  const ready = files.filter((file) => file.state === 'done' && file.attachment);
  // Tin chỉ có tệp được để trống chữ (kể cả khi sửa: xoá hết chữ nhưng vẫn còn tệp).
  const hasKeptFiles = Boolean(editing && editing.attachments.length > 0);
  const blocked = Boolean(props.blockSendOnFileError) && files.some((file) => file.state === 'error');
  const canSend = !sending && !uploading && !blocked && (text.trim().length > 0 || (!editing && ready.length > 0) || hasKeptFiles);

  const submit = async () => {
    if (!canSend) return;
    const body = expandTrailingEmoticon(text.trim());
    const mentions = mentionIdsOf(body, picked, allowAll);
    setSending(true);
    try {
      if (editing) {
        await props.onSaveEdit(editing, body, mentions);
      } else {
        await props.onSubmit({
          body,
          mentions,
          attachments: ready.map((file) => file.attachment as ChatAttachmentView),
          replyTo,
          ...(replyTo && replyAttachmentId ? { replyAttachmentId } : {}),
        });
        for (const file of files) if (file.preview) URL.revokeObjectURL(file.preview);
        setFiles((current) => current.filter((file) => file.state === 'error'));
      }
      // Gửi xong: bỏ nháp (nháp sửa nếu đang sửa; còn nháp thường được trả lại khi `editing` về rỗng). Gửi lỗi thì ở nhánh catch, nháp giữ nguyên.
      if (draftKind) {
        if (editing) store.remove(draftKind, conversationId, true);
        else store.remove(draftKind, conversationId);
      }
      dirty.current = false;
      setText('');
      setPicked(new Map());
      setError(null);
      typingSent.current = 0;
      props.onTyping(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không gửi được tin nhắn.');
    } finally {
      setSending(false);
      textarea.current?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (shortcodeOptions.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setShortcodeActive((index) => (index + (event.key === 'ArrowDown' ? 1 : shortcodeOptions.length - 1)) % shortcodeOptions.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        pickShortcode(shortcodeOptions[shortcodeActive] ?? shortcodeOptions[0]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setShortcode(null);
        return;
      }
    }
    if (event.key === 'ArrowUp' && stickerSuggestions.length > 0) {
      event.preventDefault();
      suggestBar.current?.querySelector('button')?.focus();
      return;
    }
    if (event.key === 'Escape' && stickerSuggestions.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      setDismissedSticker(text.trim());
      return;
    }
    // Gõ khoảng trắng ngay sau biểu tượng gõ tắt (`:)`, `<3`...) thì đổi thành emoji.
    if (event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey && suggestions.length === 0) {
      const element = event.currentTarget;
      if (element.selectionStart === element.selectionEnd) {
        const expanded = expandEmoticonAt(text, element.selectionStart ?? text.length);
        if (expanded) {
          event.preventDefault();
          const next = replaceRange(expanded.text, expanded.caret, expanded.caret, ' ');
          setText(next.text);
          markDirty();
          setShortcode(null);
          requestAnimationFrame(() => element.setSelectionRange(next.caret, next.caret));
          return;
        }
      }
    }
    if (suggestions.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setActive((index) => (index + (event.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        pickMention(suggestions[active] ?? suggestions[0]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMention(null);
        return;
      }
    }
    if (event.key === 'Escape' && (editing || replyTo)) {
      event.preventDefault();
      event.stopPropagation();
      props.onCancelContext();
      setText(editing ? '' : text);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = filesOf(event.clipboardData?.files);
    if (pasted.length === 0) return;
    event.preventDefault();
    upload(pasted);
  };

  return (
    <div className={styles.composer} {...{ [COMPOSER_DROP_ATTR]: '' }} {...drop.handlers}>
      {editing || replyTo ? (
        <div className={styles.contextBar}>
          {!editing && replyPreview?.attachment ? (
            <>
              <ReplyThumb attachment={replyPreview.attachment} {...(replyThumbUrl ? { resolveUrl: replyThumbUrl } : {})} />
              <div className={styles.contextReply}>
                <span>
                  Trả lời <strong>{nameOf(replyPreview.senderId)}</strong>
                </span>
                <span className={styles.contextReplyLine}>{replyQuoteLine(replyPreview)}</span>
              </div>
            </>
          ) : (
            <span>
              {editing ? (
                <>
                  <strong>Đang sửa tin</strong> · Esc để huỷ
                </>
              ) : (
                <>
                  Trả lời <strong>{nameOf(replyTo?.senderId ?? '')}</strong>: {replyTo?.body || 'Tệp đính kèm'}
                </>
              )}
            </span>
          )}
          <button
            type="button"
            className={styles.iconButton}
            aria-label="Huỷ"
            onClick={() => {
              if (editing) setText('');
              props.onCancelContext();
            }}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {files.length > 0 ? (
        <div className={styles.pending} aria-label="Tệp đính kèm">
          {files.map((item) => (
            <div key={item.key} className={styles.pendingItem}>
              {item.preview ? <img src={item.preview} alt="" /> : <FileIcon aria-hidden="true" />}
              <span className={styles.pendingText}>
                <span className={styles.pendingName} title={item.label?.name ?? item.file.name}>{item.label?.name ?? item.file.name}</span>
                <span className={item.state === 'error' ? `${styles.pendingState} ${styles.pendingError}` : styles.pendingState}>
                  {item.state === 'uploading' ? 'Đang tải lên…' : item.state === 'error' ? (item.error ?? 'Tải lên lỗi') : item.label ? (item.label.size != null ? formatBytes(item.label.size) : 'Tài liệu của dự án') : formatBytes(item.file.size)}
                </span>
              </span>
              <button
                type="button"
                className={`${styles.iconButton} ${styles.pendingRemove}`}
                aria-label={`Bỏ ${item.label?.name ?? item.file.name}`}
                onClick={() => {
                  discardFiles([item]);
                  setFiles((current) => current.filter((entry) => entry.key !== item.key));
                }}
              >
                <X aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {suggestions.length > 0 ? (
        <div className={`${styles.popover} ${styles.mentionList}`} role="listbox" aria-label="Gợi ý nhắc tên">
          {suggestions.map((person, index) => (
            <button
              key={'all' in person ? '@all' : person.id}
              type="button"
              role="option"
              aria-selected={index === active}
              className={index === active ? `${styles.mentionOption} ${styles.mentionOptionActive}` : styles.mentionOption}
              onMouseDown={(event) => {
                event.preventDefault();
                pickMention(person);
              }}
              onMouseEnter={() => setActive(index)}
            >
              {'all' in person ? (
                <>
                  <span className={styles.mentionAllIcon} aria-hidden="true">
                    <AtSign />
                  </span>
                  <span>
                    @all
                    <br />
                    <small>Tất cả mọi người trong nhóm</small>
                  </span>
                </>
              ) : (
                <>
                  {props.renderMentionAvatar ? props.renderMentionAvatar(person) : <UserAvatar userId={person.id} name={person.fullName} size={26} />}
                  <span>
                    {person.fullName}
                    <br />
                    <small>{person.email}</small>
                  </span>
                </>
              )}
            </button>
          ))}
        </div>
      ) : null}

      {shortcodeOptions.length > 0 ? (
        <div className={emojiStyles.shortcodeList} role="listbox" aria-label="Gợi ý emoji">
          {shortcodeOptions.map((entry, index) => (
            <button
              key={entry.hex}
              type="button"
              role="option"
              aria-selected={index === shortcodeActive}
              className={index === shortcodeActive ? `${emojiStyles.shortcodeOption} ${emojiStyles.shortcodeOptionOn}` : emojiStyles.shortcodeOption}
              onMouseDown={(event) => {
                event.preventDefault();
                pickShortcode(entry);
              }}
              onMouseEnter={() => setShortcodeActive(index)}
            >
              <span className={emojiStyles.shortcodeChar}>{entry.char}</span>
              <span>{entry.label}</span>
              <small>:{entry.shortcodes[0] ?? ''}:</small>
            </button>
          ))}
        </div>
      ) : null}

      {stickerSuggestions.length > 0 ? (
        <div ref={suggestBar} className={emojiStyles.suggestBar} role="group" aria-label="Gợi ý nhãn dán" onKeyDown={onSuggestKey}>
          {stickerSuggestions.map((stickerId) => (
            <button key={stickerId} type="button" className={emojiStyles.suggestCell} aria-label="Gửi nhãn dán" title="Gửi nhãn dán" onClick={() => void sendSticker(stickerId, true)}>
              <LottieSticker id={stickerId} size={56} mode="hover" />
            </button>
          ))}
        </div>
      ) : null}

      {emoji ? (
        <EmojiPicker
          onPick={insertText}
          onSendSticker={props.onSendSticker && !editing ? (stickerId) => void sendSticker(stickerId, false) : undefined}
          onClose={(reason) => {
            setEmoji(false);
            if (reason === 'escape') textarea.current?.focus();
          }}
        />
      ) : null}

      <div className={styles.inputRow}>
        <button
          ref={toolsToggle}
          type="button"
          className={toolsOpen ? `${styles.iconButton} ${styles.composerToolsToggle} ${styles.iconButtonActive}` : `${styles.iconButton} ${styles.composerToolsToggle}`}
          aria-label={toolsOpen ? 'Đóng công cụ' : 'Thêm: ảnh, tệp, vị trí…'}
          title="Công cụ"
          aria-expanded={toolsOpen}
          onClick={() => setToolsOpen((value) => !value)}
        >
          <Plus aria-hidden="true" />
        </button>
        {/* Chọn một công cụ thì đóng khay; hộp thoại của công cụ (vị trí, chụp màn hình) là lớp phủ cố định nên vẫn hiện khi khay đã thu lại. */}
        <div ref={toolsRef} className={styles.composerTools} data-open={toolsOpen ? 'true' : undefined} role="group" aria-label="Công cụ soạn tin">
        <button
          type="button"
          className={styles.iconButton}
          aria-label="Gửi ảnh"
          title={uploadReason ?? (props.imageAccept ? 'Gửi ảnh' : 'Gửi ảnh, video')}
          disabled={uploadBlocked}
          onClick={() => imageInput.current?.click()}
        >
          <ImagePlus aria-hidden="true" />
        </button>
        <button
          type="button"
          className={styles.iconButton}
          aria-label="Đính kèm tệp"
          title={uploadReason ?? 'Đính kèm tệp'}
          disabled={uploadBlocked}
          onClick={() => fileInput.current?.click()}
        >
          <Paperclip aria-hidden="true" />
        </button>
        {props.onSendLocation ? (
          <LocationButton className={styles.iconButton} disabled={Boolean(editing)} allowLive={props.allowLiveLocation ?? false} onSend={props.onSendLocation} />
        ) : null}
        <ScreenshotButton className={styles.iconButton} disabled={uploadBlocked} title={uploadReason ?? undefined} onPick={(file) => upload([file])} />
        {props.extraTools ?? null}
        </div>
        <input
          ref={imageInput}
          type="file"
          accept={props.imageAccept ?? CHAT_MEDIA_ACCEPT}
          multiple
          hidden
          aria-label="Chọn ảnh"
          onChange={(event) => {
            upload(filesOf(event.target.files));
            event.target.value = '';
          }}
        />
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          aria-label="Chọn tệp đính kèm"
          onChange={(event) => {
            upload(filesOf(event.target.files), true);
            event.target.value = '';
          }}
        />
        <div className={drop.over ? `${styles.inputBox} ${styles.dropping}` : styles.inputBox}>
          {drop.over ? <div className={styles.dropHint}>Thả để đính kèm</div> : null}
          {/* Lớp tô màu phía sau ô nhập: chữ thật trong ô trong suốt, tên người được nhắc hiện xanh (cùng màu trong bong bóng tin). */}
          <div className={styles.inputField}>
          <div ref={mirror} className={styles.inputMirror} aria-hidden="true">
            {composerSegments(text, picked, allowAll).map((segment, index) =>
              segment.kind === 'mention' ? (
                <span key={index} className={segment.userId === CHAT_MENTION_ALL_ID ? styles.mirrorMentionAll : styles.mirrorMention}>
                  {segment.text}
                </span>
              ) : (
                <span key={index}>{segment.text}</span>
              ),
            )}
            {'\n'}
          </div>
          <textarea
            ref={textarea}
            className={styles.inputWithMirror}
            onScroll={(event) => {
              if (mirror.current) mirror.current.scrollTop = event.currentTarget.scrollTop;
            }}
            rows={2}
            value={text}
            maxLength={CHAT_MAX_BODY_LENGTH}
            placeholder={composerPlaceholder(props.conversationTitle, Boolean(editing), props.placeholder)}
            aria-label={props.ariaLabel ?? 'Nội dung tin nhắn'}
            onChange={(event) => change(event.target.value, event.target.selectionStart ?? event.target.value.length)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => {
              flushDraft();
              setTimeout(() => setMention(null), 150);
              if (typingSent.current) {
                typingSent.current = 0;
                props.onTyping(false);
              }
            }}
          />
          </div>
          <button
            type="button"
            className={emoji ? `${styles.iconButton} ${styles.iconButtonActive}` : styles.iconButton}
            aria-label={props.onSendSticker ? 'Emoji và nhãn dán' : 'Biểu tượng cảm xúc'}
            title={props.onSendSticker ? 'Emoji và nhãn dán' : 'Biểu tượng cảm xúc'}
            aria-expanded={emoji}
            {...{ [EMOJI_TOGGLE_ATTR]: '' }}
            onClick={() => setEmoji((value) => !value)}
          >
            <Smile aria-hidden="true" />
          </button>
        </div>
        {props.trailingTools ?? null}
        <button type="button" className={styles.sendButton} aria-label={editing ? 'Lưu tin đã sửa' : 'Gửi'} disabled={!canSend} onClick={() => void submit()}>
          <SendHorizontal aria-hidden="true" />
        </button>
      </div>
      {error ? (
        <p className={styles.composerError} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
});
