'use client';

import {
  WORKSPACE_ASSISTANT_ACTIONS,
  isSelectableProjectStatus,
  type ProjectMember,
  type ProjectSummary,
  type WorkItem,
} from '@enterprise-platform/contracts-workspace';
import {
  useAssistantAction,
  type AssistantActionContext,
} from '@enterprise-platform/feature-module-shell';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  eventDraftToForm,
  standaloneTaskDraftToForm,
  workItemDraftToForm,
  workItemsDraftToForm,
  workspaceHref,
  type FormPrefill,
  type WorkItemPrefill,
} from '../assistant-drafts';
import { mergeNewProjectMembers } from '../project-tree.model';
import * as api from '../workspace-api';
import { EventForm } from './event-form';
import { ProjectFromContractDialog } from './project-from-contract-dialog';
import { StandaloneTaskForm } from './standalone-task-form';
import { useDirectory } from './use-directory';
import { WorkItemForm } from './work-item-form';

type Kind = 'event' | 'work-item' | 'standalone-task' | 'from-contract';

interface Session {
  readonly kind: Kind;
  readonly context: AssistantActionContext;
  /** Bản nháp Trợ lý vừa gửi; lần đầu là giá trị ban đầu, các lần sau chỉ gộp ô có mặt. */
  readonly draft: Partial<Record<string, unknown>>;
  readonly seq: number;
}

export interface WorkspaceAssistantFormsProps {
  readonly currentUserId: string;
  /** Có giá trị khi người dùng chưa tạo được gì ở Workspace (thiếu quyền ghi, dữ liệu đang khởi tạo). */
  readonly unavailableMessage?: string;
  /** Có giá trị khi không tạo được dự án từ hợp đồng (thiếu quyền tạo dự án, máy chủ chưa bật AI). */
  readonly fromContractUnavailableMessage?: string;
  readonly customersManagedByCrm?: boolean;
  readonly canWriteCustomers?: boolean;
}

function draftProjectId(draft: Partial<Record<string, unknown>>): string | undefined {
  return typeof draft.projectId === 'string' && draft.projectId.trim()
    ? draft.projectId.trim()
    : undefined;
}

function draftCrmContractId(draft: Partial<Record<string, unknown>>): string | undefined {
  const value = typeof draft.crmContractId === 'string' ? draft.crmContractId.trim() : '';
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : undefined;
}

/** Lần mở đầu của bản nháp nhiều việc; sửa tiếp sau đó không dựng lại các việc. */
const openingMany = (session: Session) => session.seq === 1 && Array.isArray(session.draft.items);

/**
 * Form tạo của Workspace mà Trợ lý Savina mở với bản nháp: cuộc họp hoặc sự kiện, công việc trong dự án, việc ngoài dự
 * án. Dựng trong trang form nhúng của card Trợ lý (`WorkspaceAssistantFormPage`), nên form hiện ngay trong card; form và
 * API là của chính phân hệ, người dùng xem lại rồi bấm lưu như khi tự nhập.
 */
export function WorkspaceAssistantForms({
  currentUserId,
  unavailableMessage,
  fromContractUnavailableMessage,
  customersManagedByCrm = false,
  canWriteCustomers = true,
}: WorkspaceAssistantFormsProps) {
  const [session, setSessionState] = useState<Session>();
  /** Bản đang mở, đọc được ngay trong lúc xử lý lệnh; `saved` không đi qua state để form không bị gộp lại bản nháp. */
  const sessionRef = useRef<(Session & { saved?: boolean }) | undefined>(undefined);
  /** Lệnh đã lưu hoặc đã đóng: đã báo kết quả, bản nháp gửi lại sau đó không mở lại form. */
  const finished = useRef(new Set<string>());
  const setSession = useCallback((next: Session | undefined) => {
    sessionRef.current = next;
    setSessionState(next);
  }, []);
  /** Công việc dự án đã tạo trong form đang mở: card gỡ form ngay khi nhận `saved`, nên chỉ báo lúc form đóng. */
  const createdItems = useRef<WorkItem[]>([]);

  /** Dự án của sự kiện hoặc công việc: từ bản nháp, hoặc người dùng đổi trên form. */
  const [projectId, setProjectId] = useState<string>();
  const [project, setProject] = useState<ProjectSummary>();
  const [members, setMembers] = useState<readonly ProjectMember[]>();
  const [parentOptions, setParentOptions] = useState<{ id: string; label: string; done: boolean }[]>([]);
  const [projectList, setProjectList] = useState<readonly ProjectSummary[]>([]);

  const openWith = (kind: Kind) => (draft: Partial<Record<string, unknown>>, context: AssistantActionContext) => {
    // Đã lưu (form có thể còn hiện cảnh báo trùng lịch) hoặc đã đóng: không sửa tiếp, không mở lại.
    if (finished.current.has(context.requestId)) return;
    const blocked = unavailableMessage ?? (kind === 'from-contract' ? fromContractUnavailableMessage : undefined);
    if (blocked) {
      context.report('unavailable', { message: blocked });
      return;
    }
    const current = sessionRef.current;
    const nextProjectId = kind === 'standalone-task' || kind === 'from-contract' ? undefined : draftProjectId(draft);
    if (current && current.kind === kind && current.context.requestId === context.requestId) {
      setSession({ ...current, draft, seq: current.seq + 1 });
      if (nextProjectId) setProjectId(nextProjectId);
      return;
    }
    // Lệnh mới thay form Trợ lý đang mở: form cũ coi như đóng mà không lưu.
    if (current) finish(current);
    setSession({ kind, context, draft, seq: 1 });
    setProjectId(nextProjectId);
  };

  // Bản nháp theo tên trường của CreateEventRequest, CreateWorkItemRequest, CreateStandaloneTaskRequest; giá trị chưa
  // được tin, các hàm đổi sang ô form tự kiểm.
  useAssistantAction(WORKSPACE_ASSISTANT_ACTIONS.createEvent.key, openWith('event'));
  useAssistantAction(WORKSPACE_ASSISTANT_ACTIONS.createWorkItem.key, openWith('work-item'));
  useAssistantAction(WORKSPACE_ASSISTANT_ACTIONS.createWorkItems.key, openWith('work-item'));
  useAssistantAction(WORKSPACE_ASSISTANT_ACTIONS.createStandaloneTask.key, openWith('standalone-task'));
  // Bản nháp chỉ có `crmContractId` (hợp đồng Kinh doanh Hiệu lực); vắng thì người dùng chọn tệp ngay trong card.
  useAssistantAction(WORKSPACE_ASSISTANT_ACTIONS.createProjectFromContract.key, openWith('from-contract'));

  const kind = session?.kind;

  // Ô "Dự án" của form công việc cần danh sách dự án người dùng thấy được.
  useEffect(() => {
    if (kind !== 'work-item') return;
    let alive = true;
    api
      .listAllProjects(20)
      .then((items) => {
        // Ô chọn chỉ chào mời dự án đang thực hiện.
        if (alive) setProjectList(items.filter((project) => isSelectableProjectStatus(project.status)));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [kind]);

  // Thành viên và cây công việc của dự án đang chọn: nguồn của ô người phụ trách, người được mời, công việc cha.
  useEffect(() => {
    setProject(undefined);
    setMembers(undefined);
    setParentOptions([]);
    if (!projectId || (kind !== 'event' && kind !== 'work-item')) return;
    let alive = true;
    api
      .listMembers(projectId)
      .then((result) => {
        if (alive) setMembers(result.items);
      })
      .catch(() => {
        if (alive) setMembers([]);
      });
    if (kind === 'event') {
      api
        .getProject(projectId)
        .then((summary) => {
          if (alive) setProject(summary);
        })
        .catch(() => undefined);
    } else {
      api
        .listWorkItems(projectId)
        .then((tree) => {
          if (!alive) return;
          setParentOptions(
            tree.items
              .filter((item) => item.status !== 'cancelled')
              .map((item) => ({
                id: item.id,
                label: `${item.code} · ${item.title}${item.status === 'done' ? ' (đã hoàn thành)' : ''}`,
                done: item.status === 'done',
              })),
          );
        })
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
  }, [projectId, kind]);

  const eventPrefill = useMemo(
    () =>
      session?.kind === 'event'
        ? {
            values: eventDraftToForm(session.draft, { organizerUserId: currentUserId || undefined }),
            seq: session.seq,
          }
        : undefined,
    [session, currentUserId],
  );
  const workItemPrefill = useMemo(
    () =>
      session?.kind === 'work-item' && !openingMany(session)
        ? {
            values: workItemDraftToForm(session.draft, {
              // Không nói người phụ trách thì chọn sẵn chính người dùng, chỉ ở lần mở đầu.
              defaultAssigneeUserId: session.seq === 1 ? currentUserId || undefined : undefined,
            }),
            seq: session.seq,
          }
        : undefined,
    [session, currentUserId],
  );

  // Nhiều việc: chờ danh bạ và thành viên dự án để đổi tên người làm ra mã. Chỉ dựng một lần cho mỗi bản nháp: thành viên
  // đổi sau đó (đổi dự án, thêm người lúc tạo) mà dựng lại thì mất phần người dùng đã sửa.
  const directory = useDirectory();
  const [manyPrefill, setManyPrefill] = useState<FormPrefill<WorkItemPrefill> & { readonly session: Session }>();
  const peopleReady = directory.loaded && (!projectId || members !== undefined);
  useEffect(() => {
    if (!session || !peopleReady || !openingMany(session) || manyPrefill?.session === session) return;
    const memberIds = new Set((members ?? []).map((member) => member.userId));
    setManyPrefill({ session, seq: session.seq, values: workItemsDraftToForm(session.draft, directory.people, memberIds) });
  }, [session, peopleReady, manyPrefill, members, directory.people]);
  const taskPrefill = useMemo(
    () =>
      session?.kind === 'standalone-task'
        ? {
            values: standaloneTaskDraftToForm(session.draft, {
              defaultAssigneeUserId: session.seq === 1 ? currentUserId || undefined : undefined,
            }),
            seq: session.seq,
          }
        : undefined,
    [session, currentUserId],
  );

  const markSaved = (detail: { id: string; label: string; href: string }) => {
    const current = sessionRef.current;
    if (!current) return;
    sessionRef.current = { ...current, saved: true };
    finished.current.add(current.context.requestId);
    current.context.report('saved', detail);
  };

  /** Báo kết quả của form đang mở về card. */
  function finish(current: Session & { saved?: boolean }) {
    finished.current.add(current.context.requestId);
    const [item, ...rest] = createdItems.current.splice(0);
    if (rest.length > 0) {
      current.context.report('saved', {
        label: `Đã tạo ${rest.length + 1} công việc`,
        href: workspaceHref.project(item.projectId),
      });
    } else if (item) {
      current.context.report('saved', {
        id: item.id,
        label: `${item.code} · ${item.title}`,
        href: workspaceHref.workItem(item.id, item.projectId),
      });
    } else if (!current.saved) current.context.report('cancelled');
  }

  const close = () => {
    const current = sessionRef.current;
    if (current) finish(current);
    setSession(undefined);
    setProjectId(undefined);
  };

  return (
    <>
      <EventForm
        open={kind === 'event'}
        currentUserId={currentUserId}
        memberUserIds={projectId ? (members ?? []).map((member) => member.userId) : undefined}
        prefill={eventPrefill}
        projectLabel={projectId && project ? `${project.code}-${project.name}` : undefined}
        loadDetail={api.getEvent}
        onClose={close}
        onCreate={async (input) => {
          const result = await api.createEvent({ ...input, projectId });
          markSaved({
            id: result.event.id,
            label: result.event.title,
            href: workspaceHref.event(result.event.id, result.event.projectId ?? projectId),
          });
          return [...result.warnings];
        }}
        // Form của Trợ lý chỉ tạo mới; ba hàm dưới chỉ để thoả kiểu dữ liệu.
        onUpdate={async () => []}
        onCancelEvent={async () => undefined}
        onRespond={async () => undefined}
      />

      <WorkItemForm
        open={kind === 'work-item'}
        members={members ?? []}
        currentUserId={currentUserId}
        canAssignOthers
        projectOptions={projectList.map((option) => ({
          id: option.id,
          label: `${option.code}-${option.name}`,
        }))}
        onProjectChange={(next) => setProjectId(next || undefined)}
        parentOptions={parentOptions}
        prefill={manyPrefill?.session === session ? manyPrefill : workItemPrefill}
        onClose={close}
        onCreate={async (input, procedureDefinitionId, addMemberUserIds) => {
          if (!projectId) throw new Error('Hãy chọn dự án cho công việc.');
          // Như màn hình chính: người ngoài dự án (đã xác nhận trên form) được thêm vào dự án trước, để server nhận
          // họ làm người phụ trách / cùng làm.
          if (addMemberUserIds && addMemberUserIds.length > 0) {
            const existing = await api.listMembers(projectId);
            await api.setMembers(projectId, {
              members: mergeNewProjectMembers(
                existing.items,
                addMemberUserIds.map((userId) => ({ userId, role: 'member' })),
              ),
            });
            await api
              .listMembers(projectId)
              .then((result) => setMembers(result.items))
              .catch(() => undefined);
          }
          const created = await api.createWorkItem({ ...input, projectId, procedureDefinitionId });
          createdItems.current.push(created);
          return created;
        }}
        onUpdate={async () => undefined}
      />

      <ProjectFromContractDialog
        open={kind === 'from-contract'}
        crmContractId={session?.kind === 'from-contract' ? draftCrmContractId(session.draft) : undefined}
        customersManagedByCrm={customersManagedByCrm}
        canWriteCustomers={canWriteCustomers}
        onClose={close}
        onCreated={(created) =>
          markSaved({ id: created.id, label: `${created.code} · ${created.name}`, href: workspaceHref.project(created.id) })
        }
        onOpenProject={(created) => {
          close();
          (window.top ?? window).location.assign(workspaceHref.project(created.id));
        }}
      />

      <StandaloneTaskForm
        open={kind === 'standalone-task'}
        prefill={taskPrefill}
        onClose={close}
        onSubmit={async (input) => {
          const created = await api.createStandaloneTask(input);
          markSaved({
            id: created.task.id,
            label: `${created.task.code} · ${created.task.title}`,
            href: workspaceHref.standaloneTask(created.task.id),
          });
          close();
        }}
      />
    </>
  );
}
