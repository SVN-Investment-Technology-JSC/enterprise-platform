import { useDocumentDrop } from '@enterprise-platform/shared-ui';
import type { DragEvent, RefObject } from 'react';
import type { ComposerHandle } from './composer';

/** Dấu hiệu trên khung ô soạn; ô soạn tự nhận kéo thả của nó, vùng thả của cuộc trò chuyện không xử lý trùng. */
export const COMPOSER_DROP_ATTR = 'data-chat-composer';

/**
 * Vùng thả phủ cả khung cuộc trò chuyện (tin nhắn lẫn ô soạn): tệp kéo từ Windows hoặc tài liệu kéo từ tab Tài liệu thả vào đâu
 * trong khung cũng được đưa vào ô soạn như khi bấm "Đính kèm". Ô soạn vẫn tự nhận lượt thả trên nó (có chỉ báo riêng), nên lượt
 * kéo/thả bắt nguồn trong ô soạn bị bỏ qua ở đây để không đính kèm hai lần.
 */
export function useThreadDrop(composer: RefObject<ComposerHandle | null>) {
  const drop = useDocumentDrop({
    onFiles: (files) => composer.current?.addFiles(files),
    onDocument: (document) => composer.current?.addDocument(document),
  });
  const outsideComposer =
    (handler: (event: DragEvent<HTMLElement>) => void) =>
    (event: DragEvent<HTMLElement>) => {
      if (event.target instanceof Element && event.target.closest(`[${COMPOSER_DROP_ATTR}]`)) return;
      handler(event);
    };
  return {
    over: drop.over,
    handlers: {
      onDragEnter: outsideComposer(drop.handlers.onDragEnter),
      onDragOver: outsideComposer(drop.handlers.onDragOver),
      onDragLeave: outsideComposer(drop.handlers.onDragLeave),
      onDrop: outsideComposer(drop.handlers.onDrop),
    },
  };
}
