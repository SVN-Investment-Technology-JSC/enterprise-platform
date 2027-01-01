import { htmlToPlainText, sanitizeMailHtml } from './mail-html.js';

describe('sanitizeMailHtml', () => {
  it('bỏ script, iframe, form, sự kiện và style', () => {
    const { html } = sanitizeMailHtml(
      '<p onclick="x()">Chào</p><script>alert(1)</script><iframe src="https://e.com"></iframe><form action="/x"><input name=a></form><style>p{background:url(https://t.com/p.png)}</style>',
    );
    expect(html).toBe('<p>Chào</p>');
  });

  it('liên kết chỉ http(s), mailto, tel; mở tab mới có noopener', () => {
    const { html } = sanitizeMailHtml('<a href="javascript:alert(1)">a</a><a href="https://e.com/x">b</a><a href="mailto:a@b.vn">c</a><a href="data:text/html,x">d</a>');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text');
    expect(html).toContain('href="https://e.com/x" target="_blank" rel="noopener noreferrer nofollow"');
    expect(html).toContain('href="mailto:a@b.vn"');
  });

  it('chặn ảnh bên ngoài và đếm lại; cho phép khi người dùng chọn', () => {
    const input = '<p>Hi</p><img src="https://track.example.com/pixel.gif" width="1" height="1"><img src="//cdn.example.com/a.png">';
    const blocked = sanitizeMailHtml(input);
    expect(blocked.blockedImages).toBe(1);
    expect(blocked.html).not.toContain('track.example.com');
    expect(blocked.html).not.toContain('cdn.example.com');
    const allowed = sanitizeMailHtml(input, { allowRemoteImages: true });
    expect(allowed.blockedImages).toBe(0);
    expect(allowed.html).toContain('https://track.example.com/pixel.gif');
  });

  it('đổi cid sang ảnh nhúng, từ chối svg và data khác ảnh', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const { html } = sanitizeMailHtml('<img src="cid:logo@x"><img src="data:image/svg+xml;base64,PHN2Zz4="><img src="data:text/html;base64,PGI+">', {
      cidImages: new Map([['logo@x', png]]),
    });
    expect(html).toContain(png);
    expect(html).not.toContain('svg');
    expect(html).not.toContain('text/html');
  });

  it('style inline giữ thuộc tính an toàn, bỏ url() và expression', () => {
    const { html } = sanitizeMailHtml('<p style="color:red;background:url(http://x/y.png);width:expression(alert(1));font-size:14px">a</p>');
    expect(html).toContain('color:red');
    expect(html).toContain('font-size:14px');
    expect(html).not.toContain('url(');
    expect(html).not.toContain('expression');
  });

  it('giữ cách giấu đoạn xem trước của thư (hoá đơn MISA…), kể cả tên thuộc tính viết hoa', () => {
    const { html } = sanitizeMailHtml(
      '<div style="display:none !important;visibility:hidden;max-height:0px;overflow:hidden;opacity:0;font-size:1px">Xem trước ##DownloadAttackFileInjectPosition##</div>' +
        '<div style="max-height:0;overflow:hidden;opacity:0">b</div><span style="DISPLAY:NONE">c</span>',
    );
    expect(html).toContain('display:none !important');
    expect(html).toContain('visibility:hidden');
    expect(html).toContain('max-height:0;overflow:hidden;opacity:0');
    expect(html).toContain('<span style="display:NONE">c</span>');
  });

  it('nút trong thư giữ nền, bo góc; nền url() vẫn bị bỏ', () => {
    const { html } = sanitizeMailHtml(
      '<a href="https://www.meinvoice.vn/tra-cuu" style="background:#1a73e8;border-radius:4px;padding:8px 16px;color:#fff">Xem hoá đơn</a><td style="background:url(https://t.com/p.png)">x</td>',
    );
    expect(html).toContain('background:#1a73e8;border-radius:4px');
    expect(html).not.toContain('url(');
  });

  it('cắt thư HTML quá lớn', () => {
    const { html } = sanitizeMailHtml(`<p>${'a'.repeat(3_000_000)}</p>`);
    expect(html.length).toBeLessThan(2_100_000);
  });

  it('suy văn bản thuần từ HTML', () => {
    expect(htmlToPlainText('<p>Tom &amp; Jerry</p>')).toBe('Tom & Jerry');
  });
});
