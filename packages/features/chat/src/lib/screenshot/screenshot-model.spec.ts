import {
  arrowHead,
  clampPoint,
  clampRect,
  isMeaningful,
  MOSAIC_BLOCK,
  rectFromPoints,
  renderScene,
  screenshotFileName,
  textSizeFor,
  type Shape,
  type SourceImage,
} from './screenshot-model';

describe('hình học chụp màn hình', () => {
  it('rectFromPoints chuẩn hoá theo mọi hướng kéo', () => {
    expect(rectFromPoints({ x: 50, y: 40 }, { x: 10, y: 5 })).toEqual({ x: 10, y: 5, w: 40, h: 35 });
    expect(rectFromPoints({ x: 3, y: 3 }, { x: 3, y: 3 })).toEqual({ x: 3, y: 3, w: 0, h: 0 });
  });

  it('clampRect / clampPoint kẹp vào khung ảnh, không ra ngoài', () => {
    expect(clampRect({ x: -20, y: -5, w: 100, h: 50 }, 60, 40)).toEqual({ x: 0, y: 0, w: 60, h: 40 });
    expect(clampRect({ x: 50, y: 30, w: 100, h: 100 }, 60, 40)).toEqual({ x: 50, y: 30, w: 10, h: 10 });
    expect(clampRect({ x: 200, y: 200, w: 10, h: 10 }, 60, 40)).toEqual({ x: 60, y: 40, w: 0, h: 0 });
    expect(clampPoint({ x: -3, y: 99 }, 60, 40)).toEqual({ x: 0, y: 40 });
  });

  it('arrowHead: hai cánh đối xứng quanh trục mũi tên, cách đầu mũi đúng `size`', () => {
    const [left, right] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 20, Math.PI / 6);
    expect(left.x).toBeCloseTo(right.x, 6);
    expect(left.y).toBeCloseTo(-right.y, 6);
    expect(Math.hypot(100 - left.x, 0 - left.y)).toBeCloseTo(20, 6);
    expect(left.x).toBeLessThan(100);
  });

  it('isMeaningful: bỏ nét quá ngắn và chữ trống, giữ nét thật', () => {
    const a = { x: 0, y: 0 };
    expect(isMeaningful({ kind: 'rect', color: '#f00', width: 3, a, b: { x: 1, y: 1 } })).toBe(false);
    expect(isMeaningful({ kind: 'arrow', color: '#f00', width: 3, a, b: { x: 30, y: 40 } })).toBe(true);
    expect(isMeaningful({ kind: 'pen', color: '#f00', width: 3, points: [a] })).toBe(false);
    expect(isMeaningful({ kind: 'pen', color: '#f00', width: 3, points: [a, { x: 5, y: 5 }] })).toBe(true);
    expect(isMeaningful({ kind: 'text', color: '#f00', size: 20, at: a, text: '   ' })).toBe(false);
    expect(isMeaningful({ kind: 'text', color: '#f00', size: 20, at: a, text: 'Lỗi ở đây' })).toBe(true);
  });

  it('tên tệp theo giờ địa phương, có đuôi .png', () => {
    expect(screenshotFileName(new Date(2026, 11, 10, 14, 5, 9))).toBe('man-hinh-20261210-140509.png');
  });

  it('cỡ chữ theo độ dày nét, tối thiểu 14', () => {
    expect(textSizeFor(1)).toBe(14);
    expect(textSizeFor(10)).toBe(50);
  });
});

/** Canvas giả ghi lại các lệnh vẽ (jsdom không có canvas thật). */
function recorder() {
  const calls: string[] = [];
  const handler: ProxyHandler<object> = {
    get: (_target, key: string) => {
      if (key === 'calls') return calls;
      return (...args: unknown[]) => {
        calls.push(`${key}(${args.map((arg) => (typeof arg === 'number' ? Math.round(arg * 100) / 100 : typeof arg === 'string' ? arg : '·')).join(',')})`);
      };
    },
    set: (_target, key: string, value: unknown) => {
      calls.push(`${key}=${String(value)}`);
      return true;
    },
  };
  return new Proxy({}, handler) as unknown as CanvasRenderingContext2D & { calls: string[] };
}

describe('renderScene', () => {
  const source = { width: 400, height: 300 } as unknown as SourceImage;

  it('vẽ ảnh gốc trong vùng cắt với tỉ lệ và dịch gốc toạ độ đúng', () => {
    const ctx = recorder();
    renderScene(ctx, source, { x: 100, y: 50, w: 200, h: 100 }, [], 2);
    expect(ctx.calls.slice(0, 5)).toEqual(['save()', 'scale(2,2)', 'translate(-100,-50)', 'beginPath()', 'rect(100,50,200,100)']);
    expect(ctx.calls).toContain('clip()');
    expect(ctx.calls.some((call) => call.startsWith('drawImage('))).toBe(true);
  });

  it('mũi tên: một nét thân và một đầu tam giác tô màu', () => {
    const ctx = recorder();
    const arrow: Shape = { kind: 'arrow', color: '#ef4444', width: 4, a: { x: 10, y: 10 }, b: { x: 110, y: 10 } };
    renderScene(ctx, source, { x: 0, y: 0, w: 400, h: 300 }, [arrow], 1);
    expect(ctx.calls.filter((call) => call === 'stroke()')).toHaveLength(1);
    expect(ctx.calls.filter((call) => call === 'fill()')).toHaveLength(1);
    expect(ctx.calls).toContain('strokeStyle=#ef4444');
  });

  it('tô sáng dùng độ trong suốt, khung chữ nhật chỉ viền', () => {
    const ctx = recorder();
    renderScene(
      ctx,
      source,
      { x: 0, y: 0, w: 400, h: 300 },
      [
        { kind: 'highlight', color: '#f59e0b', a: { x: 0, y: 0 }, b: { x: 50, y: 20 } },
        { kind: 'rect', color: '#2563eb', width: 3, a: { x: 5, y: 5 }, b: { x: 60, y: 40 } },
      ],
      1,
    );
    expect(ctx.calls).toContain('globalAlpha=0.35');
    expect(ctx.calls).toContain('fillRect(0,0,50,20)');
    expect(ctx.calls).toContain('strokeRect(5,5,55,35)');
  });

  it('chữ nhiều dòng: mỗi dòng một lần viền + tô', () => {
    const ctx = recorder();
    renderScene(ctx, source, { x: 0, y: 0, w: 400, h: 300 }, [{ kind: 'text', color: '#111827', size: 20, at: { x: 10, y: 10 }, text: 'a\nb' }], 1);
    expect(ctx.calls.filter((call) => call.startsWith('fillText('))).toHaveLength(2);
    expect(ctx.calls.filter((call) => call.startsWith('strokeText('))).toHaveLength(2);
  });

  it('làm mờ: thu nhỏ vùng rồi phóng lại không làm mượt (ô vuông MOSAIC_BLOCK)', () => {
    const ctx = recorder();
    const small = { getContext: () => recorder(), width: 0, height: 0 };
    const spy = jest.spyOn(document, 'createElement').mockReturnValue(small as unknown as HTMLCanvasElement);
    renderScene(ctx, source, { x: 0, y: 0, w: 400, h: 300 }, [{ kind: 'mosaic', a: { x: 0, y: 0 }, b: { x: 120, y: 60 } }], 1);
    spy.mockRestore();
    expect(small.width).toBe(Math.ceil(120 / MOSAIC_BLOCK));
    expect(small.height).toBe(Math.ceil(60 / MOSAIC_BLOCK));
    expect(ctx.calls).toContain('imageSmoothingEnabled=false');
  });
});
