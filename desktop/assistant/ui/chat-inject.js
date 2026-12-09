// Script app chèn vào TRANG CHAT (WebView2, mọi lần nạp trang), để các mục "Tài liệu", "Họp", "Lịch" và "Đơn từ" ở thanh điều hướng trái hoạt động MÀ KHÔNG phải sửa hay
// deploy lại web: app tự hỏi máy chủ người này có quyền gì rồi báo lại cho chính app.
// Chỉ ES5, không phụ thuộc trang (trang web đổi giao diện thì phần tử tìm không thấy → mục Họp chỉ không hiện, không gây lỗi).
(function () {
  if (window.__epChatInject) return;
  window.__epChatInject = true;
  var host = window.chrome && window.chrome.webview;
  function post(message) {
    try { if (host) host.postMessage(message); } catch (e) { /* trang đang đóng */ }
  }

  // Họp chuyển sang mục riêng ở thanh điều hướng trái của app (cửa sổ Họp): ẩn nút Họp cũ ở khung chat và bỏ dòng mô tả ở hộp "Họp bằng link" (nếu còn hiện).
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
      // Khu Nhân sự (cả phân hệ HRM, khoá `requests` giữ như cũ): hiện khi người này có phân hệ HRM đang hoạt động (danh mục đã lọc theo quyền vào phân hệ, như web).
      report('requests', modules.some(function (m) { return m && m.key === 'hrm' && m.entitlementStatus === 'active'; }));
      // Dự án & Công việc, Quy trình, Mạng nội bộ, Văn thư: cả phân hệ mở nhúng trong khung; hiện khi người này có phân hệ đang hoạt động (danh mục đã lọc theo quyền vào phân hệ).
      var has = function (key) { return modules.some(function (m) { return m && m.key === key && m.entitlementStatus === 'active'; }); };
      report('projects', has('workspace'));
      report('procedures', has('procedure-engine'));
      report('social', has('social'));
      report('correspondence', has('correspondence'));
      report('crm', has('crm'));
      report('finance', has('finance'));
    }).catch(fail);
    // Lịch biểu là ứng dụng lõi (không nằm trong danh mục phân hệ): hiện khi người này là quản trị tenant hoặc có một quyền `core.calendar.*`
    // (mọi quyền lịch đều kéo theo quyền xem lịch). Cùng nguồn với web: `permissions` của `/api/auth/v1/me`.
    var me = getJson('/api/auth/v1/me').then(function (principal) {
      var permissions = (principal && principal.permissions) || [];
      var roles = (principal && principal.roles) || [];
      var admin = permissions.indexOf('tenant.manage') >= 0 || roles.indexOf('tenant-admin') >= 0;
      report('calendar', admin || permissions.some(function (key) { return String(key).indexOf('core.calendar.') === 0; }));
    }).catch(fail);
    var calls = getJson('/api/realtime/v1/calls/config').then(function (config) {
      report('meetings', !!(config && config.enabled));
    }).catch(fail);
    Promise.all([catalog, calls, me]).then(function () { window.setTimeout(check, ok ? 5 * 60 * 1000 : 20 * 1000); });
  }
  // Chờ trang sẵn sàng (đã có phiên) rồi mới hỏi; app đặt `ready` sau khi trang chat tải xong.
  if (document.readyState === 'complete') window.setTimeout(check, 800);
  else window.addEventListener('load', function () { window.setTimeout(check, 800); });
})();
