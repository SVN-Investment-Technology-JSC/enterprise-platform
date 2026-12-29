'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import styles from './call.module.scss';
import { canChooseSpeaker, deviceLabel, type DeviceLists } from './call-media';
import type { CallDeviceKind } from './call-room';

/**
 * Chọn micro / camera / loa trong cuộc gọi: DÙNG CHUNG cho cuộc gọi nội bộ (`CallWindow`) và cuộc gọi với khách ERP Connect (cổng khách, khung đối tác qua cầu nối,
 * trang nhúng trợ lý). Không biết bộ điều khiển nào: chỉ nhận danh sách thiết bị, thiết bị đang chọn và hàm chọn.
 */

export interface DeviceSelection {
  readonly micId?: string;
  readonly cameraId?: string;
  readonly speakerId?: string;
}

export interface DeviceMenuProps {
  readonly devices: DeviceLists;
  readonly selected: DeviceSelection;
  /** `deviceId` rỗng = "Mặc định của hệ thống". */
  readonly onChoose: (kind: CallDeviceKind, deviceId: string) => void;
  /** Ẩn mục Camera (nơi không có camera). Mặc định hiện. */
  readonly showCamera?: boolean;
  readonly className?: string;
}

export function DeviceMenu({ devices, selected, onChoose, showCamera = true, className }: DeviceMenuProps) {
  const withDefault = (items: readonly MediaDeviceInfo[], kind: 'mic' | 'camera' | 'speaker') => [
    { value: '', label: 'Mặc định của hệ thống' },
    ...items.map((device, index) => ({ value: device.deviceId, label: deviceLabel(device, index, kind) })),
  ];
  return (
    <div className={`${styles.menu} ${className ?? ''}`} role="dialog" aria-label="Thiết bị">
      <label>Micro</label>
      <SearchableSelect options={withDefault(devices.mics, 'mic')} value={selected.micId ?? ''} onChange={(id) => onChoose('audioinput', id)} searchInDropdown hideDropdownSearch height={34} />
      {showCamera ? (
        <>
          <label>Camera</label>
          <SearchableSelect options={withDefault(devices.cameras, 'camera')} value={selected.cameraId ?? ''} onChange={(id) => onChoose('videoinput', id)} searchInDropdown hideDropdownSearch height={34} />
        </>
      ) : null}
      {canChooseSpeaker() ? (
        <>
          <label>Loa</label>
          <SearchableSelect options={withDefault(devices.speakers, 'speaker')} value={selected.speakerId ?? ''} onChange={(id) => onChoose('audiooutput', id)} searchInDropdown hideDropdownSearch height={34} />
        </>
      ) : null}
    </div>
  );
}

/**
 * Nút "Thiết bị" kèm {@link DeviceMenu}: bấm để mở/đóng; bấm ra ngoài hoặc Esc thì đóng. `onOpen`: mở thì hỏi lại danh sách thiết bị (vừa cắm tai nghe...).
 * `children`: nội dung nút (biểu tượng, nhãn) theo kiểu của từng màn.
 */
export function DeviceMenuButton({
  buttonClassName,
  openClassName,
  onOpen,
  children,
  menuClassName,
  ...menu
}: Omit<DeviceMenuProps, 'className'> & {
  readonly buttonClassName: string;
  /** Lớp thêm cho khung menu (vị trí theo từng màn). */
  readonly menuClassName?: string;
  readonly openClassName?: string;
  readonly onOpen?: () => void;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: PointerEvent) => {
      if (root.current && event.target instanceof Node && !root.current.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <div ref={root} style={{ position: 'relative' }}>
      <button
        type="button"
        className={`${buttonClassName} ${open && openClassName ? openClassName : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Thiết bị"
        title="Chọn micro, camera và loa"
        onClick={() => {
          if (!open) onOpen?.();
          setOpen((value) => !value);
        }}
      >
        {children}
      </button>
      {open ? <DeviceMenu {...menu} {...(menuClassName ? { className: menuClassName } : {})} /> : null}
    </div>
  );
}
