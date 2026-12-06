'use client';

import type { ChatUnreadProps } from '@enterprise-platform/feature-chat';
import { useEffect, useState } from 'react';
import { loadAssistantEnabled } from './assistant-launcher';
import { AssistantSummary } from './assistant-summary';

/** Chat nội bộ là phần lõi, không thuộc phân hệ nào: khoá này Trợ lý tự khai. */
const UNREAD_SUMMARY = { key: 'chat.unread.summary', title: 'Tóm tắt tin chưa đọc', minChars: 800 } as const;

const renderUnread = ({ subject, notes, onOpenNote }: ChatUnreadProps) => (
  <AssistantSummary summary={UNREAD_SUMMARY} subject={subject} notes={notes} onOpenNote={onOpenNote} onlyWhenReady />
);

/** Tóm tắt tin chưa đọc của cuộc nhóm trong chat nội bộ; vắng khi công ty chưa bật Trợ lý (chat khỏi tải thêm tin). */
export function useUnreadSummary(): typeof renderUnread | undefined {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => void loadAssistantEnabled().then(setEnabled), []);
  return enabled ? renderUnread : undefined;
}
