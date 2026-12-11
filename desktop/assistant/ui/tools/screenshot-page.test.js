#!/usr/bin/env node
// Chạy thử giao diện cắt màn hình của trợ lý bằng jsdom (không cần Windows): trang lớp phủ `ui/screenshot.html` (hình học, kéo chọn → thanh công cụ →
// sao chép/gửi/lưu/huỷ, công cụ chữ) và ô "Cắt màn hình" trong Cài đặt của `ui/index.html` (bắt phím, lỗi, mặc định, tắt, cắt ngay).
// Chạy: node desktop/assistant/ui/tools/screenshot-page.test.js   (sau `python3 desktop/assistant/ui/tools/build.py`)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const UI = path.resolve(__dirname, '..');
const ROOT = path.resolve(__dirname, '../../../..');
function loadJsdom() {
  try {
    return require('jsdom');
  } catch {
    const store = path.join(ROOT, 'node_modules/.pnpm');
    const dir = fs.readdirSync(store).filter((name) => /^jsdom@/.test(name)).sort().pop();
    if (!dir) throw new Error('chưa cài jsdom (pnpm install ở gốc repo)');
    return require(path.join(store, dir, 'node_modules/jsdom'));
  }
}
const { JSDOM } = loadJsdom();
const html = fs.readFileSync(path.join(UI, 'screenshot.html'), 'utf8');

function open({ canSend = true, css = [3200, 1080] } = {}) {
  const sent = [];
  const fetches = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'http://svnshot.localhost/',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.__SHOT = {
        width: 4800, height: 1620, canSend,
        monitors: [{ x: 0, y: 0, w: 1920, h: 1080, scale: 1, primary: true }, { x: 1920, y: 0, w: 2880, h: 1620, scale: 1.5, primary: false }],
        cursor: { x: 100, y: 100 }, hotkey: 'Ctrl+Alt+A',
      };
      Object.defineProperty(window, 'innerWidth', { value: css[0], configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: css[1], configurable: true });
      window.devicePixelRatio = 1.5;
      const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
      window.HTMLCanvasElement.prototype.getContext = function () { return ctx; };
      window.HTMLCanvasElement.prototype.toBlob = function (cb) { cb(new window.Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' })); };
      window.createImageBitmap = async () => ({ width: 4800, height: 1620, close() {} });
      window.requestAnimationFrame = (f) => setTimeout(f, 0);
      window.ipc = { postMessage: (s) => sent.push(JSON.parse(s)) };
      window.fetch = async (url, init) => {
        fetches.push({ url, init });
        if (url === '/frame.bmp') return { ok: true, status: 200, blob: async () => new window.Blob(['bmp']) };
        return { ok: true, status: 200 };
      };
    },
  });
  return { dom, window: dom.window, sent, fetches };
}
const eq = (a, b, m) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), b, m);
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
function mouse(window, target, type, x, y, button = 0) {
  target.dispatchEvent(new window.MouseEvent(type, { clientX: x, clientY: y, button, bubbles: true, cancelable: true }));
}

async function overlayTests() {
  // --- Hình học thuần (cùng ca với test Rust `vung_chon_css_doi_ra_diem_anh_theo_dpi`) ---
  {
    const { window } = open();
    await tick();
    const t = window.__shotTest;
    eq(t.toPixels({ x: 100, y: 100, w: 200, h: 50 }, 3200, 1080, 4800, 1620), { x: 150, y: 150, w: 300, h: 75 });
    eq(t.toPixels({ x: 300, y: 150, w: -200, h: -50 }, 3200, 1080, 4800, 1620), { x: 150, y: 150, w: 300, h: 75 });
    eq(t.toPixels({ x: 10.3, y: 10.3, w: 10, h: 10 }, 3200, 1080, 4800, 1620), { x: 15, y: 15, w: 16, h: 16 });
    eq(t.toPixels({ x: 3100, y: 1000, w: 500, h: 500 }, 3200, 1080, 4800, 1620), { x: 4650, y: 1500, w: 150, h: 120 });
    assert.strictEqual(t.toPixels({ x: 5000, y: 10, w: 10, h: 10 }, 3200, 1080, 4800, 1620), null);
    assert.strictEqual(t.toPixels({ x: 10, y: 10, w: 10, h: 10 }, 0, 1080, 4800, 1620), null);
    // Thanh công cụ: dưới vùng chọn canh phải; sát đáy thì lên trên; vùng chọn kín màn thì nằm trong; luôn trong màn hình.
    const area = { x: 0, y: 0, w: 1920, h: 1080 };
    eq(t.placeBar({ x: 100, y: 100, w: 400, h: 200 }, { w: 300, h: 40 }, area, 8), { x: 200, y: 308 });
    eq(t.placeBar({ x: 100, y: 900, w: 400, h: 150 }, { w: 300, h: 40 }, area, 8), { x: 200, y: 852 });
    eq(t.placeBar({ x: 0, y: 0, w: 1920, h: 1080 }, { w: 300, h: 40 }, area, 8), { x: 1612, y: 1032 });
    eq(t.placeBar({ x: 10, y: 10, w: 50, h: 50 }, { w: 300, h: 40 }, area, 8), { x: 8, y: 68 });
    eq(t.placeBar({ x: 2000, y: 100, w: 100, h: 100 }, { w: 300, h: 40 }, { x: 1280, y: 0, w: 1920, h: 1080 }, 8), { x: 1800, y: 208 });
    assert.strictEqual(t.handleAt({ x: 100, y: 100, w: 200, h: 100 }, { x: 101, y: 99 }, 5), 'nw');
    assert.strictEqual(t.handleAt({ x: 100, y: 100, w: 200, h: 100 }, { x: 300, y: 150 }, 5), 'e');
    assert.strictEqual(t.handleAt({ x: 100, y: 100, w: 200, h: 100 }, { x: 200, y: 150 }, 5), null);
    eq(t.resizeRect({ x: 100, y: 100, w: 200, h: 100 }, 'se', { x: 50, y: 60 }), { x: 50, y: 60, w: 50, h: 40 });
    assert.strictEqual(t.monitorAt(window.__SHOT.monitors, 2000, 10).scale, 1.5);
    assert.strictEqual(t.monitorAt(window.__SHOT.monitors, 100, 1200), null, 'khoảng trống dưới màn 1080');
    assert.strictEqual(t.nearestMonitor(window.__SHOT.monitors, 100, 1200).w, 1920);
    console.log('ok: hình học thuần');
  }

  // --- Luồng: sẵn sàng → kéo chọn → thanh công cụ → Enter sao chép ---
  {
    const { window, sent, fetches } = open();
    await tick(20);
    eq(sent[0], { cmd: 'ready', cssWidth: 3200, cssHeight: 1080, dpr: 1.5 }, 'báo sẵn sàng kèm cỡ CSS');
    const doc = window.document;
    const ui = doc.getElementById('ui');
    assert.strictEqual(doc.getElementById('hint').hidden, false, 'lời nhắc hiện khi chưa chọn');
    assert.strictEqual(doc.getElementById('bar').hidden, true);
    mouse(window, ui, 'mousedown', 100, 100);
    mouse(window, window, 'mousemove', 300, 150);
    assert.strictEqual(doc.getElementById('bar').hidden, true, 'đang kéo: chưa hiện thanh công cụ');
    mouse(window, window, 'mouseup', 300, 150);
    await tick(20);
    const state = window.__shotTest.state;
    eq(state.sel, { x: 150, y: 150, w: 300, h: 75 }, 'vùng chọn theo điểm ảnh (150%)');
    assert.strictEqual(doc.getElementById('size').textContent, '300 × 75');
    const bar = doc.getElementById('bar');
    assert.strictEqual(bar.hidden, false, 'thả chuột: hiện thanh công cụ');
    const labels = [...bar.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    for (const name of ['Bút vẽ', 'Mũi tên', 'Khung chữ nhật', 'Chữ', 'Tô sáng', 'Làm mờ (che thông tin)', 'Hoàn tác', 'Lưu', 'Gửi vào chat', 'Sao chép', 'Huỷ']) {
      assert.ok(labels.includes(name), 'thiếu nút ' + name);
    }
    // Vẽ mũi tên trong vùng chọn rồi hoàn tác được.
    bar.querySelector('[aria-label="Mũi tên"]').click();
    assert.strictEqual(state.tool, 'arrow');
    mouse(window, ui, 'mousedown', 120, 110);
    mouse(window, window, 'mousemove', 250, 140);
    mouse(window, window, 'mouseup', 250, 140);
    assert.strictEqual(state.shapes.length, 1);
    assert.strictEqual(state.shapes[0].kind, 'arrow');
    assert.ok(Math.abs(state.shapes[0].width - 6) < 1e-9, 'nét vừa 4 điểm CSS = 6 điểm ảnh ở 150%');
    bar.querySelector('[aria-label="Hoàn tác"]').click();
    assert.strictEqual(state.shapes.length, 0);
    // Enter = sao chép: POST đúng vùng.
    doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick(20);
    const post = fetches.find((f) => f.url.startsWith('/action/'));
    assert.ok(post, 'đã gửi ảnh cho app');
    assert.strictEqual(post.url, '/action/copy?x=150&y=150&w=300&h=75');
    assert.strictEqual(post.init.method, 'POST');
    assert.strictEqual(state.busy, true, 'chờ app xử lý: khoá thanh công cụ');
    window.shot.fail('Không chép được');
    assert.strictEqual(state.busy, false);
    assert.strictEqual(doc.getElementById('msg').textContent, 'Không chép được');
    // Ctrl+C cũng là sao chép; Ctrl+S là lưu.
    doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
    await tick(20);
    assert.strictEqual(fetches.filter((f) => f.url.startsWith('/action/copy')).length, 2);
    window.shot.resume();
    doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    await tick(20);
    assert.ok(fetches.some((f) => f.url.startsWith('/action/save?')));
    window.shot.resume();
    bar.querySelector('[aria-label="Gửi vào chat"]').click();
    await tick(20);
    assert.ok(fetches.some((f) => f.url.startsWith('/action/send?x=150&y=150&w=300&h=75')));
    console.log('ok: kéo chọn, thanh công cụ, vẽ, sao chép/lưu/gửi');
  }

  // --- Bấm một cái = cả màn hình đang trỏ; mở bằng phím tắt thì không có nút Gửi; Esc và chuột phải huỷ ---
  {
    const { window, sent } = open({ canSend: false });
    await tick(20);
    const doc = window.document;
    const ui = doc.getElementById('ui');
    mouse(window, ui, 'mousedown', 2000, 300);
    mouse(window, window, 'mouseup', 2000, 300);
    await tick(20);
    eq(window.__shotTest.state.sel, { x: 1920, y: 0, w: 2880, h: 1620 }, 'cả màn hình phụ (150%)');
    const labels = [...doc.querySelectorAll('#bar button')].map((b) => b.getAttribute('aria-label'));
    assert.ok(!labels.includes('Gửi vào chat'), 'mở bằng phím tắt: không có Gửi vào chat');
    // Kéo vùng chọn đi (không có công cụ): giữ cỡ, không ra khỏi khung.
    mouse(window, ui, 'mousedown', 2500, 500);
    mouse(window, window, 'mousemove', 3500, 500);
    mouse(window, window, 'mouseup', 3500, 500);
    eq(window.__shotTest.state.sel, { x: 1920, y: 0, w: 2880, h: 1620 }, 'kéo sát mép phải thì dừng ở mép');
    doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    eq(sent[sent.length - 1], { cmd: 'cancel' });
    mouse(window, ui, 'mousedown', 10, 10, 2);
    assert.strictEqual(sent.filter((m) => m.cmd === 'cancel').length, 2, 'chuột phải huỷ');
    console.log('ok: bấm một cái chọn màn hình, không Gửi khi mở bằng phím tắt, Esc/chuột phải huỷ');
  }

  // --- Công cụ chữ ---
  {
    const { window } = open();
    await tick(20);
    const doc = window.document;
    const ui = doc.getElementById('ui');
    mouse(window, ui, 'mousedown', 100, 100);
    mouse(window, window, 'mousemove', 600, 400);
    mouse(window, window, 'mouseup', 600, 400);
    doc.querySelector('#bar [aria-label="Chữ"]').click();
    mouse(window, ui, 'mousedown', 200, 200);
    const input = doc.querySelector('input.text');
    assert.ok(input, 'ô nhập chữ hiện ở chỗ bấm');
    input.value = 'Lỗi ở đây';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const shapes = window.__shotTest.state.shapes;
    assert.strictEqual(shapes.length, 1);
    assert.strictEqual(shapes[0].text, 'Lỗi ở đây');
    eq(shapes[0].at, { x: 300, y: 300 });
    console.log('ok: công cụ chữ');
  }
}

const indexHtml = fs.readFileSync(path.join(UI, 'index.html'), 'utf8');
async function settingsTests() {
  const posted = [];
  const errors = [];
  const dom = new JSDOM(indexHtml, {
    runScripts: 'dangerously', url: 'http://localhost/index.html', pretendToBeVisual: true,
    beforeParse(window) {
      window.ipc = { postMessage: (s) => posted.push(JSON.parse(s)) };
      window.addEventListener('error', (e) => errors.push(e.message));
      window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
      window.ResizeObserver = window.ResizeObserver || class { observe() {} disconnect() {} };
    },
  });
  const { window } = dom;
  await tick(50);
  const doc = window.document;
  const base = { linked: true, categories: [], link: { state: 'linked' }, autostart: true, shake: true, navOrder: [], navHidden: [], workWindowsByTab: {},
    screenshotHotkey: 'Ctrl+Alt+A', screenshotHotkeyEnabled: true,
    screenshotHotkeyStatus: { registered: true, error: null, conflict: null, default: 'Ctrl+Alt+A' },
    panel: { tab: 'notification', settingsOpen: true, chat: { state: 'ready' } } };
  window.assistant.update(JSON.parse(JSON.stringify(base)));
  await tick(30);
  const group = doc.getElementById('shotGroup');
  assert.ok(group, 'có nhóm Cắt màn hình trong Cài đặt: ' + errors.join('; '));
  const box = doc.getElementById('shotHotkeyBox');
  assert.strictEqual(box.textContent, 'Ctrl + Alt + A');
  assert.ok(doc.getElementById('shotHotkeyStatus').textContent.includes('Ctrl + Alt + A'));
  assert.strictEqual(doc.getElementById('shotHotkeyDefault'), null, 'đang mặc định: không có nút Mặc định');
  // Bắt phím: app tạm nhả phím tắt, nhấn chữ trần báo lỗi, nhấn Ctrl+Shift+Q lưu.
  box.click();
  eq(posted[posted.length - 1], { cmd: 'hotkeyCapture', active: true });
  assert.strictEqual(doc.getElementById('shotHotkeyBox').textContent, 'Bấm tổ hợp phím mới…');
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'q', code: 'KeyQ', bubbles: true }));
  assert.ok(doc.getElementById('shotHotkeyStatus').textContent.includes('cần kèm Ctrl'), 'chữ trần bị từ chối');
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Control', code: 'ControlLeft', ctrlKey: true, bubbles: true }));
  assert.strictEqual(doc.getElementById('shotHotkeyBox').textContent, 'Ctrl + …');
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Q', code: 'KeyQ', ctrlKey: true, shiftKey: true, bubbles: true }));
  const saved = posted.filter((m) => m.cmd === 'setScreenshotHotkey');
  eq(saved[saved.length - 1], { cmd: 'setScreenshotHotkey', combo: 'Ctrl+Shift+Q', enabled: true });
  eq(posted[posted.length - 1], { cmd: 'hotkeyCapture', active: false });
  // Esc trong ô bắt phím chỉ đóng ô (không đóng Cài đặt).
  doc.getElementById('shotHotkeyBox').click();
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
  eq(posted[posted.length - 1], { cmd: 'hotkeyCapture', active: false });
  assert.ok(!posted.some((m) => m.cmd === 'settings' && m.open === false), 'Esc không đóng Cài đặt');
  // App báo đăng ký thất bại: hiện lỗi; nút Mặc định khi đang dùng tổ hợp khác.
  window.assistant.update(Object.assign({}, base, { screenshotHotkey: 'Ctrl+Alt+S', screenshotHotkeyStatus: { registered: false, error: 'Ctrl+Alt+S đang được Windows hoặc ứng dụng khác dùng. Hãy chọn tổ hợp khác.', conflict: 'Zalo PC dùng Ctrl+Alt+S để chụp màn hình.' } }));
  await tick(30);
  const status = doc.getElementById('shotHotkeyStatus');
  assert.ok(status.className.includes('bad') && status.textContent.includes('ứng dụng khác'));
  doc.getElementById('shotHotkeyDefault').click();
  eq(posted.filter((m) => m.cmd === 'setScreenshotHotkey').pop(), { cmd: 'setScreenshotHotkey', combo: 'Ctrl+Alt+A', enabled: true });
  // Tắt phím tắt; nút Cắt màn hình ngay.
  const toggle = doc.getElementById('shotHotkeyOn');
  toggle.checked = false;
  toggle.dispatchEvent(new window.Event('change'));
  eq(posted.filter((m) => m.cmd === 'setScreenshotHotkey').pop(), { cmd: 'setScreenshotHotkey', enabled: false });
  doc.getElementById('shotNowBtn').click();
  eq(posted[posted.length - 1], { cmd: 'screenshot' });
  eq(errors, []);
  console.log('ok: cài đặt phím tắt cắt màn hình');
}

(async () => {
  await overlayTests();
  await settingsTests();
  console.log('TẤT CẢ OK');
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
