'use client';

import type { ChatGroupInfo, ChatNoteView, ChatPollView } from '@enterprise-platform/contracts-chat';
import { useCallback, useEffect, useRef, useState } from 'react';
import { chatApi } from './chat-api';

/**
 * Thông tin quản lý của một nhóm (vai trò, thiết lập, liên kết mời, yêu cầu chờ duyệt). Tải lại khi `version` đổi (có tin/tín hiệu mới);
 * lỗi thì giữ bản cũ (tenant chưa chạy migration vẫn trả mặc định nên hiếm khi lỗi).
 */
export function useGroupInfo(conversationId: string, enabled: boolean, version: number) {
  const [info, setInfo] = useState<ChatGroupInfo | null>(null);
  const run = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++run.current;
    try {
      const next = await chatApi.groupInfo(conversationId);
      if (mine === run.current) setInfo(next);
    } catch {
      // Giữ bản cũ.
    }
  }, [conversationId]);
  useEffect(() => {
    setInfo(null);
  }, [conversationId]);
  useEffect(() => {
    if (enabled) void reload();
    return () => {
      run.current += 1;
    };
  }, [enabled, reload, version]);
  return { info, setInfo, reload };
}

/** Ghi chú và bình chọn của một nhóm (bảng tin nhóm); tải lại theo `version`. */
export function useGroupBoard(conversationId: string, enabled: boolean, version: number) {
  const [notes, setNotes] = useState<readonly ChatNoteView[]>([]);
  const [polls, setPolls] = useState<readonly ChatPollView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const run = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++run.current;
    try {
      const [noteList, pollList] = await Promise.all([chatApi.notes(conversationId), chatApi.polls(conversationId)]);
      if (mine !== run.current) return;
      setNotes(noteList.notes);
      setPolls(pollList.polls);
      setLoaded(true);
    } catch {
      // Giữ bản cũ.
    }
  }, [conversationId]);
  useEffect(() => {
    setNotes([]);
    setPolls([]);
    setLoaded(false);
  }, [conversationId]);
  useEffect(() => {
    if (enabled) void reload();
    return () => {
      run.current += 1;
    };
  }, [enabled, reload, version]);
  return { notes, polls, loaded, setNotes, setPolls, reload };
}
