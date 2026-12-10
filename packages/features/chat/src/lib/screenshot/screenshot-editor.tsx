'use client';

import { toast } from '@enterprise-platform/shared-ui';
import { ArrowUpRight, Check, Copy, Crop, Download, Eraser, Highlighter, Pencil, Redo2, Send, Square, Type, Undo2, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  clampPoint,
  clampRect,
  exportScenePng,
  isMeaningful,
  MIN_CROP,
  PALETTE,
  rectFromPoints,
  renderScene,
  screenshotFileName,
  textSizeFor,
  WIDTHS_CSS,
  type Point,
  type Rect,
  type Shape,
  type SourceImage,
  type Tool,
} from './screenshot-model';
import styles from './screenshot.module.scss';

type Phase = 'crop' | 'edit';
type Handle = 'nw' | 'ne' | 'sw' | 'se';
type Drag =
  | { readonly kind: 'select'; readonly from: Point }
  | { readonly kind: 'move'; readonly from: Point; readonly start: Rect }
  | { readonly kind: 'resize'; readonly anchor: Point }
  | { readonly kind: 'draw' };

const HANDLE_PX = 10;
const TOOLS: ReadonlyArray<{ readonly id: Tool; readonly label: string; readonly icon: ReactNode }> = [
  { id: 'pen', label: 'Bút vẽ', icon: <Pencil aria-hidden="true" /> },
  { id: 'rect', label: 'Khung chữ nhật', icon: <Square aria-hidden="true" /> },
  { id: 'arrow', label: 'Mũi tên', icon: <ArrowUpRight aria-hidden="true" /> },
  { id: 'highlight', label: 'Tô sáng', icon: <Highlighter aria-hidden="true" /> },
  { id: 'text', label: 'Chữ', icon: <Type aria-hidden="true" /> },
  { id: 'mosaic', label: 'Làm mờ (che thông tin)', icon: <Eraser aria-hidden="true" /> },
];

export interface ScreenshotEditorProps {
  readonly source: SourceImage;
  readonly onCancel: () => void;
  /** Gửi ảnh đã chỉnh vào tin nhắn. */
  readonly onSend: (file: File) => void;
  /** Thay được khi thử nghiệm (canvas của jsdom không xuất được ảnh). */
  readonly exporter?: (source: SourceImage, crop: Rect, shapes: readonly Shape[]) => Promise<Blob | null>;
}

/** Vị trí con trỏ (điểm màn hình, tương đối khung vẽ). */
function localPoint(event: { clientX: number; clientY: number }, canvas: HTMLCanvasElement): Point {
  const box = canvas.getBoundingClientRect();
  return { x: event.clientX - box.left, y: event.clientY - box.top };
}

/**
 * Soạn ảnh chụp màn hình: bước 1 kéo chọn vùng cần lấy (thả chuột là sang bước 2 luôn; Enter / Tiếp tục lấy cả màn hình), bước 2 vẽ chú thích (bút, khung, mũi tên, tô sáng, chữ,
 * làm mờ để che thông tin nhạy cảm), hoàn tác / làm lại; xong thì Gửi vào tin nhắn, Sao chép vào bộ nhớ đệm (dán ở đâu tuỳ ý) hoặc Tải về.
 */
export function ScreenshotEditor({ source, onCancel, onSend, exporter = exportScenePng }: ScreenshotEditorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const areaRef = useRef<HTMLDivElement | null>(null);
  const [phase, setPhase] = useState<Phase>('crop');
  const [crop, setCrop] = useState<Rect>({ x: 0, y: 0, w: source.width, h: source.height });
  const [shapes, setShapes] = useState<readonly Shape[]>([]);
  const [redo, setRedo] = useState<readonly Shape[]>([]);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [tool, setTool] = useState<Tool>('arrow');
  const [color, setColor] = useState<string>(PALETTE[0]!);
  const [widthIndex, setWidthIndex] = useState(1);
  const [text, setText] = useState<{ at: Point; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [box, setBox] = useState({ w: 800, h: 500 });
  const drag = useRef<Drag | null>(null);

  // Khung hiển thị vừa vùng đang xem (cả ảnh ở bước chọn vùng; vùng đã cắt ở bước vẽ), không phóng to quá cỡ thật.
  const view = phase === 'crop' ? { w: source.width, h: source.height } : { w: crop.w, h: crop.h };
  const k = Math.min(box.w / view.w, box.h / view.h, 1);
  const cssW = Math.max(1, Math.round(view.w * k));
  const cssH = Math.max(1, Math.round(view.h * k));
  const strokeWidth = WIDTHS_CSS[widthIndex]! / k;

  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!area) return undefined;
    const measure = () => setBox({ w: Math.max(120, area.clientWidth - 8), h: Math.max(120, area.clientHeight - 8) });
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(area);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  const allShapes = useMemo(() => (draft ? [...shapes, draft] : shapes), [shapes, draft]);

  // Vẽ lại mỗi khi trạng thái đổi.
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext?.('2d');
    if (!canvas || !ctx) return;
    const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (phase === 'crop') {
      const full: Rect = { x: 0, y: 0, w: source.width, h: source.height };
      renderScene(ctx, source, full, [], k * dpr);
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.restore();
      const css = { x: crop.x * k, y: crop.y * k, w: crop.w * k, h: crop.h * k };
      // Vùng đang chọn hiện sáng: vẽ lại ảnh đúng trong khung chọn.
      ctx.save();
      ctx.beginPath();
      ctx.rect(css.x * dpr, css.y * dpr, css.w * dpr, css.h * dpr);
      ctx.clip();
      ctx.scale(k * dpr, k * dpr);
      ctx.drawImage(source, 0, 0);
      ctx.restore();
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 2;
      ctx.strokeRect(css.x, css.y, css.w, css.h);
      ctx.fillStyle = '#ffffff';
      for (const corner of [
        [css.x, css.y],
        [css.x + css.w, css.y],
        [css.x, css.y + css.h],
        [css.x + css.w, css.y + css.h],
      ] as const) {
        ctx.fillRect(corner[0] - HANDLE_PX / 2, corner[1] - HANDLE_PX / 2, HANDLE_PX, HANDLE_PX);
        ctx.strokeRect(corner[0] - HANDLE_PX / 2, corner[1] - HANDLE_PX / 2, HANDLE_PX, HANDLE_PX);
      }
      ctx.restore();
    } else {
      renderScene(ctx, source, crop, allShapes, k * dpr);
    }
  }, [phase, crop, allShapes, source, k, cssW, cssH]);

  const confirmCrop = useCallback(() => {
    if (crop.w < MIN_CROP || crop.h < MIN_CROP) return;
    setPhase('edit');
  }, [crop.h, crop.w]);

  const undo = useCallback(() => {
    setShapes((current) => {
      const last = current[current.length - 1];
      if (!last) return current;
      setRedo((stack) => [...stack, last]);
      return current.slice(0, -1);
    });
  }, []);
  const redoShape = useCallback(() => {
    setRedo((stack) => {
      const last = stack[stack.length - 1];
      if (!last) return stack;
      setShapes((current) => [...current, last]);
      return stack.slice(0, -1);
    });
  }, []);

  const commitText = useCallback(() => {
    setText((current) => {
      if (current && current.value.trim()) {
        const shape: Shape = { kind: 'text', color, size: textSizeFor(strokeWidth), at: current.at, text: current.value };
        setShapes((list) => [...list, shape]);
        setRedo([]);
      }
      return null;
    });
  }, [color, strokeWidth]);

  const buildFile = useCallback(async (): Promise<File | null> => {
    const blob = await exporter(source, crop, shapes);
    if (!blob) {
      toast.error('Không xuất được ảnh, vui lòng thử lại.');
      return null;
    }
    return new File([blob], screenshotFileName(new Date()), { type: 'image/png' });
  }, [crop, exporter, shapes, source]);

  const send = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      commitText();
      const file = await buildFile();
      if (file) onSend(file);
    } finally {
      setBusy(false);
    }
  }, [buildFile, busy, commitText, onSend]);

  const copy = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const file = await buildFile();
      if (!file) return;
      const ClipboardItemCtor = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
      if (!ClipboardItemCtor || !navigator.clipboard?.write) {
        toast.error('Trình duyệt chưa cho sao chép ảnh. Hãy dùng "Tải về" hoặc "Gửi vào tin nhắn".');
        return;
      }
      try {
        await navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': file })]);
        toast.success('Đã sao chép ảnh. Bấm Ctrl+V ở bất kỳ đâu để dán.');
        onCancel();
      } catch {
        toast.error('Không sao chép được ảnh. Hãy dùng "Tải về" hoặc "Gửi vào tin nhắn".');
      }
    } finally {
      setBusy(false);
    }
  }, [buildFile, busy, onCancel]);

  const save = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const file = await buildFile();
      if (!file) return;
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } finally {
      setBusy(false);
    }
  }, [buildFile, busy]);

  // Phím tắt: Esc huỷ (hoặc thôi nhập chữ), Enter xong vùng chọn, Ctrl+Z / Ctrl+Y hoàn tác / làm lại.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (text) setText(null);
        else onCancel();
        return;
      }
      if (typing) return;
      if (event.key === 'Enter' && phase === 'crop') {
        event.preventDefault();
        confirmCrop();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redoShape();
        else undo();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redoShape();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [confirmCrop, onCancel, phase, redoShape, text, undo]);

  const toSource = (local: Point): Point =>
    phase === 'crop'
      ? clampPoint({ x: local.x / k, y: local.y / k }, source.width, source.height)
      : clampPoint({ x: crop.x + local.x / k, y: crop.y + local.y / k }, source.width, source.height);

  const handleAt = (local: Point): Handle | null => {
    const css = { x: crop.x * k, y: crop.y * k, w: crop.w * k, h: crop.h * k };
    const corners: ReadonlyArray<readonly [Handle, number, number]> = [
      ['nw', css.x, css.y],
      ['ne', css.x + css.w, css.y],
      ['sw', css.x, css.y + css.h],
      ['se', css.x + css.w, css.y + css.h],
    ];
    for (const [name, cx, cy] of corners) if (Math.abs(local.x - cx) <= HANDLE_PX && Math.abs(local.y - cy) <= HANDLE_PX) return name;
    return null;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || event.button !== 0) return;
    const local = localPoint(event, canvas);
    const at = toSource(local);
    canvas.setPointerCapture?.(event.pointerId);
    if (phase === 'crop') {
      const handle = handleAt(local);
      if (handle) {
        const anchor: Point = {
          x: handle === 'nw' || handle === 'sw' ? crop.x + crop.w : crop.x,
          y: handle === 'nw' || handle === 'ne' ? crop.y + crop.h : crop.y,
        };
        drag.current = { kind: 'resize', anchor };
      } else if (at.x >= crop.x && at.x <= crop.x + crop.w && at.y >= crop.y && at.y <= crop.y + crop.h && (crop.w < source.width || crop.h < source.height)) {
        drag.current = { kind: 'move', from: at, start: crop };
      } else {
        drag.current = { kind: 'select', from: at };
        setCrop({ x: at.x, y: at.y, w: 0, h: 0 });
      }
      return;
    }
    if (tool === 'text') {
      commitText();
      setText({ at, value: '' });
      return;
    }
    drag.current = { kind: 'draw' };
    setRedo([]);
    switch (tool) {
      case 'pen':
        setDraft({ kind: 'pen', color, width: strokeWidth, points: [at] });
        break;
      case 'rect':
        setDraft({ kind: 'rect', color, width: strokeWidth, a: at, b: at });
        break;
      case 'arrow':
        setDraft({ kind: 'arrow', color, width: strokeWidth, a: at, b: at });
        break;
      case 'highlight':
        setDraft({ kind: 'highlight', color, a: at, b: at });
        break;
      case 'mosaic':
        setDraft({ kind: 'mosaic', a: at, b: at });
        break;
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const current = drag.current;
    if (!canvas || !current) return;
    const at = toSource(localPoint(event, canvas));
    if (current.kind === 'select') setCrop(rectFromPoints(current.from, at));
    else if (current.kind === 'resize') setCrop(rectFromPoints(current.anchor, at));
    else if (current.kind === 'move') {
      const dx = at.x - current.from.x;
      const dy = at.y - current.from.y;
      setCrop({
        ...current.start,
        x: Math.min(Math.max(current.start.x + dx, 0), source.width - current.start.w),
        y: Math.min(Math.max(current.start.y + dy, 0), source.height - current.start.h),
      });
    } else {
      setDraft((shape) => {
        if (!shape) return shape;
        if (shape.kind === 'pen') return { ...shape, points: [...shape.points, at] };
        if (shape.kind === 'text') return shape;
        return { ...shape, b: at };
      });
    }
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const current = drag.current;
    drag.current = null;
    if (!current) return;
    if (current.kind === 'select') {
      // Kéo chọn vùng xong là sang bước chú thích luôn (kiểu Lightshot/Zalo); chỉ bấm một cái (vùng li ti) thì trở về cả ảnh và ở lại bước chọn.
      const canvas = canvasRef.current;
      const end = canvas ? toSource(localPoint(event, canvas)) : current.from;
      const fixed = clampRect(rectFromPoints(current.from, end), source.width, source.height);
      if (fixed.w >= MIN_CROP && fixed.h >= MIN_CROP) {
        setCrop(fixed);
        setPhase('edit');
      } else {
        setCrop({ x: 0, y: 0, w: source.width, h: source.height });
      }
      return;
    }
    if (current.kind === 'draw') {
      setDraft((shape) => {
        if (shape && isMeaningful(shape)) setShapes((list) => [...list, shape]);
        return null;
      });
      return;
    }
    // Vùng chọn quá nhỏ (lỡ tay / chỉ bấm một cái): trở về cả ảnh thay vì kẹt ở vùng li ti.
    setCrop((rect) => {
      const fixed = clampRect(rect, source.width, source.height);
      return fixed.w < MIN_CROP || fixed.h < MIN_CROP ? { x: 0, y: 0, w: source.width, h: source.height } : fixed;
    });
  };

  // Hệ điều hành huỷ lượt kéo (mất chuột, cửa sổ khác giành): bỏ nét đang vẽ / vùng đang kéo, không tự sang bước sau.
  const onPointerCancel = () => {
    const current = drag.current;
    drag.current = null;
    setDraft(null);
    if (current?.kind === 'select') setCrop({ x: 0, y: 0, w: source.width, h: source.height });
  };

  const cursor = phase === 'crop' ? 'crosshair' : tool === 'text' ? 'text' : 'crosshair';

  return (
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-label="Chụp màn hình">
      <div className={styles.topBar}>
        {phase === 'edit' ? (
          <>
            <div className={styles.group} role="toolbar" aria-label="Công cụ vẽ">
              {TOOLS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={tool === item.id ? `${styles.tool} ${styles.toolOn}` : styles.tool}
                  aria-label={item.label}
                  aria-pressed={tool === item.id}
                  title={item.label}
                  onClick={() => {
                    commitText();
                    setTool(item.id);
                  }}
                >
                  {item.icon}
                </button>
              ))}
            </div>
            {tool !== 'mosaic' ? (
              <div className={styles.group} role="group" aria-label="Màu">
                {PALETTE.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={color === value ? `${styles.swatch} ${styles.swatchOn}` : styles.swatch}
                    style={{ background: value }}
                    aria-label={`Màu ${value}`}
                    aria-pressed={color === value}
                    onClick={() => setColor(value)}
                  />
                ))}
              </div>
            ) : null}
            <div className={styles.group} role="group" aria-label="Độ dày">
              {WIDTHS_CSS.map((value, index) => (
                <button
                  key={value}
                  type="button"
                  className={widthIndex === index ? `${styles.tool} ${styles.toolOn}` : styles.tool}
                  aria-label={`Nét ${['mảnh', 'vừa', 'dày'][index]}`}
                  aria-pressed={widthIndex === index}
                  onClick={() => setWidthIndex(index)}
                >
                  <span className={styles.dot} style={{ width: value + 2, height: value + 2 }} />
                </button>
              ))}
            </div>
            <div className={styles.group}>
              <button type="button" className={styles.tool} aria-label="Hoàn tác" title="Hoàn tác (Ctrl+Z)" disabled={shapes.length === 0} onClick={undo}>
                <Undo2 aria-hidden="true" />
              </button>
              <button type="button" className={styles.tool} aria-label="Làm lại" title="Làm lại (Ctrl+Y)" disabled={redo.length === 0} onClick={redoShape}>
                <Redo2 aria-hidden="true" />
              </button>
            </div>
          </>
        ) : (
          <p className={styles.hint}>Kéo để chọn vùng cần chụp, thả chuột là sang bước chú thích. Enter hoặc Tiếp tục để lấy cả khung hình.</p>
        )}
      </div>

      <div ref={areaRef} className={styles.area}>
        <div className={styles.stage} style={{ width: cssW, height: cssH }}>
          <canvas
            ref={canvasRef}
            className={styles.canvas}
            style={{ width: cssW, height: cssH, cursor }}
            aria-label={phase === 'crop' ? 'Ảnh chụp: kéo để chọn vùng' : 'Ảnh đã cắt: vẽ chú thích'}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onDoubleClick={() => phase === 'crop' && confirmCrop()}
          />
          {text ? (
            <input
              autoFocus
              className={styles.textInput}
              aria-label="Nhập chữ"
              style={{
                left: (text.at.x - crop.x) * k,
                top: (text.at.y - crop.y) * k,
                color,
                fontSize: Math.max(12, textSizeFor(strokeWidth) * k),
              }}
              value={text.value}
              onChange={(event) => setText({ at: text.at, value: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  commitText();
                }
              }}
              onBlur={commitText}
            />
          ) : null}
        </div>
      </div>

      <div className={styles.bottomBar}>
        <button type="button" className={styles.ghost} onClick={onCancel}>
          <X aria-hidden="true" /> Huỷ
        </button>
        {phase === 'crop' ? (
          <button type="button" className={styles.primary} onClick={confirmCrop} disabled={crop.w < MIN_CROP || crop.h < MIN_CROP}>
            <Check aria-hidden="true" /> Tiếp tục
          </button>
        ) : (
          <>
            <button
              type="button"
              className={styles.ghost}
              onClick={() => {
                commitText();
                setPhase('crop');
              }}
            >
              <Crop aria-hidden="true" /> Chọn lại vùng
            </button>
            <span className={styles.spacer} />
            <button type="button" className={styles.ghost} onClick={() => void save()} disabled={busy}>
              <Download aria-hidden="true" /> Tải về
            </button>
            <button type="button" className={styles.ghost} onClick={() => void copy()} disabled={busy}>
              <Copy aria-hidden="true" /> Sao chép
            </button>
            <button type="button" className={styles.primary} onClick={() => void send()} disabled={busy}>
              <Send aria-hidden="true" /> Gửi vào tin nhắn
            </button>
          </>
        )}
      </div>
    </div>
  );
}
