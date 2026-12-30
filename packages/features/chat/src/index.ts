export * from './lib/chat-launcher';
export { openChat, OPEN_CHAT_EVENT, useChatUnreadRenderer, type ChatUnreadProps, type OpenChatDetail } from './lib/chat-context';
export * from './lib/user-avatar';
// Ảnh của cuộc trò chuyện (nhóm chưa có ảnh: biểu tượng nhóm) để chat với khách vẽ đầu khung, cột thông tin giống chat nội bộ.
export { ConversationAvatar } from './lib/conversation-avatar';
export { ensurePeople, setPersonAvatarVersion, usePeople, usePerson } from './lib/people-directory';
export { usePresence, lastSeenLabel } from './lib/presence';
export { chatApi, ChatApiError } from './lib/chat-api';
export { prepareAvatarImage, avatarSourceProblem } from './lib/avatar-image';
export { DesktopChat } from './lib/desktop-chat';
export { CallWindowApp } from './lib/call/call-window-app';
export { MeetingApp } from './lib/call/meeting-app';
export { registerChatExtraTab, type ChatExtraTab } from './lib/chat-extra-tab';
export { useChatExtraTab } from './lib/chat-extra-tab.client';
export {
  registerChatListSource,
  mergeChatRows,
  type ChatListActions,
  type ChatListItem,
  type ChatListAlert,
  type ChatListPrefsPatch,
  type ChatListSearch,
  type ChatListSource,
  type ChatListViewer,
} from './lib/chat-list-source';
export { useThreadDrop } from './lib/thread-drop';
export { MessageBubble, StatusLine, removedMessageText, type BubbleProps, type RemovedKind } from './lib/message-bubble';
// Menu thao tác tin dùng chung (chuẩn thao tác chat, mục 2) và nhấn giữ trên màn cảm ứng: mọi khung chat chỉ truyền khả năng + hàm xử lý.
export {
  HIDE_CONFIRM,
  MessageActionMenu,
  MessagePressZone,
  RECALL_CONFIRM,
  messageExcerpt,
  messageMenuModel,
  useMessageActionMenu,
  type MessageMenuAnchor,
  type MessageMenuEntry,
  type MessageMenuExtraItem,
  type MessageMenuModel,
  type MessageMenuOptions,
} from './lib/message-action-menu';
export { LONG_PRESS_MS, useLongPress, useTouchHold, type LongPressPoint } from './lib/use-long-press';
export { SavedMessagesList, type SavedMessageRow, type SavedMessageRowsPage } from './lib/saved-messages';
export { LocationBackendProvider, locationRequest, startLiveIfNeeded, useChannelLocationBackend, type LocationApi, type LocationBackend } from './lib/location/location-backend';
export { Composer, composerPlaceholder, type ComposerHandle, type ComposerProps, type ComposerSubmit } from './lib/composer';
export { dayLabel as chatDayLabel, deliveryStatus, replyPreviewOf, type DeliveryStatus } from './lib/chat-model';
export { BoardBar, NotesDialog, PollsDialog, type ChatBoardApi } from './lib/group-board';
export { ConnectCallButtons } from './lib/call/connect-call-buttons';
export {
  ImageLightbox,
  SHOW_ORIGINAL_LABEL,
  showOriginalMenuItem,
  showOriginalPreviewAction,
  useChatFilePreview,
  type ChatFileSource,
  type ShowOriginalMessage,
} from './lib/attachments';
export { downloadAttachments } from './lib/download-attachments';
export { useChatInfoNarrow } from './lib/thread-view';
export {
  ChatInfoChip,
  ChatInfoChips,
  ChatInfoDangerButton,
  ChatInfoDangerZone,
  ChatInfoField,
  ChatInfoFields,
  ChatInfoHero,
  ChatInfoList,
  ChatInfoMediaCell,
  ChatInfoMediaGrid,
  ChatInfoMore,
  ChatInfoNotice,
  ChatInfoPanel,
  ChatInfoQuick,
  ChatInfoQuickRow,
  ChatInfoRow,
  ChatInfoSection,
} from './lib/info-kit';
export {
  ChatDateDivider,
  ChatFileChips,
  ChatIconButton,
  ChatImageGrid,
  ChatInfoScrim,
  ChatJumpLatest,
  ChatConversationItem,
  ChatListNotice,
  ChatMessageList,
  ChatPageBody,
  ChatPageFrame,
  ChatPostLocked,
  ChatSidebar,
  ChatSystemLine,
  ChatThreadArea,
  ChatThreadEmpty,
  ChatThreadFrame,
  ChatThreadHeader,
  ChatThreadNotice,
  ChatThreadStatus,
  ChatTypingDots,
  chatBackButtonClass,
} from './lib/chat-kit';
export { ChatSearchBox } from './lib/chat-search-box';
export { PinnedBar, type PinnedItem } from './lib/pinned-bar';
export { ThreadSearch, type SearchHit, type SearchPage } from './lib/thread-search';
export { flashMessage } from './lib/jump-to-message';
export type { GalleryImage, ImageGallery } from './lib/image-gallery';
// Menu, tắt thông báo có hạn, tên gợi nhớ, hộp xác nhận và nháp của chat nội bộ cho nơi dựng chat cùng kiểu (ERP Connect: cổng khách và khung khách bên nhân viên).
export { conversationMenuItems, isMutedNow, muteNote, muteUntil, showsUnread, MUTE_CHOICES, type MenuItemSpec, type MuteChoice, type MuteChoiceId } from './lib/conversation-prefs';
export { ConversationMenu } from './lib/conversation-menu';
export { AliasDialog } from './lib/alias-dialog';
export { DeleteConversationDialog } from './lib/conversation-dialogs';
export { useDraftTexts } from './lib/chat-draft-react';
export { draftPreviewText, type DraftKind } from './lib/chat-draft';
export { ChatReminders, type ReminderDraft } from './lib/chat-reminders';
export type { ReminderAdapter } from './lib/chat-reminders-api';
export { maskLongNumbers, reminderTitleFromMessage } from './lib/reminder-format';
export { useVoiceRecorder, VoiceRecordButton, VoiceRecordingStatus, type VoiceRecorder } from './lib/voice-record';
export {
  ChatGlobalSearchResults,
  ChatSearchSectionHead,
  ChatSearchTabs,
  CHAT_SEARCH_LABELS_VI,
  isGlobalSearchQuery,
  highlightMatch,
  type ChatSearchFileRow,
  type ChatSearchLabels,
  type ChatSearchMessageRow,
  type ChatSearchProvider,
  type ChatSearchSource,
  type ChatSearchTab,
} from './lib/global-search';
