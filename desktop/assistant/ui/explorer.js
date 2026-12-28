// Cửa sổ "Tài liệu" của trợ lý: Kho NAS dạng File Explorer của Windows (cây thư mục, thanh đường dẫn, danh sách chi tiết, thanh lệnh), dựng ngay trong
// WebView2 bằng script này nên KHÔNG phải sửa hay deploy lại web. App nạp một địa chỉ cùng gốc ERP (`/api/auth/v1/me?assistant=explorer`, trả JSON) rồi script
// thay nội dung trang bằng giao diện dưới đây; mọi dữ liệu lấy từ CHÍNH API của web (`/api/shared/v1/nas/...`) bằng phiên đăng nhập của người dùng,
// nên quyền (thư mục chia sẻ theo tài khoản NAS, ghi, xoá, tải về) do máy chủ kiểm y như trên web. Chỉ ES5, không phụ thuộc thư viện.
(function () {
  'use strict';
  if (location.pathname !== '/api/auth/v1/me' || location.search.indexOf('assistant=explorer') < 0) return;
  var host = window.chrome && window.chrome.webview;
  function post(message) { try { if (host) host.postMessage(message); } catch (e) { /* cửa sổ đang đóng */ } }

  var API = '/api/shared/v1';
  var MIN_SEARCH = 2;
  var PREVIEWABLE = /\.(pdf|jpe?g|png|gif|webp)$/i;
  var CSS = [
    ':root{--bg:#fff;--soft:#f7f8fa;--hover:#eef1f5;--line:#e5e7eb;--text:#1b1f24;--sub:#4b5563;--mute:#6b7280;--sel:#dbeafe;--selline:#93c5fd;--accent:#d9ab00;--folder:#e3a800;--danger:#b91c1c}',
    '*{box-sizing:border-box}html,body{height:100%;margin:0}',
    'body{display:flex;flex-direction:column;font:13px/1.35 "Be Vietnam Pro","Segoe UI",system-ui,sans-serif;color:var(--text);background:var(--bg);overflow:hidden;user-select:none}',
    'button{font:inherit;color:inherit;cursor:pointer}svg{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}',
    '.bar{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--line)}',
    '.ib{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border:0;border-radius:6px;background:transparent;color:var(--sub)}',
    '.ib:hover:not(:disabled){background:var(--hover);color:var(--text)}.ib:disabled{opacity:.35;cursor:default}',
    '.addr{flex:1;min-width:0;display:flex;align-items:center;height:30px;padding:0 6px;border:1px solid var(--line);border-radius:6px;background:var(--soft);overflow:hidden;white-space:nowrap}',
    '.addr svg{color:var(--folder);fill:#ffc90a55;margin:0 4px}.addr .sep{color:#9ca3af;padding:0 1px}',
    '.addr button{max-width:240px;overflow:hidden;text-overflow:ellipsis;padding:2px 6px;border:0;border-radius:4px;background:transparent}.addr button:hover{background:var(--hover)}',
    '.search{display:flex;align-items:center;gap:6px;width:230px;height:30px;padding:0 8px;border:1px solid var(--line);border-radius:6px;color:var(--mute)}',
    '.search:focus-within{border-color:var(--accent)}.search input{flex:1;min-width:0;border:0;outline:0;background:transparent;font:inherit;color:var(--text);user-select:text}',
    '.cmd{display:flex;align-items:center;gap:2px;min-height:38px;padding:3px 8px;overflow-x:auto;border-bottom:1px solid var(--line);background:var(--soft)}',
    '.cmd button{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border:0;border-radius:6px;background:transparent;white-space:nowrap}',
    '.cmd button:hover:not(:disabled){background:var(--hover)}.cmd button:disabled{opacity:.4;cursor:default}.cmd .vsep{width:1px;height:20px;margin:0 6px;background:var(--line)}',
    '.body{flex:1;display:flex;min-height:0}',
    '.tree{flex:0 0 250px;width:250px;min-width:150px;max-width:50%;overflow:auto;padding:6px 4px;border-right:1px solid var(--line);resize:horizontal}',
    '.tree .title{display:flex;align-items:center;gap:6px;padding:4px 8px 6px;color:var(--mute);font-size:12px;font-weight:600}',
    '.tr{display:flex;align-items:center;height:26px;border-radius:6px;cursor:default}.tr:hover{background:var(--hover)}.tr.cur{background:var(--sel)}',
    '.tr .tg{flex:0 0 18px;display:inline-flex;align-items:center;justify-content:center;height:26px;border:0;background:transparent;color:var(--mute)}.tr .tg svg{width:13px;height:13px}',
    '.tr .lb{flex:1;min-width:0;display:flex;align-items:center;gap:6px;height:26px;padding:0 6px 0 2px;border:0;background:transparent;text-align:left}',
    '.tr .lb span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tr svg.fd{color:var(--folder);fill:#ffc90a88}',
    '.hint{padding:3px 8px;color:#9ca3af;font-size:12px}',
    '.list{flex:1;min-width:0;display:flex;flex-direction:column}.list.drop{outline:2px dashed var(--accent);outline-offset:-4px}',
    '.note{padding:6px 12px;color:var(--sub);border-bottom:1px solid var(--line)}.err{padding:8px 12px;color:var(--danger)}',
    '.scroll{flex:1;min-height:0;overflow:auto;outline:0}',
    'table{width:100%;border-collapse:collapse;table-layout:fixed}',
    'th{position:sticky;top:0;z-index:1;padding:6px 12px;border-bottom:1px solid var(--line);background:var(--bg);color:var(--mute);font-weight:500;text-align:left;cursor:pointer;white-space:nowrap}',
    'th:hover{background:var(--hover)}th.n,td.n{text-align:right}',
    'td{padding:4px 12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--sub)}',
    'tr.row:hover{background:var(--hover)}tr.row.sel{background:var(--sel);outline:1px solid var(--selline);outline-offset:-1px}tr.row.over td{background:#ffc90a44}',
    '.nm{display:inline-flex;align-items:center;gap:8px;max-width:100%;color:var(--text)}.nm span{overflow:hidden;text-overflow:ellipsis}.nm svg.fd{color:var(--folder);fill:#ffc90a88}',
    'tr.row.cut{opacity:.5}',
    '.empty{padding:28px 12px;text-align:center;color:var(--mute);white-space:normal}',
    '.status{display:flex;gap:18px;padding:4px 12px;border-top:1px solid var(--line);background:var(--soft);color:var(--mute);font-size:12px}',
    '.full{margin:auto;max-width:420px;padding:24px;text-align:center;color:var(--sub);white-space:normal}',
    '.menu{position:fixed;z-index:20;min-width:170px;padding:4px;border:1px solid var(--line);border-radius:8px;background:#fff;box-shadow:0 8px 24px #0002}',
    '.menu button{display:flex;width:100%;align-items:center;gap:8px;padding:6px 10px;border:0;border-radius:5px;background:transparent;text-align:left}.menu button:hover{background:var(--hover)}.menu hr{border:0;border-top:1px solid var(--line);margin:4px 0}',
    '.ov{position:fixed;inset:0;z-index:30;display:flex;align-items:center;justify-content:center;background:#0006}',
    '.dlg{width:min(380px,92vw);padding:16px;border-radius:10px;background:#fff;box-shadow:0 12px 40px #0004;user-select:text}.dlg h3{margin:0 0 10px;font-size:15px}',
    '.dlg input{width:100%;height:34px;padding:0 10px;border:1px solid var(--line);border-radius:6px;font:inherit}.dlg input:focus{outline:0;border-color:var(--accent)}',
    '.dlg .ft{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}.dlg .ft button{height:32px;padding:0 14px;border:1px solid var(--line);border-radius:6px;background:#fff}.dlg .ft .pri{border-color:var(--accent);background:#ffc90a;font-weight:600}',
    '.pv{width:min(1100px,94vw);height:90vh;display:flex;flex-direction:column;border-radius:10px;background:#fff;overflow:hidden}.pv header{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--line)}',
    '.pv h3{flex:1;margin:0;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pv .pb{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;background:#f3f4f6}.pv iframe,.pv img{width:100%;height:100%;border:0;object-fit:contain}',
    '.toast{position:fixed;left:50%;bottom:34px;transform:translateX(-50%);z-index:40;max-width:80vw;padding:8px 14px;border-radius:8px;background:#1f2937;color:#fff}.toast.bad{background:var(--danger)}'
  ].join('\n');

  var ICON = {
    back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>', fwd: '<path d="m12 5 7 7-7 7"/><path d="M5 12h14"/>', up: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>', folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>', search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>', upload: '<path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M5 20h14"/>', download: '<path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/>',
    open: '<path d="M6 14l1.5-2.9A2 2 0 0 1 9.2 10H20a1 1 0 0 1 .9 1.4l-2.4 5A2 2 0 0 1 16.7 17H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4l2 3h6"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>', trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>',
    chevR: '<path d="m9 18 6-6-6-6"/>', chevD: '<path d="m6 9 6 6 6-6"/>', drive: '<rect x="2" y="12" width="20" height="8" rx="2"/><path d="M6 16h.01M10 16h.01"/><path d="M5 12l2-7h10l2 7"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>', cut: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/>', paste: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>'
  };
  function svg(name, cls) { return '<svg viewBox="0 0 24 24"' + (cls ? ' class="' + cls + '"' : '') + ' aria-hidden="true">' + ICON[name] + '</svg>'; }

  // ---- tiện ích ----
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
    var raw = m.slice(8);
    try { return decodeURIComponent(raw); } catch (e) { return raw; }
  }
  function parentOf(p) { return p.split('/').slice(0, -1).join('/'); }
  function ext(name) { return name.indexOf('.') >= 0 ? name.split('.').pop().toLowerCase() : ''; }
  function typeOf(e) { if (e.isDir) return 'Thư mục'; var x = ext(e.name); return x ? 'Tệp ' + x.toUpperCase() : 'Tệp'; }
  function fmtBytes(n) {
    if (n == null) return '';
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0, v = n;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (i === 0 ? String(v) : v.toFixed(v >= 100 ? 0 : 1).replace('.', ',')) + ' ' + u[i];
  }
  function fmtDate(iso) {
    if (!iso) return '';
    try { return new Date(iso).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' }); } catch (e) { return ''; }
  }
  var refreshing = null;
  function refreshSession() {
    refreshing = refreshing || fetch('/api/auth/v1/refresh', { method: 'POST', credentials: 'include', headers: { 'x-csrf-token': csrf() } })
      .then(function (r) { return r.ok; }, function () { return false; })
      .then(function (ok) { refreshing = null; return ok; });
    return refreshing;
  }
  // Gọi API của web: gắn CSRF khi ghi; hết phiên thì làm mới một lần, vẫn không được thì báo app (app đăng nhập lại rồi nạp lại cửa sổ).
  function api(path, init, retried) {
    init = init || {};
    var method = (init.method || 'GET').toUpperCase();
    var headers = { 'content-type': 'application/json' };
    if (method !== 'GET') headers['x-csrf-token'] = csrf();
    return fetch(API + path, { method: method, credentials: 'include', cache: 'no-store', headers: headers, body: init.body, signal: init.signal }).then(function (response) {
      if (response.status === 401 && !retried) {
        return refreshSession().then(function (ok) {
          if (ok) return api(path, init, true);
          post({ type: 'session-expired' });
          throw { message: 'Phiên đăng nhập đã hết, đang đăng nhập lại…' };
        });
      }
      if (response.status === 204) return undefined;
      return response.json().catch(function () { return {}; }).then(function (body) {
        if (!response.ok) throw body && body.message ? body : { message: 'Lỗi ' + response.status };
        return body;
      });
    });
  }
  function msg(e, fallback) { return (e && typeof e.message === 'string' && e.message) || fallback; }
  var toastTimer = 0;
  function toast(text, bad) {
    var old = document.querySelector('.toast'); if (old) old.remove();
    var t = el('div', { class: 'toast' + (bad ? ' bad' : ''), text: text }); document.body.appendChild(t);
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.remove(); }, 3500);
  }

  // ---- liên kết Kho NAS ----
  // Liên kết nội bộ, đọc được, dán vào chat / công việc: người nhận bấm là tới đúng tệp, thư mục nếu có quyền trong thư mục chia sẻ đó (máy chủ kiểm).
  // Khớp `buildNasLink` của web (`@enterprise-platform/contracts-shared`).
  function encPart(v) { return encodeURIComponent(v).replace(/[!'()*]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); }); }
  function nasLink(shareName, path) {
    return location.origin + '/modules/shared/nas?share=' + encPart(shareName) + (path ? '&path=' + path.split('/').map(encPart).join('/') : '');
  }
  function copyText(text) {
    var legacy = function () {
      try {
        var area = document.createElement('textarea'); area.value = text; area.setAttribute('readonly', ''); area.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(area); area.select(); var done = document.execCommand('copy'); area.remove(); return done;
      } catch (e) { return false; }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return legacy(); });
    return Promise.resolve(legacy());
  }
  // Mục đang chọn, không chọn gì thì thư mục đang mở.
  function copyLink(entry) {
    if (!S.share) return;
    copyText(nasLink(S.share.name, entry ? entry.path : S.path)).then(function (ok) { toast(ok ? 'Đã sao chép liên kết' : 'Không sao chép được liên kết.', !ok); });
  }

  // ---- trạng thái ----
  var S = {
    overview: null, caps: { download: false }, share: null, path: '', listing: null, entries: [], loading: false, error: '',
    selected: '', back: [], fwd: [], query: '', searchAll: false, found: null, searching: false, searchError: '',
    sort: { key: 'name', dir: 1 }, kids: {}, open: {}, progress: '', clip: null, reveal: '', revealPages: 0
  };
  var root, searchTimer = 0, searchCtl = null;

  function key(share, path) { return share + '\u0000' + path; }
  var inSearch = function () { return S.query.trim().replace(/\s+/g, ' ').length >= MIN_SEARCH; };
  function visibleEntries() {
    var list = (inSearch() ? (S.found ? S.found.entries : []) : S.entries).slice();
    var k = S.sort.key, d = S.sort.dir;
    list.sort(function (a, b) {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      var r = 0;
      if (k === 'name') r = a.name.localeCompare(b.name, 'vi', { numeric: true });
      else if (k === 'date') r = String(a.modifiedAt || '').localeCompare(String(b.modifiedAt || ''));
      else if (k === 'type') r = typeOf(a).localeCompare(typeOf(b), 'vi') || a.name.localeCompare(b.name, 'vi');
      else if (k === 'size') r = (a.sizeBytes || 0) - (b.sizeBytes || 0);
      return r * d;
    });
    return list;
  }
  function selectedEntry() { return visibleEntries().filter(function (e) { return e.path === S.selected; })[0] || null; }

  // ---- tải dữ liệu ----
  function share() { return encodeURIComponent(S.share.name); }
  function load(offset) {
    var target = S.share, folder = S.path;
    S.loading = true; S.error = ''; render();
    return api('/nas/shares/' + encodeURIComponent(target.name) + '/entries?' + new URLSearchParams({ path: folder, offset: String(offset || 0) }).toString()).then(function (next) {
      if (S.share !== target || S.path !== folder) return;
      if (offset > 0 && S.listing) { next.entries = S.listing.entries.concat(next.entries); }
      S.listing = next; S.entries = next.entries;
      // Cây thư mục: thư mục con vừa đọc cũng là dữ liệu nhánh của chính nó.
      S.kids[key(target.name, folder)] = next.entries.filter(function (e) { return e.isDir; }).sort(function (a, b) { return a.name.localeCompare(b.name, 'vi'); });
    }).catch(function (e) {
      if (S.share !== target || S.path !== folder) return;
      S.error = msg(e, 'Không đọc được thư mục trên NAS.'); if (!offset) { S.listing = null; S.entries = []; }
    }).then(function () { S.loading = false; render(); revealMore(); });
  }
  function loadKids(shareName, folder, force) {
    var k = key(shareName, folder);
    if (!force && S.kids[k]) return;
    S.kids[k] = S.kids[k] || null;
    api('/nas/shares/' + encodeURIComponent(shareName) + '/entries?' + new URLSearchParams({ path: folder, offset: '0' }).toString()).then(function (l) {
      S.kids[k] = l.entries.filter(function (e) { return e.isDir; }).sort(function (a, b) { return a.name.localeCompare(b.name, 'vi'); });
      renderTree();
    }).catch(function () { S.kids[k] = undefined; renderTree(); });
  }
  function expandAncestors() {
    if (!S.share) return;
    var parts = S.path ? S.path.split('/') : [], chain = [''];
    for (var i = 0; i < parts.length - 1; i++) chain.push(parts.slice(0, i + 1).join('/'));
    chain.forEach(function (f) { S.open[key(S.share.name, f)] = true; loadKids(S.share.name, f); });
  }

  // ---- điều hướng ----
  function go(target, folder, noHistory) {
    if (S.share && !noHistory && !(S.share.name === target.name && S.path === folder)) { S.back.push({ share: S.share, path: S.path }); if (S.back.length > 50) S.back.shift(); S.fwd = []; }
    S.share = target; S.path = folder; S.selected = ''; S.query = ''; S.searchAll = false; S.found = null; S.listing = null; S.entries = [];
    expandAncestors(); load(0);
  }
  function goBack() { var p = S.back.pop(); if (!p) return; S.fwd.push({ share: S.share, path: S.path }); go(p.share, p.path, true); }
  function goFwd() { var p = S.fwd.pop(); if (!p) return; S.back.push({ share: S.share, path: S.path }); go(p.share, p.path, true); }
  function goUp() { if (S.path) go(S.share, parentOf(S.path)); }
  function refresh() { if (S.share) { loadKids(S.share.name, S.path, true); load(0); } }

  // ---- tìm ----
  function onQuery(value) {
    S.query = value; S.found = null; S.searchError = ''; clearTimeout(searchTimer); if (searchCtl) searchCtl.abort();
    if (!inSearch()) { S.searching = false; render(); return; }
    S.searching = true; render();
    searchTimer = setTimeout(function () {
      searchCtl = window.AbortController ? new AbortController() : null;
      var term = S.query.trim().replace(/\s+/g, ' '), where = S.searchAll ? '' : S.path;
      api('/nas/shares/' + encodeURIComponent(S.share.name) + '/search?' + new URLSearchParams({ path: where, q: term }).toString(), { signal: searchCtl && searchCtl.signal })
        .then(function (r) { S.found = r; S.searching = false; render(); })
        .catch(function (e) { if (e && e.name === 'AbortError') return; S.searchError = msg(e, 'Không tìm được trên NAS.'); S.searching = false; render(); });
    }, 450);
  }

  // ---- thao tác ----
  function download(entry, mode) {
    return api('/nas/shares/' + share() + '/download?' + new URLSearchParams({ path: entry.path, mode: mode || 'download' }).toString());
  }
  function saveFile(entry) {
    download(entry, 'download').then(function (t) {
      var a = document.createElement('a'); a.href = t.downloadUrl; a.download = t.fileName || entry.name; a.rel = 'noopener'; a.style.display = 'none';
      document.body.appendChild(a); a.click(); setTimeout(function () { a.remove(); }, 0);
    }).catch(function (e) { toast(msg(e, 'Không tải được tệp.'), true); });
  }
  function openEntry(entry) {
    if (entry.isDir) { go(S.share, entry.path); return; }
    if (PREVIEWABLE.test(entry.name)) {
      download(entry, 'preview').then(function (t) {
        // Khung xem tệp chung của trợ lý (`file-viewer.js`, bytes → `blob:` đúng loại, như hộp xem trước của web); thiếu thì khung cũ.
        if (window.__svnViewFile) window.__svnViewFile(t.downloadUrl, { name: entry.name, canDownload: S.caps.download, onDownload: function () { saveFile(entry); } });
        else showPreview(entry, t);
      }).catch(function (e) { toast(msg(e, 'Không mở được tệp.'), true); });
    } else if (S.caps.download) saveFile(entry);
    else toast('Bạn không có quyền tải tệp này về máy.', true);
  }
  function showPreview(entry, ticket) {
    var image = String(ticket.contentType || '').indexOf('image/') === 0;
    var close = function () { ov.remove(); };
    var head = el('header', null, [el('h3', { text: entry.name, title: entry.name })]);
    if (S.caps.download) head.appendChild(el('button', { class: 'ib', title: 'Tải về', html: svg('download'), onclick: function () { saveFile(entry); } }));
    head.appendChild(el('button', { class: 'ib', title: 'Đóng', html: svg('x'), onclick: close }));
    var body = el('div', { class: 'pb' }, [image ? el('img', { src: ticket.downloadUrl, alt: entry.name }) : el('iframe', { src: ticket.downloadUrl, title: entry.name })]);
    var ov = el('div', { class: 'ov', onmousedown: function (ev) { if (ev.target === ov) close(); } }, [el('div', { class: 'pv' }, [head, body])]);
    document.body.appendChild(ov);
  }
  function askName(title, initial, ok) {
    var input = el('input', { value: initial || '', maxlength: '255', spellcheck: 'false' });
    var err = el('p', { class: 'err', style: 'padding:6px 0 0' });
    var close = function () { ov.remove(); };
    var submit = function () {
      var name = input.value.trim(); if (!name) return;
      ok(name).then(close, function (e) { err.textContent = msg(e, 'Không lưu được.'); });
    };
    var ov = el('div', { class: 'ov', onmousedown: function (ev) { if (ev.target === ov) close(); } }, [el('div', { class: 'dlg' }, [
      el('h3', { text: title }), input, err,
      el('div', { class: 'ft' }, [el('button', { text: 'Huỷ', onclick: close }), el('button', { class: 'pri', text: 'Lưu', onclick: submit })])
    ])]);
    input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') submit(); else if (ev.key === 'Escape') close(); });
    document.body.appendChild(ov); input.focus(); input.select();
  }
  function newFolder() {
    askName('Thư mục mới', 'Thư mục mới', function (name) {
      return api('/nas/shares/' + share() + '/folders', { method: 'POST', body: JSON.stringify({ path: S.path, name: name }) }).then(refresh);
    });
  }
  function rename(entry) {
    askName('Đổi tên', entry.name, function (name) {
      return api('/nas/shares/' + share() + '/rename', { method: 'POST', body: JSON.stringify({ path: entry.path, name: name }) }).then(refresh);
    });
  }
  function remove(entry) {
    var close = function () { ov.remove(); };
    var ov = el('div', { class: 'ov', onmousedown: function (ev) { if (ev.target === ov) close(); } }, [el('div', { class: 'dlg' }, [
      el('h3', { text: 'Xoá ' + (entry.isDir ? 'thư mục' : 'tệp') + ' “' + entry.name + '”?' }),
      el('p', { text: 'Thư mục chia sẻ bật Thùng rác thì vẫn khôi phục được trên NAS.', style: 'margin:0;color:#6b7280' }),
      el('div', { class: 'ft' }, [el('button', { text: 'Huỷ', onclick: close }), el('button', { class: 'pri', text: 'Xoá', onclick: function () {
        close();
        api('/nas/shares/' + share() + '/delete', { method: 'POST', body: JSON.stringify({ path: entry.path }) })
          .then(function () { toast('Đã xoá ' + entry.name + '.'); S.selected = ''; refresh(); }).catch(function (e) { toast(msg(e, 'Không xoá được.'), true); });
      } })])
    ])]);
    document.body.appendChild(ov);
  }
  // Tải lên: tệp và thư mục (kéo thả hoặc chọn); thư mục con tạo trước (bỏ qua nếu đã có), tệp trùng tên bị bỏ qua như trên web.
  function uploadJobs(jobs, folders) {
    var target = S.share, base = S.path;
    if (!jobs.length && !folders.length) return;
    var done = 0, existing = 0, failed = [];
    var chain = Promise.resolve();
    folders.forEach(function (f) {
      chain = chain.then(function () {
        return api('/nas/shares/' + encodeURIComponent(target.name) + '/folders', { method: 'POST', body: JSON.stringify({ path: parentOf(f), name: f.split('/').pop() }) })
          .catch(function (e) { if (!(e && e.code === 'NAS_CONFLICT')) failed.push(f + ': ' + msg(e, 'không tạo được')); });
      });
    });
    var queue = jobs.slice();
    function report() { S.progress = 'Đang tải lên ' + done + '/' + jobs.length + ' tệp…'; renderNote(); }
    function worker() {
      var job = queue.shift(); if (!job) return Promise.resolve();
      return api('/nas/shares/' + encodeURIComponent(target.name) + '/uploads', { method: 'POST', body: JSON.stringify({ path: job.folder, fileName: job.name, sizeBytes: job.file.size }) })
        .then(function (ticket) { return fetch(ticket.uploadUrl, { method: 'PUT', body: job.file, headers: { 'content-type': 'application/octet-stream' } }).then(function (r) {
          if (!r.ok) return r.json().catch(function () { return {}; }).then(function (b) { throw { code: b.code, message: b.message || 'Tải lên thất bại (' + r.status + ')' }; });
        }); })
        .catch(function (e) { if (e && e.code === 'NAS_CONFLICT') existing++; else failed.push(job.name + ': ' + msg(e, 'không tải lên được')); })
        .then(function () { done++; report(); return worker(); });
    }
    chain.then(function () { report(); var n = Math.min(3, jobs.length), ws = []; for (var i = 0; i < n; i++) ws.push(worker()); return Promise.all(ws); }).then(function () {
      S.progress = ''; var ok = jobs.length - existing - failed.length;
      if (ok > 0) toast('Đã tải lên ' + ok + ' tệp.'); if (existing > 0) toast(existing + ' tệp đã có cùng tên, bỏ qua.'); if (failed.length) toast(failed.length + ' mục lỗi. ' + failed[0], true);
      if (S.share === target && S.path === base) refresh(); else render();
    });
  }
  function jobsFromFiles(files, folder) {
    var jobs = [];
    Array.prototype.forEach.call(files, function (f) {
      var rel = f.webkitRelativePath || f.name, parts = rel.split('/'), name = parts.pop();
      jobs.push({ file: f, name: name, folder: parts.length ? (folder ? folder + '/' : '') + parts.join('/') : folder, rel: parts });
    });
    return jobs;
  }
  function foldersOf(jobs, base) {
    var set = {};
    jobs.forEach(function (j) { var acc = base; j.rel.forEach(function (seg) { acc = acc ? acc + '/' + seg : seg; set[acc] = true; }); });
    return Object.keys(set).sort(function (a, b) { return a.split('/').length - b.split('/').length; });
  }
  function pickFiles(directory) {
    var input = el('input', { type: 'file', multiple: true, style: 'display:none' });
    if (directory) input.setAttribute('webkitdirectory', '');
    input.addEventListener('change', function () { var jobs = jobsFromFiles(input.files, S.path); uploadJobs(jobs, foldersOf(jobs, S.path)); input.remove(); });
    document.body.appendChild(input); input.click();
  }
  // Kéo thả từ máy: đọc cả thư mục (webkitGetAsEntry) ngay trong sự kiện thả.
  function readDrop(dt) {
    var items = dt.items ? Array.prototype.slice.call(dt.items) : [], entries = items.map(function (i) { return i.webkitGetAsEntry && i.webkitGetAsEntry(); }).filter(Boolean);
    if (!entries.length) return Promise.resolve(jobsFromFiles(dt.files, S.path));
    var out = [];
    function walk(entry, prefix) {
      if (entry.isFile) return new Promise(function (res) { entry.file(function (f) { out.push({ file: f, name: entry.name, rel: prefix }); res(); }, res); });
      return new Promise(function (res) {
        var reader = entry.createReader(), all = [];
        (function more() { reader.readEntries(function (batch) {
          if (!batch.length) { Promise.all(all.map(function (c) { return walk(c, prefix.concat([entry.name])); })).then(res); return; }
          all = all.concat(Array.prototype.slice.call(batch)); more();
        }, res); })();
      });
    }
    return Promise.all(entries.map(function (e) { return walk(e, []); })).then(function () {
      return out.map(function (j) { j.folder = j.rel.length ? (S.path ? S.path + '/' : '') + j.rel.join('/') : S.path; return j; });
    });
  }

  // ---- sao chép / cắt / dán (trong Kho NAS) ----
  // Cắt + Dán = API di chuyển có sẵn (cùng thư mục chia sẻ). Sao chép + Dán: máy chủ không có lệnh sao chép nên app tải từng tệp về rồi tải lên lại (thư mục thì đệ quy).
  function setClip(mode, entry) {
    if (!entry) return;
    S.clip = { mode: mode, share: S.share, paths: [entry.path], names: [entry.name], isDir: [entry.isDir] };
    toast((mode === 'cut' ? 'Đã cắt ' : 'Đã sao chép ') + entry.name + '. Mở thư mục đích rồi bấm Dán (Ctrl+V).');
    render();
  }
  function splitName(name) { var i = name.lastIndexOf('.'); return i > 0 ? [name.slice(0, i), name.slice(i)] : [name, '']; }
  function copyName(name, attempt) { var p = splitName(name); return p[0] + ' - Bản sao' + (attempt > 1 ? ' (' + attempt + ')' : '') + p[1]; }
  function listAll(shareName, folder) {
    var all = [];
    function page(offset) {
      return api('/nas/shares/' + encodeURIComponent(shareName) + '/entries?' + new URLSearchParams({ path: folder, offset: String(offset) }).toString()).then(function (l) {
        all = all.concat(l.entries);
        return l.entries.length && all.length < l.total ? page(all.length) : all;
      });
    }
    return page(0);
  }
  function fetchBlob(srcShare, entry) {
    return api('/nas/shares/' + encodeURIComponent(srcShare) + '/download?' + new URLSearchParams({ path: entry.path, mode: 'download' }).toString()).then(function (t) {
      return fetch(t.downloadUrl, { credentials: 'include' }).then(function (r) { if (!r.ok) throw { message: 'Không đọc được ' + entry.name }; return r.blob(); });
    });
  }
  function putFile(dstShare, folder, name, blob) {
    return api('/nas/shares/' + encodeURIComponent(dstShare) + '/uploads', { method: 'POST', body: JSON.stringify({ path: folder, fileName: name, sizeBytes: blob.size }) })
      .then(function (ticket) { return fetch(ticket.uploadUrl, { method: 'PUT', body: blob, headers: { 'content-type': 'application/octet-stream' } }); })
      .then(function (r) { if (!r.ok) return r.json().catch(function () { return {}; }).then(function (b) { throw { code: b.code, message: b.message || 'Tải lên thất bại (' + r.status + ')' }; }); });
  }
  // Chép một mục (tệp/thư mục) vào `folder` của `dst`; trùng tên thì thêm " - Bản sao" như Explorer.
  function copyOne(src, entry, dst, folder, count) {
    function tryName(attempt) {
      var name = attempt === 0 ? entry.name : copyName(entry.name, attempt);
      var step = entry.isDir
        ? api('/nas/shares/' + encodeURIComponent(dst.name) + '/folders', { method: 'POST', body: JSON.stringify({ path: folder, name: name }) })
        : fetchBlob(src.name, entry).then(function (blob) { return putFile(dst.name, folder, name, blob); });
      return step.then(function () { count.n++; S.progress = 'Đang dán… ' + count.n + ' mục'; renderNote(); return name; }, function (e) {
        if (e && e.code === 'NAS_CONFLICT' && attempt < 20) return tryName(attempt + 1);
        throw e;
      });
    }
    return tryName(0).then(function (name) {
      if (!entry.isDir) return;
      var inner = (folder ? folder + '/' : '') + name;
      return listAll(src.name, entry.path).then(function (kids) {
        return kids.reduce(function (chain, kid) { return chain.then(function () { return copyOne(src, kid, dst, inner, count); }); }, Promise.resolve());
      });
    });
  }
  function paste() {
    var c = S.clip; if (!c || !S.share || !(S.listing && S.listing.canWrite)) { if (c) toast('Bạn không có quyền ghi vào thư mục này.', true); return; }
    var dst = S.share, folder = S.path, done = function () { S.progress = ''; refresh(); };
    if (c.mode === 'cut') {
      if (c.share.name !== dst.name) { toast('Cắt/dán chỉ dùng trong cùng một thư mục chia sẻ. Hãy dùng Sao chép.', true); return; }
      if (c.paths.some(function (p) { return folder === p || folder.indexOf(p + '/') === 0; })) { toast('Không dán một thư mục vào chính nó.', true); return; }
      if (c.paths.every(function (p) { return parentOf(p) === folder; })) return;
      api('/nas/shares/' + encodeURIComponent(dst.name) + '/move', { method: 'POST', body: JSON.stringify({ paths: c.paths, to: folder }) })
        .then(function (r) { toast('Đã chuyển ' + (r && r.moved != null ? r.moved : c.paths.length) + ' mục.'); S.clip = null; done(); })
        .catch(function (e) { toast(msg(e, 'Không chuyển được.'), true); });
      return;
    }
    if (c.paths.some(function (p) { return c.share.name === dst.name && (folder === p || folder.indexOf(p + '/') === 0); })) { toast('Không dán một thư mục vào chính nó.', true); return; }
    var count = { n: 0 }; S.progress = 'Đang dán…'; renderNote();
    var entries = c.paths.map(function (p, i) { return { path: p, name: c.names[i], isDir: !!c.isDir[i] }; });
    entries.reduce(function (chain, entry) { return chain.then(function () { return copyOne(c.share, entry, dst, folder, count); }); }, Promise.resolve())
      .then(function () { toast('Đã dán ' + count.n + ' mục.'); done(); })
      .catch(function (e) { toast(msg(e, 'Không dán được.'), true); done(); });
  }

  // ---- vẽ ----
  var els = {};
  function build() {
    document.documentElement.innerHTML = '<head><meta charset="utf-8"><title>Tài liệu</title><style>' + CSS + '</style></head><body></body>';
    document.documentElement.lang = 'vi';
    root = document.body;
    els.input = el('input', { type: 'search', maxlength: '100', 'aria-label': 'Tìm tệp, thư mục theo tên' });
    els.input.addEventListener('input', function () { onQuery(els.input.value); });
    els.input.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') { els.input.value = ''; onQuery(''); } });
    els.searchBox = el('div', { class: 'search', role: 'search' }, [el('span', { html: svg('search') }), els.input]);
    els.bar = el('div', { class: 'bar' }); els.cmd = el('div', { class: 'cmd', role: 'toolbar' });
    els.tree = el('nav', { class: 'tree', 'aria-label': 'Thư mục NAS' });
    els.note = el('div'); els.scroll = el('div', { class: 'scroll', tabindex: '0' }); els.list = el('section', { class: 'list' }, [els.note, els.scroll]);
    els.status = el('div', { class: 'status', role: 'status' });
    els.body = el('div', { class: 'body' }, [els.tree, els.list]);
    root.appendChild(els.bar); root.appendChild(els.cmd); root.appendChild(els.body); root.appendChild(els.status);
    els.scroll.addEventListener('keydown', onKey);
    els.scroll.addEventListener('contextmenu', function (ev) { ev.preventDefault(); });
    ['dragenter', 'dragover'].forEach(function (t) { els.list.addEventListener(t, function (ev) {
      if (!(S.listing && S.listing.canWrite) || !hasFiles(ev)) return; ev.preventDefault(); els.list.classList.add('drop');
    }); });
    els.list.addEventListener('dragleave', function (ev) { if (!els.list.contains(ev.relatedTarget)) els.list.classList.remove('drop'); });
    els.list.addEventListener('drop', function (ev) {
      els.list.classList.remove('drop'); if (!(S.listing && S.listing.canWrite) || !hasFiles(ev)) return; ev.preventDefault();
      readDrop(ev.dataTransfer).then(function (jobs) { uploadJobs(jobs, foldersOf(jobs, S.path)); });
    });
    window.addEventListener('dragover', function (ev) { if (hasFiles(ev)) ev.preventDefault(); });
    window.addEventListener('drop', function (ev) { if (hasFiles(ev)) ev.preventDefault(); });
    document.addEventListener('click', closeMenu); window.addEventListener('blur', closeMenu);
  }
  function $(id) { return document.getElementById(id); }
  function hasFiles(ev) { var t = ev.dataTransfer && ev.dataTransfer.types; return !!t && Array.prototype.indexOf.call(t, 'Files') >= 0; }

  function render() { renderBar(); renderCmd(); renderTree(); renderNote(); renderList(); renderStatus(); }
  function renderBar() {
    var segs = S.path ? S.path.split('/') : [];
    var addr = el('nav', { class: 'addr', 'aria-label': 'Đường dẫn' }, [el('span', { html: svg('folder') })]);
    if (S.share) {
      addr.appendChild(el('button', { text: S.share.label, onclick: function () { go(S.share, ''); } }));
      segs.forEach(function (seg, i) {
        var target = segs.slice(0, i + 1).join('/');
        addr.appendChild(el('span', { class: 'sep', text: '›' }));
        addr.appendChild(el('button', { text: seg, onclick: function () { go(S.share, target); } }));
      });
    }
    els.input.placeholder = 'Tìm trong ' + (S.path ? segs[segs.length - 1] : (S.share ? S.share.label : 'kho'));
    if (els.input.value !== S.query) els.input.value = S.query;
    var ibs = [['back', 'Quay lại (Alt+←)', goBack, !S.back.length], ['fwd', 'Tiến tới (Alt+→)', goFwd, !S.fwd.length], ['up', 'Lên một cấp (Backspace)', goUp, !S.path], ['refresh', 'Làm mới (F5)', refresh, S.loading]].map(function (b) {
      return el('button', { class: 'ib', title: b[1], 'aria-label': b[1], disabled: b[3], html: svg(b[0]), onclick: b[2] });
    });
    els.bar.innerHTML = '';
    ibs.forEach(function (b) { els.bar.appendChild(b); });
    els.bar.appendChild(addr);
    els.bar.appendChild(els.searchBox);
  }
  function renderCmd() {
    var sel = selectedEntry(), canWrite = !!(S.listing && S.listing.canWrite), canDelete = !!(S.listing && S.listing.canDelete), search = inSearch();
    var items = [];
    function add(icon, label, handler, disabled) {
      var b = el('button', { html: svg(icon), disabled: disabled, onclick: handler }); b.appendChild(document.createTextNode(label)); items.push(b);
    }
    if (canWrite) {
      add('plus', 'Thư mục mới', newFolder, false); add('upload', 'Tải tệp lên', function () { pickFiles(false); }, !!S.progress); add('upload', 'Tải thư mục lên', function () { pickFiles(true); }, !!S.progress);
      items.push(el('span', { class: 'vsep' }));
    }
    add('open', 'Mở', function () { if (sel) openEntry(sel); }, !sel || (!sel.isDir && !S.caps.download && !PREVIEWABLE.test(sel.name)));
    if (S.caps.download) add('download', 'Tải về', function () { if (sel) saveFile(sel); }, !sel || sel.isDir);
    add('copy', 'Sao chép', function () { setClip('copy', sel); }, !sel);
    add('link', 'Sao chép liên kết', function () { copyLink(sel); }, !S.share);
    if (canWrite && !search) add('cut', 'Cắt', function () { setClip('cut', sel); }, !sel);
    if (canWrite) add('paste', 'Dán', paste, !S.clip);
    if (canWrite && !search) { add('edit', 'Đổi tên', function () { if (sel) rename(sel); }, !sel); if (canDelete) add('trash', 'Xoá', function () { if (sel) remove(sel); }, !sel); }
    els.cmd.innerHTML = ''; items.forEach(function (i) { els.cmd.appendChild(i); });
  }
  function renderTree() {
    var t = els.tree; t.innerHTML = '';
    t.appendChild(el('div', { class: 'title', html: svg('drive') }, null)); t.firstChild.appendChild(document.createTextNode(S.overview ? S.overview.label : ''));
    if (!S.overview) return;
    function row(depth, shareObj, folder, label, hasToggle) {
      var k = key(shareObj.name, folder), open = !!S.open[k], cur = S.share && S.share.name === shareObj.name && S.path === folder;
      var r = el('div', { class: 'tr' + (cur ? ' cur' : ''), style: 'padding-left:' + (6 + depth * 14) + 'px', role: 'treeitem', 'aria-expanded': String(open) }, [
        el('button', { class: 'tg', 'aria-label': open ? 'Thu gọn' : 'Mở rộng', html: svg(open ? 'chevD' : 'chevR'), onclick: function (ev) { ev.stopPropagation(); S.open[k] = !open; if (!open) loadKids(shareObj.name, folder); renderTree(); } }),
        el('button', { class: 'lb', title: label, onclick: function () { S.open[k] = true; go(shareObj, folder); } }, [el('span', { html: svg('folder', 'fd') }), el('span', { text: label })])
      ]);
      t.appendChild(r);
      if (open) {
        var kids = S.kids[k];
        if (kids === undefined) t.appendChild(el('div', { class: 'hint', style: 'padding-left:' + (12 + (depth + 1) * 14) + 'px', text: 'Không tải được' }));
        else if (kids === null) t.appendChild(el('div', { class: 'hint', style: 'padding-left:' + (12 + (depth + 1) * 14) + 'px', text: 'Đang tải…' }));
        else if (!kids.length) t.appendChild(el('div', { class: 'hint', style: 'padding-left:' + (12 + (depth + 1) * 14) + 'px', text: '(trống)' }));
        else kids.forEach(function (c) { row(depth + 1, shareObj, c.path, c.name); });
      }
    }
    S.overview.shares.forEach(function (sh) { row(0, sh, '', sh.label); });
  }
  function renderNote() {
    els.note.innerHTML = '';
    if (S.progress) els.note.appendChild(el('div', { class: 'note', text: S.progress }));
    if (inSearch()) {
      var line = S.searching ? 'Đang tìm “' + S.query.trim() + '”…' : S.found ? S.found.entries.length + (S.found.truncated ? '+' : '') + ' kết quả cho “' + S.found.query + '” trong ' + (S.found.path ? S.found.path.split('/').pop() : S.share.label) : '';
      var note = el('div', { class: 'note' }, [el('span', { text: line })]);
      if (S.path) note.appendChild(el('button', { style: 'margin-left:12px;border:1px solid var(--line);border-radius:6px;background:#fff;padding:2px 8px', text: S.searchAll ? 'Chỉ tìm trong ' + S.path.split('/').pop() : 'Tìm trong cả ' + S.share.label, onclick: function () { S.searchAll = !S.searchAll; onQuery(S.query); } }));
      els.note.appendChild(note);
    }
    if (S.searchError) els.note.appendChild(el('div', { class: 'err', text: S.searchError }));
    if (S.error && !inSearch()) els.note.appendChild(el('div', { class: 'err', text: S.error }));
  }
  function renderList() {
    var entries = visibleEntries(), search = inSearch(), keep = els.scroll.scrollTop;
    var heads = [['name', 'Tên'], search ? ['loc', 'Vị trí'] : null, ['date', 'Ngày sửa đổi'], ['type', 'Loại'], ['size', 'Kích thước']].filter(Boolean);
    var tr = el('tr'); heads.forEach(function (h) {
      var th = el('th', { text: h[1] + (S.sort.key === h[0] ? (S.sort.dir > 0 ? ' ▲' : ' ▼') : ''), class: h[0] === 'size' ? 'n' : '', style: h[0] === 'name' ? 'width:44%' : h[0] === 'size' ? 'width:110px' : '' });
      if (h[0] !== 'loc') th.addEventListener('click', function () { S.sort = { key: h[0], dir: S.sort.key === h[0] ? -S.sort.dir : 1 }; renderList(); });
      tr.appendChild(th);
    });
    var tbody = el('tbody');
    entries.forEach(function (entry) {
      var row = el('tr', { class: 'row' + (entry.path === S.selected ? ' sel' : '') + (S.clip && S.clip.mode === 'cut' && S.share && S.clip.share.name === S.share.name && S.clip.paths.indexOf(entry.path) >= 0 ? ' cut' : ''), 'data-path': entry.path, draggable: false }, [
        el('td', { title: entry.name }, [el('span', { class: 'nm' }, [el('span', { html: svg(entry.isDir ? 'folder' : 'file', entry.isDir ? 'fd' : '') }), el('span', { text: entry.name })])]),
        search ? el('td', { text: parentOf(entry.path) || S.share.label, title: parentOf(entry.path) }) : null,
        el('td', { text: fmtDate(entry.modifiedAt) }), el('td', { text: typeOf(entry) }), el('td', { class: 'n', text: entry.isDir ? '' : fmtBytes(entry.sizeBytes) })
      ]);
      row.addEventListener('click', function () { S.selected = entry.path; markSelection(); renderCmd(); renderStatus(); });
      row.addEventListener('dblclick', function () { openEntry(entry); });
      row.addEventListener('contextmenu', function (ev) { ev.preventDefault(); ev.stopPropagation(); S.selected = entry.path; markSelection(); renderCmd(); renderStatus(); showMenu(ev.clientX, ev.clientY, entry); });
      // Kéo tệp sang chat / phòng họp / chat công việc của trợ lý (app chuyển tin, trang nhận tự lấy tệp theo quyền người dùng): chỉ tệp, chỉ khi được phép tải về.
      if (!entry.isDir && S.caps.download) {
        row.setAttribute('draggable', 'true');
        row.addEventListener('dragstart', function (ev) {
          var payload = 'ep-nas:' + [encodeURIComponent(S.share.name), encodeURIComponent(entry.path), encodeURIComponent(entry.name)].join(':');
          if (payload.length > 1500) { ev.preventDefault(); toast('Đường dẫn tệp quá dài để kéo thả, hãy dùng Tải về.', true); return; }
          try { ev.dataTransfer.setData('text/plain', entry.name); ev.dataTransfer.effectAllowed = 'copy'; } catch (e) { /* bỏ */ }
          S.selected = entry.path; markSelection();
          post({ type: 'doc-drag', payload: payload });
        });
        row.addEventListener('dragend', function () { post({ type: 'doc-drag', payload: null }); });
      }
      tbody.appendChild(row);
    });
    var empty = null;
    if (search && !S.searching && !S.searchError && S.found && !entries.length) empty = 'Không thấy mục nào có tên chứa “' + S.found.query + '”.';
    else if (!search && !S.loading && !entries.length && !S.error) empty = S.listing && S.listing.canWrite ? 'Thư mục này trống. Kéo thả tệp vào đây để tải lên.' : 'Thư mục này trống.';
    var table = el('table', null, [el('thead', null, [tr]), tbody]);
    els.scroll.innerHTML = ''; els.scroll.appendChild(table);
    if (empty) els.scroll.appendChild(el('div', { class: 'empty', text: empty }));
    if (!search && S.listing && S.listing.offset + S.listing.entries.length < S.listing.total) {
      els.scroll.appendChild(el('div', { style: 'padding:10px 12px' }, [el('button', { text: 'Xem thêm (' + (S.listing.total - S.listing.entries.length) + ' mục)', style: 'height:30px;padding:0 12px;border:1px solid var(--line);border-radius:6px;background:#fff', onclick: function () { load(S.listing.entries.length); } })]));
    }
    els.scroll.scrollTop = keep;
  }
  function markSelection() {
    Array.prototype.forEach.call(els.scroll.querySelectorAll('tr.row'), function (r) { r.classList.toggle('sel', r.getAttribute('data-path') === S.selected); });
  }
  function renderStatus() {
    var sel = selectedEntry(), count = visibleEntries().length, more = !inSearch() && S.listing && S.listing.offset + S.listing.entries.length < S.listing.total;
    els.status.innerHTML = '';
    els.status.appendChild(el('span', { text: S.loading && !inSearch() ? 'Đang tải…' : count + (more ? '+' : '') + ' mục' }));
    if (sel) els.status.appendChild(el('span', { text: '1 mục được chọn' + (!sel.isDir && sel.sizeBytes != null ? ' · ' + fmtBytes(sel.sizeBytes) : '') }));
  }
  // ---- menu chuột phải, phím ----
  function closeMenu() { var m = document.querySelector('.menu'); if (m) m.remove(); }
  function showMenu(x, y, entry) {
    closeMenu();
    var canWrite = !!(S.listing && S.listing.canWrite), canDelete = !!(S.listing && S.listing.canDelete), search = inSearch();
    var menu = el('div', { class: 'menu', role: 'menu' });
    function item(label, handler) { menu.appendChild(el('button', { role: 'menuitem', text: label, onclick: function () { closeMenu(); handler(); } })); }
    item('Mở', function () { openEntry(entry); });
    if (!entry.isDir && S.caps.download) item('Tải về', function () { saveFile(entry); });
    if (search && !entry.isDir) item('Mở vị trí tệp', function () { go(S.share, parentOf(entry.path)); });
    menu.appendChild(el('hr'));
    item('Sao chép liên kết', function () { copyLink(entry); });
    item('Sao chép', function () { setClip('copy', entry); });
    if (canWrite && !search) item('Cắt', function () { setClip('cut', entry); });
    if (canWrite && S.clip) item('Dán', paste);
    if (canWrite && !search) { menu.appendChild(el('hr')); item('Đổi tên', function () { rename(entry); }); if (canDelete) item('Xoá', function () { remove(entry); }); }
    document.body.appendChild(menu);
    menu.style.left = Math.min(x, window.innerWidth - menu.offsetWidth - 6) + 'px'; menu.style.top = Math.min(y, window.innerHeight - menu.offsetHeight - 6) + 'px';
  }
  function onKey(ev) {
    if (ev.target && ev.target.tagName === 'INPUT') return;
    var list = visibleEntries(), index = -1; list.forEach(function (e, i) { if (e.path === S.selected) index = i; });
    var sel = list[index];
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault(); var next = Math.min(list.length - 1, Math.max(0, index + (ev.key === 'ArrowDown' ? 1 : -1)));
      if (list[next]) { S.selected = list[next].path; markSelection(); renderCmd(); renderStatus(); var row = els.scroll.querySelector('tr.row.sel'); if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' }); }
    } else if (ev.key === 'Enter' && sel) openEntry(sel);
    else if (ev.key === 'Backspace' && !inSearch()) { ev.preventDefault(); goUp(); }
    else if (ev.ctrlKey && (ev.key === 'c' || ev.key === 'C') && sel) { ev.preventDefault(); setClip('copy', sel); }
    else if (ev.ctrlKey && (ev.key === 'x' || ev.key === 'X') && sel && S.listing && S.listing.canWrite && !inSearch()) { ev.preventDefault(); setClip('cut', sel); }
    else if (ev.ctrlKey && (ev.key === 'v' || ev.key === 'V')) { ev.preventDefault(); paste(); }
    else if (ev.key === 'F2' && sel && S.listing && S.listing.canWrite && !inSearch()) rename(sel);
    else if (ev.key === 'Delete' && sel && S.listing && S.listing.canDelete && !inSearch()) remove(sel);
  }
  window.addEventListener('keydown', function (ev) {
    if (ev.altKey && ev.key === 'ArrowLeft') { ev.preventDefault(); goBack(); }
    else if (ev.altKey && ev.key === 'ArrowRight') { ev.preventDefault(); goFwd(); }
    else if (ev.key === 'F5') { ev.preventDefault(); refresh(); }
    else if (ev.ctrlKey && (ev.key === 'f' || ev.key === 'F')) { var i = document.querySelector('.search input'); if (i) { ev.preventDefault(); i.focus(); } }
  });

  // ---- mở liên kết Kho NAS từ app (tin `nas-open`) ----
  // Bấm liên kết `/modules/shared/nas?share=…&path=…` trong chat/thông báo thì app mở (hoặc đưa lên) cửa sổ này rồi gửi `{type:'nas-open', share, path}`
  // (đã giải mã UTF-8 và kiểm đường dẫn ở app). Hỏi máy chủ bằng `GET /nas/link-preview` (quyền do máy chủ kiểm): vào đúng thư mục, bôi sáng đúng tệp;
  // không có quyền / không còn / Kho NAS tắt thì báo bằng câu của máy chủ, kèm nút "Mở trên web". Tin đến sớm hơn danh sách thư mục chia sẻ thì chờ.
  var pendingNav = null;
  function nasWebLink(t) {
    // `web=1`: app mở trang web Kho NAS (đường dự phòng), không đưa lại vào Explorer này.
    return nasLink(t.share, t.path) + '&web=1';
  }
  function nasProblem(t, text) {
    var close = function () { ov.remove(); };
    var ov = el('div', { class: 'ov', onmousedown: function (ev) { if (ev.target === ov) close(); } }, [el('div', { class: 'dlg' }, [
      el('h3', { text: 'Không mở được liên kết Kho NAS' }), el('p', { text: text, style: 'margin:0;color:#4b5563' }),
      el('div', { class: 'ft' }, [
        el('button', { text: 'Mở trang web Kho NAS', onclick: function () { close(); post({ type: 'open-external', url: nasWebLink(t) }); } }),
        el('button', { class: 'pri', text: 'Đóng', onclick: close })
      ])
    ])]);
    document.body.appendChild(ov);
  }
  function shareNamed(name) { return ((S.overview && S.overview.shares) || []).filter(function (x) { return x.name === name; })[0] || null; }
  function showAt(target, folder, selectPath) {
    go(target, folder);
    S.selected = selectPath || ''; S.reveal = selectPath || ''; S.revealPages = 0;
  }
  // Tìm tệp cần bôi sáng ở các trang tiếp theo của thư mục lớn (tối đa 30 trang), rồi cuộn tới.
  function revealMore() {
    if (!S.reveal) return;
    var found = S.entries.filter(function (e) { return e.path === S.reveal; })[0];
    if (found) {
      S.selected = S.reveal; S.reveal = ''; markSelection(); renderCmd(); renderStatus();
      var row = els.scroll.querySelector('tr.row.sel'); if (row && row.scrollIntoView) row.scrollIntoView({ block: 'center' });
    } else if (S.listing && S.entries.length < S.listing.total && S.revealPages++ < 30) load(S.entries.length);
    else { S.reveal = ''; }
  }
  // Trả `true` khi đã đưa người dùng tới đích.
  function applyNav() {
    var t = pendingNav; pendingNav = null;
    if (!t || !S.overview) return Promise.resolve(false);
    return api('/nas/link-preview?' + new URLSearchParams({ share: t.share, path: t.path }).toString()).then(function (p) {
      if (p && p.status === 'ok') {
        var target = shareNamed(p.share || t.share);
        if (!target) { nasProblem(t, 'Bạn không có quyền vào thư mục chia sẻ này trên NAS.'); return false; }
        showAt(target, p.folderPath || '', p.isDir ? '' : p.path);
        return true;
      }
      if (p && p.status === 'missing') {
        var near = shareNamed(t.share);
        if (near) { showAt(near, p.nearestFolder || '', ''); toast(p.message || 'Mục này không còn ở vị trí cũ, đã mở thư mục gần nhất.', true); return true; }
      }
      nasProblem(t, (p && p.message) || 'Không mở được liên kết này (không có quyền hoặc Kho NAS không dùng được).');
      return false;
    }, function () {
      // Máy chủ cũ chưa có link-preview hoặc mạng lỗi: đoán theo đường dẫn (thư mục cha, bôi sáng mục cuối).
      var target = shareNamed(t.share);
      if (!target) { nasProblem(t, 'Bạn không có quyền vào thư mục chia sẻ này trên NAS.'); return false; }
      showAt(target, parentOf(t.path), t.path);
      return true;
    });
  }
  function onNasOpen(data) {
    if (!data || data.type !== 'nas-open' || typeof data.share !== 'string' || typeof data.path !== 'string' || !data.share) return;
    pendingNav = { share: data.share, path: data.path };
    if (S.overview && S.overview.enabled && S.overview.account) applyNav();
  }
  if (host && host.addEventListener) host.addEventListener('message', function (ev) { onNasOpen(ev.data); });

  // ---- khởi động ----
  function fullMessage(text) {
    els.body.innerHTML = ''; els.bar.innerHTML = ''; els.cmd.innerHTML = ''; els.status.innerHTML = '';
    els.body.appendChild(el('div', { class: 'full', text: text }));
  }
  function start() {
    build(); renderBar(); renderStatus();
    els.body.innerHTML = ''; els.body.appendChild(el('div', { class: 'full', text: 'Đang tải…' }));
    post({ type: 'ready' });
    Promise.all([
      api('/nas'),
      api('/status').then(function (s) { var c = (s && s.capabilities) || {}; S.caps.download = !!(c.isTenantAdmin || c.canDownloadDocuments === true); }, function () { /* không rõ quyền tải: coi như không */ })
    ]).then(function (r) {
      var overview = r[0]; S.overview = overview;
      els.body.innerHTML = ''; els.body.appendChild(els.tree); els.body.appendChild(els.list);
      if (!overview.enabled) return fullMessage('Kho NAS chưa được bật cho công ty của bạn.');
      if (!overview.account) return fullMessage('Tài khoản của bạn chưa được ghép với tài khoản NAS. Liên hệ quản trị.');
      if (!overview.shares.length) return fullMessage('Bạn chưa được cấp quyền thư mục nào trên NAS.');
      // Mở từ liên kết Kho NAS: vào thẳng đích, không vào thư mục đầu tiên trước.
      if (pendingNav) applyNav().then(function (ok) { if (!ok && !S.share) go(overview.shares[0], '', true); });
      else go(overview.shares[0], '', true);
    }).catch(function (e) { fullMessage(msg(e, 'Không tải được Kho NAS.')); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
