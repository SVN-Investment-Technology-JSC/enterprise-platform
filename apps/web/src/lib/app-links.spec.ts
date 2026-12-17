import { androidAssetLinks, androidFingerprints, appleAppSiteAssociation, connectAppSiteAssociation, connectAssetLinks } from './app-links';

const FP_A = 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
const FP_B = FP_A.replace(/AA/g, '12');

describe('Universal Links / App Links', () => {
  it('iOS: đúng app, đủ đường dẫn (gồm /mail) ở cả hai dạng khai báo, không có `.json`', () => {
    const file = appleAppSiteAssociation();
    expect(file.applinks.apps).toEqual([]);
    const [detail] = file.applinks.details;
    expect(detail.appID).toBe('W689RPSPTX.com.savina.enterprise.platform');
    expect(detail.appIDs).toEqual([detail.appID]);
    expect(detail.paths).toEqual(['/modules/*', '/chat/*', '/calendar*', '/mail*', '/dashboard*', '/meet/*']);
    // Luật đầu: link họp của KHÁCH (`?org=`) không mở app (khách họp trên trình duyệt); phải đứng trước luật `/meet/*`.
    expect(detail.components[0]).toEqual({ '/': '/meet/*', '?': { org: '?*' }, exclude: true, comment: 'Link khách vào họp: mở trên trình duyệt' });
    expect(detail.components.slice(1)).toEqual([{ '/': '/modules/*' }, { '/': '/chat/*' }, { '/': '/calendar*' }, { '/': '/mail*' }, { '/': '/dashboard*' }, { '/': '/meet/*' }]);
  });

  it('Android: mặc định phát đúng 4 vân tay do đội mobile cung cấp (khớp tài liệu), đúng khuôn của Google', () => {
    const expected = [
      '62:E9:87:12:F5:A8:56:12:2A:9A:40:82:C4:AC:A3:34:DB:32:96:5E:23:5A:3A:2F:3C:C2:8B:FA:0D:28:72:12',
      '0B:B5:A0:A4:68:72:A2:89:D0:12:62:3D:7C:96:E6:6C:BF:99:C2:3A:89:BD:5D:F2:A8:35:41:1E:C1:F5:A7:22',
      'DD:F7:F2:F9:87:FB:05:87:07:88:35:1F:E2:C7:C3:B3:D6:25:28:7D:12:C1:6C:B0:F2:27:61:36:40:0D:D5:55',
      'CC:B1:67:F2:2D:B0:95:85:4D:D0:E5:48:00:F9:C0:FD:16:16:6D:92:96:23:4A:91:DA:AA:86:B4:4B:6E:7D:25',
    ];
    const shape = [
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: 'com.savina.enterprise.platform', sha256_cert_fingerprints: expected },
      },
    ];
    expect(androidAssetLinks(undefined)).toEqual(shape);
    expect(androidAssetLinks('')).toEqual(shape);
    // Biến môi trường sai định dạng thì bị bỏ, vẫn dùng danh sách trong mã.
    expect(androidAssetLinks('<SHA256>')).toEqual(shape);
    expect(androidAssetLinks('AA:BB')).toEqual(shape);
  });

  it('Android: biến môi trường hợp lệ thay toàn bộ danh sách trong mã', () => {
    expect(androidAssetLinks(FP_A)?.[0]?.target.sha256_cert_fingerprints).toEqual([FP_A]);
  });

  it('Android: nhiều vân tay (phẩy hoặc xuống dòng), viết thường vẫn nhận, mục hỏng bị bỏ', () => {
    expect(androidFingerprints(`${FP_A.toLowerCase()}, rác\n${FP_B}`)).toEqual([FP_A, FP_B]);
  });

  it('cổng khách (connect.svndts.com): iOS chỉ mở app cho link mời và ghép thiết bị; Android lấy vân tay từ CONNECT_ANDROID_SHA256, trống thì []', () => {
    const [detail] = connectAppSiteAssociation().applinks.details;
    expect(detail.appID).toBe('W689RPSPTX.com.savina.enterprise.platform');
    expect(detail.paths).toEqual(['/*/moi/*', '/*/chung/*', '/*/nhom/*', '/ghep/*']);
    expect(detail.components).toEqual(detail.paths.map((path) => ({ '/': path })));
    expect(connectAssetLinks(undefined)).toEqual([]);
    expect(connectAssetLinks('  ')).toEqual([]);
    expect(connectAssetLinks('rác')).toEqual([]);
    const hex = FP_B.replace(/:/g, '').toLowerCase();
    const links = connectAssetLinks(`${FP_A}, ${hex}`);
    expect(links).toEqual([{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'com.savina.enterprise.platform', sha256_cert_fingerprints: [FP_A, FP_B] } }]);
  });
});
