'use client';

import { WORKSPACE_ASSISTANT_SUMMARIES } from '@enterprise-platform/contracts-workspace';
import {
  ChatIconButton,
  openChat,
  WorkThreadPane,
  type WorkChatMessage,
  type WorkThreadHeaderContext,
} from '@enterprise-platform/feature-chat/work-thread';
import { AssistantSummary } from '@enterprise-platform/feature-module-shell';
import { useRealtimeStatus, type DraggedDocument } from '@enterprise-platform/shared-ui';
import { FolderOpen, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import styles from '../workspace.module.scss';
import type { ChatDrawerProps } from './chat-drawer';
import { Choice } from './choice';
import { Dialog } from './dialog';
import { UploadDialog } from './document-panel';
import { Tooltip } from './tooltip';
import { useDirectory } from './use-directory';

const READ_ONLY_NOTE = 'Bạn chỉ có quyền xem, không gửi được tin nhắn.';
const NO_UPLOAD_NOTE = 'Không tải tệp mới lên được ở dự án này.';
const openDirect = (userId: string) => openChat({ userId });

/**
 * Thân khung trao đổi của phân hệ Dự án & Công việc: luồng trao đổi dùng chung của chat (`WorkThreadPane`) cộng các phần riêng của
 * phân hệ — Trợ lý tóm tắt, trạng thái kết nối, nút "Tài liệu dự án" (chọn tài liệu có sẵn / tải tệp vào thư mục), chỉ nhắc thành
 * viên dự án, câu chỉ xem khi không có quyền gửi.
 */
export function ChatDrawerThread({
  entityType,
  entityId,
  title,
  members,
  canWrite,
  readOnlyNote,
  canUpload = true,
  currentUserId,
  onClose,
  onChanged,
  documents = [],
  folders = [],
  projectId,
  onDocumentUploaded,
  focusMessageId,
  inline = false,
}: ChatDrawerProps) {
  const directory = useDirectory();
  const live = useRealtimeStatus();
  const myName = directory.nameOf(currentUserId);
  const me = useMemo(() => ({ userId: currentUserId, fullName: myName }), [currentUserId, myName]);
  const mentionUserIds = useMemo(() => members.map((member) => member.userId), [members]);
  const [picking, setPicking] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  /** Đính kèm một tài liệu vào tin đang soạn (ô soạn của luồng chung đưa ra khi dựng thanh công cụ). */
  const attachRef = useRef<((document: DraggedDocument) => void) | null>(null);
  const attach = (documentId: string, name?: string) => attachRef.current?.({ projectId: projectId ?? '', documentId, ...(name ? { name } : {}) });
  const showDocumentsTool = canWrite && (documents.length > 0 || canUpload);

  const liveBadge = (
    <Tooltip content={live === false ? 'Tin mới cập nhật vài giây một lần; sẽ tự nối lại.' : undefined}>
      <span className={styles.liveState} data-state={live === undefined ? 'connecting' : live ? 'live' : 'offline'} role="status">
        <i aria-hidden />
        {live ? 'Trực tiếp' : live === undefined ? 'Đang kết nối' : 'Mất kết nối'}
      </span>
    </Tooltip>
  );

  const notesOf = (list: readonly WorkChatMessage[]) =>
    list.map((message) => ({ at: message.createdAt, by: directory.nameOf(message.createdBy), text: message.body }));

  const renderHeader = ({ tools, messages, hasMore, loadOlderUntil, jumpTo }: WorkThreadHeaderContext) => {
    const summary = (
      <AssistantSummary
        summary={WORKSPACE_ASSISTANT_SUMMARIES.task}
        subject={title}
        notes={notesOf(messages)}
        loadOlder={hasMore ? async (count, show) => notesOf(await loadOlderUntil(count, show)) : undefined}
        onOpenNote={(index) => {
          const target = messages[index];
          if (target) jumpTo(target.id);
        }}
      />
    );
    // Trong tab Trao đổi: không lặp tiêu đề; chỉ báo khi chưa nhận tin tức thời được.
    if (inline) {
      return (
        <div className={styles.chatInlineStatus}>
          {live ? null : liveBadge}
          {summary}
          <span className={styles.chatPaneTools}>{tools}</span>
        </div>
      );
    }
    return (
      <>
        <header className={styles.chatPaneHead}>
          <div className={styles.chatPaneHeadText}>
            <h3>
              Trao đổi
              {liveBadge}
            </h3>
            <p title={title}>{title}</p>
          </div>
          <span className={styles.chatPaneTools}>{tools}</span>
          <button type="button" className={styles.chatPaneClose} aria-label="Đóng" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className={styles.chatInlineStatus}>{summary}</div>
      </>
    );
  };

  return (
    <>
      <div className={styles.chatPaneHost}>
        <WorkThreadPane
          workItemId={entityId}
          entityType={entityType}
          projectId={projectId}
          me={me}
          open
          standalone
          title={title}
          renderHeader={renderHeader}
          readOnlyNote={canWrite ? undefined : (readOnlyNote ?? READ_ONLY_NOTE)}
          uploadDisabledReason={canUpload ? undefined : NO_UPLOAD_NOTE}
          focusMessageId={focusMessageId}
          mentionUserIds={mentionUserIds}
          openDirect={openDirect}
          onActivity={onChanged}
          onUploaded={onDocumentUploaded}
          renderComposerTools={(attachDocument) => {
            attachRef.current = attachDocument;
            return showDocumentsTool ? (
              <ChatIconButton label="Tài liệu dự án" title="Tài liệu dự án" expanded={picking} onClick={() => setPicking(true)}>
                <FolderOpen aria-hidden="true" />
              </ChatIconButton>
            ) : null;
          }}
        />
      </div>

      {/* Đính kèm tài liệu của dự án: chọn tài liệu có sẵn, hoặc tải tệp mới lên đúng thư mục rồi đính kèm luôn. */}
      <Dialog
        open={picking}
        title="Tài liệu dự án"
        subtitle={title}
        hideFooter
        guardDiscard={false}
        onClose={() => setPicking(false)}
        onSubmit={() => setPicking(false)}
      >
        <div className={styles.chatDocumentsPick}>
          {documents.length > 0 ? (
            <Choice
              label="Tài liệu có sẵn"
              value=""
              placeholder="Chọn tài liệu…"
              options={documents.map((document) => ({ value: document.id, label: document.name }))}
              onChange={(value) => {
                if (!value) return;
                attach(value, documents.find((document) => document.id === value)?.name);
                setPicking(false);
              }}
            />
          ) : (
            <p className={styles.muted}>Dự án chưa có tài liệu nào.</p>
          )}
          {canUpload ? (
            <button
              type="button"
              className={styles.buttonGhost}
              onClick={() => {
                setPicking(false);
                setUploadOpen(true);
              }}
            >
              Tải tệp vào thư mục…
            </button>
          ) : null}
        </div>
      </Dialog>

      <UploadDialog
        open={uploadOpen}
        folders={folders}
        linkedTo={{ entityType, entityId }}
        autoPath={projectId ? { projectId, workItemId: entityType === 'work_item' ? entityId : undefined } : undefined}
        onClose={() => setUploadOpen(false)}
        onDone={(documentIds) => {
          // Các tệp vừa lên được đính kèm sẵn, người dùng chỉ việc gõ nội dung và gửi.
          for (const documentId of documentIds) attach(documentId);
          onDocumentUploaded?.();
        }}
      />
    </>
  );
}
