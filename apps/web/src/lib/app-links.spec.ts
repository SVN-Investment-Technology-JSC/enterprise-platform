import { androidAssetLinks, androidFingerprints, appleAppSiteAssociation } from './app-links';

const FP_A = 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
const FP_B = FP_A.replace(/AA/g, '12');

describe('Universal Links / App Links', () => {
  it('iOS: đúng app, đủ 4 đường dẫn ở cả hai dạng khai báo, không có `.json`', () => {
    const file = appleAppSiteAssociation();
    expect(file.applinks.apps).toEqual([]);
    const [detail] = file.applinks.details;
    expect(detail.appID).toBe('W689RPSPTX.com.savina.enterprise.platform');
    expect(detail.appIDs).toEqual([detail.appID]);
    expect(detail.paths).toEqual(['/modules/*', '/chat/*', '/calendar*', '/dashboard*']);
    expect(detail.components).toEqual([{ '/': '/modules/*' }, { '/': '/chat/*' }, { '/': '/calendar*' }, { '/': '/dashboard*' }]);
  });

  it('Android: chưa cấu hình hoặc sai định dạng thì không phát tệp (null), có vân tay thì đúng khuôn', () => {
    expect(androidAssetLinks(undefined)).toBeNull();
    expect(androidAssetLinks('')).toBeNull();
    expect(androidAssetLinks('<SHA256>')).toBeNull();
    expect(androidAssetLinks('AA:BB')).toBeNull();
    expect(androidAssetLinks(FP_A)).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: 'com.savina.enterprise.platform', sha256_cert_fingerprints: [FP_A] },
      },
    ]);
  });

  it('Android: nhiều vân tay (phẩy hoặc xuống dòng), viết thường vẫn nhận, mục hỏng bị bỏ', () => {
    expect(androidFingerprints(`${FP_A.toLowerCase()}, rác\n${FP_B}`)).toEqual([FP_A, FP_B]);
  });
});
