// Script app chèn vào TRANG CHAT (WebView2, mọi lần nạp trang), để mục "Tài liệu" và "Họp" ở thanh điều hướng trái hoạt động MÀ KHÔNG phải sửa hay
// deploy lại web: app tự hỏi máy chủ người này có quyền gì rồi báo lại cho chính app, và tự bấm nút Họp sẵn có của trang chat.
// Chỉ ES5, không phụ thuộc trang (trang web đổi giao diện thì phần tử tìm không thấy → mục Họp chỉ không hiện, không gây lỗi).
(function () {
  if (window.__epChatInject) return;
  window.__epChatInject = true;
  var host = window.chrome && window.chrome.webview;
  function post(message) {
    try { if (host) host.postMessage(message); } catch (e) { /* trang đang đóng */ }
  }

  // Họp chuyển sang thanh điều hướng trái của app: ẩn nút Họp ở khung chat (vẫn bấm được bằng mã) và bỏ dòng mô tả ở hộp "Họp bằng link".
  var css = 'button[aria-label="Họp"]{display:none!important}' +
    '[role="dialog"][aria-labelledby="chat-meeting"] h3+p{display:none!important}';
  function addStyle() {
    var style = document.createElement('style');
    style.setAttribute('data-ep-assistant', 'chat');
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }
  if (document.head || document.documentElement) addStyle();
  else document.addEventListener('DOMContentLoaded', addStyle);

  // App → trang: người dùng bấm mục "Họp" → bấm nút Họp của trang chat (chờ tới 4 giây vì nút nằm ở danh sách chat nội bộ, có thể vừa đổi tab).
  window.__epOpenMeetings = function () {
    if (document.querySelector('[role="dialog"][aria-labelledby="chat-meeting"]')) return;
    var tries = 0;
    (function attempt() {
      var button = document.querySelector('button[aria-label="Họp"]');
      if (button) { button.click(); return; }
      if (++tries < 40) window.setTimeout(attempt, 100);
    })();
  };

  // Báo app người này có phân hệ Tài liệu (danh mục phân hệ ĐÃ lọc theo quyền vào phân hệ, cùng nguồn với web) và Họp bằng link có dùng được không
  // (cấu hình cuộc gọi của công ty, cùng nguồn với trang chat). Mất mạng hay phiên chưa sẵn sàng: thử lại sau.
  var last = {};
  function report(type, available) {
    if (last[type] === available) return;
    last[type] = available;
    post({ type: type, available: available });
  }
  function getJson(url) {
    return fetch(url, { credentials: 'same-origin', cache: 'no-store' }).then(function (response) {
      if (!response.ok) throw new Error(String(response.status));
      return response.json();
    });
  }
  function check() {
    var ok = true;
    var fail = function () { ok = false; };
    var catalog = getJson('/api/platform/v1/modules/catalog').then(function (payload) {
      var modules = (payload && payload.modules) || [];
      report('documents', modules.some(function (m) { return m && m.key === 'shared' && m.entitlementStatus === 'active'; }));
    }).catch(fail);
    var calls = getJson('/api/realtime/v1/calls/config').then(function (config) {
      report('meetings', !!(config && config.enabled));
    }).catch(fail);
    Promise.all([catalog, calls]).then(function () { window.setTimeout(check, ok ? 5 * 60 * 1000 : 20 * 1000); });
  }
  // Chờ trang sẵn sàng (đã có phiên) rồi mới hỏi; app đặt `ready` sau khi trang chat tải xong.
  if (document.readyState === 'complete') window.setTimeout(check, 800);
  else window.addEventListener('load', function () { window.setTimeout(check, 800); });
})();
