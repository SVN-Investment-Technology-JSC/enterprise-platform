'use client';

import { CHAT_LOCATION_LABEL_MAX, CHAT_LOCATION_LIVE_MINUTES, type SendChatLocation } from '@enterprise-platform/contracts-chat';
import { Loader2, MapPin, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { LocationMap } from './location-map';
import { pointMapUrl } from './map-provider';
import { coordinatesText } from './location-model';
import styles from './location.module.scss';

type Fix = { readonly lat: number; readonly lng: number; readonly accuracy: number | null };
type State = { readonly kind: 'locating' } | { readonly kind: 'ready'; readonly fix: Fix } | { readonly kind: 'error'; readonly message: string };

const LIVE_LABEL: Record<number, string> = { 15: '15 phút', 60: '1 giờ', 480: '8 giờ' };

/** Bề rộng bản đồ trong hộp: tối đa 520, co lại vừa màn hình hẹp (điện thoại). */
function useMapWidth(max: number): number {
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? max : Math.min(max, window.innerWidth - 56)));
  useEffect(() => {
    const update = () => setWidth(Math.max(200, Math.min(max, window.innerWidth - 56)));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [max]);
  return width;
}

/** Lời báo theo mã lỗi của `GeolocationPositionError` (1 từ chối, 2 không xác định được, 3 quá thời gian). */
export function geolocationMessage(code: number): string {
  if (code === 1) return 'Bạn chưa cho phép truy cập vị trí. Hãy cấp quyền vị trí cho trang này (biểu tượng khoá cạnh địa chỉ) rồi thử lại.';
  if (code === 3) return 'Lấy vị trí quá lâu. Hãy bật GPS / Wi-Fi và thử lại.';
  return 'Chưa xác định được vị trí của bạn. Hãy bật GPS / Wi-Fi và thử lại.';
}

/**
 * Hộp "Chia sẻ vị trí" ở ô soạn tin (như Zalo): lấy vị trí hiện tại, xem trên bản đồ, nhập mô tả (tuỳ chọn) rồi chọn gửi vị trí một lần hoặc chia sẻ trực
 * tiếp 15 phút / 1 giờ / 8 giờ (kèm hành trình). `allowLive = false` ở cuộc chung toàn công ty.
 */
export function LocationDialog({
  allowLive,
  onSend,
  onClose,
}: {
  readonly allowLive: boolean;
  readonly onSend: (location: SendChatLocation) => Promise<void> | void;
  readonly onClose: () => void;
}) {
  const [state, setState] = useState<State>({ kind: 'locating' });
  const [label, setLabel] = useState('');
  const [mode, setMode] = useState<'once' | 'live'>('once');
  const [minutes, setMinutes] = useState<number>(CHAT_LOCATION_LIVE_MINUTES[1]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mapWidth = useMapWidth(520);

  const locate = useCallback(() => {
    setState({ kind: 'locating' });
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setState({ kind: 'error', message: 'Thiết bị này không hỗ trợ định vị.' });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => setState({ kind: 'ready', fix: { lat: position.coords.latitude, lng: position.coords.longitude, accuracy: Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : null } }),
      (failure) => setState({ kind: 'error', message: geolocationMessage(failure.code) }),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 10_000 },
    );
  }, []);

  useEffect(() => {
    locate();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [locate, onClose]);

  const submit = async () => {
    if (state.kind !== 'ready' || busy) return;
    setBusy(true);
    setError(null);
    try {
      const note = label.replace(/\s+/g, ' ').trim();
      await onSend({
        lat: state.fix.lat,
        lng: state.fix.lng,
        accuracy: state.fix.accuracy,
        ...(note ? { label: note } : {}),
        ...(mode === 'live' ? { liveMinutes: minutes } : {}),
      });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Không gửi được vị trí.');
      setBusy(false);
    }
  };

  return (
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-label="Chia sẻ vị trí" onClick={onClose}>
      <div className={styles.dialog} onClick={(event) => event.stopPropagation()}>
        <div className={styles.dialogHead}>
          <strong>Chia sẻ vị trí</strong>
          <button type="button" className={styles.close} aria-label="Đóng" onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>

        {state.kind === 'locating' ? (
          <p role="status" className={styles.locating}>
            <Loader2 aria-hidden="true" className={styles.spin} /> Đang xác định vị trí của bạn…
          </p>
        ) : null}
        {state.kind === 'error' ? (
          <div className={styles.errorBox}>
            <p role="alert" className={styles.error}>
              {state.message}
            </p>
            <button type="button" className={styles.ghost} onClick={locate}>
              Thử lại
            </button>
          </div>
        ) : null}

        {state.kind === 'ready' ? (
          <>
            <LocationMap marker={state.fix} width={mapWidth} height={260} zoom={17} label="Vị trí hiện tại của bạn" googleSrc={pointMapUrl(state.fix.lat, state.fix.lng, 17, mapWidth, 260)} />
            <p className={styles.muted}>
              <MapPin aria-hidden="true" className={styles.inlineIcon} /> {coordinatesText(state.fix)}
              {state.fix.accuracy ? ` · sai số khoảng ${Math.round(state.fix.accuracy)} m` : ''}
            </p>
            <label className={styles.field}>
              <span>Mô tả vị trí (không bắt buộc)</span>
              <input value={label} maxLength={CHAT_LOCATION_LABEL_MAX} placeholder="Ví dụ: Cổng chính nhà máy" onChange={(event) => setLabel(event.target.value)} />
            </label>
            <div className={styles.modes} role="radiogroup" aria-label="Cách chia sẻ">
              <button type="button" role="radio" aria-checked={mode === 'once'} className={mode === 'once' ? `${styles.mode} ${styles.modeOn}` : styles.mode} onClick={() => setMode('once')}>
                <strong>Gửi vị trí hiện tại</strong>
                <span>Gửi một lần, vị trí không đổi theo bạn.</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={mode === 'live'}
                disabled={!allowLive}
                title={allowLive ? undefined : 'Chỉ dùng được trong chat 1-1 hoặc nhóm'}
                className={mode === 'live' ? `${styles.mode} ${styles.modeOn}` : styles.mode}
                onClick={() => setMode('live')}
              >
                <strong>Chia sẻ trực tiếp</strong>
                <span>Vị trí và hành trình cập nhật theo bạn, giữ trang này mở.</span>
              </button>
            </div>
            {mode === 'live' ? (
              <div className={styles.durations} role="radiogroup" aria-label="Thời gian chia sẻ">
                {CHAT_LOCATION_LIVE_MINUTES.map((value) => (
                  <button key={value} type="button" role="radio" aria-checked={minutes === value} className={minutes === value ? `${styles.chip} ${styles.chipOn}` : styles.chip} onClick={() => setMinutes(value)}>
                    {LIVE_LABEL[value]}
                  </button>
                ))}
              </div>
            ) : null}
          </>
        ) : null}

        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}

        <div className={styles.foot}>
          <button type="button" className={styles.ghost} onClick={onClose}>
            Huỷ
          </button>
          <button type="button" className={styles.primary} disabled={state.kind !== 'ready' || busy} onClick={() => void submit()}>
            {busy ? 'Đang gửi…' : mode === 'live' ? 'Bắt đầu chia sẻ' : 'Gửi vị trí'}
          </button>
        </div>
      </div>
    </div>
  );
}
