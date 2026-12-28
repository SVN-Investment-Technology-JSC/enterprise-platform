'use client';

import { ASSISTANT_IDENTITY_ENDPOINT } from '@enterprise-platform/contracts-identity';
import { useState } from 'react';
import { AssistantIdentityEditor } from '../../_components/assistant-identity-editor';
import { AppearanceEditor } from './appearance-editor';
import { HomeHeroEditor } from './home-hero-editor';

type View = 'hero' | 'system' | 'assistant';

/**
 * Trang Giao diện: mục "Khối chào Trang chủ" dành cho mọi người dùng (tuỳ chỉnh của riêng mình); mục "Giao diện hệ thống"
 * (font, cỡ chữ, màu của cả công ty) chỉ hiện cho quản trị hoặc người có quyền `core.appearance.manage`; mục "Trợ lý AI" (tên + ảnh
 * của trợ lý) chỉ cho quản trị công ty.
 */
export function AppearanceWorkspace({
  canManage,
  canManageAssistant = false,
  displayName,
  initialView,
}: {
  canManage: boolean;
  canManageAssistant?: boolean;
  displayName: string;
  initialView?: string;
}) {
  const [view, setView] = useState<View>(
    initialView === 'assistant' && canManageAssistant ? 'assistant' : canManage ? 'system' : 'hero',
  );
  const tabs: { id: View; label: string }[] = [
    ...(canManage ? [{ id: 'system' as const, label: 'Giao diện hệ thống' }] : []),
    { id: 'hero', label: 'Khối chào Trang chủ' },
    ...(canManageAssistant ? [{ id: 'assistant' as const, label: 'Trợ lý AI' }] : []),
  ];
  return (
    <div className="space-y-4">
      {tabs.length > 1 ? (
        <div role="tablist" aria-label="Mục cài đặt giao diện" className="flex gap-1 overflow-x-auto border-b border-slate-200">
          {tabs.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={entry.id === view}
              onClick={() => setView(entry.id)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold ${entry.id === view ? 'border-slate-900 text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
            >
              {entry.label}
            </button>
          ))}
        </div>
      ) : null}
      {view === 'system' && canManage ? (
        <AppearanceEditor />
      ) : view === 'assistant' && canManageAssistant ? (
        <AssistantIdentityEditor endpoint={ASSISTANT_IDENTITY_ENDPOINT} />
      ) : (
        <HomeHeroEditor canManage={canManage} displayName={displayName} />
      )}
    </div>
  );
}
