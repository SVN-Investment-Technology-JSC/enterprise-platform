// Khu "Họp" của trợ lý: thiết lập cuộc họp trực tuyến, danh sách phòng họp của tôi và PHÒNG HỌP ngay trong cùng không gian (bấm "Vào họp" thì phòng họp hiện ở vùng bên phải, không mở cửa sổ mới).
// Bố cục cột trái theo mẫu "Họp trực tuyến" như web: Người tổ chức, Chức danh/Phòng ban, Tên + thời gian bắt đầu, khung Đường dẫn phòng họp, ô cho khách, bảng Danh sách phòng họp (menu "…").
// Muốn họp ở cửa sổ riêng thì kéo icon Họp ra khỏi thanh điều hướng (cửa sổ tách ra dùng đúng giao diện này). Dựng ngay trong WebView2 bằng script này nên KHÔNG phải sửa hay
// deploy lại web; dữ liệu lấy từ chính API của web (`/api/platform/v1/meetings`, `/api/auth/v1/me`, sơ đồ tổ chức `/api/platform/v1/people/organization`) bằng phiên của người dùng,
// phòng họp là trang `/meet/<mã>` của web nhúng trong khung. App nạp địa chỉ cùng gốc ERP `/api/auth/v1/me?assistant=meetings` rồi script thay trang.
(function () {
  'use strict';
  if (location.pathname !== '/api/auth/v1/me' || location.search.indexOf('assistant=meetings') < 0) return;
  var host = window.chrome && window.chrome.webview;
  function post(message) { try { if (host) host.postMessage(message); } catch (e) { /* cửa sổ đang đóng */ } }
  var ROOT = '/api/platform/v1/meetings';
  var CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,39}$/;
  var GUEST_HINT = 'Người ngoài công ty vào bằng link riêng, không cần tài khoản.';
  var CSS = [
    ':root{--line:#e5e7eb;--field:#cbd5e1;--text:#1b1f24;--sub:#4b5563;--mute:#6b7280;--soft:#f7f8fa;--danger:#b91c1c;--live:#16a34a;--go:#16a34a;--go-strong:#15803d;--blue:#2563eb}',
    '*{box-sizing:border-box}html,body{height:100%;margin:0}[hidden]{display:none!important}',
    'body{display:flex;font:13px/1.35 "Be Vietnam Pro","Segoe UI",system-ui,sans-serif;color:var(--text);background:#fff;overflow:hidden}',
    'button{font:inherit;color:inherit;cursor:pointer}svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;flex:none}',
    // Hai vùng chiếm hết khung: thiết lập + danh sách (trái) + phòng họp (phải). Khung hẹp: chỉ một vùng, vào họp thì phòng họp chiếm cả khung.
    '#side{flex:0 0 clamp(380px,30vw,520px);width:clamp(380px,30vw,520px);min-width:300px;max-width:48%;display:flex;flex-direction:column;border-right:1px solid var(--line);background:#fff;min-height:0}',
    '#room{flex:1;min-width:0;display:flex;flex-direction:column;background:var(--soft)}',
    'body.narrow #side{flex:1;width:auto;max-width:none;border-right:0}body.narrow #room{display:none}body.narrow.in-room #side{display:none}body.narrow.in-room #room{display:flex}',
    '.head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line)}.head h1{flex:1;margin:0;font-size:15px}',
    '.scroll{flex:1;min-height:0;overflow:auto;padding:10px 12px 14px;display:flex;flex-direction:column;gap:10px}',
    '.f{display:flex;flex-direction:column;gap:5px;min-width:0}.f>label,.f .lbl{font-size:12.5px;font-weight:600;color:#334155}.f .lh{display:flex;align-items:center;justify-content:space-between;gap:8px}.f .cnt{font-size:11.5px;color:var(--mute);font-weight:400}',
    '.grid{display:grid;grid-template-columns:1fr;gap:8px}',
    'input,textarea{width:100%;min-width:0;height:34px;padding:0 10px;border:1px solid var(--field);border-radius:8px;font:inherit;color:var(--text);background:#fff}textarea{height:auto;padding:7px 10px;resize:vertical}',
    'input:focus,textarea:focus{outline:0;border-color:var(--go);box-shadow:0 0 0 3px rgb(22 163 74/14%)}input[readonly]{background:var(--soft)}',
    '.ro{text-align:center;color:var(--sub);text-overflow:ellipsis}.ro:focus{border-color:var(--field);box-shadow:none}',
    '.two{display:flex;flex-wrap:wrap;gap:6px}.two .t{flex:1 1 150px}.two .w{flex:1 1 150px;max-width:200px;font-size:12px}body.narrow .two .w{max-width:none}',
    '.btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:34px;padding:0 12px;border:1px solid var(--field);border-radius:8px;background:#fff;font-weight:600;white-space:nowrap;flex:none}.btn:hover:not(:disabled){background:var(--soft)}',
    '.btn.pri{border-color:var(--go);background:var(--go);color:#fff;font-weight:700;min-width:84px}.btn.pri:hover:not(:disabled){background:var(--go-strong)}.btn.sm{height:28px;padding:0 9px;font-size:12px}.btn:disabled{opacity:.55;cursor:default}',
    '.ico{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--blue);flex:none}.ico:hover{background:#f1f5f9}.ico svg{width:16px;height:16px}',
    '.box{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--line);border-radius:10px;background:#fff}.box h2{margin:0;font-size:12.5px;font-weight:700;color:#1e293b}',
    '.lrow{display:flex;gap:6px;align-items:center}.lnk{flex:1;min-width:0;height:34px;display:flex;align-items:center;gap:4px;padding:0 3px 0 10px;border:1px solid var(--field);border-radius:8px;background:var(--soft)}',
    '.lnk input{flex:1;height:100%;padding:0;border:0;background:transparent;font-style:italic;font-size:12px;text-overflow:ellipsis}.lnk input:focus{box-shadow:none}.lnk input::placeholder{color:#94a3b8}',
    '.tag{display:inline-flex;align-self:flex-start;padding:1px 7px;border-radius:999px;background:rgb(22 163 74/12%);color:var(--go-strong);font-size:10.5px;font-weight:700;font-style:normal;flex:none}.lnk .tag{align-self:center}',
    '.acts{display:flex;justify-content:flex-end;gap:6px;flex-wrap:wrap}',
    '.add{align-self:flex-start;border:0;background:transparent;color:#1d4ed8;padding:0;font-size:12px;font-weight:600}.add:hover{text-decoration:underline}',
    '.chk{display:flex;align-items:center;gap:8px}.chk input{width:17px;height:17px;margin:0;flex:none;accent-color:var(--go);cursor:pointer}.chk label{font-weight:600;cursor:pointer}.help{display:inline-flex;color:#94a3b8;cursor:help}',
    '.err{margin:0;color:var(--danger);white-space:pre-wrap;font-size:12px}.empty{padding:14px;text-align:center;color:var(--mute)}',
    '.row{display:flex;gap:6px}.row>input{flex:1}',
    // Bảng danh sách: bấm tiêu đề để sắp xếp, kéo mép tiêu đề để đổi bề ngang, chữ tự xuống dòng.
    '.tw{max-height:300px;overflow:auto;border:1px solid var(--line);border-radius:8px}',
    'table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:12.5px}th{position:sticky;top:0;z-index:1;background:#f8fafc;text-align:left;font-size:11.5px;font-weight:700;color:#475569;padding:7px 8px;border-bottom:1px solid var(--line)}',
    'th .sort{border:0;background:none;padding:0;font:inherit;color:inherit;display:inline-flex;gap:3px;align-items:center;text-align:left}th .sort i{font-style:normal;color:#cbd5e1;font-size:9px}th .sort.on i{color:var(--blue)}',
    'th .rz{position:absolute;top:0;right:0;width:6px;height:100%;cursor:col-resize}th .rz:hover{background:#bfdbfe}th{position:sticky}th.c{text-align:center}',
    'td{padding:7px 8px;vertical-align:top;border-bottom:1px solid #f1f5f9;overflow-wrap:anywhere}tr:last-child td{border-bottom:0}td.c{text-align:center;vertical-align:middle}',
    'td .nm{font-weight:600}td .mt{color:var(--mute);font-size:11px;margin-top:1px}td .u{color:var(--sub);font-size:11.5px}tr.new td{background:rgb(22 163 74/7%)}tr.live td{background:rgb(22 163 74/12%)}',
    '.menu{position:fixed;z-index:20;min-width:200px;max-width:calc(100vw - 16px);display:flex;flex-direction:column;padding:4px;border:1px solid var(--line);border-radius:10px;background:#fff;box-shadow:0 12px 32px rgb(15 23 42/18%)}',
    '.menu>button,.menu .cf button{display:flex;align-items:center;gap:8px;height:32px;padding:0 10px;border:0;border-radius:6px;background:transparent;text-align:left;font-size:12.5px}.menu>button:hover,.menu .cf button:hover,.menu label:hover{background:#f1f5f9}',
    '.menu>button:disabled{opacity:.5;cursor:default}.menu .dg{color:var(--danger)}.menu label{display:flex;align-items:center;gap:8px;height:32px;padding:0 10px;border-radius:6px;font-size:12.5px;cursor:pointer}.menu label input{width:15px;height:15px;margin:0;accent-color:var(--go)}',
    '.menu .cf{display:flex;gap:4px;border-top:1px solid #f1f5f9;padding-top:4px}.menu .cf button{flex:1;justify-content:center}',
    '.rhead{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--line);background:#fff}.rhead .t{flex:1;min-width:0;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.live-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--live);margin-right:6px}',
    '#frameBox{flex:1;min-height:0;position:relative;background:#0f172a}#frameBox iframe{position:absolute;inset:0;width:100%;height:100%;border:0}',
    '.ph{margin:auto;max-width:380px;padding:24px;text-align:center;color:var(--mute)}.ph svg{width:36px;height:36px;color:#9ca3af;margin-bottom:8px}',
    '.toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);padding:7px 13px;border-radius:8px;background:#1f2937;color:#fff;z-index:30}.toast.bad{background:var(--danger)}'
  ].join('\n');
  var ICON = {
    video: '<path d="m16 13 5.2 3.1a.5.5 0 0 0 .8-.4V8.3a.5.5 0 0 0-.8-.4L16 11"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
    back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    guest: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>'
  };
  function svg(name) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICON[name] + '</svg>'; }

  function el(tag, props, children) {
    var node = document.createElement(tag);
    if (props) Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (k === 'text') node.textContent = v; else if (k === 'html') node.innerHTML = v; else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
    });
    (children || []).forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }
  function csrf() {
    var m = document.cookie.split('; ').filter(function (e) { return e.indexOf('ep_csrf=') === 0; })[0];
    if (!m) return '';
    try { return decodeURIComponent(m.slice(8)); } catch (e) { return m.slice(8); }
  }
  var refreshing = null;
  function refreshSession() {
    refreshing = refreshing || fetch('/api/auth/v1/refresh', { method: 'POST', credentials: 'include', headers: { 'x-csrf-token': csrf() } })
      .then(function (r) { return r.ok; }, function () { return false; }).then(function (ok) { refreshing = null; return ok; });
    return refreshing;
  }
  /** Gọi API của web bằng phiên người dùng (tự làm mới phiên một lần khi 401). */
  function request(url, init, retried) {
    init = init || {};
    var method = (init.method || 'GET').toUpperCase(), headers = {};
    if (init.body) headers['content-type'] = 'application/json';
    if (method !== 'GET') headers['x-csrf-token'] = csrf();
    return fetch(url, { method: method, credentials: 'include', cache: 'no-store', headers: headers, body: init.body }).then(function (response) {
      if (response.status === 401 && !retried) {
        return refreshSession().then(function (ok) {
          if (ok) return request(url, init, true);
          post({ type: 'session-expired' });
          throw { message: 'Phiên đăng nhập đã hết, đang đăng nhập lại…' };
        });
      }
      if (response.status === 204) return undefined;
      return response.json().catch(function () { return undefined; }).then(function (body) {
        if (!response.ok) {
          var m = body && (Array.isArray(body.message) ? body.message[0] : body.message);
          throw { message: typeof m === 'string' && m ? m : 'Không thực hiện được (' + response.status + ').' };
        }
        return body;
      });
    });
  }
  function api(path, init) { return request(ROOT + path, init); }
  function msg(e, fallback) { return (e && typeof e.message === 'string' && e.message) || fallback; }
  var toastTimer = 0;
  function toast(text, bad) {
    var old = document.querySelector('.toast'); if (old) old.remove();
    var t = el('div', { class: 'toast' + (bad ? ' bad' : ''), text: text }); document.body.appendChild(t);
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.remove(); }, 3000);
  }
  function fmtTime(iso) {
    if (!iso || isNaN(Date.parse(iso))) return '';
    return new Date(iso).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  function asMeeting(v) {
    if (!v || typeof v !== 'object' || !v.id || !v.code || !v.title) return null;
    return { id: String(v.id), code: String(v.code), title: String(v.title), scheduledAt: v.scheduledAt, createdAt: v.createdAt,
      url: typeof v.url === 'string' && v.url ? v.url : location.origin + '/meet/' + encodeURIComponent(v.code),
      allowGuests: v.allowGuests === true, guestUrl: typeof v.guestUrl === 'string' && v.guestUrl ? v.guestUrl : '' };
  }
  function copy(text, what) {
    var done = function () { toast(what || 'Đã sao chép link.'); };
    function fallback() {
      var area = el('textarea', { style: 'position:fixed;opacity:0' }); area.value = text; document.body.appendChild(area); area.select();
      try { document.execCommand('copy'); done(); } catch (e) { toast('Không sao chép được.', true); } area.remove();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
  }
  function codeFrom(text) {
    var raw = (text || '').trim(), m = /\/meet\/([^/?#\s]+)/.exec(raw);
    var code = m ? decodeURIComponent(m[1]) : raw;
    return CODE.test(code) ? code : null;
  }

  var S = { mine: [], created: null, loading: true, error: '', room: null, sort: null, widths: {}, menuFor: null };
  var listBox, roomBox, F = {};
  var NARROW = 720;

  // ---- phòng họp: nhúng trang /meet/<mã> của web vào vùng bên phải ----
  function enterRoom(code, title) {
    S.room = { code: code, title: title || code };
    document.body.classList.add('in-room');
    renderRoom(); renderList();
  }
  function leaveRoom() {
    S.room = null;
    document.body.classList.remove('in-room');
    renderRoom(); renderList();
  }
  function renderRoom() {
    roomBox.innerHTML = '';
    if (!S.room) {
      roomBox.appendChild(el('div', { class: 'ph' }, [
        el('div', { html: svg('video') }),
        el('div', { text: 'Chọn một phòng họp rồi bấm “Vào họp”.', style: 'font-weight:600;color:var(--sub)' })
      ]));
      return;
    }
    var room = S.room;
    var head = el('div', { class: 'rhead' }, [
      el('button', { class: 'btn sm', title: 'Về danh sách', html: svg('back') + '<span>Danh sách</span>', onclick: leaveRoom, id: 'backBtn' }),
      el('div', { class: 't' }, [el('span', { class: 'live-dot' }), document.createTextNode(room.title)]),
      el('button', { class: 'btn sm', html: svg('copy') + '<span>Sao chép link</span>', onclick: function () { copy(location.origin + '/meet/' + encodeURIComponent(room.code)); } }),
      el('button', { class: 'btn sm', html: svg('x') + '<span>Rời phòng</span>', onclick: leaveRoom })
    ]);
    var frame = el('iframe', {
      src: '/meet/' + encodeURIComponent(room.code), title: room.title,
      allow: 'camera; microphone; display-capture; autoplay; fullscreen; clipboard-write', allowfullscreen: true
    });
    roomBox.appendChild(head);
    roomBox.appendChild(el('div', { id: 'frameBox' }, [frame]));
  }

  // ---- thao tác trên một cuộc họp (dùng chung cho khung đường dẫn và menu "…") ----
  function replaceMeeting(id, patch) {
    S.mine = S.mine.map(function (x) { return x.id === id ? Object.assign({}, x, patch) : x; });
    if (S.created && S.created.id === id) S.created = Object.assign({}, S.created, patch);
  }
  function setGuests(meeting, want) {
    return api('/' + encodeURIComponent(meeting.id), { method: 'PATCH', body: JSON.stringify({ allowGuests: want }) }).then(function (updated) {
      var m = asMeeting(updated);
      replaceMeeting(meeting.id, m ? { allowGuests: m.allowGuests, guestUrl: m.guestUrl } : { allowGuests: want });
      renderSetup(); renderList();
      toast(want ? 'Đã cho khách tham gia. Gửi link khách để mời.' : 'Đã tắt cho khách: khách không vào thêm được nữa.');
    }).catch(function (e) { renderSetup(); renderList(); toast(msg(e, 'Không đổi được cài đặt khách.'), true); });
  }
  function revoke(meeting) {
    return api('/' + encodeURIComponent(meeting.id), { method: 'DELETE' }).then(function () {
      S.mine = S.mine.filter(function (m) { return m.id !== meeting.id; });
      if (S.created && S.created.id === meeting.id) { S.created = null; renderSetup(); }
      if (S.room && S.room.code === meeting.code) leaveRoom();
      closeMenu(); renderList(); toast('Đã thu hồi link.');
    }).catch(function (e) { toast(msg(e, 'Không thu hồi được.'), true); });
  }

  // ---- menu "…" của một dòng: nổi theo vị trí nút (cuộn thì đi theo nút), đóng khi bấm ra ngoài / Esc ----
  var menuNode = null, menuPlace = null;
  function closeMenu() { if (menuNode) { menuNode.remove(); menuNode = null; menuPlace = null; } S.menuFor = null; }
  function openMenu(meeting, anchor) {
    closeMenu();
    S.menuFor = meeting.id;
    var live = S.room && S.room.code === meeting.code;
    var items = [
      el('button', { type: 'button', html: svg('video') + '<span>' + (live ? 'Đang ở phòng này' : 'Vào họp') + '</span>', disabled: !!live, onclick: function () { closeMenu(); enterRoom(meeting.code, meeting.title); } }),
      el('button', { type: 'button', html: svg('copy') + '<span>Sao chép link</span>', onclick: function () { closeMenu(); copy(meeting.url, 'Đã sao chép link nội bộ.'); } })
    ];
    var toggle = el('input', { type: 'checkbox' }); toggle.checked = meeting.allowGuests === true;
    toggle.addEventListener('change', function () { toggle.disabled = true; setGuests(meeting, toggle.checked).then(function () { closeMenu(); }); });
    items.push(el('label', { title: GUEST_HINT }, [toggle, document.createTextNode('Cho phép khách tham gia')]));
    if (meeting.allowGuests && meeting.guestUrl) {
      items.push(el('button', { type: 'button', html: svg('guest') + '<span>Sao chép link cho khách</span>', onclick: function () { closeMenu(); copy(meeting.guestUrl, 'Đã sao chép link cho khách.'); } }));
    }
    var remove = el('button', { type: 'button', class: 'dg', title: 'Thu hồi link: không ai vào được bằng link này nữa', html: svg('trash') + '<span>Thu hồi</span>' });
    remove.addEventListener('click', function () {
      var confirm = el('div', { class: 'cf' }, [
        el('button', { type: 'button', class: 'dg', text: 'Xác nhận thu hồi', onclick: function () { revoke(meeting); } }),
        el('button', { type: 'button', text: 'Không', onclick: function () { confirm.replaceWith(remove); } })
      ]);
      remove.replaceWith(confirm); place();
    });
    items.push(remove);
    menuNode = el('div', { class: 'menu', role: 'menu', 'aria-label': 'Thao tác: ' + meeting.title }, items);
    menuNode.style.visibility = 'hidden';
    document.body.appendChild(menuNode);
    function place() {
      if (!menuNode) return;
      var r = anchor.getBoundingClientRect(), h = menuNode.offsetHeight, top = r.bottom + 4;
      if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
      menuNode.style.top = top + 'px';
      menuNode.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
      menuNode.style.visibility = '';
    }
    menuPlace = place;
    place();
  }
  document.addEventListener('mousedown', function (ev) {
    if (menuNode && !menuNode.contains(ev.target) && !(ev.target.closest && ev.target.closest('.more'))) closeMenu();
  });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') closeMenu(); });
  window.addEventListener('scroll', function (ev) { if (menuPlace && !menuNode.contains(ev.target)) menuPlace(); }, true);

  // ---- bảng "Danh sách phòng họp" ----
  var COLS = [
    { key: 'title', title: 'Tên phòng họp', value: function (m) { return m.title; } },
    { key: 'url', title: 'Link', value: function (m) { return m.url; } },
    { key: 'more', title: 'Chi tiết', width: 64 }
  ];
  var collator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
  function sorted() {
    if (!S.sort) return S.mine;
    var col = COLS.filter(function (c) { return c.key === S.sort.key; })[0];
    return S.mine.slice().sort(function (a, b) { return collator.compare(col.value(a), col.value(b)) * S.sort.dir; });
  }
  function header(col) {
    var th = el('th', { scope: 'col', class: col.value ? '' : 'c' });
    if (col.value) {
      var on = S.sort && S.sort.key === col.key;
      th.setAttribute('aria-sort', on ? (S.sort.dir === 1 ? 'ascending' : 'descending') : 'none');
      th.appendChild(el('button', { type: 'button', class: 'sort' + (on ? ' on' : ''), title: 'Bấm để sắp xếp', onclick: function () {
        S.sort = !S.sort || S.sort.key !== col.key ? { key: col.key, dir: 1 } : S.sort.dir === 1 ? { key: col.key, dir: -1 } : null;
        renderList();
      } }, [document.createTextNode(col.title), el('i', { text: on && S.sort.dir === -1 ? '▼' : '▲', 'aria-hidden': 'true' })]));
    } else th.textContent = col.title;
    var rz = el('span', { class: 'rz', title: 'Kéo để đổi bề ngang cột' });
    rz.addEventListener('mousedown', function (ev) {
      ev.preventDefault();
      var start = th.getBoundingClientRect().width, x = ev.clientX;
      function move(e) { S.widths[col.key] = Math.max(56, Math.round(start + e.clientX - x)); var c = document.getElementById('col-' + col.key); if (c) c.style.width = S.widths[col.key] + 'px'; }
      function stop() { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', stop); }
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', stop);
    });
    th.appendChild(rz);
    return th;
  }
  function row(meeting) {
    var live = S.room && S.room.code === meeting.code;
    var isNew = S.created && S.created.id === meeting.id;
    var when = meeting.scheduledAt ? 'Dự kiến ' + fmtTime(meeting.scheduledAt) : meeting.createdAt ? 'Tạo ' + fmtTime(meeting.createdAt) : '';
    var more = el('button', { type: 'button', class: 'ico more', title: 'Chi tiết', 'aria-label': 'Chi tiết: ' + meeting.title, 'aria-haspopup': 'menu', html: svg('more') });
    more.addEventListener('click', function () { if (S.menuFor === meeting.id) closeMenu(); else openMenu(meeting, more); });
    return el('tr', { class: (isNew ? 'new' : '') + (live ? ' live' : '') }, [
      el('td', {}, [
        el('div', { class: 'nm' }, [live ? el('span', { class: 'live-dot', title: 'Đang ở phòng này' }) : null, document.createTextNode(meeting.title)]),
        when ? el('div', { class: 'mt', text: when }) : null,
        meeting.allowGuests ? el('span', { class: 'tag', text: 'Có khách' }) : null
      ]),
      el('td', {}, [el('span', { class: 'u', text: meeting.url })]),
      el('td', { class: 'c' }, [more])
    ]);
  }
  function renderList() {
    closeMenu();
    listBox.innerHTML = '';
    if (S.loading) { listBox.appendChild(el('div', { class: 'empty', text: 'Đang tải…' })); return; }
    if (S.error) {
      listBox.appendChild(el('p', { class: 'err', text: S.error }));
      listBox.appendChild(el('button', { type: 'button', class: 'btn sm', text: 'Thử lại', style: 'align-self:flex-start', onclick: load }));
      return;
    }
    var cols = el('colgroup', {}, COLS.map(function (c) {
      var w = S.widths[c.key] || c.width;
      return el('col', { id: 'col-' + c.key, style: w ? 'width:' + w + 'px' : false });
    }));
    var body = el('tbody', {}, S.mine.length ? sorted().map(row) : [el('tr', {}, [el('td', { colspan: '3', class: 'empty', text: 'Chưa có cuộc họp nào.' })])]);
    listBox.appendChild(el('div', { class: 'tw' }, [el('table', {}, [cols, el('thead', {}, [el('tr', {}, COLS.map(header))]), body])]));
  }
  function load() {
    S.loading = true; S.error = ''; renderList();
    api('/mine').then(function (body) {
      var list = Array.isArray(body) ? body : (body && body.items);
      S.mine = (Array.isArray(list) ? list : []).map(asMeeting).filter(Boolean);
    }).catch(function (e) { S.error = msg(e, 'Không tải được danh sách cuộc họp.'); }).then(function () { S.loading = false; renderList(); });
  }

  // ---- người tổ chức + chức danh/phòng ban (chỉ hiển thị; lỗi thì để trống/ẩn) ----
  function loadOrganizer() {
    request('/api/auth/v1/me').then(function (me) {
      if (!me || typeof me !== 'object') return;
      F.organizer.value = me.displayName || me.email || '';
      var uid = String(me.userId || '').toLowerCase();
      if (!uid) return;
      return request('/api/platform/v1/people/organization').then(function (org) {
        if (!org || !Array.isArray(org.placements) || !Array.isArray(org.units)) return;
        var p = org.placements.filter(function (x) { return x && String(x.userId || '').toLowerCase() === uid; })[0];
        if (!p) return;
        var unit = p.unitId ? org.units.filter(function (u) { return u && u.id === p.unitId; })[0] : null;
        var text = [p.positionName, unit && unit.name].filter(function (s) { return s && String(s).trim(); }).join(' · ');
        if (!text) return;
        F.role.value = text; F.role.title = text; F.roleBox.hidden = false;
      });
    }).catch(function () { /* chỉ để hiển thị */ });
  }

  // ---- thiết lập: tên + thời gian, khung đường dẫn, ô khách ----
  function resetForm() {
    S.created = null;
    F.title.value = ''; F.when.value = ''; F.desc.value = ''; F.desc.hidden = true; F.descBtn.hidden = false; F.guest.checked = false; F.error.textContent = '';
    renderSetup(); renderList(); F.title.focus();
  }
  function renderSetup() {
    var m = S.created;
    F.title.readOnly = !!m; F.when.readOnly = !!m;
    if (m) { F.title.value = m.title; F.when.value = m.scheduledAt && !isNaN(Date.parse(m.scheduledAt)) ? localValue(new Date(m.scheduledAt)) : ''; }
    F.count.hidden = !!m; F.descBtn.hidden = !!m || !F.desc.hidden; if (m) F.desc.hidden = true;
    F.link.value = m ? m.url : '';
    F.refresh.hidden = !m;
    F.submit.hidden = !!m; F.copy.hidden = !m;
    F.guestRow.hidden = !(m && m.guestUrl); F.guestLink.value = m && m.guestUrl ? m.guestUrl : '';
    F.actRow.hidden = !m;
    F.guest.checked = m ? m.allowGuests === true : F.guest.checked;
    F.guest.disabled = false;
    F.count.textContent = F.title.value.length + '/120';
  }
  function localValue(d) {
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function create() {
    if (S.created) return;
    var name = F.title.value.trim(); if (!name) { F.error.textContent = 'Nhập tên cuộc họp.'; F.title.focus(); return; }
    F.error.textContent = ''; F.submit.disabled = true; F.submit.textContent = 'Đang tạo…';
    var body = { title: name };
    if (F.when.value && !isNaN(Date.parse(F.when.value))) body.scheduledAt = new Date(F.when.value).toISOString();
    if (F.desc.value.trim()) body.description = F.desc.value.trim();
    if (F.guest.checked) body.allowGuests = true;
    api('', { method: 'POST', body: JSON.stringify(body) }).then(function (created) {
      var m = asMeeting(created); if (!m) throw { message: 'Máy chủ trả về dữ liệu cuộc họp không hợp lệ.' };
      S.created = m; S.mine = [m].concat(S.mine.filter(function (x) { return x.id !== m.id; }));
      F.desc.value = '';
      renderSetup(); renderList(); toast('Đã tạo cuộc họp.');
    }).catch(function (e) { F.error.textContent = msg(e, 'Không tạo được cuộc họp.'); }).then(function () { F.submit.disabled = false; F.submit.textContent = 'Tạo cuộc họp'; });
  }

  // ---- dựng giao diện ----
  function applyWidth() { document.body.classList.toggle('narrow', window.innerWidth < NARROW); }
  function build() {
    document.documentElement.innerHTML = '<head><meta charset="utf-8"><title>Họp trực tuyến</title><style>' + CSS + '</style></head><body></body>';
    document.documentElement.lang = 'vi';
    F.organizer = el('input', { id: 'organizer', class: 'ro', readonly: true, tabindex: '-1' });
    F.role = el('input', { id: 'role', class: 'ro', readonly: true, tabindex: '-1' });
    F.roleBox = el('div', { class: 'f', hidden: true }, [el('label', { for: 'role', text: 'Chức danh/Phòng ban' }), F.role]);
    var who = el('div', { class: 'grid' }, [el('div', { class: 'f' }, [el('label', { for: 'organizer', text: 'Người tổ chức' }), F.organizer]), F.roleBox]);

    F.title = el('input', { class: 't', maxlength: '120', placeholder: 'Ví dụ: Họp giao ban tuần', 'aria-label': 'Tên cuộc họp' });
    F.title.addEventListener('input', function () { F.count.textContent = F.title.value.length + '/120'; });
    F.title.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); create(); } });
    F.when = el('input', { class: 'w', type: 'datetime-local', 'aria-label': 'Thời gian bắt đầu', title: 'Thời gian bắt đầu (không bắt buộc)' });
    F.count = el('span', { class: 'cnt', text: '0/120' });
    F.desc = el('textarea', { rows: '2', maxlength: '500', placeholder: 'Nội dung chính của cuộc họp', 'aria-label': 'Mô tả', hidden: true });
    F.descBtn = el('button', { type: 'button', class: 'add', text: '+ Thêm mô tả', onclick: function () { F.desc.hidden = false; F.descBtn.hidden = true; F.desc.focus(); } });
    F.error = el('p', { class: 'err', role: 'alert' });
    var naming = el('div', { class: 'f' }, [
      el('div', { class: 'lh' }, [el('span', { class: 'lbl', text: 'Tên cuộc họp và thời gian bắt đầu' }), F.count]),
      el('div', { class: 'two' }, [F.title, F.when]), F.descBtn, F.desc, F.error
    ]);

    F.link = el('input', { readonly: true, placeholder: 'Có link sau khi tạo cuộc họp', 'aria-label': 'Link cuộc họp', onfocus: function () { F.link.select(); } });
    F.refresh = el('button', { type: 'button', class: 'ico', title: 'Tạo cuộc họp khác', 'aria-label': 'Tạo cuộc họp khác', html: svg('refresh'), onclick: resetForm });
    F.submit = el('button', { type: 'button', class: 'btn pri', text: 'Tạo cuộc họp', onclick: create });
    F.copy = el('button', { type: 'button', class: 'btn pri', 'aria-label': 'Sao chép link', html: svg('copy') + '<span>Sao chép</span>', onclick: function () { if (S.created) copy(S.created.url, 'Đã sao chép link nội bộ.'); } });
    F.guestLink = el('input', { readonly: true, 'aria-label': 'Link cho khách', onfocus: function () { F.guestLink.select(); } });
    F.guestRow = el('div', { class: 'lrow' }, [
      el('div', { class: 'lnk' }, [el('span', { class: 'tag', text: 'Khách' }), F.guestLink]),
      el('button', { type: 'button', class: 'btn', title: 'Sao chép link cho khách', 'aria-label': 'Sao chép link cho khách', html: svg('copy') + '<span>Sao chép</span>', onclick: function () { if (S.created) copy(S.created.guestUrl, 'Đã sao chép link cho khách.'); } })
    ]);
    F.actRow = el('div', { class: 'acts' }, [
      el('button', { type: 'button', class: 'btn', html: svg('video') + '<span>Vào họp ngay</span>', onclick: function () { if (S.created) enterRoom(S.created.code, S.created.title); } })
    ]);
    var linkBox = el('section', { class: 'box', 'aria-label': 'Đường dẫn phòng họp' }, [
      el('h2', { text: 'Đường dẫn phòng họp' }),
      el('div', { class: 'lrow' }, [el('div', { class: 'lnk' }, [F.link, F.refresh]), F.submit, F.copy]),
      F.guestRow, F.actRow
    ]);

    F.guest = el('input', { type: 'checkbox', id: 'newGuests' });
    F.guest.addEventListener('change', function () {
      if (!S.created) return;
      F.guest.disabled = true; setGuests(S.created, F.guest.checked);
    });
    var guestRow = el('div', { class: 'chk' }, [F.guest, el('label', { for: 'newGuests', text: 'Cho phép khách tham gia cuộc họp' }),
      el('span', { class: 'help', title: GUEST_HINT, 'aria-label': GUEST_HINT, role: 'img', html: svg('help') })]);

    var codeInput = el('input', { placeholder: 'Dán link hoặc mã để tham gia', 'aria-label': 'Link hoặc mã cuộc họp' });
    var joinForm = el('form', { class: 'row' }, [codeInput, el('button', { class: 'btn', text: 'Tham gia' })]);
    joinForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var code = codeFrom(codeInput.value);
      if (!code) { toast('Link hoặc mã cuộc họp không hợp lệ.', true); return; }
      codeInput.value = ''; enterRoom(code, 'Cuộc họp ' + code);
    });
    listBox = el('div');
    var listSection = el('section', { class: 'box', 'aria-label': 'Danh sách phòng họp' }, [el('h2', { text: 'Danh sách phòng họp' }), joinForm, listBox]);

    var side = el('section', { id: 'side' }, [
      el('div', { class: 'head' }, [el('span', { html: svg('video') }), el('h1', { text: 'Họp trực tuyến' })]),
      el('div', { class: 'scroll' }, [who, naming, linkBox, guestRow, listSection])
    ]);
    roomBox = el('section', { id: 'room' });
    document.body.appendChild(side);
    document.body.appendChild(roomBox);
    window.addEventListener('resize', function () { applyWidth(); closeMenu(); });
    applyWidth(); renderSetup(); renderRoom();
  }
  function start() { build(); post({ type: 'ready' }); load(); loadOrganizer(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
