// Cửa sổ "Họp" của trợ lý: tạo cuộc họp bằng link và xem danh sách cuộc họp của tôi. Bấm "Vào họp" thì app mở CỬA SỔ HỌP RIÊNG (tin `meeting` cho app), cửa sổ này vẫn
// dùng được song song với chat. Dựng ngay trong WebView2 bằng script này nên KHÔNG phải sửa hay deploy lại web; dữ liệu lấy từ chính API của web
// (`/api/platform/v1/meetings`) bằng phiên của người dùng. App nạp địa chỉ cùng gốc ERP `/api/auth/v1/me?assistant=meetings` (JSON) rồi script thay trang.
(function () {
  'use strict';
  if (location.pathname !== '/api/auth/v1/me' || location.search.indexOf('assistant=meetings') < 0) return;
  var host = window.chrome && window.chrome.webview;
  function post(message) { try { if (host) host.postMessage(message); } catch (e) { /* cửa sổ đang đóng */ } }
  var ROOT = '/api/platform/v1/meetings';
  var CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,39}$/;
  var CSS = [
    ':root{--line:#e5e7eb;--text:#1b1f24;--sub:#4b5563;--mute:#6b7280;--accent:#d9ab00;--soft:#f7f8fa;--danger:#b91c1c}',
    '*{box-sizing:border-box}html,body{height:100%;margin:0}',
    'body{font:14px/1.4 "Be Vietnam Pro","Segoe UI",system-ui,sans-serif;color:var(--text);background:#fff;overflow:auto}',
    'button{font:inherit;color:inherit;cursor:pointer}svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}',
    '.wrap{max-width:760px;margin:0 auto;padding:20px 20px 40px}h1{margin:0 0 14px;font-size:20px}h2{margin:22px 0 10px;font-size:15px}',
    '.card{border:1px solid var(--line);border-radius:12px;padding:14px;background:#fff}.card.new{border-color:var(--accent);background:#fffbea}',
    'label{display:block;margin:0 0 10px;color:var(--sub);font-size:13px}input,textarea{display:block;width:100%;margin-top:4px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;color:var(--text)}',
    'input:focus,textarea:focus{outline:0;border-color:var(--accent)}.row{display:flex;gap:10px}.row>*{flex:1}',
    '.btn{display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 14px;border:1px solid var(--line);border-radius:8px;background:#fff;font-weight:600}.btn:hover:not(:disabled){background:var(--soft)}',
    '.btn.pri{border-color:var(--accent);background:#ffc90a}.btn.pri:hover:not(:disabled){background:#f2bd00}.btn:disabled{opacity:.5;cursor:default}',
    '.list{display:flex;flex-direction:column;gap:10px;margin:0;padding:0;list-style:none}.title{font-weight:700;font-size:15px}.meta{color:var(--mute);font-size:12px}.url{margin:6px 0;color:#1d4ed8;font-size:13px;word-break:break-all;user-select:text}',
    '.act{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}.err{margin:8px 0 0;color:var(--danger);white-space:pre-wrap}.empty{padding:22px;text-align:center;color:var(--mute)}',
    '.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);padding:8px 14px;border-radius:8px;background:#1f2937;color:#fff}.toast.bad{background:var(--danger)}'
  ].join('\n');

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
    return { id: String(v.id), code: String(v.code), title: String(v.title), scheduledAt: v.scheduledAt, createdBy: v.createdBy,
      url: typeof v.url === 'string' && v.url ? v.url : location.origin + '/meet/' + encodeURIComponent(v.code) };
  }
  function copy(text) {
    var done = function () { toast('Đã sao chép link.'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
    function fallback() {
      var area = el('textarea', { style: 'position:fixed;opacity:0' }); area.value = text; document.body.appendChild(area); area.select();
      try { document.execCommand('copy'); done(); } catch (e) { toast('Không sao chép được.', true); } area.remove();
    }
  }
  // Vào họp: app mở cửa sổ họp riêng (tin `meeting`), cửa sổ này giữ nguyên.
  function join(code) { post({ type: 'meeting', code: code }); }
  function codeFrom(text) {
    var raw = (text || '').trim(), m = /\/meet\/([^/?#\s]+)/.exec(raw);
    var code = m ? decodeURIComponent(m[1]) : raw;
    return CODE.test(code) ? code : null;
  }

  var S = { mine: [], created: null, loading: true, error: '' };
  var root, listBox, formError, submit;

  function card(meeting, isNew) {
    var node = el('li', { class: 'card' + (isNew ? ' new' : '') }, [
      el('div', { class: 'title', text: meeting.title }),
      meeting.scheduledAt ? el('div', { class: 'meta', text: 'Giờ dự kiến: ' + fmtTime(meeting.scheduledAt) }) : null,
      el('div', { class: 'url', text: meeting.url })
    ]);
    var act = el('div', { class: 'act' }, [
      el('button', { class: 'btn pri', text: 'Vào họp', onclick: function () { join(meeting.code); } }),
      el('button', { class: 'btn', text: 'Sao chép link', onclick: function () { copy(meeting.url); } })
    ]);
    var remove = el('button', { class: 'btn', text: 'Thu hồi', title: 'Thu hồi link: không ai vào được bằng link này nữa' });
    remove.addEventListener('click', function () {
      if (remove.getAttribute('data-sure') !== '1') { remove.setAttribute('data-sure', '1'); remove.textContent = 'Xác nhận thu hồi'; setTimeout(function () { remove.removeAttribute('data-sure'); remove.textContent = 'Thu hồi'; }, 4000); return; }
      api('/' + encodeURIComponent(meeting.id), { method: 'DELETE' }).then(function () {
        S.mine = S.mine.filter(function (m) { return m.id !== meeting.id; });
        if (S.created && S.created.id === meeting.id) S.created = null;
        renderList(); toast('Đã thu hồi link.');
      }).catch(function (e) { toast(msg(e, 'Không thu hồi được.'), true); });
    });
    act.appendChild(remove);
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
  function build() {
    document.documentElement.innerHTML = '<head><meta charset="utf-8"><title>Họp</title><style>' + CSS + '</style></head><body></body>';
    document.documentElement.lang = 'vi';
    root = document.body;
    var title = el('input', { maxlength: '120', placeholder: 'Ví dụ: Họp giao ban tuần' });
    var when = el('input', { type: 'datetime-local' });
    var desc = el('textarea', { rows: '2', maxlength: '500', placeholder: 'Không bắt buộc' });
    formError = el('p', { class: 'err' });
    submit = el('button', { class: 'btn pri', text: 'Tạo cuộc họp' });
    var form = el('form', { class: 'card' }, [
      el('label', { text: 'Tên cuộc họp (bắt buộc)' }, [title]),
      el('div', { class: 'row' }, [el('label', { text: 'Giờ dự kiến (không bắt buộc)' }, [when]), el('label', { text: 'Mô tả' }, [desc])]),
      formError, el('div', { class: 'act' }, [submit])
    ]);
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var name = title.value.trim(); if (!name) { formError.textContent = 'Nhập tên cuộc họp.'; return; }
      formError.textContent = ''; submit.disabled = true;
      var body = { title: name };
      if (when.value && !isNaN(Date.parse(when.value))) body.scheduledAt = new Date(when.value).toISOString();
      if (desc.value.trim()) body.description = desc.value.trim();
      api('', { method: 'POST', body: JSON.stringify(body) }).then(function (created) {
        var m = asMeeting(created); if (!m) throw { message: 'Máy chủ trả về dữ liệu cuộc họp không hợp lệ.' };
        S.created = m; S.mine = [m].concat(S.mine.filter(function (x) { return x.id !== m.id; }));
        title.value = ''; when.value = ''; desc.value = ''; renderList(); toast('Đã tạo cuộc họp.');
      }).catch(function (e) { formError.textContent = msg(e, 'Không tạo được cuộc họp.'); }).then(function () { submit.disabled = false; });
    });
    var codeInput = el('input', { placeholder: 'Dán link hoặc mã cuộc họp', 'aria-label': 'Link hoặc mã cuộc họp' });
    var joinForm = el('form', { class: 'row' }, [codeInput, el('button', { class: 'btn pri', text: 'Tham gia', style: 'flex:0 0 auto;margin-top:4px' })]);
    joinForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var code = codeFrom(codeInput.value);
      if (!code) { toast('Link hoặc mã cuộc họp không hợp lệ.', true); return; }
      join(code); codeInput.value = '';
    });
    listBox = el('div');
    root.appendChild(el('div', { class: 'wrap' }, [
      el('h1', { text: 'Họp bằng link' }), form,
      el('h2', { text: 'Tham gia cuộc họp' }), joinForm,
      el('h2', { text: 'Cuộc họp của tôi' }), listBox
    ]));
  }
  function start() { build(); post({ type: 'ready' }); load(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
