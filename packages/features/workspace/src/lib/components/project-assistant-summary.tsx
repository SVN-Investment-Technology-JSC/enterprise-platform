'use client';

import {
  WORKSPACE_ASSISTANT_SUMMARIES,
  type ProjectChatTimelineItem,
  type ProjectSummary,
  type WorkItem,
} from '@enterprise-platform/contracts-workspace';
import { AssistantSummary, loadAssistantEnabled } from '@enterprise-platform/feature-module-shell';
import { useEffect, useState } from 'react';
import * as api from '../workspace-api';
import { useDirectory } from './use-directory';

/** Trợ lý nói dự án đang kẹt ở đâu, đọc từ tin trao đổi mới nhất của dự án và lý do vướng mắc của các việc. */
export function ProjectAssistantSummary({
  project,
  items,
  onOpenItemChat,
  onOpenChats,
}: {
  project: ProjectSummary;
  items: readonly WorkItem[];
  onOpenItemChat: (item: WorkItem) => void;
  onOpenChats: () => void;
}) {
  const directory = useDirectory();
  const [timeline, setTimeline] = useState<readonly ProjectChatTimelineItem[]>();

  useEffect(() => {
    let alive = true;
    void loadAssistantEnabled().then(async (enabled) => {
      if (!enabled) return;
      const { items: latest } = await api.loadProjectChatTimeline(project.id).catch(() => ({ items: [] }));
      if (alive) setTimeline(latest);
    });
    return () => {
      alive = false;
    };
  }, [project.id]);

  if (!timeline || !directory.loaded) return null;

  const notes = [
    ...timeline
      .filter(({ message }) => message.body.trim())
      .map(({ message, entityId }) => {
        const item = items.find((candidate) => candidate.id === entityId);
        return {
          at: message.createdAt,
          by: directory.nameOf(message.createdBy),
          text: item ? `${item.title}: ${message.body}` : message.body,
          item,
        };
      }),
    ...items
      .filter((item) => item.status === 'blocked' && item.blockedReason)
      .map((item) => ({
        at: item.statusChangedAt ?? item.updatedAt,
        by: directory.nameOf(item.assigneeUserId),
        text: `${item.title}: đang vướng, ${item.blockedReason}`,
        item,
      })),
  ].sort((left, right) => left.at.localeCompare(right.at));

  return (
    <AssistantSummary
      summary={WORKSPACE_ASSISTANT_SUMMARIES.project}
      subject={project.name}
      notes={notes}
      onOpenNote={(index) => {
        const { item } = notes[index];
        if (item) onOpenItemChat(item);
        else onOpenChats();
      }}
    />
  );
}
