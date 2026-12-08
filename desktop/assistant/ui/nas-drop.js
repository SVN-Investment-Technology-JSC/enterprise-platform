// Nhận TỆP KÉO TỪ TÀI LIỆU (Kho NAS) thả vào chat nội bộ, chat công việc, chat trong phòng họp. Trợ lý chèn script này vào các trang đó (kể cả khung con `iframe`
// của phòng họp), nên KHÔNG phải sửa hay deploy lại web. Cách làm:
//  1. Explorer (`explorer.js`) báo app `{type:'doc-drag', payload:'ep-nas:<thư mục chia sẻ>:<đường dẫn>:<tên tệp>'}` khi bắt đầu kéo một tệp (chỉ khi người dùng có quyền tải về),
//     app chuyển tin cho các trang còn lại (WebView2 không đưa dữ liệu kéo qua ranh giới hai WebView), kết thúc kéo thì chuyển `payload: null`.
//  2. Trang nhận ghi nhớ tệp đang kéo. Khi người dùng THẢ lên trang: lấy tệp bằng API của web (cùng phiên, máy chủ kiểm quyền tải về như web), dựng `File` và phát lại
//     một sự kiện thả bình thường chứa tệp đó tại đúng vị trí thả, nên ô soạn của chat xử lý như tệp kéo từ máy (không cần biết gì về Kho NAS).
//  3. Trong lúc kéo ngang qua trang, phát sự kiện dragenter/dragover kèm một tệp rỗng cùng tên để chat hiện chỉ báo "Thả để đính kèm".
(function () {
  'use strict';
  if (window.__epNasDrop) return;
  window.__epNasDrop = true;
  var host = window.chrome && window.chrome.webview;
  var MAX_BYTES = 200 * 1024 * 1024;
  var current = null;
  var over = null;

  function parse(payload) {
    if (typeof payload !== 'string' || payload.indexOf('ep-nas:') !== 0) return null;
    var parts = payload.slice(7).split(':');
    if (parts.length !== 3) return null;
    try { return { share: decodeURIComponent(parts[0]), path: decodeURIComponent(parts[1]), name: decodeURIComponent(parts[2]) }; } catch (e) { return null; }
  }
  function toast(text, bad) {
    var old = document.getElementById('__epNasToast'); if (old) old.remove();
    var box = document.createElement('div');
    box.id = '__epNasToast';
    box.textContent = text;
    box.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;max-width:80vw;padding:8px 14px;border-radius:8px;font:13px "Be Vietnam Pro","Segoe UI",sans-serif;color:#fff;background:' + (bad ? '#b91c1c' : '#1f2937') + ';pointer-events:none';
    (document.body || document.documentElement).appendChild(box);
    setTimeout(function () { box.remove(); }, bad ? 4500 : 2500);
  }

  // Loại tệp (MIME) đưa cho chat: ZIP trên Windows/WebView2 là `application/x-zip-compressed` còn kho trả `application/octet-stream` hoặc rỗng; web (chat công việc) chỉ nhận
  // `application/zip`. Suy theo đuôi tệp cho các loại chat nhận, còn lại giữ nguyên.
  var BY_EXTENSION = { zip: 'application/zip', pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', csv: 'text/csv', txt: 'text/plain', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
  function typeFor(name, declared) {
    var t = (declared || '').toLowerCase();
    var ext = (name.split('.').pop() || '').toLowerCase();
    if (ext === 'zip') return 'application/zip';
    if (t && t !== 'application/octet-stream') return t;
    return BY_EXTENSION[ext] || t || 'application/octet-stream';
  }

  // Tệp thật: xin phiếu tải rồi tải nội dung; lỗi quyền/mạng thì báo, không đính kèm gì.
  function fetchFile(drag) {
    var url = '/api/shared/v1/nas/shares/' + encodeURIComponent(drag.share) + '/download?' + new URLSearchParams({ path: drag.path, mode: 'download' }).toString();
    return fetch(url, { credentials: 'include', cache: 'no-store' }).then(function (response) {
      if (response.status === 403) throw new Error('Bạn không có quyền tải tệp này về.');
      if (!response.ok) throw new Error('Không lấy được tệp từ Kho NAS.');
      return response.json();
    }).then(function (ticket) {
      return fetch(ticket.downloadUrl, { credentials: 'include' }).then(function (response) {
        if (!response.ok) throw new Error('Không tải được nội dung tệp.');
        var length = Number(response.headers.get('content-length'));
        if (length && length > MAX_BYTES) throw new Error('Tệp lớn quá 200 MB, hãy gửi bằng liên kết.');
        return response.blob().then(function (blob) {
          if (blob.size > MAX_BYTES) throw new Error('Tệp lớn quá 200 MB, hãy gửi bằng liên kết.');
          return new File([blob], drag.name, { type: typeFor(drag.name, ticket.contentType || blob.type) });
        });
      });
    });
  }

  function synth(type, target, x, y, file) {
    var transfer = new DataTransfer();
    transfer.items.add(file);
    var event = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: transfer });
    event.__epSynth = true;
    target.dispatchEvent(event);
  }
  function placeholder(drag) { return new File([''], drag.name, { type: 'application/octet-stream' }); }

  function set(payload) {
    current = parse(payload);
    if (!current && over) { try { synth('dragleave', over, 0, 0, new File([''], 'x')); } catch (e) { /* trang đã đổi */ } over = null; }
    // Chuyển cho các khung con (phòng họp là iframe): WebView2 chỉ đưa tin của app tới khung trên cùng.
    var frames = document.getElementsByTagName('iframe');
    for (var i = 0; i < frames.length; i++) {
      try { frames[i].contentWindow.postMessage({ __epNasDrag: true, payload: payload }, '*'); } catch (e) { /* khung khác gốc */ }
    }
  }

  if (host && window.top === window) {
    host.addEventListener('message', function (event) {
      var data = event.data;
      if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { return; } }
      if (data && data.type === 'doc-drag') set(data.payload);
    });
  }
  window.addEventListener('message', function (event) {
    var data = event.data;
    if (data && data.__epNasDrag === true) set(data.payload);
  });

  function onDrag(event) {
    if (!current || event.__epSynth) return;
    event.preventDefault();
    try { event.dataTransfer.dropEffect = 'copy'; } catch (e) { /* chỉ đọc */ }
    var target = event.target;
    // Hiện chỉ báo của ô soạn: cho nó thấy một lượt kéo có tệp (tệp rỗng cùng tên, tệp thật lấy lúc thả).
    if (target !== over) {
      if (over) { try { synth('dragleave', over, event.clientX, event.clientY, placeholder(current)); } catch (e) { /* bỏ */ } }
      over = target;
      try { synth('dragenter', target, event.clientX, event.clientY, placeholder(current)); } catch (e) { /* bỏ */ }
    }
    try { synth('dragover', target, event.clientX, event.clientY, placeholder(current)); } catch (e) { /* bỏ */ }
  }
  document.addEventListener('dragenter', onDrag, true);
  document.addEventListener('dragover', onDrag, true);

  document.addEventListener('drop', function (event) {
    if (!current || event.__epSynth) return;
    event.preventDefault();
    event.stopPropagation();
    var drag = current;
    var target = event.target, x = event.clientX, y = event.clientY;
    current = null;
    over = null;
    toast('Đang lấy tệp “' + drag.name + '”…');
    fetchFile(drag).then(function (file) {
      synth('dragenter', target, x, y, file);
      synth('dragover', target, x, y, file);
      synth('drop', target, x, y, file);
    }).catch(function (error) {
      try { synth('dragleave', target, x, y, placeholder(drag)); } catch (e) { /* bỏ */ }
      toast(error && error.message ? error.message : 'Không lấy được tệp.', true);
    });
  }, true);

  // ZIP chọn/kéo từ máy: Windows báo `application/x-zip-compressed` (hoặc rỗng) nên chat công việc của web (chỉ nhận `application/zip`) từ chối. Chuẩn hoá `File.type` của tệp .zip về
  // `application/zip` ngay trong trang, nên gửi ZIP được kể cả khi web chưa có bản sửa tương ứng. Chỉ đổi các giá trị zip/rỗng/octet-stream của đúng tệp có đuôi .zip.
  try {
    var blobType = Object.getOwnPropertyDescriptor(Blob.prototype, 'type');
    if (blobType && blobType.get && !Object.prototype.hasOwnProperty.call(File.prototype, 'type')) {
      Object.defineProperty(File.prototype, 'type', {
        configurable: true,
        enumerable: true,
        get: function () {
          var declared = blobType.get.call(this);
          if (this.name && /\.zip$/i.test(this.name) && (declared === '' || declared === 'application/octet-stream' || declared === 'application/x-zip-compressed' || declared === 'application/x-zip')) return 'application/zip';
          return declared;
        }
      });
    }
  } catch (e) { /* trình duyệt không cho: bỏ qua, web mới đã tự chuẩn hoá */ }
})();
