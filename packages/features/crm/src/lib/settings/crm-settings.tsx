'use client';

import {
  BadgePercent,
  Building2,
  Calculator,
  FileCheck2,
  FileStack,
  FolderCog,
  GitBranch,
  Gift,
  type LucideIcon,
  Settings2,
  SlidersHorizontal,
  Tags,
} from 'lucide-react';
import { DiscountPoliciesPage } from '../pricing/discount-policies-page';
import { PriceListsPage } from '../pricing/price-lists-page';
import { QuotePreviewPanel } from '../pricing/quote-preview-panel';
import { ApprovalSettingsPage } from './approval-settings';
import { DocumentTypeSettings } from './document-type-settings';
import { GeneralSettingsPage } from './general-settings';
import { PipelineSettings } from './pipeline-settings';
import { PromotionSettings } from './promotion-settings';
import { QuoteFormSettings } from './quote-form-settings';
import { SalesOrganizationSettings } from './sales-organization-settings';
import { SettingsGuardProvider, useSettingsGuard } from './settings-kit';
import local from './settings.module.scss';
import { SETTINGS_GROUPS, settingsTab, type CrmSettingsTab } from './settings.model';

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
  approval: FileCheck2,
};

/**
 * Cấu hình của quản trị bán hàng (`crm.manage`): menu trái chia nhóm (mỗi mục có câu mô tả), nội dung mục bên phải với
 * đầu trang riêng. Chuyển mục khi còn thay đổi chưa lưu thì hỏi lại. Server kiểm quyền lại cho mọi thao tác ghi.
 */
export function CrmSettingsPage({ tab, onTab }: { tab?: string; onTab?: (tab: CrmSettingsTab) => void }) {
  return (
    <SettingsGuardProvider>
      <SettingsShell tab={tab} onTab={onTab} />
    </SettingsGuardProvider>
  );
}

function SettingsShell({ tab, onTab }: { tab?: string; onTab?: (tab: CrmSettingsTab) => void }) {
  const current = settingsTab(tab);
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
        {SETTINGS_GROUPS.map((group) => (
          <div key={group.id} role="group" aria-labelledby={`crm-settings-group-${group.id}`} className={local.navGroup}>
            <h2 id={`crm-settings-group-${group.id}`} className={local.navTitle}>
              {group.label}
            </h2>
            {group.tabs.map((item) => {
              const Icon = TAB_ICONS[item.id];
              const descriptionId = `crm-settings-desc-${item.id}`;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={current === item.id ? 'page' : undefined}
                  aria-describedby={descriptionId}
                  className={current === item.id ? local.navItemActive : local.navItem}
                  onClick={() => open(item.id)}
                >
                  <span className={local.navIcon} aria-hidden>
                    <Icon size={16} />
                  </span>
                  <span className={local.navLabel}>{item.label}</span>
                  <span id={descriptionId} className={local.navDesc} aria-hidden>
                    {item.description}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      <div className={local.content} key={current}>
        <SettingsContent tab={current} />
      </div>
    </div>
  );
}

function SettingsContent({ tab }: { tab: CrmSettingsTab }) {
  switch (tab) {
    case 'price-lists':
      return <PriceListsPage />;
    case 'discount-policies':
      return <DiscountPoliciesPage />;
    case 'quote-preview':
      return <QuotePreviewPanel />;
    case 'approval':
      return <ApprovalSettingsPage />;
    case 'document-types':
      return <DocumentTypeSettings />;
    case 'pipelines':
      return <PipelineSettings />;
    case 'quote-forms':
      return <QuoteFormSettings />;
    case 'sales-organizations':
      return <SalesOrganizationSettings />;
    case 'promotions':
      return <PromotionSettings />;
    default:
      return <GeneralSettingsPage />;
  }
}
