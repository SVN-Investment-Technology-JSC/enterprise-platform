// Khung XEM TỆP của trợ lý, chèn vào MỌI trang từ xa (chat, phân hệ nhúng, cửa sổ công việc, cửa sổ họp, Explorer Tài liệu). Thay cho cửa sổ bật lên
// mặc định của WebView2: trên web, `window.open(url)` / liên kết `target=_blank` tới một tệp mở TAB MỚI để xem; trong trợ lý, cửa sổ bật lên của WebView2
// không đi qua xử lý của app (tải về không hỏi nơi lưu, nằm dưới khung đang ghim). App chặn cửa sổ đó và gọi `window.__svnViewFile(url)` ngay trong trang:
//  - tải bytes (CORS như hộp xem trước của web) rồi hiện bằng URL `blob:` đúng loại: PDF (trình xem PDF của WebView2), ảnh, video, âm thanh, văn bản;
//  - máy chủ buộc tải về (`Content-Disposition: attachment`) hoặc loại không xem được (Word, Excel…): như trình duyệt, tải về (hộp "Lưu thành" của app);
//  - trình xem PDF của WebView2 bị tắt (`navigator.pdfViewerEnabled === false`): báo ngắn + nút Tải về, ghi nhật ký của app.
// Không gửi tệp đi đâu khác. Chỉ ES5, không thư viện; giao diện nằm trong Shadow DOM để CSS của trang không ảnh hưởng.
(function () {
  'use strict';
  if (window.__svnViewFile || window.top !== window) return;
  var host = window.chrome && window.chrome.webview;
  var MAX_BYTES = 300 * 1024 * 1024;
  var TEXT_BYTES = 2 * 1024 * 1024;
  var TYPES = {
    pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
    txt: 'text/plain', csv: 'text/csv', json: 'application/json', log: 'text/plain', xml: 'text/xml', md: 'text/plain'
  };
  function log(level, message) { try { if (host) host.postMessage({ type: 'log', level: level, message: String(message).slice(0, 300) }); } catch (e) { /* cửa sổ đang đóng */ } }

  // Trình xem PDF của WebView2 tắt (chính sách máy, cờ trình duyệt): mọi PDF nạp vào khung sẽ thành TẢI VỀ. Ghi một lần mỗi trang để chẩn đoán.
  if (navigator.pdfViewerEnabled === false) log('warn', 'Trình xem PDF của WebView2 đang TẮT (navigator.pdfViewerEnabled=false): PDF sẽ thành tải về');

  function extOf(name) { var m = /\.([a-z0-9]{1,8})$/i.exec(name || ''); return m ? m[1].toLowerCase() : ''; }
  function decode(text) { try { return decodeURIComponent(text); } catch (e) { return text; } }
  /** Tên tệp trong `Content-Disposition` (filename* trước, rồi filename). */
  function nameFromDisposition(value) {
    if (!value) return '';
    var star = /filename\*\s*=\s*(?:UTF-8|utf-8)?''([^;]+)/.exec(value);
    if (star) return decode(star[1].trim().replace(/^"|"$/g, ''));
    var plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(value);
    return plain ? (plain[2] !== undefined ? plain[2] : plain[1]).trim() : '';
  }
  /** Tên tệp đoán từ URL: tham số `response-content-disposition` của URL ký, hoặc đoạn cuối đường dẫn. */
  function nameFromUrl(url) {
    try {
      var u = new URL(url, location.href);
      var signed = u.searchParams.get('response-content-disposition');
      var fromSigned = nameFromDisposition(signed || '');
      if (fromSigned) return fromSigned;
      if (u.protocol === 'blob:') return '';
      var last = u.pathname.split('/').pop() || '';
      return /\.[a-z0-9]{1,8}$/i.test(last) ? decode(last) : '';
    } catch (e) { return ''; }
  }
  function kindOf(type, name) {
    var t = String(type || '').split(';')[0].trim().toLowerCase();
    if (!t || t === 'application/octet-stream' || t === 'binary/octet-stream') t = TYPES[extOf(name)] || '';
    if (t === 'application/pdf') return { kind: 'pdf', type: t };
    if (/^image\//.test(t)) return { kind: 'image', type: t };
    if (/^video\//.test(t)) return { kind: 'video', type: t };
    if (/^audio\//.test(t)) return { kind: 'audio', type: t };
    if (/^text\//.test(t) || t === 'application/json' || t === 'application/xml') return { kind: 'text', type: t };
    return { kind: '', type: t || 'application/octet-stream' };
  }

  var CSS = [
    ':host{all:initial}',
    '.ov{position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,.55);font:13px/1.4 "Be Vietnam Pro","Segoe UI",system-ui,sans-serif;color:#1b1f24}',
    '.pv{width:min(1100px,96vw);height:min(92vh,100%);display:flex;flex-direction:column;border-radius:10px;background:#fff;overflow:hidden;box-shadow:0 12px 40px rgba(0,0,0,.3)}',
    'header{display:flex;align-items:center;gap:6px;padding:8px 10px 8px 14px;border-bottom:1px solid #e5e7eb}',
    'h3{flex:1;min-width:0;margin:0;font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    'button{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border:1px solid #e5e7eb;border-radius:6px;background:#fff;font:inherit;color:inherit;cursor:pointer}',
    'button:hover{background:#eef1f5}button.x{width:30px;padding:0;justify-content:center;border-color:transparent}',
    'svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}',
    '.pb{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;background:#f3f4f6;overflow:auto}',
    'iframe{width:100%;height:100%;border:0;background:#fff}img,video{max-width:100%;max-height:100%;object-fit:contain}',
    'pre{align-self:stretch;flex:1;margin:0;padding:14px;overflow:auto;background:#fff;font:12px/1.5 Consolas,monospace;white-space:pre-wrap;word-break:break-word;user-select:text}',
    '.msg{display:flex;flex-direction:column;align-items:center;gap:12px;padding:24px;text-align:center;color:#4b5563}',
    '@media (max-width:640px){.pv{width:100vw;height:100%;border-radius:0}}'
  ].join('\n');
  var ICON_DOWN = '<svg viewBox="0 0 24 24"><path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>';
  var ICON_X = '<svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>';

  var open = null;

  function close() {
    if (!open) return;
    if (open.abort) open.abort.abort();
    if (open.objectUrl) URL.revokeObjectURL(open.objectUrl);
    document.removeEventListener('keydown', open.onKey, true);
    open.root.remove();
    open = null;
  }

  function isSameOrigin(url) {
    if (String(url).indexOf('blob:') === 0) return true;
    try { return new URL(url, location.href).origin === location.origin; } catch (e) { return false; }
  }
  function clickDownload(href, name) {
    var a = document.createElement('a');
    a.href = href;
    a.download = name || '';
    a.rel = 'noopener';
    a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    a.click();
    setTimeout(function () { a.remove(); }, 0);
  }
  /**
   * Lưu tệp về máy qua cơ chế tải của trang (app bắt và hiện hộp "Lưu thành"). URL khác gốc (kho tệp) không dùng thẳng: trình duyệt bỏ qua
   * thuộc tính `download` và điều hướng tới URL xem → app lại mở khung xem; nên lưu từ bytes (`blob:`).
   */
  function save(state) {
    if (!state.canDownload) return;
    if (state.onDownload) { state.onDownload(); return; }
    log('info', 'Khung xem tệp: tải về (' + (extOf(state.name) ? '.' + extOf(state.name) : 'không đuôi') + ')');
    if (state.objectUrl || isSameOrigin(state.url)) { clickDownload(state.objectUrl || state.url, state.name); return; }
    fetch(state.url, { credentials: 'omit' }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.blob();
    }).then(function (blob) {
      var href = URL.createObjectURL(blob);
      clickDownload(href, state.name);
      setTimeout(function () { URL.revokeObjectURL(href); }, 60000);
    }).catch(function (error) {
      log('warn', 'Khung xem tệp: không tải về được (' + (error && error.message ? error.message : 'lỗi không rõ') + ')');
    });
  }

  function el(tag, text) { var node = document.createElement(tag); if (text) node.textContent = text; return node; }
  function message(state, text) {
    var box = el('div'); box.className = 'msg';
    box.appendChild(el('div', text));
    if (state.canDownload) {
      var btn = el('button'); btn.innerHTML = ICON_DOWN; btn.appendChild(document.createTextNode('Tải về'));
      btn.onclick = function () { save(state); };
      box.appendChild(btn);
    }
    state.body.innerHTML = '';
    state.body.appendChild(box);
  }

  function show(state, kind, url) {
    var body = state.body;
    body.innerHTML = '';
    if (kind === 'pdf') {
      if (navigator.pdfViewerEnabled === false) {
        log('warn', 'Khung xem tệp: trình xem PDF của WebView2 đang tắt, không hiện được PDF');
        message(state, 'Máy này đang tắt trình xem PDF.');
        return;
      }
      var frame = el('iframe'); frame.src = url; frame.title = state.name; body.appendChild(frame);
    } else if (kind === 'image') {
      var img = el('img'); img.src = url; img.alt = state.name; body.appendChild(img);
    } else if (kind === 'video' || kind === 'audio') {
      var media = el(kind); media.src = url; media.controls = true; media.autoplay = true; body.appendChild(media);
    }
  }

  function load(state) {
    var signal = state.abort ? state.abort.signal : undefined;
    fetch(state.url, { signal: signal, credentials: isSameOrigin(state.url) ? 'include' : 'omit' }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      var disposition = response.headers.get('content-disposition') || '';
      state.name = state.name || nameFromDisposition(disposition) || 'tep';
      state.title.textContent = state.name;
      state.title.title = state.name;
      var info = kindOf(response.headers.get('content-type'), state.name);
      var size = Number(response.headers.get('content-length')) || 0;
      // Như trình duyệt: liên kết buộc tải về, hoặc loại không xem được → tải về (hộp Lưu), không giữ khung trống.
      if (!state.canDownload && (!info.kind || /^\s*attachment/i.test(disposition))) {
        message(state, 'Chưa xem trước được loại tệp này.');
        return undefined;
      }
      if (/^\s*attachment/i.test(disposition) || !info.kind) {
        log('info', 'Khung xem tệp: ' + (info.kind ? 'máy chủ buộc tải về' : 'loại chưa xem được') + ' (' + info.type.slice(0, 60) + '), chuyển sang tải về');
        if (isSameOrigin(state.url)) {
          if (response.body && response.body.cancel) response.body.cancel();
          save(state);
          close();
          return undefined;
        }
        return response.blob().then(function (blob) {
          state.objectUrl = URL.createObjectURL(blob);
          save(state);
          // Trang tải về xong mới thu hồi được URL: đóng khung nhưng giữ URL một lúc.
          var href = state.objectUrl;
          state.objectUrl = '';
          close();
          setTimeout(function () { URL.revokeObjectURL(href); }, 60000);
        });
      }
      if (size > MAX_BYTES && (info.kind === 'video' || info.kind === 'audio' || info.kind === 'pdf')) {
        if (response.body && response.body.cancel) response.body.cancel();
        show(state, info.kind, state.url);
        return undefined;
      }
      return response.blob().then(function (blob) {
        if (!open || open !== state) return;
        if (info.kind === 'text') {
          return blob.slice(0, TEXT_BYTES).text().then(function (text) {
            if (open !== state) return;
            state.objectUrl = URL.createObjectURL(blob);
            state.body.innerHTML = '';
            state.body.appendChild(el('pre', text + (blob.size > TEXT_BYTES ? '\n…' : '')));
          });
        }
        state.objectUrl = URL.createObjectURL(new Blob([blob], { type: info.type }));
        show(state, info.kind, state.objectUrl);
        return undefined;
      });
    }).catch(function (error) {
      if (!open || open !== state || (error && error.name === 'AbortError')) return;
      log('warn', 'Khung xem tệp: không tải được nội dung (' + (error && error.message ? error.message : 'lỗi không rõ') + ')');
      message(state, 'Không mở được tệp.');
    });
  }

  /**
   * Xem một tệp ngay trong trang. `url`: URL ký của kho / đường dẫn tệp cùng gốc / `blob:` của trang. `options.name`: tên hiện ở đầu khung;
   * `options.onDownload`: nút Tải về gọi hàm này (nơi gọi tự xin URL tải về) thay vì lưu bytes đã tải; `options.canDownload === false`: người
   * dùng không có quyền tải về (Kho NAS) → không có nút Tải về, loại không xem được chỉ báo.
   */
  window.__svnViewFile = function (url, options) {
    close();
    options = options || {};
    var root = document.createElement('div');
    root.setAttribute('data-svn-file-viewer', '');
    var shadow = root.attachShadow ? root.attachShadow({ mode: 'open' }) : root;
    var style = document.createElement('style'); style.textContent = CSS; shadow.appendChild(style);
    var ov = el('div'); ov.className = 'ov';
    var pv = el('div'); pv.className = 'pv';
    pv.setAttribute('role', 'dialog'); pv.setAttribute('aria-modal', 'true');
    var head = el('header');
    var title = el('h3', options.name || nameFromUrl(url) || 'Đang mở…');
    var down = el('button'); down.innerHTML = ICON_DOWN; down.appendChild(document.createTextNode('Tải về')); down.title = 'Tải về';
    var x = el('button'); x.className = 'x'; x.innerHTML = ICON_X; x.title = 'Đóng'; x.setAttribute('aria-label', 'Đóng');
    var canDownload = options.canDownload !== false;
    head.appendChild(title); if (canDownload) head.appendChild(down); head.appendChild(x);
    var body = el('div'); body.className = 'pb';
    body.appendChild(el('div', 'Đang mở…')).className = 'msg';
    pv.appendChild(head); pv.appendChild(body); ov.appendChild(pv); shadow.appendChild(ov);
    var state = {
      url: url, name: options.name || nameFromUrl(url), canDownload: canDownload, onDownload: typeof options.onDownload === 'function' ? options.onDownload : null,
      root: root, body: body, title: title, abort: window.AbortController ? new AbortController() : null, objectUrl: '',
      onKey: function (event) { if (event.key === 'Escape') { event.stopPropagation(); close(); } }
    };
    down.onclick = function () { save(state); };
    x.onclick = close;
    ov.addEventListener('mousedown', function (event) { if (event.target === ov) close(); });
    document.addEventListener('keydown', state.onKey, true);
    (document.body || document.documentElement).appendChild(root);
    open = state;
    load(state);
  };
})();
