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
  // Vị trí icon của web mà thanh điều hướng dùng (khớp `brand_icons::SLOTS` của app).
  var BRAND_SLOTS = ['header.notifications', 'module.chat', 'module.workspace', 'module.procedure', 'module.calendar', 'module.hrm', 'module.shared',
    'module.correspondence', 'module.crm', 'module.finance', 'module.inventory', 'module.maintenance', 'module.report', 'module.mail', 'module.connect', 'module.social', 'module.assistant', 'nav.settings'];
  var brandKey = null;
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
      report('inventory', has('inventory'));
      report('maintenance', has('maintenance'));
    }).catch(fail);
    // Lịch biểu, Báo cáo là ứng dụng lõi (không nằm trong danh mục phân hệ): hiện khi người này là quản trị tenant hoặc có một quyền `core.calendar.*`
    // (mọi quyền lịch đều kéo theo quyền xem lịch). Cùng nguồn với web: `permissions` của `/api/auth/v1/me`.
    var me = getJson('/api/auth/v1/me').then(function (principal) {
      var permissions = (principal && principal.permissions) || [];
      var roles = (principal && principal.roles) || [];
      var admin = permissions.indexOf('tenant.manage') >= 0 || roles.indexOf('tenant-admin') >= 0;
      report('calendar', admin || permissions.some(function (key) { return String(key).indexOf('core.calendar.') === 0; }));
      // Báo cáo (`/reports`) cũng là ứng dụng lõi: hiện khi quản trị tenant hoặc có một quyền `report.*` (mọi quyền báo cáo kéo theo `report.access`, như trang web).
      report('reports', admin || permissions.some(function (key) { return String(key).indexOf('report.') === 0; }));
      // Thư (`/mail`) cũng là ứng dụng lõi: hiện khi quản trị tenant hoặc có một quyền `mail.*` (`mail.settings` đã gồm `mail.use`, như trang web).
      report('mail', admin || permissions.some(function (key) { return String(key).indexOf('mail.') === 0; }));
    }).catch(fail);
    // Khách hàng (SVN Connect, `/customers`) cũng là ứng dụng lõi: hiện khi công ty bật Connect và người này xem được hộp thư khách (`connect.inbox.view`)
    // hoặc chat với khách của mình (`connect.invite.manage`): đúng `capabilities` mà màn Khách hàng của web dùng. Máy chủ chưa có API (404) thì ẩn.
    var connect = getJson('/api/platform/v1/connect/capabilities').then(function (caps) {
      setCustomers(!!(caps && caps.enabled && (caps.canView || caps.canChat)));
    }, function (error) {
      // 403/404: không dùng được (ẩn khu); hết phiên (401), lỗi mạng/máy chủ: giữ như cũ và thử lại sớm.
      var status = Number(error && error.message);
      if (status === 403 || status === 404) setCustomers(false);
      else fail();
    });
    var calls = getJson('/api/realtime/v1/calls/config').then(function (config) {
      report('meetings', !!(config && config.enabled));
    }).catch(fail);
    // Icon phân hệ của web (Brand Studio, cùng bộ icon thanh bên của web): gửi app để thanh điều hướng của trợ lý dùng đúng icon đó. App lọc
    // sạch trước khi vẽ (`brand_icons.rs`). Chỉ gửi khi danh mục đổi; lỗi thì giữ icon sẵn có của app.
    getJson('/api/platform/v1/brand/slots/manifest').then(function (manifest) {
      var slots = (manifest && manifest.slots) || {};
      var icons = {};
      BRAND_SLOTS.forEach(function (id) {
        var item = slots[id];
        if (item && item.model) icons[id] = { iconId: item.iconId, version: item.version, model: item.model };
      });
      var key = (manifest && manifest.hash) || Object.keys(icons).join(',');
      if (key === brandKey) return;
      brandKey = key;
      post({ type: 'brand-icons', icons: icons });
    }).catch(function () { /* giữ icon sẵn có */ });
    Promise.all([catalog, calls, me, connect]).then(function () { window.setTimeout(check, ok ? 5 * 60 * 1000 : 20 * 1000); });
  }
  // Số hội thoại khách có tin chưa đọc (huy hiệu khu Khách hàng): cùng nguồn với huy hiệu "Khách hàng" của web (`/api/platform/v1/connect/unread`, đếm
  // hội thoại trong phạm vi người này thấy có tin khách chưa đọc). Hỏi lại mỗi 30 giây khi người này có khu, ngay khi cửa sổ được chọn lại, và khi trang chat
  // báo số chưa đọc đổi (tin khách của mình nằm trong chat nội bộ). Không có khu thì báo 0 một lần và thôi hỏi.
  var customers = false;
  var customersTimer = null;
  var unreadBusy = false;
  function setCustomers(available) {
    report('customers', available);
    if (available === customers) return;
    customers = available;
    if (customersTimer) { window.clearInterval(customersTimer); customersTimer = null; }
    if (available) {
      customersTimer = window.setInterval(refreshCustomersUnread, 30 * 1000);
      refreshCustomersUnread();
    } else {
      postCustomersUnread(0);
    }
  }
  var lastCustomersUnread = null;
  function postCustomersUnread(count) {
    if (count === lastCustomersUnread) return;
    lastCustomersUnread = count;
    post({ type: 'customers-unread', count: count });
  }
  function refreshCustomersUnread() {
    if (!customers || unreadBusy) return;
    unreadBusy = true;
    getJson('/api/platform/v1/connect/unread').then(function (payload) {
      var count = Number(payload && payload.unread);
      if (isFinite(count) && count >= 0) postCustomersUnread(Math.floor(count));
    }).catch(function () { /* giữ số cũ, lần sau hỏi lại */ }).then(function () { unreadBusy = false; });
  }
  var soonTimer = null;
  function refreshCustomersSoon() {
    if (!customers) return;
    if (soonTimer) window.clearTimeout(soonTimer);
    soonTimer = window.setTimeout(function () { soonTimer = null; refreshCustomersUnread(); }, 1500);
  }
  window.addEventListener('focus', refreshCustomersSoon);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refreshCustomersSoon(); });
  // Trang chat báo app số chưa đọc của chat (`{type:'unread'}`) qua `chrome.webview.postMessage`: soi tin đó (không đổi tin) để hỏi lại số của khách ngay.
  if (host && typeof host.postMessage === 'function') {
    try {
      var original = host.postMessage;
      host.postMessage = function (message) {
        try {
          var data = typeof message === 'string' ? JSON.parse(message) : message;
          if (data && data.type === 'unread') refreshCustomersSoon();
        } catch (e) { /* không phải JSON: bỏ qua */ }
        return original.apply(host, arguments);
      };
    } catch (e) { /* không ghi đè được: chỉ hỏi định kỳ */ }
  }

  // Chờ trang sẵn sàng (đã có phiên) rồi mới hỏi; app đặt `ready` sau khi trang chat tải xong.
  if (document.readyState === 'complete') window.setTimeout(check, 800);
  else window.addEventListener('load', function () { window.setTimeout(check, 800); });
})();
