// Khu "Họp" của trợ lý: tạo cuộc họp bằng link, danh sách cuộc họp của tôi và PHÒNG HỌP ngay trong cùng không gian (bấm "Vào họp" thì phòng họp hiện ở vùng bên phải, không mở cửa sổ mới).
// Muốn họp ở cửa sổ riêng thì kéo icon Họp ra khỏi thanh điều hướng (cửa sổ tách ra dùng đúng giao diện này). Dựng ngay trong WebView2 bằng script này nên KHÔNG phải sửa hay
// deploy lại web; dữ liệu lấy từ chính API của web (`/api/platform/v1/meetings`) bằng phiên của người dùng, phòng họp là trang `/meet/<mã>` của web nhúng trong khung.
// App nạp địa chỉ cùng gốc ERP `/api/auth/v1/me?assistant=meetings` (JSON) rồi script thay trang.
(function () {
  'use strict';
  if (location.pathname !== '/api/auth/v1/me' || location.search.indexOf('assistant=meetings') < 0) return;
  var host = window.chrome && window.chrome.webview;
  function post(message) { try { if (host) host.postMessage(message); } catch (e) { /* cửa sổ đang đóng */ } }
  var ROOT = '/api/platform/v1/meetings';
  var CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,39}$/;
  var CSS = [
    ':root{--line:#e5e7eb;--text:#1b1f24;--sub:#4b5563;--mute:#6b7280;--accent:#d9ab00;--soft:#f7f8fa;--danger:#b91c1c;--live:#16a34a}',
    '*{box-sizing:border-box}html,body{height:100%;margin:0}',
    'body{display:flex;font:13px/1.35 "Be Vietnam Pro","Segoe UI",system-ui,sans-serif;color:var(--text);background:#fff;overflow:hidden}',
    'button{font:inherit;color:inherit;cursor:pointer}svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;flex:none}',
    // Hai vùng chiếm hết khung: danh sách (trái) + phòng họp (phải). Khung hẹp: chỉ một vùng, vào họp thì phòng họp chiếm cả khung.
    '#side{flex:0 0 340px;width:340px;min-width:280px;max-width:45%;display:flex;flex-direction:column;border-right:1px solid var(--line);background:#fff;min-height:0}',
    '#room{flex:1;min-width:0;display:flex;flex-direction:column;background:var(--soft)}',
    'body.narrow #side{flex:1;width:auto;max-width:none;border-right:0}body.narrow #room{display:none}body.narrow.in-room #side{display:none}body.narrow.in-room #room{display:flex}',
    '.head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line)}.head h1{flex:1;margin:0;font-size:15px}',
    '.scroll{flex:1;min-height:0;overflow:auto;padding:10px 12px 14px}',
    'form.new{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--line);border-radius:10px;background:var(--soft)}',
    'input,textarea{width:100%;padding:7px 9px;border:1px solid var(--line);border-radius:8px;font:inherit;color:var(--text);background:#fff}input:focus,textarea:focus{outline:0;border-color:var(--accent)}',
    '.two{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center}.two input{min-width:0;font-size:12px}.row{display:flex;gap:8px}.row>input{flex:1}',
    '.btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:32px;padding:0 12px;border:1px solid var(--line);border-radius:8px;background:#fff;font-weight:600;white-space:nowrap}.btn:hover:not(:disabled){background:var(--soft)}',
    '.btn.pri{border-color:var(--accent);background:#ffc90a}.btn.pri:hover:not(:disabled){background:#f2bd00}.btn.sm{height:28px;padding:0 9px;font-size:12px}.btn:disabled{opacity:.5;cursor:default}',
    'h2{margin:14px 0 8px;font-size:12px;color:var(--mute);text-transform:uppercase;letter-spacing:.4px}',
    '.list{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none}',
    '.card{padding:10px;border:1px solid var(--line);border-radius:10px;background:#fff}.card.new{border-color:var(--accent);background:#fffbea}.card.live{border-color:var(--live);box-shadow:0 0 0 1px var(--live) inset}',
    '.title{font-weight:700;font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.meta{color:var(--mute);font-size:12px;margin-top:2px}',
    '.act{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.err{margin:2px 0 0;color:var(--danger);white-space:pre-wrap;font-size:12px}.empty{padding:16px;text-align:center;color:var(--mute)}',
    'label.guest{display:flex;gap:8px;align-items:flex-start;padding:8px 9px;border:1px solid var(--line);border-radius:8px;background:#fff;cursor:pointer}label.guest input{width:auto;margin:2px 0 0;flex:none}label.guest strong{display:block;font-size:12.5px}label.guest small{display:block;color:var(--mute);font-size:11.5px;margin-top:1px}',
    '.lk{margin-top:8px}.lk .lbl{font-size:11.5px;font-weight:700;color:var(--sub)}.lk .lbl small{font-weight:400;color:var(--mute)}',
    '.lk .box{display:flex;gap:6px;align-items:center;margin-top:3px}.lk .url{flex:1;min-width:0;padding:5px 8px;border:1px dashed var(--line);border-radius:8px;background:var(--soft);font-size:11.5px;color:var(--sub);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;user-select:all}',
    '.lk.guestlk .url{border-color:#16a34a;background:#f0fdf4}',
    '.link{border:0;background:transparent;color:#1d4ed8;padding:0;font-size:12px;text-align:left}.link:hover{text-decoration:underline}',
    '.rhead{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--line);background:#fff}.rhead .t{flex:1;min-width:0;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.live-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--live);margin-right:6px}',
    '#frameBox{flex:1;min-height:0;position:relative;background:#0f172a}#frameBox iframe{position:absolute;inset:0;width:100%;height:100%;border:0}',
    '.ph{margin:auto;max-width:300px;padding:24px;text-align:center;color:var(--mute)}.ph svg{width:36px;height:36px;color:#9ca3af;margin-bottom:8px}',
    '.toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);padding:7px 13px;border-radius:8px;background:#1f2937;color:#fff;z-index:9}.toast.bad{background:var(--danger)}'
  ].join('\n');
  var ICON = {
    video: '<path d="m16 13 5.2 3.1a.5.5 0 0 0 .8-.4V8.3a.5.5 0 0 0-.8-.4L16 11"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
    back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>'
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
  function api(path, init, retried) {
    init = init || {};
    var method = (init.method || 'GET').toUpperCase(), headers = {};
    if (init.body) headers['content-type'] = 'application/json';
    if (method !== 'GET') headers['x-csrf-token'] = csrf();
    return fetch(ROOT + path, { method: method, credentials: 'include', cache: 'no-store', headers: headers, body: init.body }).then(function (response) {
      if (response.status === 401 && !retried) {
        return refreshSession().then(function (ok) {
          if (ok) return api(path, init, true);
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
    return { id: String(v.id), code: String(v.code), title: String(v.title), scheduledAt: v.scheduledAt,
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

  var S = { mine: [], created: null, loading: true, error: '', room: null };
  var listBox, formError, submit, roomBox, titleInput;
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
        el('div', { text: 'Chọn một cuộc họp rồi bấm “Vào họp” để họp ngay tại đây.', style: 'font-weight:600;color:var(--sub);margin-bottom:6px' }),
        el('div', { text: 'Muốn họp ở cửa sổ riêng: kéo icon Họp ra khỏi thanh bên trái.' })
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

  // ---- danh sách ----
  /** Một dòng link: nhãn, link (bấm chọn hết), nút sao chép. */
  function linkRow(label, note, url, done, guest) {
    return el('div', { class: 'lk' + (guest ? ' guestlk' : '') }, [
      el('div', { class: 'lbl' }, [document.createTextNode(label + ' '), el('small', { text: '(' + note + ')' })]),
      el('div', { class: 'box' }, [
        el('div', { class: 'url', text: url, title: url }),
        el('button', { class: 'btn sm', html: svg('copy') + '<span>Sao chép</span>', 'aria-label': 'Sao chép ' + label.toLowerCase(), onclick: function () { copy(url, done); } })
      ])
    ]);
  }
  function card(meeting, isNew) {
    var live = S.room && S.room.code === meeting.code;
    var node = el('li', { class: 'card' + (isNew ? ' new' : '') + (live ? ' live' : '') }, [
      el('div', { class: 'title', text: meeting.title, title: meeting.title }),
      meeting.scheduledAt ? el('div', { class: 'meta', text: 'Giờ dự kiến: ' + fmtTime(meeting.scheduledAt) }) : null
    ]);
    var act = el('div', { class: 'act' }, [
      el('button', { class: 'btn pri sm', text: live ? 'Đang ở phòng này' : 'Vào họp', disabled: !!live, onclick: function () { enterRoom(meeting.code, meeting.title); } })
    ]);
    var remove = el('button', { class: 'btn sm', text: 'Thu hồi', title: 'Thu hồi link: không ai vào được bằng link này nữa' });
    remove.addEventListener('click', function () {
      if (remove.getAttribute('data-sure') !== '1') { remove.setAttribute('data-sure', '1'); remove.textContent = 'Xác nhận?'; setTimeout(function () { remove.removeAttribute('data-sure'); remove.textContent = 'Thu hồi'; }, 4000); return; }
      api('/' + encodeURIComponent(meeting.id), { method: 'DELETE' }).then(function () {
        S.mine = S.mine.filter(function (m) { return m.id !== meeting.id; });
        if (S.created && S.created.id === meeting.id) S.created = null;
        if (S.room && S.room.code === meeting.code) leaveRoom();
        renderList(); toast('Đã thu hồi link.');
      }).catch(function (e) { toast(msg(e, 'Không thu hồi được.'), true); });
    });
    act.appendChild(remove);
    var toggle = el('input', { type: 'checkbox', id: 'guest-' + meeting.id });
    toggle.checked = meeting.allowGuests === true;
    toggle.addEventListener('change', function () {
      var want = toggle.checked; toggle.disabled = true;
      api('/' + encodeURIComponent(meeting.id), { method: 'PATCH', body: JSON.stringify({ allowGuests: want }) }).then(function (updated) {
        var m = asMeeting(updated);
        S.mine = S.mine.map(function (x) { return x.id === meeting.id ? (m ? Object.assign({}, x, { allowGuests: m.allowGuests, guestUrl: m.guestUrl }) : Object.assign({}, x, { allowGuests: want })) : x; });
        renderList();
        toast(want ? 'Đã cho khách tham gia. Gửi link khách để mời.' : 'Đã tắt cho khách: khách không vào thêm được nữa.');
      }).catch(function (e) { toggle.checked = !want; toggle.disabled = false; toast(msg(e, 'Không đổi được cài đặt khách.'), true); });
    });
    node.appendChild(el('label', { class: 'guest', for: 'guest-' + meeting.id, style: 'margin-top:8px' }, [toggle,
      el('span', {}, [el('strong', { text: 'Cho khách tham gia' }), el('small', { text: 'Người ngoài công ty vào bằng link riêng, không cần tài khoản.' })])]));
    node.appendChild(linkRow('Link nội bộ', 'nhân viên, đăng nhập ERP', meeting.url, 'Đã sao chép link nội bộ.', false));
    if (meeting.allowGuests && meeting.guestUrl) node.appendChild(linkRow('Link cho khách', 'người ngoài, không cần tài khoản', meeting.guestUrl, 'Đã sao chép link cho khách.', true));
    node.appendChild(act);
    return node;
  }
  function renderList() {
    listBox.innerHTML = '';
    if (S.loading) { listBox.appendChild(el('div', { class: 'empty', text: 'Đang tải…' })); return; }
    if (S.error) { listBox.appendChild(el('p', { class: 'err', text: S.error })); return; }
    if (!S.mine.length) { listBox.appendChild(el('div', { class: 'empty', text: 'Bạn chưa tạo cuộc họp nào.' })); return; }
    var ul = el('ul', { class: 'list' });
    S.mine.forEach(function (m) { ul.appendChild(card(m, S.created && S.created.id === m.id)); });
    listBox.appendChild(ul);
  }
  function load() {
    S.loading = true; S.error = ''; renderList();
    api('/mine').then(function (body) {
      var list = Array.isArray(body) ? body : (body && body.items);
      S.mine = (Array.isArray(list) ? list : []).map(asMeeting).filter(Boolean);
    }).catch(function (e) { S.error = msg(e, 'Không tải được danh sách cuộc họp.'); }).then(function () { S.loading = false; renderList(); });
  }

  // ---- dựng giao diện ----
  function applyWidth() { document.body.classList.toggle('narrow', window.innerWidth < NARROW); }
  function build() {
    document.documentElement.innerHTML = '<head><meta charset="utf-8"><title>Họp</title><style>' + CSS + '</style></head><body></body>';
    document.documentElement.lang = 'vi';
    titleInput = el('input', { maxlength: '120', placeholder: 'Tên cuộc họp mới (bắt buộc)', 'aria-label': 'Tên cuộc họp' });
    var when = el('input', { type: 'datetime-local', 'aria-label': 'Giờ dự kiến (không bắt buộc)', title: 'Giờ dự kiến (không bắt buộc)' });
    var desc = el('textarea', { rows: '2', maxlength: '500', placeholder: 'Mô tả (không bắt buộc)', hidden: true });
    var descBtn = el('button', { type: 'button', class: 'link', text: '+ Thêm mô tả', onclick: function () { desc.hidden = !desc.hidden; descBtn.textContent = desc.hidden ? '+ Thêm mô tả' : '− Bỏ mô tả'; if (!desc.hidden) desc.focus(); } });
    formError = el('p', { class: 'err' });
    submit = el('button', { class: 'btn pri', text: 'Tạo cuộc họp' });
    var guestBox = el('input', { type: 'checkbox', id: 'newGuests' });
    var guestLabel = el('label', { class: 'guest', for: 'newGuests' }, [guestBox,
      el('span', {}, [el('strong', { text: 'Cho khách tham gia' }), el('small', { text: 'Người ngoài công ty vào bằng link riêng, không cần tài khoản.' })])]);
    var form = el('form', { class: 'new' }, [titleInput, el('div', { class: 'two' }, [when, submit]), descBtn, desc, guestLabel, formError]);
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var name = titleInput.value.trim(); if (!name) { formError.textContent = 'Nhập tên cuộc họp.'; return; }
      formError.textContent = ''; submit.disabled = true;
      var body = { title: name };
      if (when.value && !isNaN(Date.parse(when.value))) body.scheduledAt = new Date(when.value).toISOString();
      if (desc.value.trim()) body.description = desc.value.trim();
      if (guestBox.checked) body.allowGuests = true;
      api('', { method: 'POST', body: JSON.stringify(body) }).then(function (created) {
        var m = asMeeting(created); if (!m) throw { message: 'Máy chủ trả về dữ liệu cuộc họp không hợp lệ.' };
        S.created = m; S.mine = [m].concat(S.mine.filter(function (x) { return x.id !== m.id; }));
        titleInput.value = ''; when.value = ''; guestBox.checked = false; desc.value = ''; desc.hidden = true; descBtn.textContent = '+ Thêm mô tả';
        renderList(); toast('Đã tạo cuộc họp.');
      }).catch(function (e) { formError.textContent = msg(e, 'Không tạo được cuộc họp.'); }).then(function () { submit.disabled = false; });
    });
    var codeInput = el('input', { placeholder: 'Dán link hoặc mã để tham gia', 'aria-label': 'Link hoặc mã cuộc họp' });
    var joinForm = el('form', { class: 'row' }, [codeInput, el('button', { class: 'btn', text: 'Tham gia' })]);
    joinForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var code = codeFrom(codeInput.value);
      if (!code) { toast('Link hoặc mã cuộc họp không hợp lệ.', true); return; }
      codeInput.value = ''; enterRoom(code, 'Cuộc họp ' + code);
    });
    listBox = el('div');
    var side = el('section', { id: 'side' }, [
      el('div', { class: 'head' }, [el('span', { html: svg('video') }), el('h1', { text: 'Họp bằng link' })]),
      el('div', { class: 'scroll' }, [form, el('h2', { text: 'Tham gia' }), joinForm, el('h2', { text: 'Cuộc họp của tôi' }), listBox])
    ]);
    roomBox = el('section', { id: 'room' });
    document.body.appendChild(side);
    document.body.appendChild(roomBox);
    window.addEventListener('resize', applyWidth);
    applyWidth(); renderRoom();
  }
  function start() { build(); post({ type: 'ready' }); load(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
