'use client';

import { DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS, type BusinessPlanProcessSettings } from '@enterprise-platform/contracts-crm';
import { useEffect, useState } from 'react';
import { loadBusinessPlanProcess } from '../crm-api';

/** Giữ kết quả một lúc để mỗi lần mở báo giá không tải lại; lưu cấu hình thì xoá ngay. */
const CACHE_MS = 60_000;
let cached: { readonly at: number; readonly value: Promise<BusinessPlanProcessSettings> } | undefined;

export function clearBusinessPlanProcessCache(): void {
  cached = undefined;
}

/** Lỗi tải thì dùng mặc định (chạy như khi công ty chưa cấu hình). */
function loadCached(): Promise<BusinessPlanProcessSettings> {
  if (!cached || Date.now() - cached.at > CACHE_MS) {
    const value = Promise.resolve()
      .then(loadBusinessPlanProcess)
      .then((next) =>
        next?.costKinds?.length ? next : { ...DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS, ...next, costKinds: DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS.costKinds },
      )
      .catch(() => {
        cached = undefined;
        return DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS;
      });
    cached = { at: Date.now(), value };
  }
  return cached.value;
}

/** Quy định PAKD của công ty; trước khi tải xong là mặc định. */
export function useBusinessPlanProcess(): BusinessPlanProcessSettings {
  const [settings, setSettings] = useState<BusinessPlanProcessSettings>(DEFAULT_BUSINESS_PLAN_PROCESS_SETTINGS);
  useEffect(() => {
    let active = true;
    void loadCached().then((next) => {
      if (active) setSettings(next);
    });
    return () => {
      active = false;
    };
  }, []);
  return settings;
}
