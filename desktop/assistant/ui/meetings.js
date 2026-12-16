// Khu "Họp" của trợ lý: thiết lập cuộc họp trực tuyến, danh sách phòng họp của tôi và PHÒNG HỌP ngay trong cùng không gian (bấm "Vào họp" thì phòng họp hiện ở vùng bên phải, không mở cửa sổ mới).
// Bố cục cột trái theo mẫu "Họp trực tuyến" như web: Người tổ chức, Chức danh/Phòng ban (của người tổ chức), Tên + thời gian BẮT ĐẦU, khung Đường dẫn phòng họp (Tạo
// cuộc họp; hàng "N thành viên" + Mời), ô cho khách, bảng Danh sách phòng họp 3 cột (Tên phòng họp | Link | Chi tiết "…": Xem chi tiết, Vào họp, Sao chép link, Chia sẻ
// vào chat, khách, Thu hồi). Thanh chia giữa cột trái và phòng họp kéo được (nhớ vị trí).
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
    '#room{flex:1;min-width:0;display:flex;flex-direction:column;background:var(--soft);container-type:inline-size}',
    // Phòng họp bị kéo hẹp (thanh chia): nút đầu phòng chỉ còn biểu tượng (có tooltip), tên phòng vẫn còn chỗ.
    '@container (max-width:480px){.rhead .btn span{display:none}.rhead .btn{padding:0 8px}}',
    'body.narrow #side{flex:1;width:auto;max-width:none;border-right:0}body.narrow #room{display:none}body.narrow.in-room #side{display:none}body.narrow.in-room #room{display:flex}',
    '.head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line)}.head h1{flex:1;margin:0;font-size:15px}',
    '.scroll{flex:1;min-height:0;overflow:auto;padding:10px 12px 14px;display:flex;flex-direction:column;gap:10px}',
    '.f{display:flex;flex-direction:column;gap:5px;min-width:0}.f>label,.f .lbl{font-size:12.5px;font-weight:600;color:#334155}.f .lh{display:flex;align-items:center;justify-content:space-between;gap:8px}.f .cnt{font-size:11.5px;color:var(--mute);font-weight:400}',
    '.grid{display:grid;grid-template-columns:1fr;gap:8px}',
    'input,textarea{width:100%;min-width:0;height:34px;padding:0 10px;border:1px solid var(--field);border-radius:8px;font:inherit;color:var(--text);background:#fff}textarea{height:auto;padding:7px 10px;resize:vertical}',
    'input:focus,textarea:focus{outline:0;border-color:var(--go);box-shadow:0 0 0 3px rgb(22 163 74/14%)}input[readonly]{background:var(--soft)}',
    '.ro{text-align:center;color:var(--sub);text-overflow:ellipsis}.ro:focus{border-color:var(--field);box-shadow:none}',
    '.two{display:flex;flex-wrap:wrap;gap:6px}.two .t{flex:1 1 150px}.two .w{flex:1 1 150px;max-width:210px;font-size:12px}body.narrow .two .w{max-width:none}',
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
    'td .meta{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;margin-top:2px;font-size:11px;color:var(--sub)}td .meta .rl{margin-top:0}',
    '.ll{display:flex;flex-direction:column;gap:1px;min-width:0}.ll+.ll{margin-top:6px}.ll .lb{margin-top:0}.ll .lt{display:flex;align-items:flex-start;gap:4px;min-width:0}.ll .u{flex:1;min-width:0;padding-top:3px;overflow-wrap:anywhere}',
    '.cp{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:1px solid var(--line);border-radius:6px;background:#fff;color:var(--sub);flex:none}.cp:hover{border-color:var(--go);color:var(--go-strong)}.cp svg{width:13px;height:13px}',
    // Hàng mời trong khung đường dẫn: icon nhóm người + "N thành viên" (bấm để ẩn/hiện chip) + nút xanh "Mời"; chip gọn bên dưới, nhiều thì "Xem thêm".
    '.invrow{display:flex;align-items:center;gap:6px}.mbtn{flex:1;min-width:0;height:34px;display:flex;align-items:center;gap:8px;padding:0 10px;border:1px dashed var(--field);border-radius:8px;background:var(--soft);color:var(--sub);font-style:italic;text-align:left}',
    '.mbtn svg{width:20px;height:20px;color:var(--blue)}.mbtn span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.mbtn:hover{border-color:var(--go)}',
    '.chosen{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}.chosen li{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:3px 3px 3px 8px;border-radius:6px;background:var(--soft)}',
    '.chosen .tx{flex:1;min-width:0}.chosen b{display:block;font-size:12.5px;font-weight:600;overflow-wrap:anywhere}.chosen small{display:block;font-size:11px;color:var(--mute);overflow-wrap:anywhere}',
    '.chosen li.grp{padding-left:3px;background:rgb(22 163 74/8%)}.chosen .tg{display:flex;align-items:center;gap:4px;flex:1;min-width:0;border:0;background:transparent;padding:0;text-align:left;min-height:32px}.chosen .cv{width:14px;color:var(--mute);flex:none}',
    '.chosen .mem{list-style:none;margin:2px 0 0;padding:4px 0 0 18px;flex:1 1 100%;display:flex;flex-direction:column;gap:2px;border-top:1px solid var(--line)}.chosen .mem li{background:transparent;padding:0}',
    // Bảng chọn: giữa cửa sổ, chiếm gần hết khung hẹp; đầu (tab, tìm) và chân (số người, Huỷ/Xong) cố định, chỉ danh sách cuộn.
    '.picker{position:fixed;z-index:25;left:50%;top:50%;transform:translate(-50%,-50%);display:flex;flex-direction:column;gap:10px;width:min(600px,calc(100vw - 16px));height:min(680px,calc(100vh - 16px));padding:12px;border:1px solid var(--line);border-radius:12px;background:#fff;box-shadow:0 18px 48px rgb(15 23 42/28%)}',
    '.pickbg{position:fixed;inset:0;z-index:24;background:rgb(15 23 42/35%)}.picker .ph0{display:flex;align-items:center;justify-content:space-between;gap:8px}.picker .ph0 h2{margin:0;font-size:15px;font-weight:700;color:var(--text);text-transform:none;letter-spacing:0}',
    '.picker .ph1{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px}.picker .ptabs{display:flex;gap:2px;padding:2px;border-radius:8px;background:var(--soft)}',
    '.picker .ptab{border:0;background:transparent;border-radius:6px;padding:0 12px;min-height:32px;font-weight:600;font-size:12.5px;color:var(--sub)}.picker .ptab.on{background:#fff;color:var(--blue);box-shadow:0 1px 2px rgb(15 23 42/12%)}',
    '.picker .ph2{display:flex;flex-wrap:wrap;gap:6px}.picker .ph2 input{flex:1 1 180px;min-width:0}',
    '.picker .opts{flex:1;min-height:0;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:4px}',
    '.picker .uh{display:flex;align-items:center;gap:4px;min-height:40px;border-bottom:1px solid #f1f5f9}.picker .uh.solo{padding:0 8px;font-weight:700;font-size:12px;color:var(--mute)}.picker .uh label{display:flex;align-items:center;gap:8px;flex:1;min-width:0;cursor:pointer}',
    '.picker .uh b{flex:1;min-width:0;font-size:13px;line-height:1.3;overflow-wrap:anywhere}.picker .uh small{flex:none;color:var(--mute);font-size:11px}.picker .cv{color:var(--mute);font-size:12px;width:28px;height:28px}',
    '.picker input[type=checkbox]{width:16px;height:16px;margin:0;flex:none;accent-color:var(--go)}',
    '.picker .pr{display:flex;align-items:center;gap:10px;padding:6px 8px;min-height:40px;border-radius:6px;cursor:pointer}.picker .pr:hover{background:#f1f5f9}.picker .pr span{min-width:0}.picker .pr b{display:block;font-size:13px;font-weight:600;line-height:1.3;overflow-wrap:anywhere}.picker .pr small{display:block;font-size:11.5px;margin-top:1px;color:var(--mute);overflow-wrap:anywhere}',
    '.picker .ft{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px;font-size:12px;color:var(--sub)}.picker .ft .bad{color:var(--danger)}.picker .fb{display:flex;gap:8px;margin-left:auto}.picker .fb .btn{height:34px;min-width:72px}',
    'td .nm{font-weight:600}td .mt{color:var(--mute);font-size:11px;margin-top:1px}td .u{color:var(--sub);font-size:11.5px}tr.new td{background:rgb(22 163 74/7%)}tr.live td{background:rgb(22 163 74/12%)}',
    '.menu{position:fixed;z-index:20;min-width:200px;max-width:calc(100vw - 16px);display:flex;flex-direction:column;padding:4px;border:1px solid var(--line);border-radius:10px;background:#fff;box-shadow:0 12px 32px rgb(15 23 42/18%)}',
    '.menu>button,.menu .cf button{display:flex;align-items:center;gap:8px;height:32px;padding:0 10px;border:0;border-radius:6px;background:transparent;text-align:left;font-size:12.5px}.menu>button:hover,.menu .cf button:hover,.menu label:hover{background:#f1f5f9}',
    '.menu>button:disabled{opacity:.5;cursor:default}.menu .dg{color:var(--danger)}.menu label{display:flex;align-items:center;gap:8px;height:32px;padding:0 10px;border-radius:6px;font-size:12.5px;cursor:pointer}.menu label input{width:15px;height:15px;margin:0;accent-color:var(--go)}',
    '.menu .cf{display:flex;gap:4px;border-top:1px solid #f1f5f9;padding-top:4px}.menu .cf button{flex:1;justify-content:center}',
    '.rhead{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--line);background:#fff}.rhead .t{flex:1;min-width:0;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.live-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--live);margin-right:6px}',
    '#frameBox{flex:1;min-height:0;position:relative;background:#0f172a}#frameBox iframe{position:absolute;inset:0;width:100%;height:100%;border:0}',
    '.ph{margin:auto;max-width:380px;padding:24px;text-align:center;color:var(--mute)}.ph svg{width:36px;height:36px;color:#9ca3af;margin-bottom:8px}',
    '.toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);display:flex;align-items:center;gap:10px;max-width:calc(100vw - 24px);padding:7px 8px 7px 13px;border-radius:8px;background:#1f2937;color:#fff;z-index:30}.toast.bad{background:var(--danger)}',
    '.toast button{flex:none;height:28px;padding:0 10px;border:0;border-radius:6px;background:#fff;color:#1f2937;font-weight:700}',
    // Hộp nhỏ (Xem chi tiết) và hộp Chia sẻ vào chat: cùng khuôn bảng chọn, đầu/chân cố định, chỉ phần giữa cuộn.
    '.picker.dlg{height:auto;max-height:calc(100vh - 16px);width:min(520px,calc(100vw - 16px))}.picker .pbody{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:10px}',
    '.picker dl{display:grid;grid-template-columns:max-content 1fr;gap:5px 12px;margin:0}.picker dt{color:var(--mute);font-weight:600}.picker dd{margin:0;min-width:0;overflow-wrap:anywhere;white-space:pre-wrap}',
    '.picker .plist{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:6px 12px}.picker .plist b{display:block;font-weight:600;overflow-wrap:anywhere}.picker .plist small{display:block;font-size:11px;color:var(--mute);overflow-wrap:anywhere}',
    '.picker .sub{margin:2px 0 0;color:var(--mute);font-size:12px}.picker h3{margin:0;font-size:12.5px;font-weight:700}',
    '.picker .prev{flex:none;margin:0;padding:7px 10px;border-left:3px solid var(--go);border-radius:4px;background:var(--soft);font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:84px;overflow:hidden;-webkit-mask-image:linear-gradient(to bottom,#000 70%,transparent);mask-image:linear-gradient(to bottom,#000 70%,transparent)}',
    // Đang mở hộp (chia sẻ, chọn người): thông báo nhỏ lên đầu để không che nút ở chân hộp.
    '.pickbg~.toast{top:12px;bottom:auto}',
    '.picker .sopt{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px}.picker .sopt input[type=text]{flex:1 1 220px}.picker .sopt label{display:flex;align-items:center;gap:6px;font-weight:600;min-height:34px;cursor:pointer}',
    '.picker .tg2{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:5px}.picker .tg2 li{display:inline-flex;flex-wrap:wrap;align-items:center;gap:3px 6px;max-width:100%;padding:2px 3px 2px 9px;border:1px solid var(--line);border-radius:999px;background:var(--soft);font-size:12px}',
    '.picker .tg2 li.ok{border-color:rgb(22 163 74/45%);color:var(--go-strong)}.picker .tg2 li.bad{border-color:rgb(185 28 28/45%);border-radius:10px;background:rgb(185 28 28/6%);color:var(--danger)}.picker .tg2 b{font-weight:600;overflow-wrap:anywhere}.picker .tg2 small{font-size:11px;overflow-wrap:anywhere}',
    '.picker .tg2 button{height:24px;min-width:24px;padding:0 6px;border:0;border-radius:999px;background:transparent;color:inherit;font-size:11.5px;font-weight:600}.picker .tg2 button:hover{background:#e2e8f0}',
    '.picker .opts .pr.on{background:rgb(37 99 235/7%)}',
    // Thanh chia kéo được giữa cột trái và phòng họp (ẩn khi khung hẹp); lớp phủ lúc kéo để khung phòng họp (iframe) không nuốt sự kiện chuột.
    '#split{position:relative;z-index:5;flex:0 0 8px;margin:0 -4px;cursor:col-resize;touch-action:none;outline:0}#split::after{content:"";position:absolute;left:3px;top:50%;width:2px;height:44px;transform:translateY(-50%);border-radius:2px;background:#cbd5e1}',
    '#split:hover::after,#split:focus-visible::after,body.dragging #split::after{background:var(--go)}body.narrow #split{display:none}.dragcover{position:fixed;inset:0;z-index:40;cursor:col-resize}body.dragging{user-select:none}'
  ].join('\n');
  var ICON = {
    video: '<path d="m16 13 5.2 3.1a.5.5 0 0 0 .8-.4V8.3a.5.5 0 0 0-.8-.4L16 11"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
    back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    guest: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.59 13.51 6.83 3.98"/><path d="m15.41 6.51-6.82 3.98"/>'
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
  /** Thông báo nhỏ; `action` = { label, run } thêm một nút (vd. "Chia sẻ" sau khi tạo phòng), giữ lâu hơn. */
  function toast(text, bad, action) {
    var old = document.querySelector('.toast'); if (old) old.remove();
    var t = el('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status' }, [el('span', { text: text }),
      action ? el('button', { type: 'button', text: action.label, onclick: function () { t.remove(); action.run(); } }) : null]);
    document.body.appendChild(t);
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.remove(); }, action ? 7000 : 3000);
  }
  function fmtTime(iso) {
    if (!iso || isNaN(Date.parse(iso))) return '';
    return new Date(iso).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  /** Nội dung tin chia sẻ (khớp `meetingShareMessage` của web): ghi chú, lời mời + giờ bắt đầu + link, link khách CHỈ khi chủ phòng tích "Kèm link cho khách". */
  function shareText(m, note, withGuest) {
    var parts = [], memo = String(note || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (memo) parts.push(memo);
    var when = m.scheduledAt && !isNaN(Date.parse(m.scheduledAt)) ? ' (' + new Date(m.scheduledAt).toLocaleString('vi-VN') + ')' : '';
    parts.push('Mời bạn tham gia cuộc họp "' + m.title + '"' + when + ':\n' + m.url);
    if (m.isOwner && withGuest && m.guestUrl) parts.push('Link cho khách (người ngoài công ty, không cần tài khoản):\n' + m.guestUrl);
    return parts.join('\n\n');
  }
  function asMeeting(v) {
    if (!v || typeof v !== 'object' || !v.id || !v.code || !v.title) return null;
    var people = Array.isArray(v.participants) ? v.participants.filter(function (p) { return p && typeof p.userId === 'string' && p.userId; }).map(function (p) {
      return { userId: p.userId, name: typeof p.name === 'string' && p.name ? p.name : 'Người dùng', role: [p.positionName, p.unitName].filter(function (x) { return typeof x === 'string' && x.trim(); }).join(' · ') };
    }) : [];
    return { id: String(v.id), code: String(v.code), title: String(v.title), scheduledAt: v.scheduledAt, createdAt: v.createdAt, description: typeof v.description === 'string' ? v.description : '',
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

  var S = { mine: [], lastCreated: null, people: [], byId: {}, roots: [], unitById: {}, positions: [], openChip: null, chosen: [], showChips: true, allChips: false, me: '', loading: true, error: '', room: null, sort: null, widths: {}, menuFor: null };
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
      el('button', { class: 'btn sm', title: 'Về danh sách', 'aria-label': 'Về danh sách', html: svg('back') + '<span>Danh sách</span>', onclick: leaveRoom, id: 'backBtn' }),
      el('div', { class: 't' }, [el('span', { class: 'live-dot' }), document.createTextNode(room.title)]),
      el('button', { class: 'btn sm', title: 'Sao chép link', 'aria-label': 'Sao chép link', html: svg('copy') + '<span>Sao chép link</span>', onclick: function () { copy(location.origin + '/meet/' + encodeURIComponent(room.code)); } }),
      el('button', { class: 'btn sm', title: 'Rời phòng', 'aria-label': 'Rời phòng', html: svg('x') + '<span>Rời phòng</span>', onclick: leaveRoom })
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
      el('button', { type: 'button', role: 'menuitem', html: svg('info') + '<span>Xem chi tiết</span>', onclick: function () { closeMenu(); openDetails(meeting); } }),
      el('button', { type: 'button', role: 'menuitem', html: svg('video') + '<span>' + (live ? 'Đang ở phòng này' : 'Vào họp') + '</span>', disabled: !!live, onclick: function () { closeMenu(); enterRoom(meeting.code, meeting.title); } }),
      el('button', { type: 'button', role: 'menuitem', html: svg('copy') + '<span>Sao chép link</span>', onclick: function () { closeMenu(); copy(meeting.url, 'Đã sao chép link nội bộ.'); } }),
      el('button', { type: 'button', role: 'menuitem', html: svg('share') + '<span>Chia sẻ vào chat</span>', onclick: function () { closeMenu(); openShare(meeting); } })
    ];
    // Bật/tắt khách, link khách, thu hồi chỉ của người tạo.
    if (meeting.isOwner) {
      var toggle = el('input', { type: 'checkbox' }); toggle.checked = meeting.allowGuests === true;
      toggle.addEventListener('change', function () { toggle.disabled = true; setGuests(meeting, toggle.checked).then(function () { closeMenu(); }); });
      items.push(el('label', { title: GUEST_HINT }, [toggle, document.createTextNode('Cho phép khách tham gia')]));
      if (meeting.allowGuests && meeting.guestUrl) {
        items.push(el('button', { type: 'button', role: 'menuitem', html: svg('guest') + '<span>Sao chép link cho khách</span>', onclick: function () { closeMenu(); copy(meeting.guestUrl, 'Đã sao chép link cho khách.'); } }));
      }
      var remove = el('button', { type: 'button', role: 'menuitem', class: 'dg', title: 'Thu hồi link: không ai vào được bằng link này nữa', html: svg('trash') + '<span>Thu hồi</span>' });
      remove.addEventListener('click', function () {
        var confirm = el('div', { class: 'cf' }, [
          el('button', { type: 'button', class: 'dg', text: 'Xác nhận thu hồi', onclick: function () { revoke(meeting); } }),
          el('button', { type: 'button', text: 'Không', onclick: function () { confirm.replaceWith(remove); } })
        ]);
        remove.replaceWith(confirm); placeMenu(anchor);
      });
      items.push(remove);
    }
    menuNode = el('div', { class: 'menu', role: 'menu', 'aria-label': 'Thao tác: ' + meeting.title }, items);
    menuNode.style.visibility = 'hidden';
    document.body.appendChild(menuNode);
    menuPlace = function () { placeMenu(anchor); };
    menuPlace();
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
  // Đúng mẫu 3 cột: Tên phòng họp (dưới tên: giờ bắt đầu · N thành viên · Chủ phòng/Mời bởi · Có khách) | Link (Link của tôi, Link khách của phòng mình; đủ link,
  // xuống dòng, nút sao chép nhỏ) | Chi tiết ("…"). Danh sách người tham gia ở "Xem chi tiết".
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
  function membersText(m) { return m.participants.length ? m.participants.length + ' thành viên' : 'Chưa mời ai'; }
  /** Một link: nhãn nhỏ, link đủ (xuống dòng) và nút sao chép nhỏ. */
  function linkLine(label, url, copied) {
    return el('div', { class: 'll' }, [el('div', { class: 'lb', text: label }), el('div', { class: 'lt' }, [el('span', { class: 'u', text: url }),
      el('button', { type: 'button', class: 'cp', title: 'Sao chép ' + label.toLowerCase(), 'aria-label': 'Sao chép ' + label.toLowerCase(), html: svg('copy'), onclick: function () { copy(url, copied); } })])]);
  }
  function linkLines(m) {
    return [linkLine('Link của tôi', m.url, 'Đã sao chép link nội bộ.'), m.isOwner && m.guestUrl ? linkLine('Link khách', m.guestUrl, 'Đã sao chép link khách.') : null];
  }
  function row(meeting) {
    var live = S.room && S.room.code === meeting.code;
    var isNew = S.lastCreated === meeting.id;
    var when = fmtTime(meeting.scheduledAt);
    var more = el('button', { type: 'button', class: 'ico more', title: 'Chi tiết', 'aria-label': 'Chi tiết: ' + meeting.title, 'aria-haspopup': 'menu', html: svg('more') });
    more.addEventListener('click', function () { if (S.menuFor === meeting.id) closeMenu(); else openMenu(meeting, more); });
    return el('tr', { class: (isNew ? 'new' : '') + (live ? ' live' : '') }, [
      el('td', {}, [
        el('div', { class: 'nm' }, [live ? el('span', { class: 'live-dot', title: 'Đang ở phòng này' }) : null, document.createTextNode(meeting.title)]),
        el('div', { class: 'meta' }, [
          when ? el('span', { text: when }) : null,
          el('span', { text: membersText(meeting) }),
          el('span', { class: meeting.isOwner ? 'rl own' : 'rl inv', text: meeting.isOwner ? 'Chủ phòng' : 'Mời bởi ' + (meeting.createdByName || 'đồng nghiệp') }),
          meeting.allowGuests ? el('span', { class: 'tag', text: 'Có khách' }) : null
        ])
      ]),
      el('td', {}, linkLines(meeting)),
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

  // ---- người tổ chức (chính mình) + danh bạ và sơ đồ tổ chức để chọn người tham gia HÀNG LOẠT; lỗi thì để trống ----
  function loadPeople() {
    request('/api/auth/v1/me').then(function (me) {
      if (!me || typeof me !== 'object') return;
      F.organizer.value = me.displayName || me.email || '';
      S.me = String(me.userId || '').toLowerCase();
      return Promise.all([request('/api/platform/v1/people'), request('/api/platform/v1/people/organization').catch(function () { return null; })]).then(function (got) {
        var list = got[0] && Array.isArray(got[0].people) ? got[0].people : Array.isArray(got[0]) ? got[0] : [];
        var org = got[1] && Array.isArray(got[1].placements) && Array.isArray(got[1].units) ? got[1] : { placements: [], units: [] };
        buildDirectory(list, org);
        // Chức danh/Phòng ban CỦA NGƯỜI TỔ CHỨC (chính mình) theo sơ đồ tổ chức; không có thì ẩn ô.
        var mine = org.placements.filter(function (x) { return x && String(x.userId || '').toLowerCase() === S.me; })[0];
        var myUnit = mine && mine.unitId ? S.unitById[mine.unitId] : null;
        var role = [mine && mine.positionName ? String(mine.positionName).trim() : '', myUnit ? myUnit.name : ''].filter(Boolean).join(' · ');
        F.role.value = role; F.role.title = role; F.roleBox.hidden = !role;
        renderChosen();
      });
    }).catch(function () { /* chỉ để hiển thị */ });
  }
  /**
   * Danh bạ (người đang hoạt động, trừ chính mình) + cây đơn vị: mỗi đơn vị có người trực thuộc và đơn vị con; chức danh gom người ở mọi phòng.
   * Cùng cách gom với web (`meeting-participants-model.ts`).
   */
  function buildDirectory(list, org) {
    var units = {}, roots = [];
    org.units.forEach(function (u) { if (u && u.id) units[u.id] = { id: u.id, name: String(u.name || 'Đơn vị'), parentId: u.parentId || null, sort: Number(u.sortOrder) || 0, children: [], people: [] }; });
    Object.keys(units).forEach(function (id) {
      var u = units[id], parent = u.parentId && u.parentId !== id ? units[u.parentId] : null;
      if (parent) parent.children.push(u); else roots.push(u);
    });
    var where = {}; org.placements.forEach(function (p) { if (p && p.userId) where[String(p.userId).toLowerCase()] = p; });
    var positions = {};
    S.people = list.filter(function (p) { return p && p.id && String(p.id).toLowerCase() !== S.me; }).map(function (p) {
      var id = String(p.id).toLowerCase(), w = where[id], unit = w && w.unitId ? units[w.unitId] : null;
      var position = w && w.positionName ? String(w.positionName).trim() : '';
      return { id: id, name: p.fullName || p.email || 'Người dùng', position: position, unit: unit, role: [position, unit ? unit.name : ''].filter(Boolean).join(' · ') };
    }).sort(function (a, b) { return collator.compare(a.name, b.name); });
    S.byId = {};
    S.people.forEach(function (p) {
      S.byId[p.id] = p;
      if (p.unit) p.unit.people.push(p);
      if (p.position) (positions[p.position] = positions[p.position] || []).push(p.id);
    });
    function sortTree(nodes) { nodes.sort(function (a, b) { return a.sort - b.sort || collator.compare(a.name, b.name); }); nodes.forEach(function (n) { sortTree(n.children); }); }
    sortTree(roots);
    S.roots = roots;
    S.unitById = units;
    S.positions = Object.keys(positions).sort(collator.compare).map(function (name) { return { name: name, ids: positions[name] }; });
  }
  /** Mọi người trong đơn vị và các đơn vị con. */
  function unitIds(unit) {
    var ids = unit.people.map(function (p) { return p.id; });
    unit.children.forEach(function (c) { ids = ids.concat(unitIds(c)); });
    return ids.filter(function (id, i) { return ids.indexOf(id) === i; });
  }
  function personOf(id) { return S.byId[id] || { id: id, name: 'Người dùng', role: '' }; }
  function addIds(list, ids) { var seen = {}; list.forEach(function (x) { seen[x] = 1; }); return list.concat(ids.filter(function (x) { return !seen[x]; })); }
  function dropIds(list, ids) { var drop = {}; ids.forEach(function (x) { drop[x] = 1; }); return list.filter(function (x) { return !drop[x]; }); }
  function checkOf(ids, picked) {
    if (!ids.length) return 'none';
    var n = ids.filter(function (id) { return picked.indexOf(id) >= 0; }).length;
    return n === 0 ? 'none' : n === ids.length ? 'all' : 'some';
  }
  /** Người thực sự được mời: bỏ trùng, bỏ chính mình, chỉ người đang hoạt động (có trong danh bạ). */
  function invitees(picked) {
    var known = S.people.length > 0;
    return picked.filter(function (id, i) { return picked.indexOf(id) === i && id !== S.me && (!known || S.byId[id]); });
  }
  /**
   * Chip gọn trên form: phòng ban chọn ĐỦ (kể cả phòng con, nhánh lớn nhất) → "Tên · N người"; chức danh đủ → chip chức danh; phần còn lại theo phòng
   * trực tiếp nếu từ 2 người; còn lại từng người.
   */
  function groupChosen(selected) {
    var left = {}; selected.forEach(function (id) { left[id] = 1; });
    var chips = [];
    function take(ids) { ids.forEach(function (id) { delete left[id]; }); }
    function visit(unit) {
      var ids = unitIds(unit);
      if (ids.length >= 2 && ids.every(function (id) { return left[id]; })) { chips.push({ kind: 'unit', label: unit.name, ids: ids }); take(ids); return; }
      unit.children.forEach(visit);
    }
    (S.roots || []).forEach(visit);
    (S.positions || []).forEach(function (g) {
      if (g.ids.length >= 2 && g.ids.every(function (id) { return left[id]; })) { chips.push({ kind: 'position', label: g.name, ids: g.ids.slice() }); take(g.ids); }
    });
    var part = {};
    selected.forEach(function (id) { var p = S.byId[id]; if (left[id] && p && p.unit) (part[p.unit.id] = part[p.unit.id] || []).push(id); });
    Object.keys(part).forEach(function (uid) {
      if (part[uid].length >= 2) { chips.push({ kind: 'unit-part', label: S.unitById[uid].name, ids: part[uid] }); take(part[uid]); }
    });
    selected.forEach(function (id) { if (left[id]) chips.push({ kind: 'person', label: personOf(id).name, ids: [id] }); });
    return chips;
  }
  /**
   * Hàng mời trong khung đường dẫn: "N thành viên" (N = số người sẽ mời: bỏ trùng, bỏ mình, bỏ người nghỉ) / "Chưa mời ai" + nút "Mời". Bên dưới là chip gọn: nhóm
   * (bấm để xem/bớt từng người, X bỏ cả nhóm) hoặc người (tên + chức danh · phòng ban); tối đa 4 chip rồi "Xem thêm", nhóm mở tối đa 12 người rồi "Xem thêm".
   */
  var CHIP_PREVIEW = 4, MEMBER_PREVIEW = 12;
  function renderChosen() {
    var n = S.chosen.length;
    F.membersText.textContent = n ? n + ' thành viên' : 'Chưa mời ai';
    F.members.title = n ? (S.showChips ? 'Ẩn danh sách người được mời' : 'Xem người được mời') : 'Mời người tham gia';
    if (n) F.members.setAttribute('aria-expanded', S.showChips ? 'true' : 'false'); else F.members.removeAttribute('aria-expanded');
    F.chosenBox.innerHTML = '';
    F.chosenBox.hidden = !n || !S.showChips;
    if (F.chosenBox.hidden) return;
    var chips = groupChosen(S.chosen), shown = S.allChips ? chips : chips.slice(0, CHIP_PREVIEW);
    F.chosenBox.appendChild(el('ul', { class: 'chosen', 'aria-label': 'Người tham gia' }, shown.map(function (chip) {
      function remove(ids) { S.chosen = dropIds(S.chosen, ids); renderChosen(); }
      if (chip.kind === 'person') {
        var p = personOf(chip.ids[0]);
        return el('li', {}, [
          el('div', { class: 'tx' }, [el('b', { text: p.name }), p.role ? el('small', { text: p.role }) : null]),
          el('button', { type: 'button', class: 'ico', title: 'Bỏ ' + p.name, 'aria-label': 'Bỏ ' + p.name, html: svg('x'), onclick: function () { remove(chip.ids); } })
        ]);
      }
      var key = chip.kind + ':' + chip.label, open = S.openChip === key;
      var title = chip.label + ' · ' + chip.ids.length + ' người';
      var kind = chip.kind === 'position' ? 'Chức danh' : chip.kind === 'unit' ? 'Phòng ban' : 'Một phần phòng ban';
      var members = open ? (S.allMembers === key ? chip.ids : chip.ids.slice(0, MEMBER_PREVIEW)) : [];
      return el('li', { class: 'grp' + (open ? ' open' : '') }, [
        el('button', { type: 'button', class: 'tg', 'aria-expanded': open ? 'true' : 'false', 'aria-label': title + ': xem từng người', title: kind,
          onclick: function () { S.openChip = open ? null : key; renderChosen(); } }, [
          el('span', { class: 'cv', text: open ? '▾' : '▸', 'aria-hidden': 'true' }),
          el('div', { class: 'tx' }, [el('b', { text: title }), el('small', { text: kind })])
        ]),
        el('button', { type: 'button', class: 'ico', title: 'Bỏ cả nhóm ' + chip.label, 'aria-label': 'Bỏ cả nhóm ' + chip.label, html: svg('x'), onclick: function () { remove(chip.ids); } }),
        open ? el('ul', { class: 'mem', 'aria-label': 'Thành viên ' + chip.label }, members.map(function (id) {
          var p = personOf(id);
          return el('li', {}, [el('div', { class: 'tx' }, [el('b', { text: p.name }), p.role ? el('small', { text: p.role }) : null]),
            el('button', { type: 'button', class: 'ico', title: 'Bỏ ' + p.name, 'aria-label': 'Bỏ ' + p.name, html: svg('x'), onclick: function () { remove([id]); } })]);
        }).concat(chip.ids.length > MEMBER_PREVIEW ? [el('li', {}, [el('button', { type: 'button', class: 'add', text: S.allMembers === key ? 'Thu gọn' : 'Xem thêm ' + (chip.ids.length - MEMBER_PREVIEW) + ' người',
          onclick: function () { S.allMembers = S.allMembers === key ? null : key; renderChosen(); } })])] : [])) : null
      ]);
    })));
    if (chips.length > CHIP_PREVIEW) {
      F.chosenBox.appendChild(el('button', { type: 'button', class: 'add', text: S.allChips ? 'Thu gọn' : 'Xem thêm ' + (chips.length - CHIP_PREVIEW) + ' nhóm',
        onclick: function () { S.allChips = !S.allChips; renderChosen(); } }));
    }
  }
  // Bảng chọn người HÀNG LOẠT: tab Phòng ban (cây, tích cả phòng kèm phòng con, mở/thu), Chức danh (tích cả chức danh), Cá nhân (tìm + chọn tất cả kết
  // quả lọc); "Bỏ chọn tất cả"; số người sẽ mời; Huỷ / Xong luôn ở chân bảng. Bấm ra ngoài hay Esc = Huỷ.
  var pickerNode = null, pickerBg = null;
  function closePicker() { if (pickerNode) { pickerNode.remove(); pickerNode = null; } if (pickerBg) { pickerBg.remove(); pickerBg = null; } }
  function fold(text) { return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase(); }
  function triBox(state, label, onchange) {
    var box = el('input', { type: 'checkbox', 'aria-label': label });
    box.checked = state === 'all'; box.indeterminate = state === 'some';
    box.addEventListener('change', onchange);
    return box;
  }
  function openPicker() {
    if (pickerNode) { closePicker(); return; }
    var picked = S.chosen.slice(), tab = S.roots && S.roots.length ? 'unit' : 'person', openUnits = {}, openPos = {};
    (S.roots || []).forEach(function (u) { openUnits[u.id] = 1; });
    var search = el('input', { type: 'search', 'aria-label': 'Tìm' });
    var allBtn = el('button', { type: 'button', class: 'btn sm' });
    var body = el('div', { class: 'opts' });
    var count = el('span', { role: 'status' });
    var done = el('button', { type: 'button', class: 'btn pri', text: 'Xong' });
    var tabs = el('div', { class: 'ptabs', role: 'tablist', 'aria-label': 'Cách chọn người tham gia' });
    var TABS = [['unit', 'Phòng ban'], ['position', 'Chức danh'], ['person', 'Cá nhân']];
    function set(next) { picked = next; draw(); }
    // Dòng phụ gọn theo ngữ cảnh: trong cây chỉ cần chức danh, trong chức danh chỉ cần phòng ban, ở "Cá nhân" thì cả hai.
    function personRow(p, sub) {
      var box = el('input', { type: 'checkbox', 'aria-label': p.name }); box.checked = picked.indexOf(p.id) >= 0;
      box.addEventListener('change', function () { set(box.checked ? addIds(picked, [p.id]) : dropIds(picked, [p.id])); });
      var note = sub === 'unit' ? p.position : sub === 'position' ? (p.unit ? p.unit.name : '') : p.role;
      return el('label', { class: 'pr' }, [box, el('span', {}, [el('b', { text: p.name }), note ? el('small', { text: note }) : null])]);
    }
    function unitNode(unit, depth, q) {
      var ids = unitIds(unit);
      var people = q ? unit.people.filter(function (p) { return fold(p.name + ' ' + p.position).indexOf(q) >= 0; }) : unit.people;
      var kids = unit.children.map(function (c) { return unitNode(c, depth + 1, q); }).filter(Boolean);
      var nameHit = q && fold(unit.name).indexOf(q) >= 0;
      if (q && !nameHit && !people.length && !kids.length) return null;
      if (nameHit) { people = unit.people; kids = unit.children.map(function (c) { return unitNode(c, depth + 1, ''); }); }
      var open = q ? true : !!openUnits[unit.id];
      var head = el('div', { class: 'uh', style: 'padding-left:' + (depth * 16) + 'px' }, [
        el('button', { type: 'button', class: 'ico cv', 'aria-label': (open ? 'Thu gọn ' : 'Mở ') + unit.name, text: open ? '▾' : '▸',
          onclick: function () { if (openUnits[unit.id]) delete openUnits[unit.id]; else openUnits[unit.id] = 1; draw(); } }),
        el('label', {}, [triBox(checkOf(ids, picked), 'Chọn cả đơn vị ' + unit.name, function () { set(checkOf(ids, picked) === 'all' ? dropIds(picked, ids) : addIds(picked, ids)); }),
          el('b', { text: unit.name, title: unit.name }), el('small', { text: ids.filter(function (id) { return picked.indexOf(id) >= 0; }).length + '/' + ids.length })])
      ]);
      return el('div', { role: 'treeitem', 'aria-expanded': open ? 'true' : 'false' }, [head,
        open ? el('div', { class: 'ub', style: 'padding-left:' + (depth * 16 + 22) + 'px' }, people.map(function (p) { return personRow(p, 'unit'); })) : null].concat(open ? kids : []));
    }
    function draw() {
      tabs.innerHTML = '';
      TABS.forEach(function (t) {
        tabs.appendChild(el('button', { type: 'button', role: 'tab', class: 'ptab' + (tab === t[0] ? ' on' : ''), 'aria-selected': tab === t[0] ? 'true' : 'false', text: t[1],
          onclick: function () { tab = t[0]; search.value = ''; draw(); } }));
      });
      search.placeholder = tab === 'unit' ? 'Tìm phòng ban hoặc người' : tab === 'position' ? 'Tìm chức danh' : 'Tìm theo tên hoặc chức danh';
      body.innerHTML = '';
      var q = fold(search.value.trim()), shownIds = [];
      if (tab === 'unit') {
        body.setAttribute('role', 'tree');
        var nodes = (S.roots || []).map(function (u) { return unitNode(u, 0, q); }).filter(Boolean);
        nodes.forEach(function (n) { body.appendChild(n); });
        var loose = S.people.filter(function (p) { return !p.unit && (!q || fold(p.name + ' ' + p.position).indexOf(q) >= 0); });
        if (loose.length) { body.appendChild(el('div', { class: 'uh solo', text: 'Chưa có phòng ban' })); loose.forEach(function (p) { body.appendChild(personRow(p, 'unit')); }); }
        allBtn.hidden = true;
        if (!nodes.length && !loose.length) body.appendChild(el('div', { class: 'empty', text: S.people.length ? 'Không có kết quả.' : 'Đang tải sơ đồ tổ chức…' }));
      } else if (tab === 'position') {
        body.setAttribute('role', 'tree');
        var groups = (S.positions || []).filter(function (g) { return !q || fold(g.name).indexOf(q) >= 0; });
        groups.forEach(function (g) {
          shownIds = addIds(shownIds, g.ids);
          var open = !!openPos[g.name];
          body.appendChild(el('div', { role: 'treeitem', 'aria-expanded': open ? 'true' : 'false' }, [
            el('div', { class: 'uh' }, [
              el('button', { type: 'button', class: 'ico cv', 'aria-label': (open ? 'Thu gọn ' : 'Mở ') + g.name, text: open ? '▾' : '▸', onclick: function () { if (openPos[g.name]) delete openPos[g.name]; else openPos[g.name] = 1; draw(); } }),
              el('label', {}, [triBox(checkOf(g.ids, picked), 'Chọn chức danh ' + g.name, function () { set(checkOf(g.ids, picked) === 'all' ? dropIds(picked, g.ids) : addIds(picked, g.ids)); }),
                el('b', { text: g.name, title: g.name }), el('small', { text: g.ids.filter(function (id) { return picked.indexOf(id) >= 0; }).length + '/' + g.ids.length + ' người' })])
            ]),
            open ? el('div', { class: 'ub', style: 'padding-left:22px' }, g.ids.map(function (id) { return personRow(personOf(id), 'position'); })) : null
          ]));
        });
        allBtn.hidden = false;
        if (!groups.length) body.appendChild(el('div', { class: 'empty', text: S.people.length ? 'Không có chức danh phù hợp.' : 'Đang tải…' }));
      } else {
        body.setAttribute('role', 'listbox');
        var shown = S.people.filter(function (p) { return !q || fold(p.name + ' ' + p.role).indexOf(q) >= 0; });
        shownIds = shown.map(function (p) { return p.id; });
        shown.forEach(function (p) { body.appendChild(personRow(p, 'person')); });
        allBtn.hidden = false;
        if (!shown.length) body.appendChild(el('div', { class: 'empty', text: S.people.length ? 'Không có ai khớp.' : 'Đang tải danh bạ…' }));
      }
      allBtn.textContent = 'Chọn tất cả (' + shownIds.length + ')';
      allBtn.disabled = !shownIds.length;
      allBtn.onclick = function () { set(addIds(picked, shownIds)); };
      var inv = invitees(picked), over = inv.length > 200;
      count.textContent = !picked.length ? 'Chưa chọn ai' : over ? 'Sẽ mời ' + inv.length + ' người, vượt giới hạn 200' : 'Đã chọn ' + picked.length + ' · sẽ mời ' + inv.length + ' người';
      count.className = over ? 'bad' : '';
      done.disabled = over;
    }
    search.addEventListener('input', draw);
    done.addEventListener('click', function () { S.chosen = invitees(picked); S.showChips = true; closePicker(); renderChosen(); });
    pickerBg = el('div', { class: 'pickbg', 'aria-hidden': 'true' });
    document.body.appendChild(pickerBg);
    pickerNode = el('div', { class: 'picker', role: 'dialog', 'aria-label': 'Chọn người tham gia' }, [
      el('div', { class: 'ph0' }, [el('h2', { text: 'Chọn người tham gia' }), el('button', { type: 'button', class: 'ico', title: 'Đóng', 'aria-label': 'Đóng', html: svg('x'), onclick: closePicker })]),
      el('div', { class: 'ph1' }, [tabs, el('button', { type: 'button', class: 'add', text: 'Bỏ chọn tất cả', onclick: function () { set([]); } })]),
      el('div', { class: 'ph2' }, [search, allBtn]),
      body,
      el('div', { class: 'ft' }, [count, el('div', { class: 'fb' }, [el('button', { type: 'button', class: 'btn', text: 'Huỷ', onclick: closePicker }), done])])
    ]);
    document.body.appendChild(pickerNode);
    draw();
    search.focus();
  }
  document.addEventListener('mousedown', function (ev) {
    if (pickerNode && !pickerNode.contains(ev.target) && !(F.invite && F.invite.contains(ev.target)) && !(ev.target.closest && ev.target.closest('.toast'))) closePicker();
  });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') closePicker(); });

  /** Hộp nổi dùng chung khuôn bảng chọn (đóng bằng X, Esc, bấm ra ngoài). */
  function showDialog(label, nodes, extraClass) {
    closePicker();
    pickerBg = el('div', { class: 'pickbg', 'aria-hidden': 'true' });
    document.body.appendChild(pickerBg);
    pickerNode = el('div', { class: 'picker' + (extraClass ? ' ' + extraClass : ''), role: 'dialog', 'aria-label': label }, nodes);
    document.body.appendChild(pickerNode);
    return pickerNode;
  }
  function dialogHead(title, sub) {
    return el('div', { class: 'ph0' }, [el('div', {}, [el('h2', { text: title }), sub ? el('p', { class: 'sub', text: sub }) : null]),
      el('button', { type: 'button', class: 'ico', title: 'Đóng', 'aria-label': 'Đóng', html: svg('x'), onclick: closePicker })]);
  }

  // ---- "Xem chi tiết": giờ bắt đầu, hai link (link khách chỉ chủ phòng), đủ người tham gia kèm chức danh · phòng ban ----
  function openDetails(m) {
    var start = fmtTime(m.scheduledAt);
    var info = el('dl', {}, [el('dt', { text: 'Giờ bắt đầu' }), el('dd', { text: start || 'Chưa đặt giờ' })].concat(m.description ? [el('dt', { text: 'Mô tả' }), el('dd', { text: m.description })] : []));
    var people = m.participants.length ? el('ul', { class: 'plist' }, m.participants.map(function (p) { return el('li', {}, [el('b', { text: p.name }), p.role ? el('small', { text: p.role }) : null]); }))
      : el('div', { class: 'sub', text: 'Chưa mời ai.' });
    showDialog(m.title, [
      dialogHead(m.title, m.isOwner ? 'Bạn là chủ phòng' : 'Mời bởi ' + (m.createdByName || 'đồng nghiệp')),
      el('div', { class: 'pbody' }, [info, el('div', {}, linkLines(m)), el('h3', { text: 'Người tham gia (' + m.participants.length + ')' }), people]),
      el('div', { class: 'ft' }, [el('span'), el('div', { class: 'fb' }, [el('button', { type: 'button', class: 'btn', text: 'Đóng', onclick: closePicker }),
        el('button', { type: 'button', class: 'btn pri', html: svg('video') + '<span>Vào họp</span>', onclick: function () { closePicker(); enterRoom(m.code, m.title); } })])])
    ], 'dlg');
  }

  // ---- "Chia sẻ vào chat": chọn NHIỀU nhóm/hội thoại và người (tìm không dấu; chưa có hội thoại thì mở 1-1 rồi gửi), ghi chú tuỳ chọn, chủ phòng có
  // "Kèm link cho khách" (phòng đang bật khách, mặc định tắt). Gửi lần lượt; nơi lỗi hiện lý do + "Thử lại" riêng, nơi đã gửi không gửi lại. ----
  var CHAT = '/api/platform/v1/chat';
  function conversationTitle(c) {
    if (c.kind === 'direct') { var p = S.byId[String(c.peerUserId || '').toLowerCase()]; return p ? p.name : 'Người dùng'; }
    if (c.kind === 'company') return c.title || 'Tất cả nội bộ';
    return c.title || 'Nhóm';
  }
  function openShare(m) {
    var picked = [], results = {}, busy = false, convs = null, loadError = '';
    var canGuest = m.isOwner && !!m.guestUrl;
    var note = el('input', { type: 'text', maxlength: '300', placeholder: 'Ghi chú thêm vào tin (tuỳ chọn)', 'aria-label': 'Ghi chú thêm vào tin' });
    var guest = el('input', { type: 'checkbox', 'aria-label': 'Kèm link cho khách' });
    var prev = el('blockquote', { class: 'prev', 'aria-label': 'Nội dung tin' });
    var chosen = el('ul', { class: 'tg2', 'aria-label': 'Nơi nhận đã chọn' });
    var search = el('input', { type: 'search', 'aria-label': 'Tìm nơi nhận', placeholder: 'Tìm nhóm, cuộc trò chuyện hoặc người' });
    var list = el('div', { class: 'opts', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': 'Nơi nhận' });
    var count = el('span', { role: 'status' });
    var cancel = el('button', { type: 'button', class: 'btn', text: 'Huỷ', onclick: closePicker });
    var sendBtn = el('button', { type: 'button', class: 'btn pri', text: 'Gửi' });
    function body() { return shareText(m, note.value, canGuest && guest.checked); }
    function isPicked(key) { return picked.some(function (t) { return t.key === key; }); }
    function toggle(t) {
      if (busy || (results[t.key] && results[t.key].ok)) return;
      if (isPicked(t.key)) picked = picked.filter(function (x) { return x.key !== t.key; });
      else if (picked.length >= 20) { toast('Chia sẻ được tới tối đa 20 nơi mỗi lần.', true); return; } else picked.push(t);
      draw();
    }
    function option(t, sub) {
      var on = isPicked(t.key);
      return el('button', { type: 'button', role: 'option', class: 'pr' + (on ? ' on' : ''), 'aria-selected': on ? 'true' : 'false', disabled: busy, style: 'width:100%;border:0;background:transparent;text-align:left',
        onclick: function () { toggle(t); } }, [el('span', {}, [el('b', { text: t.label }), sub ? el('small', { text: sub }) : null]), on ? el('span', { text: '✓', style: 'margin-left:auto;color:var(--go);font-weight:700' }) : null]);
    }
    function draw() {
      prev.textContent = body();
      chosen.innerHTML = '';
      chosen.hidden = !picked.length;
      picked.forEach(function (t) {
        var r = results[t.key];
        chosen.appendChild(el('li', { class: r ? (r.ok ? 'ok' : 'bad') : '' }, [el('b', { text: t.label }),
          r && r.ok ? el('small', { text: 'Đã gửi' }) : null,
          r && !r.ok ? el('small', { text: 'Lỗi: ' + r.error }) : null,
          r && !r.ok ? el('button', { type: 'button', text: 'Thử lại', 'aria-label': 'Thử lại: ' + t.label, disabled: busy, onclick: function () { send([t]); } }) : null,
          r && r.ok ? null : el('button', { type: 'button', 'aria-label': 'Bỏ ' + t.label, title: 'Bỏ', text: '×', disabled: busy, onclick: function () { toggle(t); } })]));
      });
      list.innerHTML = '';
      if (!convs) { list.appendChild(el('div', { class: 'empty', text: loadError || 'Đang tải cuộc trò chuyện…' })); }
      else {
        var q = fold(search.value.trim()), direct = {};
        convs.forEach(function (c) { if (c.peerUserId) direct[String(c.peerUserId).toLowerCase()] = 1; });
        var rows = convs.map(function (c) { return { key: 'c:' + c.id, label: conversationTitle(c), conversationId: c.id, sub: c.kind === 'group' ? (c.memberCount || 0) + ' thành viên' : '' }; })
          .filter(function (t) { return !q || fold(t.label).indexOf(q) >= 0; });
        var people = q ? S.people.filter(function (p) { return !direct[p.id] && fold(p.name).indexOf(q) >= 0; }).slice(0, 12) : [];
        rows.forEach(function (t) { list.appendChild(option(t, t.sub)); });
        people.forEach(function (p) { list.appendChild(option({ key: 'u:' + p.id, label: p.name, userId: p.id }, 'Chưa có cuộc trò chuyện: mở chat 1-1 rồi gửi')); });
        if (!rows.length && !people.length) list.appendChild(el('div', { class: 'empty', text: q ? 'Không tìm thấy nơi nhận phù hợp.' : 'Chưa có cuộc trò chuyện nào. Gõ tên để tìm người.' }));
      }
      var pending = picked.filter(function (t) { return !(results[t.key] && results[t.key].ok); });
      var failed = pending.filter(function (t) { return results[t.key] && !results[t.key].ok; });
      count.textContent = picked.length ? 'Đã chọn ' + picked.length + ' nơi nhận' : 'Chưa chọn nơi nhận';
      sendBtn.textContent = busy ? 'Đang gửi…' : failed.length && failed.length === pending.length ? 'Gửi lại nơi lỗi (' + failed.length + ')' : pending.length ? 'Gửi (' + pending.length + ')' : 'Gửi';
      sendBtn.disabled = busy || !pending.length;
      cancel.textContent = Object.keys(results).length ? 'Đóng' : 'Huỷ';
      cancel.disabled = busy;
    }
    function sentCount() { var seen = {}; Object.keys(results).forEach(function (k) { if (results[k].ok) seen[results[k].conversationId] = 1; }); return Object.keys(seen).length; }
    function send(targets) {
      if (busy || !targets.length) return;
      busy = true; draw();
      var text = body(), sentIds = {};
      Object.keys(results).forEach(function (k) { if (results[k].ok) sentIds[results[k].conversationId] = 1; });
      var chain = Promise.resolve();
      targets.forEach(function (t) {
        if (results[t.key] && results[t.key].ok) return;
        chain = chain.then(function () {
          var idP = t.conversationId ? Promise.resolve(t.conversationId)
            : request(CHAT + '/conversations/direct', { method: 'POST', body: JSON.stringify({ userId: t.userId }) }).then(function (c) { if (!c || !c.id) throw { message: 'Không mở được cuộc trò chuyện.' }; return String(c.id); });
          return idP.then(function (id) {
            if (sentIds[id]) return id;
            return request(CHAT + '/conversations/' + encodeURIComponent(id) + '/messages', { method: 'POST', body: JSON.stringify({ body: text }) }).then(function () { sentIds[id] = 1; return id; });
          }).then(function (id) { results[t.key] = { ok: true, conversationId: id }; }, function (e) { results[t.key] = { ok: false, error: msg(e, 'Không gửi được.') }; });
        });
      });
      chain.then(function () {
        busy = false;
        var bad = picked.filter(function (t) { return results[t.key] && !results[t.key].ok; });
        if (!bad.length && picked.every(function (t) { return results[t.key] && results[t.key].ok; })) { closePicker(); toast('Đã chia sẻ vào ' + sentCount() + ' cuộc trò chuyện.'); return; }
        draw();
        if (bad.length) toast('Chưa gửi được tới ' + bad.map(function (t) { return t.label; }).join(', ') + '.', true);
      });
    }
    sendBtn.addEventListener('click', function () { send(picked.filter(function (t) { return !(results[t.key] && results[t.key].ok); })); });
    note.addEventListener('input', draw); guest.addEventListener('change', draw); search.addEventListener('input', draw);
    showDialog('Chia sẻ vào chat', [
      dialogHead('Chia sẻ vào chat', 'Gửi link phòng "' + m.title + '" tới nhiều nhóm hoặc người.'),
      prev,
      el('div', { class: 'sopt' }, [note, canGuest ? el('label', {}, [guest, document.createTextNode('Kèm link cho khách')]) : null]),
      chosen, search, list,
      el('div', { class: 'ft' }, [count, el('div', { class: 'fb' }, [cancel, sendBtn])])
    ]);
    draw();
    search.focus();
    request(CHAT + '/conversations').then(function (r) {
      var items = r && Array.isArray(r.items) ? r.items : Array.isArray(r) ? r : [];
      convs = items.filter(function (c) { return c && c.id; });
    }).catch(function (e) { loadError = msg(e, 'Không tải được cuộc trò chuyện.'); }).then(draw);
  }

  // ---- thiết lập phòng SẮP tạo: tên + thời gian, khung đường dẫn (nút Tạo), ô khách. Tạo xong form tự xoá để tạo tiếp ngay. ----
  function clearForm() {
    F.title.value = ''; F.when.value = ''; S.chosen = []; S.allChips = false; S.openChip = null; renderChosen(); F.desc.value = ''; F.desc.hidden = true; F.descBtn.hidden = false; F.guest.checked = false; F.error.textContent = '';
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
    // Chỉ giờ BẮT ĐẦU (không có giờ kết thúc).
    if (F.when.value && !isNaN(Date.parse(F.when.value))) body.scheduledAt = new Date(F.when.value).toISOString();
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
      var share = { label: 'Chia sẻ', run: function () { openShare(m); } };
      copyQuiet(m.url).then(function (ok) { toast(ok ? 'Đã tạo cuộc họp' + who + ' và sao chép link.' : 'Đã tạo cuộc họp' + who + '.', false, share); });
    }).catch(function (e) { F.error.textContent = msg(e, 'Không tạo được cuộc họp.'); }).then(function () { F.submit.disabled = false; F.submit.textContent = 'Tạo cuộc họp'; });
  }

  // ---- dựng giao diện ----
  function applyWidth() { document.body.classList.toggle('narrow', window.innerWidth < NARROW); }

  // ---- thanh chia kéo được giữa cột trái và phòng họp: danh sách ít nhất 320px, phòng họp ít nhất 360px, nhớ vị trí (localStorage), khung hẹp (< 720px) thì ẩn ----
  var SIDE_KEY = 'erp-assistant.meetings.side-width', SIDE_MIN = 320, ROOM_MIN = 360;
  function readSide() { try { var v = Number(localStorage.getItem(SIDE_KEY)); return isFinite(v) && v > 0 ? v : 0; } catch (e) { return 0; } }
  function writeSide(v) { try { if (v) localStorage.setItem(SIDE_KEY, String(v)); else localStorage.removeItem(SIDE_KEY); } catch (e) { /* bộ nhớ bị chặn: chỉ không nhớ */ } }
  function clampSide(v) { return Math.round(Math.max(SIDE_MIN, Math.min(v, window.innerWidth - ROOM_MIN))); }
  /** Đặt bề ngang cột trái theo giá trị đã nhớ (kẹp theo khung hiện tại); chưa kéo lần nào thì để CSS mặc định. */
  function applySide(side) {
    var v = S.sideWidth;
    if (!v || window.innerWidth < NARROW) { side.style.flexBasis = side.style.width = side.style.maxWidth = ''; return; }
    v = clampSide(v);
    side.style.flexBasis = v + 'px'; side.style.width = v + 'px'; side.style.maxWidth = 'none';
  }
  function setupSplit(side, split) {
    S.sideWidth = readSide();
    applySide(side);
    split.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 0 && ev.pointerType === 'mouse') return;
      ev.preventDefault();
      var x = ev.clientX, from = side.getBoundingClientRect().width, id = ev.pointerId;
      var cover = el('div', { class: 'dragcover' }); document.body.appendChild(cover); document.body.classList.add('dragging');
      try { split.setPointerCapture(id); } catch (e) { /* không hỗ trợ: lớp phủ vẫn nhận chuột */ }
      function move(e) { if (e.pointerId !== id) return; S.sideWidth = clampSide(from + e.clientX - x); applySide(side); }
      function stop(e) {
        if (e.pointerId !== id) return;
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', stop);
        cover.remove(); document.body.classList.remove('dragging'); writeSide(S.sideWidth);
      }
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', stop); window.addEventListener('pointercancel', stop);
    });
    split.addEventListener('dblclick', function () { S.sideWidth = 0; writeSide(0); applySide(side); });
    split.addEventListener('keydown', function (ev) {
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
      ev.preventDefault();
      S.sideWidth = clampSide((S.sideWidth || side.getBoundingClientRect().width) + (ev.key === 'ArrowRight' ? 24 : -24)); applySide(side); writeSide(S.sideWidth);
    });
  }
  function build() {
    document.documentElement.innerHTML = '<head><meta charset="utf-8"><title>Họp trực tuyến</title><style>' + CSS + '</style></head><body></body>';
    document.documentElement.lang = 'vi';
    F.organizer = el('input', { id: 'organizer', class: 'ro', readonly: true, tabindex: '-1' });
    var who = el('div', { class: 'f' }, [el('label', { for: 'organizer', text: 'Người tổ chức' }), F.organizer]);
    // Chức danh/Phòng ban của NGƯỜI TỔ CHỨC (chỉ đọc), ẩn khi sơ đồ tổ chức không có chỗ của mình.
    F.role = el('input', { id: 'organizerRole', class: 'ro', readonly: true, tabindex: '-1' });
    F.roleBox = el('div', { class: 'f', hidden: true }, [el('label', { for: 'organizerRole', text: 'Chức danh/Phòng ban' }), F.role]);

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

    F.link = el('input', { readonly: true, tabindex: '-1', placeholder: 'Có link sau khi tạo cuộc họp', 'aria-label': 'Link cuộc họp' });
    F.submit = el('button', { type: 'button', class: 'btn pri', text: 'Tạo cuộc họp', onclick: create });
    // Mời người tham gia NGAY TRONG khung đường dẫn (theo mẫu): "N thành viên" + nút xanh "Mời".
    F.membersText = el('span', { text: 'Chưa mời ai' });
    F.members = el('button', { type: 'button', class: 'mbtn', html: svg('users'), onclick: function () {
      if (S.chosen.length) { S.showChips = !S.showChips; renderChosen(); } else openPicker();
    } });
    F.members.appendChild(F.membersText);
    F.invite = el('button', { type: 'button', class: 'btn pri', text: 'Mời', 'aria-label': 'Mời người tham gia', title: 'Mời người tham gia (chọn theo phòng ban, chức danh hoặc từng người)', onclick: openPicker });
    F.chosenBox = el('div', { class: 'f' });
    var linkBox = el('section', { class: 'box', 'aria-label': 'Đường dẫn phòng họp' }, [
      el('h2', { text: 'Đường dẫn phòng họp' }),
      el('div', { class: 'lrow' }, [el('div', { class: 'lnk' }, [F.link]), F.submit]),
      el('div', { class: 'invrow' }, [F.members, F.invite]),
      F.chosenBox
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
      el('div', { class: 'scroll' }, [who, F.roleBox, naming, linkBox, guestRow, listSection])
    ]);
    roomBox = el('section', { id: 'room' });
    var split = el('div', { id: 'split', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Kéo để đổi độ rộng danh sách và phòng họp', tabindex: '0',
      title: 'Kéo để đổi độ rộng (bấm đúp: về mặc định)' });
    document.body.appendChild(side);
    document.body.appendChild(split);
    document.body.appendChild(roomBox);
    setupSplit(side, split);
    window.addEventListener('resize', function () { applyWidth(); closeMenu(); applySide(side); });
    applyWidth(); renderChosen(); renderRoom();
  }
  function start() { build(); post({ type: 'ready' }); load(); loadPeople(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
