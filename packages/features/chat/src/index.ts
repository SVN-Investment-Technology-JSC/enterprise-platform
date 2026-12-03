export * from './lib/chat-launcher';
export { openChat, OPEN_CHAT_EVENT, type OpenChatDetail } from './lib/chat-context';
export * from './lib/user-avatar';
export { ensurePeople, setPersonAvatarVersion, usePeople, usePerson } from './lib/people-directory';
export { usePresence, lastSeenLabel } from './lib/presence';
export { chatApi, ChatApiError } from './lib/chat-api';
export { prepareAvatarImage, avatarSourceProblem } from './lib/avatar-image';
export { DesktopChat } from './lib/desktop-chat';
export {
  DESKTOP_CHAT_PATH,
  classifyLink,
  parseChatLocation,
  parseHostMessage,
  type DesktopBridgeInbound,
  type DesktopBridgeOutbound,
  type DesktopChatTab,
  type DesktopChatTarget,
} from './lib/desktop-bridge';
