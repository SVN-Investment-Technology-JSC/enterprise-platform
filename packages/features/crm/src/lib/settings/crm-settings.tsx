'use client';

import {
  BadgePercent,
  Building2,
  Calculator,
  FileStack,
  FolderCog,
  GitBranch,
  Gift,
  type LucideIcon,
  Settings2,
  SlidersHorizontal,
  Tags,
  Route,
  Workflow,
} from 'lucide-react';
import { DiscountPoliciesPage } from '../pricing/discount-policies-page';
import { PriceListsPage } from '../pricing/price-lists-page';
import { QuotePreviewPanel } from '../pricing/quote-preview-panel';
import { ApprovalFlowsPage } from '../approval-flows/approval-flows-page';
import { useCrm } from '../crm-context';
import { DocumentTypeSettings } from './document-type-settings';
import { GeneralSettingsPage } from './general-settings';
import { PipelineSettings } from './pipeline-settings';
import { PromotionSettings } from './promotion-settings';
import { QuoteFormSettings } from './quote-form-settings';
import { SalesOrganizationSettings } from './sales-organization-settings';
import { SalesProcessSettingsPage } from './sales-process-settings';
import { SettingsGuardProvider, useSettingsGuard } from './settings-kit';
import local from './settings.module.scss';
import { SETTINGS_GROUPS, settingsTab, settingsTabAllowed, type CrmSettingsTab } from './settings.model';

export { SETTINGS_GROUPS, settingsTab, type CrmSettingsTab } from './settings.model';

const TAB_ICONS: Readonly<Record<CrmSettingsTab, LucideIcon>> = {
  general: SlidersHorizontal,
  pipelines: GitBranch,
  'document-types': FolderCog,
  'price-lists': Tags,
  'discount-policies': BadgePercent,
  promotions: Gift,
  'quote-preview': Calculator,
  'quote-forms': FileStack,
  'sales-organizations': Building2,
  'sales-process': Route,
  'approval-flows': Workflow,
};

/**
 * Cấu hình của quản trị bán hàng (`crm.manage`): menu trái chia nhóm (mỗi mục có câu mô tả), nội dung mục bên phải với
 * đầu trang riêng. Chuyển mục khi còn thay đổi chưa lưu thì hỏi lại. Server kiểm quyền lại cho mọi thao tác ghi.
 */
export function CrmSettingsPage({
  tab,
  onTab,
  onOpenFlow,
}: {
  /** Phần hash sau `settings/`: `approval-flows/<id>` mở thẳng một luồng duyệt. */
  tab?: string;
  onTab?: (tab: CrmSettingsTab) => void;
  onOpenFlow?: (id?: string) => void;
}) {
  return (
    <SettingsGuardProvider>
      <SettingsShell tab={tab} onTab={onTab} onOpenFlow={onOpenFlow} />
    </SettingsGuardProvider>
  );
}

function SettingsShell({ tab, onTab, onOpenFlow }: { tab?: string; onTab?: (tab: CrmSettingsTab) => void; onOpenFlow?: (id?: string) => void }) {
  const { capabilities } = useCrm();
  const [tabId, rawItemId] = (tab ?? '').split('/');
  // Đường dẫn cũ `#settings/approval` mở trang Ngưỡng duyệt của Quy trình duyệt.
  const itemId = tabId === 'approval' ? 'thresholds' : rawItemId;
  // Quản trị bán hàng thấy mọi mục trừ Quy trình duyệt (quyền riêng); người chỉ có quyền xem Quy trình duyệt chỉ thấy mục đó.
  const groups = SETTINGS_GROUPS.map((group) => ({ ...group, tabs: group.tabs.filter((item) => settingsTabAllowed(item.id, capabilities)) })).filter((group) => group.tabs.length);
  const requested = settingsTab(tabId);
  const current = groups.some((group) => group.tabs.some((item) => item.id === requested)) ? requested : (groups[0]?.tabs[0]?.id ?? requested);
  const guard = useSettingsGuard();
  const open = (next: CrmSettingsTab) => {
    if (next === current) onTab?.(next);
    else guard(() => onTab?.(next));
  };

  return (
    <div className={local.shell}>
      <nav className={local.nav} aria-label="Cấu hình bán hàng">
        <div className={local.navHead}>
          <Settings2 size={16} aria-hidden /> Cấu hình bán hàng
        </div>
        {groups.map((group) => (
          <div key={group.id} role="group" aria-labelledby={`crm-settings-group-${group.id}`} className={local.navGroup}>
            <h2 id={`crm-settings-group-${group.id}`} className={local.navTitle}>
              {group.label}
            </h2>
            {group.tabs.map((item) => {
              const Icon = TAB_ICONS[item.id];
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={current === item.id ? 'page' : undefined}
                  className={current === item.id ? local.navItemActive : local.navItem}
                  onClick={() => open(item.id)}
                >
                  <span className={local.navIcon} aria-hidden>
                    <Icon size={16} />
                  </span>
                  <span className={local.navLabel}>{item.label}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      <div className={local.content} key={current}>
        <SettingsContent tab={current} itemId={itemId} onOpenFlow={onOpenFlow} />
      </div>
    </div>
  );
}

function SettingsContent({ tab, itemId, onOpenFlow }: { tab: CrmSettingsTab; itemId?: string; onOpenFlow?: (id?: string) => void }) {
  switch (tab) {
    case 'approval-flows':
      return <ApprovalFlowsPage flowId={itemId} onOpenFlow={(id) => onOpenFlow?.(id)} />;
    case 'price-lists':
      return <PriceListsPage />;
    case 'discount-policies':
      return <DiscountPoliciesPage />;
    case 'quote-preview':
      return <QuotePreviewPanel />;
    case 'document-types':
      return <DocumentTypeSettings />;
    case 'pipelines':
      return <PipelineSettings />;
    case 'quote-forms':
      return <QuoteFormSettings />;
    case 'sales-organizations':
      return <SalesOrganizationSettings />;
    case 'sales-process':
      return <SalesProcessSettingsPage />;
    case 'promotions':
      return <PromotionSettings />;
    default:
      return <GeneralSettingsPage />;
  }
}
