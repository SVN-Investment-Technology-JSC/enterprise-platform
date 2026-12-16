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
    '.tag{display:inline-flex;align-self:flex-start;padding:1px 7px;border-radius:999px;background:rgb(22 163 74/12%);color:var(--go-strong);font-size:10.5px;font-weight:700;font-style:normal;flex:none}',
    '.add{align-self:flex-start;border:0;background:transparent;color:#1d4ed8;padding:0;font-size:12px;font-weight:600}.add:hover{text-decoration:underline}',
    '.chk{display:flex;align-items:center;gap:8px}.chk input{width:17px;height:17px;margin:0;flex:none;accent-color:var(--go);cursor:pointer}.chk label{font-weight:600;cursor:pointer}.help{display:inline-flex;color:#94a3b8;cursor:help}',
    '.err{margin:0;color:var(--danger);white-space:pre-wrap;font-size:12px}.empty{padding:14px;text-align:center;color:var(--mute)}',
    '.row{display:flex;gap:6px}.row>input{flex:1}',
    // Bảng danh sách: bấm tiêu đề để sắp xếp, kéo mép tiêu đề để đổi bề ngang, chữ tự xuống dòng.
    '.tw{overflow-x:hidden;border:1px solid var(--line);border-radius:8px}',
    'table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:12.5px}th{position:sticky;top:0;z-index:1;background:#f8fafc;text-align:left;font-size:11.5px;font-weight:700;color:#475569;padding:7px 8px;border-bottom:1px solid var(--line)}',
    'th .sort{border:0;background:none;padding:0;font:inherit;color:inherit;display:inline-flex;gap:3px;align-items:center;text-align:left}th .sort i{font-style:normal;color:#cbd5e1;font-size:9px}th .sort.on i{color:var(--blue)}',
    'th .rz{position:absolute;top:0;right:0;width:6px;height:100%;cursor:col-resize}th .rz:hover{background:#bfdbfe}th{position:sticky}th.c{text-align:center}',
    'td{padding:7px 8px;vertical-align:top;border-bottom:1px solid #f1f5f9;overflow-wrap:anywhere}tr:last-child td{border-bottom:0}td.c{text-align:center;vertical-align:middle}',
    'td .rl{font-size:11px;font-weight:600;margin-top:1px}td .rl.own{color:var(--go-strong)}td .rl.inv{color:var(--blue)}td .lb{font-size:10.5px;font-weight:700;color:var(--mute);margin-top:2px}',
    'td .ppl{list-style:none;margin:4px 0 0;padding:0;display:flex;flex-direction:column;gap:2px}td .ppl b{display:block;font-size:11.5px;font-weight:600}td .ppl small{display:block;font-size:10.5px;color:var(--mute)}',
    '.pbox{display:flex;flex-direction:column;gap:6px;padding:6px;border:1px solid var(--field);border-radius:8px;background:#fff}.pbox .none{color:#94a3b8;font-size:12px;padding:2px 4px}',
    '.chosen{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}.chosen li{display:flex;align-items:center;gap:6px;padding:3px 3px 3px 8px;border-radius:6px;background:var(--soft)}',
    '.chosen .tx{flex:1;min-width:0}.chosen b{display:block;font-size:12.5px;font-weight:600;overflow-wrap:anywhere}.chosen small{display:block;font-size:11px;color:var(--mute);overflow-wrap:anywhere}',
    '.picker{position:fixed;z-index:25;display:flex;flex-direction:column;gap:6px;width:min(360px,calc(100vw - 16px));max-height:min(420px,calc(100vh - 16px));padding:8px;border:1px solid var(--line);border-radius:10px;background:#fff;box-shadow:0 12px 32px rgb(15 23 42/18%)}',
    '.picker .opts{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column}.picker label{display:flex;align-items:flex-start;gap:8px;padding:5px 6px;border-radius:6px;cursor:pointer}.picker label:hover{background:#f1f5f9}',
    '.picker label input{width:15px;height:15px;margin:2px 0 0;flex:none;accent-color:var(--go)}.picker label b{display:block;font-size:12.5px;font-weight:600}.picker label small{display:block;font-size:11px;color:var(--mute)}.picker .ft{display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:12px;color:var(--mute)}',
    '.two .e{flex:0 0 104px;font-size:12px}',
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
  /** "09:00 20/12/2026 – 10:00" (cùng ngày) hoặc đủ hai đầu; không đặt giờ thì "Tạo <lúc tạo>". */
  function meetingWhen(m) {
    var start = fmtTime(m.scheduledAt);
    if (!start) return m.createdAt ? 'Tạo ' + fmtTime(m.createdAt) : '';
    var end = fmtTime(m.endAt);
    if (!end) return start;
    return start + ' – ' + (start.slice(-10) === end.slice(-10) ? end.slice(0, 5) : end);
  }
  function asMeeting(v) {
    if (!v || typeof v !== 'object' || !v.id || !v.code || !v.title) return null;
    var people = Array.isArray(v.participants) ? v.participants.filter(function (p) { return p && typeof p.userId === 'string' && p.userId; }).map(function (p) {
      return { userId: p.userId, name: typeof p.name === 'string' && p.name ? p.name : 'Người dùng', role: [p.positionName, p.unitName].filter(function (x) { return typeof x === 'string' && x.trim(); }).join(' · ') };
    }) : [];
    return { id: String(v.id), code: String(v.code), title: String(v.title), scheduledAt: v.scheduledAt, endAt: v.endAt, createdAt: v.createdAt,
      url: typeof v.url === 'string' && v.url ? v.url : location.origin + '/meet/' + encodeURIComponent(v.code),
      // Máy chủ cũ không có `isOwner`: coi như của mình (trước đây danh sách chỉ có phòng mình tạo).
      isOwner: v.isOwner !== false, createdByName: typeof v.createdByName === 'string' ? v.createdByName : '', participants: people,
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

  var S = { mine: [], lastCreated: null, people: [], chosen: [], me: '', loading: true, error: '', room: null, sort: null, widths: {}, menuFor: null };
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

  // ---- thao tác trên một cuộc họp (menu "…" của dòng) ----
  function replaceMeeting(id, patch) {
    S.mine = S.mine.map(function (x) { return x.id === id ? Object.assign({}, x, patch) : x; });
  }
  function setGuests(meeting, want) {
    return api('/' + encodeURIComponent(meeting.id), { method: 'PATCH', body: JSON.stringify({ allowGuests: want }) }).then(function (updated) {
      var m = asMeeting(updated);
      replaceMeeting(meeting.id, m ? { allowGuests: m.allowGuests, guestUrl: m.guestUrl } : { allowGuests: want });
      renderList();
      toast(want ? 'Đã cho khách tham gia. Gửi link khách để mời.' : 'Đã tắt cho khách: khách không vào thêm được nữa.');
    }).catch(function (e) { renderList(); toast(msg(e, 'Không đổi được cài đặt khách.'), true); });
  }
  function revoke(meeting) {
    return api('/' + encodeURIComponent(meeting.id), { method: 'DELETE' }).then(function () {
      S.mine = S.mine.filter(function (m) { return m.id !== meeting.id; });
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
    // Người được mời: chỉ Vào họp + Sao chép link (bật/tắt khách, link khách, thu hồi là của người tạo).
    if (!meeting.isOwner) {
      menuNode = el('div', { class: 'menu', role: 'menu', 'aria-label': 'Thao tác: ' + meeting.title }, items);
      menuNode.style.visibility = 'hidden';
      document.body.appendChild(menuNode);
      menuPlace = function () { placeMenu(anchor); };
      menuPlace();
      return;
    }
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
    function place() { placeMenu(anchor); }
    menuPlace = place;
    place();
  }
  /** Đặt menu ngay dưới nút "…", canh phải; sát đáy cửa sổ thì lật lên trên. */
  function placeMenu(anchor) {
    if (!menuNode) return;
    var r = anchor.getBoundingClientRect(), h = menuNode.offsetHeight, top = r.bottom + 4;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
    menuNode.style.top = top + 'px';
    menuNode.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
    menuNode.style.visibility = '';
  }
  document.addEventListener('mousedown', function (ev) {
    if (menuNode && !menuNode.contains(ev.target) && !(ev.target.closest && ev.target.closest('.more'))) closeMenu();
  });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') closeMenu(); });
  window.addEventListener('scroll', function (ev) { if (menuPlace && !menuNode.contains(ev.target)) menuPlace(); }, true);

  // ---- bảng "Danh sách phòng họp" ----
  // Khung trợ lý hẹp: thời gian, vai và người tham gia nằm dưới tên; link của tôi + link khách chung một cột; hiện đủ link (xuống dòng).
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
    var isNew = S.lastCreated === meeting.id;
    var when = meetingWhen(meeting);
    var people = meeting.participants.length ? el('ul', { class: 'ppl' }, meeting.participants.map(function (p) {
      return el('li', {}, [el('b', { text: p.name }), p.role ? el('small', { text: p.role }) : null]);
    })) : null;
    var links = [el('div', { class: 'lb', text: 'Của tôi' }), el('span', { class: 'u', text: meeting.url })];
    if (meeting.isOwner && meeting.guestUrl) links.push(el('div', { class: 'lb', text: 'Khách' }), el('span', { class: 'u', text: meeting.guestUrl }));
    var more = el('button', { type: 'button', class: 'ico more', title: 'Chi tiết', 'aria-label': 'Chi tiết: ' + meeting.title, 'aria-haspopup': 'menu', html: svg('more') });
    more.addEventListener('click', function () { if (S.menuFor === meeting.id) closeMenu(); else openMenu(meeting, more); });
    return el('tr', { class: (isNew ? 'new' : '') + (live ? ' live' : '') }, [
      el('td', {}, [
        el('div', { class: 'nm' }, [live ? el('span', { class: 'live-dot', title: 'Đang ở phòng này' }) : null, document.createTextNode(meeting.title)]),
        when ? el('div', { class: 'mt', text: when }) : null,
        el('div', { class: meeting.isOwner ? 'rl own' : 'rl inv', text: meeting.isOwner ? 'Chủ phòng' : 'Mời bởi ' + (meeting.createdByName || 'đồng nghiệp') }),
        meeting.allowGuests ? el('span', { class: 'tag', text: 'Có khách' }) : null,
        people
      ]),
      el('td', {}, links),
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

  // ---- người tổ chức (chính mình) + danh bạ để chọn người tham gia (tên + chức danh · phòng ban); lỗi thì để trống ----
  function loadPeople() {
    request('/api/auth/v1/me').then(function (me) {
      if (!me || typeof me !== 'object') return;
      F.organizer.value = me.displayName || me.email || '';
      S.me = String(me.userId || '').toLowerCase();
      return Promise.all([request('/api/platform/v1/people'), request('/api/platform/v1/people/organization').catch(function () { return null; })]).then(function (got) {
        var list = got[0] && Array.isArray(got[0].people) ? got[0].people : Array.isArray(got[0]) ? got[0] : [];
        var org = got[1] && Array.isArray(got[1].placements) && Array.isArray(got[1].units) ? got[1] : { placements: [], units: [] };
        var units = {}; org.units.forEach(function (u) { if (u && u.id) units[u.id] = u.name; });
        var where = {}; org.placements.forEach(function (p) { if (p && p.userId) where[String(p.userId).toLowerCase()] = p; });
        S.people = list.filter(function (p) { return p && p.id && String(p.id).toLowerCase() !== S.me; }).map(function (p) {
          var id = String(p.id).toLowerCase(), w = where[id];
          return { id: id, name: p.fullName || p.email || 'Người dùng', role: w ? [w.positionName, w.unitId ? units[w.unitId] : ''].filter(function (x) { return x && String(x).trim(); }).join(' · ') : '' };
        }).sort(function (a, b) { return collator.compare(a.name, b.name); });
        renderChosen();
      });
    }).catch(function () { /* chỉ để hiển thị */ });
  }
  function personOf(id) { return S.people.filter(function (p) { return p.id === id; })[0] || { id: id, name: 'Người dùng', role: '' }; }
  /** Người đã chọn: tên + chức danh · phòng ban, bỏ được từng người. */
  function renderChosen() {
    F.chosenBox.innerHTML = '';
    if (!S.chosen.length) { F.chosenBox.appendChild(el('div', { class: 'none', text: 'Chưa chọn ai' })); }
    else {
      F.chosenBox.appendChild(el('ul', { class: 'chosen', 'aria-label': 'Người tham gia' }, S.chosen.map(function (id) {
        var p = personOf(id);
        return el('li', {}, [
          el('div', { class: 'tx' }, [el('b', { text: p.name }), p.role ? el('small', { text: p.role }) : null]),
          el('button', { type: 'button', class: 'ico', title: 'Bỏ ' + p.name, 'aria-label': 'Bỏ ' + p.name, html: svg('x'), onclick: function () { S.chosen = S.chosen.filter(function (x) { return x !== id; }); renderChosen(); } })
        ]);
      })));
    }
    F.pickBtn.textContent = S.chosen.length ? 'Thêm/bớt (' + S.chosen.length + ')' : 'Chọn người';
    F.chosenBox.appendChild(F.pickBtn);
  }
  // Bảng chọn người: ô tìm (không dấu) + danh sách tích chọn; đóng khi bấm ra ngoài / Esc / "Xong".
  var pickerNode = null;
  function closePicker() { if (pickerNode) { pickerNode.remove(); pickerNode = null; } }
  function fold(text) { return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase(); }
  function openPicker() {
    if (pickerNode) { closePicker(); return; }
    var picked = S.chosen.slice();
    var search = el('input', { type: 'search', placeholder: 'Tìm người', 'aria-label': 'Tìm người' });
    var opts = el('div', { class: 'opts' });
    var count = el('span');
    function draw() {
      opts.innerHTML = '';
      var q = fold(search.value.trim());
      var shown = S.people.filter(function (p) { return !q || fold(p.name + ' ' + p.role).indexOf(q) >= 0; });
      if (!shown.length) opts.appendChild(el('div', { class: 'empty', text: S.people.length ? 'Không có ai khớp.' : 'Đang tải danh bạ…' }));
      shown.forEach(function (p) {
        var box = el('input', { type: 'checkbox' }); box.checked = picked.indexOf(p.id) >= 0;
        box.addEventListener('change', function () { picked = box.checked ? picked.concat([p.id]) : picked.filter(function (x) { return x !== p.id; }); count.textContent = 'Đã chọn ' + picked.length; });
        opts.appendChild(el('label', {}, [box, el('span', {}, [el('b', { text: p.name }), p.role ? el('small', { text: p.role }) : null])]));
      });
      count.textContent = 'Đã chọn ' + picked.length;
    }
    search.addEventListener('input', draw);
    pickerNode = el('div', { class: 'picker', role: 'dialog', 'aria-label': 'Chọn người tham gia' }, [search, opts,
      el('div', { class: 'ft' }, [count, el('button', { type: 'button', class: 'btn pri sm', text: 'Xong', onclick: function () { S.chosen = picked.slice(0, 200); closePicker(); renderChosen(); } })])]);
    document.body.appendChild(pickerNode);
    draw();
    var r = F.pickBtn.getBoundingClientRect(), h = pickerNode.offsetHeight, top = r.bottom + 4;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
    pickerNode.style.top = top + 'px';
    pickerNode.style.left = Math.max(8, Math.min(r.left, window.innerWidth - pickerNode.offsetWidth - 8)) + 'px';
    search.focus();
  }
  document.addEventListener('mousedown', function (ev) { if (pickerNode && !pickerNode.contains(ev.target) && ev.target !== F.pickBtn) closePicker(); });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') closePicker(); });

  // ---- thiết lập phòng SẮP tạo: tên + thời gian, khung đường dẫn (nút Tạo), ô khách. Tạo xong form tự xoá để tạo tiếp ngay. ----
  function clearForm() {
    F.title.value = ''; F.when.value = ''; F.end.value = ''; F.end.disabled = true; S.chosen = []; renderChosen(); F.desc.value = ''; F.desc.hidden = true; F.descBtn.hidden = false; F.guest.checked = false; F.error.textContent = '';
    F.count.textContent = '0/120';
  }
  /** Sao chép không báo (để gộp vào thông báo "Đã tạo"); trả về có chép được không. */
  function copyQuiet(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return false; });
    } catch (e) { /* WebView không cho */ }
    return Promise.resolve(false);
  }
  function create() {
    if (F.submit.disabled) return;
    var name = F.title.value.trim(); if (!name) { F.error.textContent = 'Nhập tên cuộc họp.'; F.title.focus(); return; }
    F.error.textContent = ''; F.submit.disabled = true; F.submit.textContent = 'Đang tạo…';
    var body = { title: name };
    if (F.when.value && !isNaN(Date.parse(F.when.value))) {
      var start = new Date(F.when.value);
      body.scheduledAt = start.toISOString();
      if (F.end.value) {
        var end = new Date(F.when.value.slice(0, 10) + 'T' + F.end.value);
        if (isNaN(end.getTime()) || end <= start) { F.error.textContent = 'Giờ kết thúc phải sau giờ bắt đầu.'; F.end.focus(); F.submit.disabled = false; F.submit.textContent = 'Tạo cuộc họp'; return; }
        body.endAt = end.toISOString();
      }
    }
    if (S.chosen.length) body.participantUserIds = S.chosen.slice();
    var invited = S.chosen.length;
    if (F.desc.value.trim()) body.description = F.desc.value.trim();
    if (F.guest.checked) body.allowGuests = true;
    api('', { method: 'POST', body: JSON.stringify(body) }).then(function (created) {
      var m = asMeeting(created); if (!m) throw { message: 'Máy chủ trả về dữ liệu cuộc họp không hợp lệ.' };
      // Phòng mới lên đầu danh sách (tô sáng), form trống để tạo tiếp; link tự sao chép nếu được.
      S.lastCreated = m.id; S.mine = [m].concat(S.mine.filter(function (x) { return x.id !== m.id; }));
      clearForm(); renderList(); F.title.focus();
      var who = invited ? ', đã mời ' + invited + ' người' : '';
      copyQuiet(m.url).then(function (ok) { toast(ok ? 'Đã tạo cuộc họp' + who + ' và sao chép link.' : 'Đã tạo cuộc họp' + who + '.'); });
    }).catch(function (e) { F.error.textContent = msg(e, 'Không tạo được cuộc họp.'); }).then(function () { F.submit.disabled = false; F.submit.textContent = 'Tạo cuộc họp'; });
  }

  // ---- dựng giao diện ----
  function applyWidth() { document.body.classList.toggle('narrow', window.innerWidth < NARROW); }
  function build() {
    document.documentElement.innerHTML = '<head><meta charset="utf-8"><title>Họp trực tuyến</title><style>' + CSS + '</style></head><body></body>';
    document.documentElement.lang = 'vi';
    F.organizer = el('input', { id: 'organizer', class: 'ro', readonly: true, tabindex: '-1' });
    var who = el('div', { class: 'f' }, [el('label', { for: 'organizer', text: 'Người tổ chức' }), F.organizer]);
    // Người tham gia: mỗi người hiện tên + chức danh/phòng ban (ô "Chức danh/Phòng ban" của mẫu là của người tham gia).
    F.pickBtn = el('button', { type: 'button', class: 'btn sm', style: 'align-self:flex-start', text: 'Chọn người', onclick: openPicker });
    F.chosenBox = el('div', { class: 'pbox' });
    var people = el('div', { class: 'f' }, [el('span', { class: 'lbl', text: 'Người tham gia' }), F.chosenBox]);

    F.title = el('input', { class: 't', maxlength: '120', placeholder: 'Ví dụ: Họp giao ban tuần', 'aria-label': 'Tên cuộc họp' });
    F.title.addEventListener('input', function () { F.count.textContent = F.title.value.length + '/120'; });
    F.title.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); create(); } });
    F.when = el('input', { class: 'w', type: 'datetime-local', 'aria-label': 'Thời gian bắt đầu', title: 'Thời gian bắt đầu (không bắt buộc)' });
    F.end = el('input', { class: 'e', type: 'time', 'aria-label': 'Giờ kết thúc', title: 'Giờ kết thúc', disabled: true });
    // Chọn giờ bắt đầu: gợi ý kết thúc sau 60 phút (cùng ngày) nếu chưa đặt hoặc không còn sau giờ bắt đầu.
    F.when.addEventListener('change', function () {
      F.end.disabled = !F.when.value;
      if (!F.when.value) { F.end.value = ''; return; }
      var startTime = F.when.value.slice(11, 16);
      if (!F.end.value || F.end.value <= startTime) {
        var mins = Math.min(Number(startTime.slice(0, 2)) * 60 + Number(startTime.slice(3, 5)) + 60, 23 * 60 + 55);
        F.end.value = (mins < 600 ? '0' : '') + Math.floor(mins / 60) + ':' + (mins % 60 < 10 ? '0' : '') + (mins % 60);
      }
    });
    F.count = el('span', { class: 'cnt', text: '0/120' });
    F.desc = el('textarea', { rows: '2', maxlength: '500', placeholder: 'Nội dung chính của cuộc họp', 'aria-label': 'Mô tả', hidden: true });
    F.descBtn = el('button', { type: 'button', class: 'add', text: '+ Thêm mô tả', onclick: function () { F.desc.hidden = false; F.descBtn.hidden = true; F.desc.focus(); } });
    F.error = el('p', { class: 'err', role: 'alert' });
    var naming = el('div', { class: 'f' }, [
      el('div', { class: 'lh' }, [el('span', { class: 'lbl', text: 'Tên cuộc họp và thời gian' }), F.count]),
      el('div', { class: 'two' }, [F.title, F.when, F.end]), F.descBtn, F.desc, F.error
    ]);

    F.link = el('input', { readonly: true, tabindex: '-1', placeholder: 'Có link sau khi tạo cuộc họp', 'aria-label': 'Link cuộc họp' });
    F.submit = el('button', { type: 'button', class: 'btn pri', text: 'Tạo cuộc họp', onclick: create });
    var linkBox = el('section', { class: 'box', 'aria-label': 'Đường dẫn phòng họp' }, [
      el('h2', { text: 'Đường dẫn phòng họp' }),
      el('div', { class: 'lrow' }, [el('div', { class: 'lnk' }, [F.link]), F.submit])
    ]);

    F.guest = el('input', { type: 'checkbox', id: 'newGuests' });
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
      el('div', { class: 'scroll' }, [who, people, naming, linkBox, guestRow, listSection])
    ]);
    roomBox = el('section', { id: 'room' });
    document.body.appendChild(side);
    document.body.appendChild(roomBox);
    window.addEventListener('resize', function () { applyWidth(); closeMenu(); });
    applyWidth(); renderChosen(); renderRoom();
  }
  function start() { build(); post({ type: 'ready' }); load(); loadPeople(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
