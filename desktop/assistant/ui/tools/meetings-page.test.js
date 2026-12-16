#!/usr/bin/env node
// Chạy thử khu "Họp trực tuyến" của trợ lý (`ui/meetings.js`) bằng jsdom: bố cục theo mẫu (chức danh/phòng ban của người tổ chức, chỉ giờ bắt đầu, hàng
// "N thành viên" + Mời trong khung đường dẫn), chọn người tham gia HÀNG LOẠT (cây phòng ban kèm phòng con, tích một phần, chức danh, chọn tất cả kết quả lọc,
// bỏ chọn tất cả), chip nhóm (bỏ một người khỏi nhóm), bảng 3 cột + "Xem chi tiết", "Chia sẻ vào chat" (nhiều nơi, lỗi từng nơi, link khách chỉ chủ phòng),
// thanh chia kéo được giữa danh sách và phòng họp.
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

const OWNED = {
  id: 'm-own', code: 'ownroom1234', title: 'Giao ban tuần', url: 'https://erp.test/meet/ownroom1234', isOwner: true, allowGuests: true,
  guestUrl: 'https://erp.test/meet/ownroom1234?org=t1', scheduledAt: '2026-12-20T02:00:00.000Z',
  participants: [{ userId: 'binh', name: 'Bình', positionName: 'Trưởng phòng', unitName: 'Hành chính' }, { userId: 'em', name: 'Em', positionName: null, unitName: 'Kỹ thuật' }],
};
const INVITED = { id: 'm-inv', code: 'invroom5678', title: 'Họp của Bình', url: 'https://erp.test/meet/invroom5678', isOwner: false, createdByName: 'Bình', allowGuests: true, participants: [{ userId: 'me', name: 'Tôi' }] };
const CONVERSATIONS = [
  { id: 'g-hc', kind: 'group', title: 'Nhóm Hành chính', memberCount: 12 },
  { id: 'g-kt', kind: 'group', title: 'Nhóm Kỹ thuật', memberCount: 8 },
  { id: 'd-binh', kind: 'direct', title: null, peerUserId: 'binh', memberCount: 2 },
];

async function open(options = {}) {
  const posts = [];
  const sent = [];
  const directs = [];
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'https://erp.test/api/auth/v1/me?assistant=meetings',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  if (typeof window.PointerEvent === 'undefined') {
    window.eval(`window.PointerEvent = class extends MouseEvent { constructor(type, init) { super(type, init); this.pointerId = (init && init.pointerId) || 0; this.pointerType = (init && init.pointerType) || 'mouse'; } };`);
  }
  if (options.width) Object.defineProperty(window, 'innerWidth', { configurable: true, value: options.width });
  const reply = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
  window.fetch = async (url, init = {}) => {
    if (url === '/api/auth/v1/me') return reply({ userId: 'me', displayName: 'Tôi' });
    if (url === '/api/platform/v1/people') return reply({ people: PEOPLE });
    if (url === '/api/platform/v1/people/organization') return reply(options.org || ORG);
    if (url === '/api/platform/v1/meetings/mine') return reply({ items: options.mine || [] });
    if (url === '/api/platform/v1/chat/conversations') return reply({ items: CONVERSATIONS, unreadTotal: 0 });
    if (url === '/api/platform/v1/chat/conversations/direct' && init.method === 'POST') {
      const userId = JSON.parse(init.body).userId;
      directs.push(userId);
      return reply({ id: 'd-' + userId, kind: 'direct', peerUserId: userId });
    }
    const m = /^\/api\/platform\/v1\/chat\/conversations\/([^/]+)\/messages$/.exec(url);
    if (m && init.method === 'POST') {
      const id = decodeURIComponent(m[1]);
      if (options.failSend && options.failSend(id)) return reply({ message: 'Bạn không còn trong nhóm này.' }, 403);
      sent.push({ id, body: JSON.parse(init.body).body });
      return reply({ id: 'msg-' + sent.length }, 201);
    }
    if (url === '/api/platform/v1/meetings' && init.method === 'POST') {
      const body = JSON.parse(init.body);
      posts.push(body);
      return reply({ id: 'm1', code: 'abcdefghjkmn', title: body.title, url: 'https://erp.test/meet/abcdefghjkmn', isOwner: true, participants: [] }, 201);
    }
    return reply({ message: 'không có' }, 404);
  };
  window.eval(script);
  await tick(20);
  return { window, document: window.document, posts, sent, directs, options };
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
    button(document, 'Mời người tham gia').click();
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
    assert.strictEqual(document.querySelector('.mbtn').textContent, '3 thành viên', 'hàng mời: "3 thành viên"');
    assert.ok(document.querySelector('section[aria-label="Đường dẫn phòng họp"] .chosen'), 'chip nằm TRONG khung đường dẫn');
    // Bỏ một người khỏi nhóm: còn Bình, Chi (trực thuộc Hành chính) thành chip "một phần".
    document.querySelector('.chosen .tg').click();
    button(document, 'Bỏ Dung').click();
    assert.deepStrictEqual(chipTexts(document), ['Hành chính · 2 người']);
    // Bấm "N thành viên" để ẩn/hiện chip.
    document.querySelector('.mbtn').click();
    assert.strictEqual(document.querySelector('.chosen'), null, 'ẩn chip');
    document.querySelector('.mbtn').click();
    assert.deepStrictEqual(chipTexts(document), ['Hành chính · 2 người'], 'hiện lại chip');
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
    button(document, 'Mời người tham gia').click();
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
    assert.strictEqual(document.querySelector('.mbtn').textContent, 'Chưa mời ai');
    console.log('ok: tích chức danh, gửi đúng danh sách đã mở rộng, tạo xong xoá lựa chọn');
  }
  // 3. Cá nhân: tìm (không dấu) rồi "Chọn tất cả" kết quả lọc; "Bỏ chọn tất cả"; Huỷ giữ lựa chọn cũ; bấm ra ngoài đóng.
  {
    const { document, window } = await open();
    button(document, 'Mời người tham gia').click();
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
    button(document, 'Mời người tham gia').click();
    button(document.querySelector('.picker'), 'Bỏ chọn tất cả').click();
    button(document.querySelector('.picker'), 'Huỷ').click();
    assert.deepStrictEqual(chipTexts(document), ['Hà'], 'Huỷ giữ lựa chọn cũ');
    button(document, 'Mời người tham gia').click();
    document.querySelector('.pickbg').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    assert.strictEqual(document.querySelector('.picker'), null, 'bấm ra ngoài thì đóng');
    console.log('ok: chọn tất cả kết quả lọc, bỏ chọn tất cả, Huỷ, bấm ra ngoài');
  }
  // 4. Bố cục: Chức danh/Phòng ban của NGƯỜI TỔ CHỨC ngay dưới Người tổ chức; không có giờ kết thúc; tạo chỉ gửi giờ bắt đầu; sơ đồ không có mình thì ẩn ô.
  {
    const { document, window, posts } = await open();
    const role = document.getElementById('organizerRole');
    assert.strictEqual(role.value, 'Giám đốc · Hành chính');
    assert.strictEqual(role.closest('.f').hidden, false);
    const order = ['organizer', 'organizerRole'].map((id) => document.getElementById(id));
    assert.ok(order[0].compareDocumentPosition(order[1]) & window.Node.DOCUMENT_POSITION_FOLLOWING, 'chức danh ngay sau người tổ chức');
    assert.ok(order[1].compareDocumentPosition(byLabel(document, 'Tên cuộc họp')) & window.Node.DOCUMENT_POSITION_FOLLOWING, 'trước tên cuộc họp');
    assert.strictEqual(byLabel(document, 'Giờ kết thúc'), undefined, 'không có ô giờ kết thúc');
    assert.ok([...document.querySelectorAll('.lbl')].some((n) => n.textContent === 'Tên cuộc họp và thời gian bắt đầu'));
    byLabel(document, 'Tên cuộc họp').value = 'Họp sáng';
    byLabel(document, 'Thời gian bắt đầu').value = '2026-12-20T09:00';
    button(document, 'Tạo cuộc họp').click();
    await tick(20);
    assert.deepStrictEqual(Object.keys(posts[0]).sort(), ['scheduledAt', 'title'], 'chỉ gửi tên + giờ bắt đầu, không endAt');
    const t = document.querySelector('.toast');
    assert.ok(t && [...t.querySelectorAll('button')].some((b) => b.textContent === 'Chia sẻ'), 'thông báo tạo xong có nút Chia sẻ');
    const other = await open({ org: { units: ORG.units, placements: ORG.placements.filter((p) => p.userId !== 'me') } });
    assert.strictEqual(other.document.getElementById('organizerRole').closest('.f').hidden, true, 'không có chỗ trong sơ đồ thì ẩn ô');
    console.log('ok: chức danh/phòng ban của người tổ chức, chỉ giờ bắt đầu, nút Chia sẻ sau khi tạo');
  }
  // 5. Bảng 3 cột + dòng phụ; menu "…" đủ mục (người được mời không có mục của chủ phòng); "Xem chi tiết" có người tham gia kèm chức danh.
  {
    const { document } = await open({ mine: [OWNED, INVITED] });
    const heads = [...document.querySelectorAll('th')].map((th) => th.textContent.replace(/[▲▼]/g, '').trim());
    assert.deepStrictEqual(heads, ['Tên phòng họp', 'Link', 'Chi tiết']);
    const rows = [...document.querySelectorAll('tbody tr')];
    assert.match(rows[0].querySelector('.meta').textContent, /2 thành viên/);
    assert.match(rows[0].querySelector('.meta').textContent, /Chủ phòng/);
    assert.deepStrictEqual([...rows[0].querySelectorAll('.ll .lb')].map((n) => n.textContent), ['Link của tôi', 'Link khách']);
    assert.ok(rows[0].textContent.includes(OWNED.guestUrl), 'link khách hiện đủ');
    assert.deepStrictEqual([...rows[1].querySelectorAll('.ll .lb')].map((n) => n.textContent), ['Link của tôi'], 'người được mời không thấy link khách');
    assert.match(rows[1].querySelector('.meta').textContent, /1 thành viên.*Mời bởi Bình/);
    byLabel(document, 'Chi tiết: Giao ban tuần').click();
    const items = [...document.querySelectorAll('.menu [role=menuitem]')].map((b) => b.textContent.trim());
    assert.deepStrictEqual(items, ['Xem chi tiết', 'Vào họp', 'Sao chép link', 'Chia sẻ vào chat', 'Sao chép link cho khách', 'Thu hồi']);
    byLabel(document, 'Chi tiết: Họp của Bình').click();
    assert.deepStrictEqual([...document.querySelectorAll('.menu [role=menuitem]')].map((b) => b.textContent.trim()), ['Xem chi tiết', 'Vào họp', 'Sao chép link', 'Chia sẻ vào chat']);
    byLabel(document, 'Chi tiết: Họp của Bình').click();
    byLabel(document, 'Chi tiết: Giao ban tuần').click();
    button(document.querySelector('.menu'), 'Xem chi tiết').click();
    const dlg = document.querySelector('.picker[aria-label="Giao ban tuần"]');
    assert.ok(dlg, 'mở hộp chi tiết');
    assert.match(dlg.textContent, /Người tham gia \(2\)/);
    assert.match(dlg.textContent, /Trưởng phòng · Hành chính/);
    assert.ok(dlg.textContent.includes(OWNED.guestUrl));
    button(dlg, 'Đóng').click();
    assert.strictEqual(document.querySelector('.picker'), null);
    console.log('ok: bảng Tên phòng họp | Link | Chi tiết, menu "…", Xem chi tiết');
  }
  // 6. Chia sẻ vào chat: nhiều nhóm + người chưa có hội thoại (mở 1-1); ghi chú; link khách chỉ khi chủ phòng tích; lỗi từng nơi + Thử lại riêng nơi lỗi.
  {
    let failing = true;
    const env = await open({ mine: [OWNED, INVITED], failSend: (id) => failing && id === 'g-kt' });
    const { document, window, sent, directs } = env;
    byLabel(document, 'Chi tiết: Giao ban tuần').click();
    button(document.querySelector('.menu'), 'Chia sẻ vào chat').click();
    await tick(20);
    let dlg = document.querySelector('.picker[aria-label="Chia sẻ vào chat"]');
    const pick = (label) => [...dlg.querySelectorAll('[role=option]')].find((o) => o.querySelector('b').textContent === label).click();
    pick('Nhóm Hành chính');
    pick('Nhóm Kỹ thuật');
    const search = byLabel(dlg, 'Tìm nơi nhận');
    search.value = 'em'; search.dispatchEvent(new window.Event('input'));
    pick('Em');
    search.value = 'binh'; search.dispatchEvent(new window.Event('input'));
    assert.deepStrictEqual([...dlg.querySelectorAll('[role=option] b')].map((b) => b.textContent), ['Bình'], 'Bình đã có chat 1-1: chỉ hiện hội thoại sẵn có');
    const note = byLabel(dlg, 'Ghi chú thêm vào tin');
    note.value = 'Nhớ mang số liệu'; note.dispatchEvent(new window.Event('input'));
    const guest = byLabel(dlg, 'Kèm link cho khách');
    assert.strictEqual(guest.checked, false, 'mặc định không kèm link khách');
    guest.checked = true; guest.dispatchEvent(new window.Event('change'));
    button(dlg, 'Gửi (3)').click();
    await tick(30);
    assert.deepStrictEqual(directs, ['em'], 'người chưa có hội thoại thì mở 1-1');
    assert.deepStrictEqual(sent.map((x) => x.id), ['g-hc', 'd-em']);
    assert.ok(sent[0].body.startsWith('Nhớ mang số liệu\n\nMời bạn tham gia cuộc họp "Giao ban tuần" ('));
    assert.ok(sent[0].body.includes(OWNED.url) && sent[0].body.includes(OWNED.guestUrl), 'có link nội bộ và link khách');
    dlg = document.querySelector('.picker[aria-label="Chia sẻ vào chat"]');
    assert.ok(dlg, 'lỗi một nơi: hộp vẫn mở');
    assert.match(dlg.querySelector('.tg2 li.bad').textContent, /Nhóm Kỹ thuật.*Lỗi: Bạn không còn trong nhóm này\./);
    assert.match(document.querySelector('.toast').textContent, /Chưa gửi được tới Nhóm Kỹ thuật/);
    failing = false;
    button(dlg, 'Thử lại: Nhóm Kỹ thuật').click();
    await tick(30);
    assert.deepStrictEqual(sent.map((x) => x.id), ['g-hc', 'd-em', 'g-kt'], 'thử lại chỉ gửi nơi lỗi');
    assert.strictEqual(document.querySelector('.picker'), null, 'gửi đủ thì đóng');
    assert.strictEqual(document.querySelector('.toast').textContent, 'Đã chia sẻ vào 3 cuộc trò chuyện.');
    // Người được mời: không có "Kèm link cho khách", tin không có link khách.
    byLabel(document, 'Chi tiết: Họp của Bình').click();
    button(document.querySelector('.menu'), 'Chia sẻ vào chat').click();
    await tick(20);
    dlg = document.querySelector('.picker[aria-label="Chia sẻ vào chat"]');
    assert.strictEqual(byLabel(dlg, 'Kèm link cho khách'), undefined);
    [...dlg.querySelectorAll('[role=option]')].find((o) => o.querySelector('b').textContent === 'Nhóm Hành chính').click();
    button(dlg, 'Gửi (1)').click();
    await tick(20);
    assert.ok(!sent[3].body.includes('?org='), 'người được mời không gửi link khách');
    console.log('ok: chia sẻ nhiều nơi, mở 1-1, ghi chú, link khách chỉ chủ phòng, lỗi từng nơi + thử lại');
  }
  // 7. Thanh chia giữa danh sách và phòng họp: kéo đổi bề ngang (kẹp 320px mỗi bên), lớp phủ khi kéo, nhớ vị trí, bấm đúp về mặc định; khung hẹp thì ẩn.
  {
    const { document, window } = await open({ width: 1100 });
    const side = document.getElementById('side');
    const split = document.getElementById('split');
    assert.ok(split && split.getAttribute('role') === 'separator');
    side.getBoundingClientRect = () => ({ width: 400, height: 600, top: 0, left: 0, right: 400, bottom: 600 });
    split.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, pointerId: 3, clientX: 400, button: 0 }));
    assert.ok(document.querySelector('.dragcover'), 'lớp phủ che iframe khi kéo');
    window.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 3, clientX: 560 }));
    assert.strictEqual(side.style.width, '560px');
    window.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 3, clientX: 5000 }));
    assert.strictEqual(side.style.width, '740px', 'phòng họp còn ít nhất 360px');
    window.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 3, clientX: 0 }));
    assert.strictEqual(side.style.width, '320px', 'danh sách ít nhất 320px');
    window.dispatchEvent(new window.PointerEvent('pointerup', { pointerId: 3, clientX: 0 }));
    assert.strictEqual(document.querySelector('.dragcover'), null);
    assert.strictEqual(window.localStorage.getItem('erp-assistant.meetings.side-width'), '320');
    split.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
    assert.strictEqual(side.style.width, '');
    assert.strictEqual(window.localStorage.getItem('erp-assistant.meetings.side-width'), null);
    const narrow = await open({ width: 600 });
    assert.ok(narrow.document.body.classList.contains('narrow'), 'khung hẹp: một vùng, thanh chia ẩn bằng CSS');
    console.log('ok: thanh chia kéo được, kẹp, nhớ vị trí, bấm đúp về mặc định');
  }
  console.log('Tất cả test khu Họp của trợ lý đạt.');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
