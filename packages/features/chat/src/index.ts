export * from './lib/chat-launcher';
export { openChat, OPEN_CHAT_EVENT, type ChatUnreadProps, type OpenChatDetail } from './lib/chat-context';
export * from './lib/user-avatar';
export { ensurePeople, setPersonAvatarVersion, usePeople, usePerson } from './lib/people-directory';
export { usePresence, lastSeenLabel } from './lib/presence';
export { chatApi, ChatApiError } from './lib/chat-api';
export { prepareAvatarImage, avatarSourceProblem } from './lib/avatar-image';
export { DesktopChat } from './lib/desktop-chat';
export { CallWindowApp } from './lib/call/call-window-app';
export { MeetingApp } from './lib/call/meeting-app';
export { registerChatExtraTab, type ChatExtraTab } from './lib/chat-extra-tab';
export { useChatExtraTab } from './lib/chat-extra-tab.client';
export { registerChatListSource, mergeChatRows, type ChatListItem, type ChatListSource, type ChatListViewer } from './lib/chat-list-source';
export { MessageBubble, type BubbleProps } from './lib/message-bubble';
export { Composer, type ComposerHandle, type ComposerProps, type ComposerSubmit } from './lib/composer';
export { deliveryStatus, type DeliveryStatus } from './lib/chat-model';
export { ConnectCallButtons } from './lib/call/connect-call-buttons';
export { ImageLightbox } from './lib/attachments';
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
