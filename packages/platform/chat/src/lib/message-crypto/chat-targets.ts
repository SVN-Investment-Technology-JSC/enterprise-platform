import { MESSAGE_FIELDS, type MessageEncryptionTarget } from '@enterprise-platform/contracts-integration/message-crypto';
import { LOCATION_SEALED_GROUP, locationPointsTransform } from './location-crypto.js';

/**
 * Các bảng/cột của chat nội bộ (`chat_schema`) và ERP Connect (`connect_schema`) mà job mã hoá (`CHAT_ENCRYPTION_JOB`) đi qua.
 * Bộ máy job nằm ở `@enterprise-platform/contracts-integration/message-crypto`; worker gộp đích của mọi phân hệ.
 */

const F = MESSAGE_FIELDS;

/** Tin hệ thống chat nội bộ mang bản sao nội dung: "đã tạo ghi chú" (`title`) và "đã tạo bình chọn" (`question`). */
export const CHAT_SYSTEM_EVENT_SEALED_TYPES = ['note.created', 'poll.created'] as const;
export const CHAT_SYSTEM_EVENT_SEALED_KEYS = ['title', 'question'] as const;

export const MESSAGE_ENCRYPTION_TARGETS: readonly MessageEncryptionTarget[] = [
  { table: 'chat_schema.messages', columns: [{ column: 'body', field: F.chatMessageBody }], tokens: 'search_tokens' },
  {
    key: 'chat_schema.messages#system_event',
    table: 'chat_schema.messages',
    columns: [{ column: 'system_event', field: F.chatSystemEventText, json: { keys: CHAT_SYSTEM_EVENT_SEALED_KEYS, kind: 'string' } }],
    where: `kind = 'system' AND system_event ->> 'type' = ANY('{${CHAT_SYSTEM_EVENT_SEALED_TYPES.join(',')}}'::text[])`,
  },
  { table: 'chat_schema.attachments', columns: [{ column: 'file_name', field: F.chatAttachmentName }] },
  { table: 'chat_schema.group_notes', columns: [{ column: 'title', field: F.chatNoteTitle }, { column: 'body', field: F.chatNoteBody }] },
  { table: 'chat_schema.polls', columns: [{ column: 'question', field: F.chatPollQuestion }] },
  { table: 'chat_schema.poll_options', columns: [{ column: 'label', field: F.chatPollOption }] },
  { table: 'chat_schema.reminders', columns: [{ column: 'title', field: F.chatReminderTitle }] },
  {
    key: 'chat_schema.messages#location_meta',
    table: 'chat_schema.messages',
    columns: [{ column: 'location_meta', field: F.chatLocationMeta, group: LOCATION_SEALED_GROUP }],
    where: 'location_meta IS NOT NULL',
  },
  {
    table: 'chat_schema.location_points',
    keyColumns: [{ name: 'message_id', cast: 'uuid' }, { name: 'seq', cast: 'integer' }],
    columns: [],
    custom: locationPointsTransform(F.chatLocationPoint),
  },
  { table: 'connect_schema.messages', columns: [{ column: 'body', field: F.connectMessageBody }], tokens: 'search_tokens' },
  {
    key: 'connect_schema.messages#location_meta',
    table: 'connect_schema.messages',
    columns: [{ column: 'location_meta', field: F.connectLocationMeta, group: LOCATION_SEALED_GROUP }],
    where: 'location_meta IS NOT NULL',
  },
  {
    table: 'connect_schema.location_points',
    keyColumns: [{ name: 'message_id', cast: 'uuid' }, { name: 'seq', cast: 'integer' }],
    columns: [],
    custom: locationPointsTransform(F.connectLocationPoint),
  },
  { table: 'connect_schema.conversations', columns: [{ column: 'last_message_preview', field: F.connectPreview }], tokens: 'preview_tokens' },
  { table: 'connect_schema.attachments', columns: [{ column: 'file_name', field: F.connectAttachmentName }] },
  { table: 'connect_schema.internal_notes', columns: [{ column: 'body', field: F.connectInternalNote }] },
  { table: 'connect_schema.group_notes', columns: [{ column: 'title', field: F.connectNoteTitle }, { column: 'body', field: F.connectNoteBody }] },
  { table: 'connect_schema.polls', columns: [{ column: 'question', field: F.connectPollQuestion }] },
  { table: 'connect_schema.poll_options', columns: [{ column: 'label', field: F.connectPollOption }] },
  { table: 'connect_schema.reminders', columns: [{ column: 'title', field: F.connectReminderTitle }] },
  {
    table: 'connect_schema.audit_logs',
    columns: [{ column: 'detail', field: F.connectModerationOriginal, json: { keys: ['original'], kind: 'object' } }],
    where: `action = 'message.moderate'`,
  },
];
