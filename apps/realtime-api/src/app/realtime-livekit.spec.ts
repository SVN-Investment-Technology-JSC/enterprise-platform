import { TokenVerifier } from 'livekit-server-sdk';
import { callEnabled, callMaxParticipants, callTokenTtlSeconds, createCallToken, liveKitConfig, LiveKitMediaAdmin } from './realtime-livekit';
import { HttpCallDirectoryClient } from './realtime-call-directory';

const ENV = { LIVEKIT_URL: 'wss://call.example.vn', LIVEKIT_API_KEY: 'khoa-api', LIVEKIT_API_SECRET: 'bi-mat-rat-dai-de-ky-hmac-256-bit-xxxxxxxx' };

describe('cấu hình LiveKit', () => {
  it('thiếu địa chỉ, khoá hoặc bí mật thì không cấu hình: tính năng gọi tự tắt', () => {
    expect(liveKitConfig({})).toBeNull();
    expect(liveKitConfig({ ...ENV, LIVEKIT_API_SECRET: '' })).toBeNull();
    expect(callEnabled({})).toBe(false);
    expect(callEnabled(ENV)).toBe(true);
    expect(callEnabled({ ...ENV, CALL_ENABLED: 'false' })).toBe(false);
  });

  it('địa chỉ API quản trị suy từ địa chỉ WebSocket (wss -> https), hoặc đặt riêng khi gọi qua mạng nội bộ', () => {
    expect(liveKitConfig(ENV)?.apiUrl).toBe('https://call.example.vn');
    expect(liveKitConfig({ ...ENV, LIVEKIT_URL: 'ws://localhost:7880' })?.apiUrl).toBe('http://localhost:7880');
    expect(liveKitConfig({ ...ENV, LIVEKIT_API_URL: 'http://livekit:7880' })?.apiUrl).toBe('http://livekit:7880');
  });

  it('giới hạn số người và tuổi thọ thẻ: giá trị sai rơi về mặc định', () => {
    expect(callMaxParticipants({})).toBe(50);
    expect(callMaxParticipants({ CALL_MAX_PARTICIPANTS: '25' })).toBe(25);
    expect(callMaxParticipants({ CALL_MAX_PARTICIPANTS: '1' })).toBe(50);
    expect(callMaxParticipants({ CALL_MAX_PARTICIPANTS: '999' })).toBe(50);
    expect(callTokenTtlSeconds({})).toBe(900);
    expect(callTokenTtlSeconds({ CALL_TOKEN_TTL_SECONDS: '10' })).toBe(900);
    expect(callTokenTtlSeconds({ CALL_TOKEN_TTL_SECONDS: '600' })).toBe(600);
  });
});

describe('thẻ vào phòng LiveKit', () => {
  it('ký đúng khoá, chỉ vào đúng một phòng, không có quyền quản trị phòng và hết hạn nhanh', async () => {
    const config = liveKitConfig(ENV)!;
    const jwt = await createCallToken(config, { roomName: 'ep-t1-c1', identity: 'user-1', name: 'Nguyễn Văn A', ttlSeconds: 600 });
    const claims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(jwt);
    expect(claims.sub).toBe('user-1');
    expect(claims.name).toBe('Nguyễn Văn A');
    expect(claims.video).toMatchObject({ room: 'ep-t1-c1', roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
    expect(claims.video?.roomAdmin).toBeFalsy();
    expect(claims.video?.roomCreate).toBeFalsy();
    expect(claims.video?.roomRecord).toBeFalsy();
    expect((claims.exp ?? 0) - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(600);
    await expect(new TokenVerifier(config.apiKey, 'bi-mat-khac-hoan-toan-xxxxxxxxxxxxxxxxxxxxxxxx').verify(jwt)).rejects.toBeTruthy();
  });
});

describe('thẻ của khách ERP Connect (external)', () => {
  it('được phát mọi nguồn như nhân viên (micro, camera, chia sẻ màn hình kèm tiếng màn hình) nhưng không tự đổi tên/metadata, không quản trị phòng', async () => {
    const config = liveKitConfig(ENV)!;
    const jwt = await createCallToken(config, { roomName: 'ep-t1-c1', identity: 'cust-1', name: 'Khách', ttlSeconds: 600, external: true });
    const claims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(jwt);
    expect(claims.video).toMatchObject({ roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
    // Không giới hạn nguồn (canPublishSources rỗng = mọi nguồn) → khách chia sẻ màn hình được như nội bộ.
    // Kiểu khai báo là enum TrackSource, thẻ thật mang chuỗi ('screen_share'...): so như giá trị bất kỳ.
    const sources: readonly unknown[] = claims.video?.canPublishSources ?? [];
    expect(sources.length === 0 || ['screen_share', 'screen_share_audio'].every((source) => sources.includes(source))).toBe(true);
    expect(claims.video?.canUpdateOwnMetadata).toBeFalsy();
    expect(claims.video?.roomAdmin).toBeFalsy();
  });
});

describe('quản trị phòng qua API LiveKit', () => {
  const config = liveKitConfig(ENV)!;

  it('tắt mic: chỉ các luồng âm thanh đang bật của đúng người', async () => {
    const client = {
      getParticipant: jest.fn().mockResolvedValue({
        tracks: [
          { sid: 'TR_a', type: 0, muted: false },
          { sid: 'TR_b', type: 0, muted: true },
          { sid: 'TR_v', type: 1, muted: false },
        ],
      }),
      mutePublishedTrack: jest.fn().mockResolvedValue(undefined),
    };
    await new LiveKitMediaAdmin(config, client as never).muteParticipant('ep-t-c', 'u1');
    expect(client.mutePublishedTrack).toHaveBeenCalledTimes(1);
    expect(client.mutePublishedTrack).toHaveBeenCalledWith('ep-t-c', 'u1', 'TR_a', true);
  });

  it('đóng phòng chưa từng tồn tại thì coi như xong; lỗi khác thì báo', async () => {
    const missing = new LiveKitMediaAdmin(config, { deleteRoom: jest.fn().mockRejectedValue(new Error('requested room does not exist')) } as never);
    await expect(missing.deleteRoom('x')).resolves.toBeUndefined();
    const broken = new LiveKitMediaAdmin(config, { deleteRoom: jest.fn().mockRejectedValue(new Error('timeout')) } as never);
    await expect(broken.deleteRoom('x')).rejects.toThrow('timeout');
  });
});

describe('danh bạ để kiểm người được mời thêm', () => {
  const people = (ids: string[]) => ({ ok: true, json: async () => ({ people: ids.map((id) => ({ id })) }) });

  it('chỉ trả những id thật sự là người dùng công ty; nhớ ngắn để không gọi lại; thiếu cookie hoặc lỗi thì null', async () => {
    const fetcher = jest.fn().mockResolvedValue(people(['u1', 'u2']));
    let clock = 0;
    const client = new HttpCallDirectoryClient('http://core:3333/', fetcher, 1000, 30_000, () => clock);
    expect([...(await client.existing('ep_access=abc', ['u1', 'u9']))!]).toEqual(['u1']);
    await client.existing('ep_access=abc', ['u2']);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe('http://core:3333/api/platform/v1/people');
    expect(fetcher.mock.calls[0]![1].headers.cookie).toBe('ep_access=abc');
    clock = 31_000;
    await client.existing('ep_access=abc', ['u2']);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await client.existing(undefined, ['u1'])).toBeNull();
    const failing = new HttpCallDirectoryClient('http://core', jest.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
    expect(await failing.existing('ep_access=x', ['u1'])).toBeNull();
  });
});
