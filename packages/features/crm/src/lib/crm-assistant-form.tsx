'use client';

import {
  ACTIVITY_TYPES,
  CRM_ASSISTANT_ACTIONS,
  CRM_NO_CAPABILITIES,
  activityDeepLink,
  quoteDeepLink,
  type CrmPerson,
  type CrmStatus,
} from '@enterprise-platform/contracts-crm';
import { AssistantFormHost, useAssistantAction, type AssistantActionContext } from '@enterprise-platform/feature-module-shell';
import { useEffect, useRef, useState } from 'react';
import { ActivityFormDialog } from './activities/activity-panel';
import { CrmAntdProvider } from './components/crm-ui';
import { errorMessage, listPeople, loadCrmStatus } from './crm-api';
import { CrmDataProvider } from './crm-context';
import { LeadFormDialog } from './leads/leads-page';
import { CreateQuoteDialog } from './quotes/quotes-page';

const { createLead, createActivity, createQuote } = CRM_ASSISTANT_ACTIONS;

interface Source {
  readonly status?: CrmStatus;
  readonly people: readonly CrmPerson[];
  /** Lý do chưa mở được form. */
  readonly problem?: string;
}

/**
 * Trang form nhúng của Bán hàng (`/modules/crm/assistant/form`): form thêm lead, thêm hoạt động, lập báo giá của chính phân
 * hệ hiện ngay trong card Trợ lý, điền sẵn bản nháp.
 */
export function CrmAssistantFormPage() {
  const [source, setSource] = useState<Source>();

  useEffect(() => {
    Promise.all([loadCrmStatus(), listPeople().catch(() => [])])
      .then(([status, people]) =>
        setSource({ status, people, problem: status.tablesReady ? undefined : 'Dữ liệu CRM của tenant đang được khởi tạo.' }),
      )
      .catch((cause) => setSource({ people: [], problem: errorMessage(cause, 'Không tải được trạng thái phân hệ CRM.') }));
  }, []);

  return (
    <AssistantFormHost>
      {source ? (
        <CrmAntdProvider>
          <CrmDataProvider capabilities={source.status?.capabilities ?? CRM_NO_CAPABILITIES} currentUserId={source.status?.userId}>
            <CrmAssistantForm people={source.people} problem={source.problem} />
          </CrmDataProvider>
        </CrmAntdProvider>
      ) : null}
    </AssistantFormHost>
  );
}

type Draft = Readonly<Record<string, string>>;

/** Bản nháp chưa được tin: chỉ lấy ô chữ; mã người, loại hoạt động không có thật thì bỏ để form giữ mặc định. */
function formDraft(draft: Readonly<Record<string, unknown>>, people: readonly CrmPerson[]): Draft {
  const known = ([name, value]: [string, unknown]): boolean => {
    if (name === 'ownerUserId' || name === 'assigneeUserId') return people.some((person) => person.userId === value && !person.inactive);
    if (name === 'type') return ACTIVITY_TYPES.some((type) => type === value);
    return typeof value === 'string';
  };
  const fields = Object.fromEntries(Object.entries(draft).filter(known)) as Record<string, string>;
  // Sửa tiếp sang thẳng một khách: bỏ dự án đang chọn, vì khách lấy theo dự án.
  return fields.customerId && !fields.opportunityId ? { ...fields, opportunityId: '' } : fields;
}

function CrmAssistantForm({ people, problem }: Pick<Source, 'people' | 'problem'>) {
  const [session, setSession] = useState<{ readonly key: string; readonly draft: Draft; readonly context: AssistantActionContext }>();
  /** Đã lưu hoặc đã đóng: bản nháp gửi tiếp không mở lại form. */
  const finished = useRef(false);

  const open = (key: string) => (draft: Readonly<Record<string, unknown>>, context: AssistantActionContext) => {
    if (problem) context.report('unavailable', { message: problem });
    else if (!finished.current) setSession({ key, draft: formDraft(draft, people), context });
  };
  useAssistantAction(createLead.key, open(createLead.key));
  useAssistantAction(createActivity.key, open(createActivity.key));
  useAssistantAction(createQuote.key, open(createQuote.key));

  if (!session) return null;
  const { key, draft, context } = session;
  const finish = (saved?: { id: string; label: string; href: string }) => {
    finished.current = true;
    context.report(saved ? 'saved' : 'cancelled', saved);
    setSession(undefined);
  };
  const close = () => finish();

  if (key === createLead.key)
    return <LeadFormDialog draft={draft} onClose={close} onSaved={(lead) => finish({ id: lead.id, label: lead.name, href: createLead.page })} />;
  if (key === createActivity.key)
    return (
      <ActivityFormDialog
        scope={{}}
        draft={draft}
        onClose={close}
        onSaved={(activity) => finish({ id: activity.id, label: activity.subject, href: activityDeepLink(activity.id) })}
      />
    );
  return <CreateQuoteDialog draft={draft} onClose={close} onCreated={(id, code) => finish({ id, label: code, href: quoteDeepLink(id) })} />;
}
