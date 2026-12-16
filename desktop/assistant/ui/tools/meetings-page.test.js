#!/usr/bin/env node
// Chạy thử khu "Họp trực tuyến" của trợ lý (`ui/meetings.js`) bằng jsdom: chọn người tham gia HÀNG LOẠT (cây phòng ban kèm phòng con, tích một phần,
// chức danh, chọn tất cả kết quả lọc, bỏ chọn tất cả), chip nhóm trên form (bỏ một người khỏi nhóm), số người khớp danh sách gửi máy chủ.
// Chạy: node desktop/assistant/ui/tools/meetings-page.test.js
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
const script = fs.readFileSync(path.join(UI, 'meetings.js'), 'utf8');

// Hành chính (Bình – Trưởng phòng, Chi – Chuyên viên) có phòng con Văn thư (Dung – Chuyên viên); Kỹ thuật (Em – Chuyên viên); Hà chưa có phòng.
// Bản thân (me) thuộc Hành chính nhưng không bao giờ được chọn; Nghỉ (đã nghỉ) không có trong danh bạ nên không bị mời dù có trong sơ đồ.
const PEOPLE = [
  { id: 'ME', fullName: 'Tôi' },
  { id: 'binh', fullName: 'Bình' },
  { id: 'chi', fullName: 'Chi' },
  { id: 'dung', fullName: 'Dung' },
  { id: 'em', fullName: 'Em' },
  { id: 'ha', fullName: 'Hà' },
];
const ORG = {
  units: [
    { id: 'hc', name: 'Hành chính', parentId: null, sortOrder: 0 },
    { id: 'vt', name: 'Văn thư', parentId: 'hc', sortOrder: 0 },
    { id: 'kt', name: 'Kỹ thuật', parentId: null, sortOrder: 1 },
  ],
  placements: [
    { userId: 'me', unitId: 'hc', positionName: 'Giám đốc' },
    { userId: 'binh', unitId: 'hc', positionName: 'Trưởng phòng' },
    { userId: 'chi', unitId: 'hc', positionName: 'Chuyên viên' },
    { userId: 'dung', unitId: 'vt', positionName: 'Chuyên viên' },
    { userId: 'em', unitId: 'kt', positionName: 'Chuyên viên' },
    { userId: 'nghi', unitId: 'hc', positionName: 'Chuyên viên' },
  ],
};

async function open() {
  const posts = [];
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'https://erp.test/api/auth/v1/me?assistant=meetings',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const reply = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
  window.fetch = async (url, init = {}) => {
    if (url === '/api/auth/v1/me') return reply({ userId: 'me', displayName: 'Tôi' });
    if (url === '/api/platform/v1/people') return reply({ people: PEOPLE });
    if (url === '/api/platform/v1/people/organization') return reply(ORG);
    if (url === '/api/platform/v1/meetings/mine') return reply({ items: [] });
    if (url === '/api/platform/v1/meetings' && init.method === 'POST') {
      const body = JSON.parse(init.body);
      posts.push(body);
      return reply({ id: 'm1', code: 'abcdefghjkmn', title: body.title, url: 'https://erp.test/meet/abcdefghjkmn', isOwner: true, participants: [] }, 201);
    }
    return reply({ message: 'không có' }, 404);
  };
  window.eval(script);
  await tick(20);
  return { window, document: window.document, posts };
}
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const byLabel = (root, label) => [...root.querySelectorAll('[aria-label]')].find((node) => node.getAttribute('aria-label') === label);
const button = (root, text) => [...root.querySelectorAll('button')].find((node) => node.textContent.trim() === text || node.getAttribute('aria-label') === text);
const status = (document) => document.querySelector('.picker [role=status]').textContent;
function check(node) { node.checked = !node.checked; node.dispatchEvent(new node.ownerDocument.defaultView.Event('change', { bubbles: true })); }
function chipTexts(document) { return [...document.querySelectorAll('.chosen > li')].map((li) => li.querySelector('b').textContent); }

(async () => {
  // 1. Tích cả phòng ban: gồm phòng con, bỏ chính mình và người đã nghỉ; tích một người thì phòng ở trạng thái "một phần".
  {
    const { document, window, posts } = await open();
    button(document, 'Chọn người').click();
    const picker = document.querySelector('.picker');
    assert.ok(picker, 'mở bảng chọn');
    assert.strictEqual(picker.querySelector('[role=tab][aria-selected=true]').textContent, 'Phòng ban', 'mặc định chọn theo phòng ban');
    check(byLabel(picker, 'Bình'));
    const hc = byLabel(document.querySelector('.picker'), 'Chọn cả đơn vị Hành chính');
    assert.strictEqual(hc.indeterminate, true, 'tích một người: phòng ở trạng thái một phần');
    assert.strictEqual(hc.checked, false);
    check(hc);
    assert.strictEqual(status(document), 'Đã chọn 3 · sẽ mời 3 người', 'Hành chính = Bình, Chi + Văn thư (Dung); không có Tôi, không có người nghỉ');
    const hc2 = byLabel(document.querySelector('.picker'), 'Chọn cả đơn vị Hành chính');
    assert.strictEqual(hc2.checked, true);
    assert.strictEqual(byLabel(document.querySelector('.picker'), 'Chọn cả đơn vị Văn thư').checked, true, 'phòng con cũng đủ');
    button(document, 'Xong').click();
    assert.deepStrictEqual(chipTexts(document), ['Hành chính · 3 người'], 'một chip cho cả phòng');
    // Bỏ một người khỏi nhóm: còn Bình, Chi (trực thuộc Hành chính) thành chip "một phần".
    document.querySelector('.chosen .tg').click();
    button(document, 'Bỏ Dung').click();
    assert.deepStrictEqual(chipTexts(document), ['Hành chính · 2 người']);
    // Tạo: danh sách gửi máy chủ khớp số người hiển thị.
    const title = byLabel(document, 'Tên cuộc họp');
    title.value = 'Họp kế hoạch';
    button(document, 'Tạo cuộc họp').click();
    await tick(20);
    assert.strictEqual(window.document.querySelector('.err').textContent, '');
    assert.deepStrictEqual([...posts[0].participantUserIds].sort(), ['binh', 'chi'], 'gửi đúng 2 người đang hiện trên chip');
    console.log('ok: tích cả phòng ban (kèm phòng con, bỏ mình/người nghỉ), trạng thái một phần, bỏ một người khỏi chip nhóm');
  }
  // 2. Chức danh: tích "Chuyên viên" = Chi, Dung, Em (mọi phòng); chip theo chức danh; gửi đúng 3 người.
  {
    const { document, posts } = await open();
    button(document, 'Chọn người').click();
    button(document.querySelector('.picker'), 'Chức danh').click();
    check(byLabel(document.querySelector('.picker'), 'Chọn chức danh Chuyên viên'));
    assert.strictEqual(status(document), 'Đã chọn 3 · sẽ mời 3 người');
    button(document, 'Xong').click();
    assert.deepStrictEqual(chipTexts(document), ['Chuyên viên · 3 người']);
    byLabel(document, 'Tên cuộc họp').value = 'Giao ban chuyên viên';
    button(document, 'Tạo cuộc họp').click();
    await tick(20);
    assert.strictEqual(posts.length, 1);
    assert.deepStrictEqual([...posts[0].participantUserIds].sort(), ['chi', 'dung', 'em']);
    assert.strictEqual(document.querySelector('.chosen'), null, 'tạo xong xoá danh sách chọn');
    console.log('ok: tích chức danh, gửi đúng danh sách đã mở rộng, tạo xong xoá lựa chọn');
  }
  // 3. Cá nhân: tìm (không dấu) rồi "Chọn tất cả" kết quả lọc; "Bỏ chọn tất cả"; Huỷ giữ lựa chọn cũ; bấm ra ngoài đóng.
  {
    const { document, window } = await open();
    button(document, 'Chọn người').click();
    button(document.querySelector('.picker'), 'Cá nhân').click();
    const search = document.querySelector('.picker input[type=search]');
    search.value = 'chuyen vien';
    search.dispatchEvent(new window.Event('input'));
    button(document.querySelector('.picker'), 'Chọn tất cả (3)').click();
    assert.strictEqual(status(document), 'Đã chọn 3 · sẽ mời 3 người');
    button(document.querySelector('.picker'), 'Bỏ chọn tất cả').click();
    assert.strictEqual(status(document), 'Chưa chọn ai');
    search.value = '';
    search.dispatchEvent(new window.Event('input'));
    check(byLabel(document.querySelector('.picker'), 'Hà'));
    button(document, 'Xong').click();
    assert.deepStrictEqual(chipTexts(document), ['Hà']);
    button(document, 'Thêm/bớt (1)').click();
    button(document.querySelector('.picker'), 'Bỏ chọn tất cả').click();
    button(document.querySelector('.picker'), 'Huỷ').click();
    assert.deepStrictEqual(chipTexts(document), ['Hà'], 'Huỷ giữ lựa chọn cũ');
    button(document, 'Thêm/bớt (1)').click();
    document.querySelector('.pickbg').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    assert.strictEqual(document.querySelector('.picker'), null, 'bấm ra ngoài thì đóng');
    console.log('ok: chọn tất cả kết quả lọc, bỏ chọn tất cả, Huỷ, bấm ra ngoài');
  }
  console.log('Tất cả test khu Họp của trợ lý đạt.');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
