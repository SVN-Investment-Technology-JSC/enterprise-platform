'use client';

import type { CalendarPerson, CalendarSettings } from '@enterprise-platform/contracts-calendar';
import { useState } from 'react';
import type { CalendarApi } from './calendar-api';
import { Dialog } from './dialog';
import { Tabs } from './fields';
import { SettingsEventTypes } from './settings-event-types';
import { SettingsFeeds } from './settings-feeds';
import { SettingsFleet } from './settings-fleet';
import { SettingsFleetFlow } from './settings-fleet-flow';
import { SettingsGeneral } from './settings-general';
import { SettingsRooms } from './settings-rooms';
import { SettingsTools } from './settings-tools';

type SettingsTab = 'types' | 'rooms' | 'fleet' | 'fleetFlow' | 'tools' | 'feeds' | 'general';

/**
 * Cài đặt Lịch biểu (chỉ người có quyền quản trị lịch): Loại lịch, Phòng họp, Xe và tài xế, Duyệt xe (luồng đăng ký xe), Công cụ hỗ trợ, Nguồn tự động, Chung.
 * Mọi danh sách đều lấy từ API cấu hình, không có giá trị cố định trong giao diện.
 */
export function SettingsDialog({ api, settings, people, reload, onFleetChanged, onClose }: { readonly api: CalendarApi; readonly settings: CalendarSettings; readonly people: readonly CalendarPerson[]; readonly reload: () => Promise<void>; readonly onFleetChanged?: () => void; readonly onClose: () => void }) {
  const [tab, setTab] = useState<SettingsTab>('types');
  const props = { api, settings, reload };
  return (
    <Dialog title="Cài đặt Lịch biểu" size="lg" onClose={onClose}>
      <Tabs
        label="Nhóm cài đặt"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'types', label: 'Loại lịch' },
          { id: 'rooms', label: 'Phòng họp' },
          { id: 'fleet', label: 'Xe và tài xế' },
          { id: 'fleetFlow', label: 'Duyệt xe' },
          { id: 'tools', label: 'Công cụ hỗ trợ' },
          { id: 'feeds', label: 'Nguồn tự động' },
          { id: 'general', label: 'Chung' },
        ]}
      />
      {tab === 'types' ? <SettingsEventTypes {...props} /> : null}
      {tab === 'rooms' ? <SettingsRooms {...props} /> : null}
      {tab === 'fleet' ? <SettingsFleet api={api} people={people} onChanged={onFleetChanged} /> : null}
      {tab === 'fleetFlow' ? <SettingsFleetFlow api={api} onChanged={onFleetChanged} /> : null}
      {tab === 'tools' ? <SettingsTools {...props} /> : null}
      {tab === 'feeds' ? <SettingsFeeds {...props} /> : null}
      {tab === 'general' ? <SettingsGeneral {...props} /> : null}
    </Dialog>
  );
}
