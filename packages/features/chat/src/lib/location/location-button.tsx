'use client';

import type { SendChatLocation } from '@enterprise-platform/contracts-chat';
import { MapPin } from 'lucide-react';
import { useState } from 'react';
import { LocationDialog } from './location-dialog';

/** Nút "Vị trí" ở ô soạn tin: mở hộp chia sẻ vị trí. Ẩn khi nơi chạy không có định vị. */
export function LocationButton({
  className,
  disabled,
  allowLive,
  onSend,
}: {
  readonly className?: string;
  readonly disabled?: boolean;
  readonly allowLive: boolean;
  readonly onSend: (location: SendChatLocation) => Promise<void> | void;
}) {
  const [open, setOpen] = useState(false);
  if (typeof navigator === 'undefined' || !navigator.geolocation) return null;
  return (
    <>
      <button type="button" className={className} aria-label="Chia sẻ vị trí" title="Chia sẻ vị trí hoặc hành trình" disabled={disabled} onClick={() => setOpen(true)}>
        <MapPin aria-hidden="true" />
      </button>
      {open ? <LocationDialog allowLive={allowLive} onSend={onSend} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
