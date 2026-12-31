/**
 * Lối vào nhẹ cho nơi ngoài khung chat nội bộ dựng luồng trao đổi công việc / dự án (phân hệ Dự án & Công việc): chỉ kéo theo luồng
 * trao đổi và các thành phần chung của nó (bong bóng, menu tin, ô soạn), không kéo cả khung chat, cuộc gọi... như gói chính.
 */
export { WorkThreadPane, type WorkThreadHeaderContext, type WorkThreadPaneProps } from './work-thread-view';
export { ChatIconButton } from './chat-kit';
export { openChat } from './chat-context';
export type { WorkChatMessage } from './work-chat-types';
