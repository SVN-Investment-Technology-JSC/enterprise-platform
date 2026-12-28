'use client';

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useCxT } from './customer-i18n';
import s from './customer-shell.module.css';

/** Ảnh đại diện nhận: JPG/PNG, tối đa 5 MB (mẫu màn 9). */
export const AVATAR_TYPES = ['image/jpeg', 'image/png'] as const;
export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
const STAGE = 280;
const RADIUS = 130;
const OUTPUT = 512;

/** Kiểm tệp ảnh trước khi cắt: sai loại / quá lớn trả khoá lỗi để giao diện báo. */
export function avatarFileProblem(file: { type: string; size: number }): 'profile.badType' | 'profile.tooBig' | null {
  if (!(AVATAR_TYPES as readonly string[]).includes(file.type)) return 'profile.badType';
  if (file.size > AVATAR_MAX_BYTES) return 'profile.tooBig';
  return null;
}

/** Tỉ lệ nhỏ nhất để ảnh phủ kín vòng tròn cắt. */
export const coverScale = (width: number, height: number): number => (width > 0 && height > 0 ? Math.max((RADIUS * 2) / width, (RADIUS * 2) / height) : 1);

/** Giữ ảnh luôn phủ kín vòng tròn khi kéo/phóng (không để lộ nền trong vòng cắt). */
export function clampOffset(offset: { x: number; y: number }, size: { width: number; height: number }, scale: number): { x: number; y: number } {
  const left = STAGE / 2 - RADIUS;
  const right = STAGE / 2 + RADIUS;
  const w = size.width * scale;
  const h = size.height * scale;
  return { x: Math.min(left, Math.max(right - w, offset.x)), y: Math.min(left, Math.max(right - h, offset.y)) };
}

/**
 * Hộp cắt ảnh đại diện tròn ngay trên máy (không gửi ảnh gốc lên máy chủ): kéo để dời, thanh trượt để phóng to; "Dùng ảnh này" trả ảnh vuông JPEG 512 px
 * (hiển thị tròn ở mọi nơi). Máy chủ (phần W0) vẫn kiểm loại/dung lượng và cắt vuông lần nữa.
 */
export function AvatarCropDialog({ file, onCancel, onDone }: { file: File; onCancel: () => void; onDone: (blob: Blob) => void }) {
  const { t } = useCxT();
  const [url, setUrl] = useState<string>();
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [busy, setBusy] = useState(false);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const image = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const base = size ? coverScale(size.width, size.height) : 1;
  const scale = base * zoom;
  const place = (next: { x: number; y: number }, nextScale = scale) => (size ? clampOffset(next, size, nextScale) : next);

  const onLoad = () => {
    const img = image.current;
    if (!img) return;
    const natural = { width: img.naturalWidth, height: img.naturalHeight };
    const start = coverScale(natural.width, natural.height);
    setSize(natural);
    setOffset(clampOffset({ x: (STAGE - natural.width * start) / 2, y: (STAGE - natural.height * start) / 2 }, natural, start));
  };
  const setZoomKeepingCenter = (value: number) => {
    const nextScale = base * value;
    // Phóng quanh tâm vòng tròn.
    const cx = (STAGE / 2 - offset.x) / scale;
    const cy = (STAGE / 2 - offset.y) / scale;
    setZoom(value);
    setOffset(place({ x: STAGE / 2 - cx * nextScale, y: STAGE / 2 - cy * nextScale }, nextScale));
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    drag.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    setOffset(place({ x: start.ox + event.clientX - start.x, y: start.oy + event.clientY - start.y }));
  };
  const finish = () => {
    const img = image.current;
    if (!img || !size) return;
    setBusy(true);
    const canvas = document.createElement('canvas');
    canvas.width = OUTPUT;
    canvas.height = OUTPUT;
    const context = canvas.getContext('2d');
    if (!context) {
      setBusy(false);
      onDone(file);
      return;
    }
    const left = STAGE / 2 - RADIUS;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, OUTPUT, OUTPUT);
    context.drawImage(img, (left - offset.x) / scale, (left - offset.y) / scale, (RADIUS * 2) / scale, (RADIUS * 2) / scale, 0, 0, OUTPUT, OUTPUT);
    canvas.toBlob((blob) => {
      setBusy(false);
      onDone(blob ?? file);
    }, 'image/jpeg', 0.9);
  };

  return (
    <div className={s.cropScrim} role="dialog" aria-modal="true" aria-label={t('profile.crop')} onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className={s.cropBox}>
        <b>{t('profile.crop')}</b>
        <div className={s.cropStage} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
          {url ? <img ref={image} src={url} alt="" onLoad={onLoad} style={{ width: size ? size.width : undefined, transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }} draggable={false} /> : null}
          <span className={s.cropMask} aria-hidden="true" />
        </div>
        <label className={s.field}>
          {t('profile.zoom')}
          <input type="range" min={1} max={3} step={0.01} value={zoom} onChange={(e) => setZoomKeepingCenter(Number(e.target.value))} style={{ width: '100%' }} />
        </label>
        <div className={s.cropActions}>
          <button type="button" className={`${s.btn} ${s.btnOutline}`} onClick={onCancel}>{t('profile.cancel')}</button>
          <button type="button" className={s.btn} onClick={finish} disabled={busy || !size}>{t('profile.usePhoto')}</button>
        </div>
      </div>
    </div>
  );
}
