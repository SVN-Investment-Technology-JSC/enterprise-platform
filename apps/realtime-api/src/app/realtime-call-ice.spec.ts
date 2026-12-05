import { createHmac } from 'node:crypto';
import { buildIceConfig, callEnabled, callMaxParticipants, turnCredentials } from './realtime-call-ice';

describe('máy chủ ICE cho cuộc gọi', () => {
  const NOW = Date.UTC(2026, 11, 5, 3, 0, 0);

  it('không đặt TURN thì chỉ có STUN công cộng (gọi vẫn chạy trong LAN), không lộ thông tin đăng nhập', () => {
    const config = buildIceConfig({}, 'user-1', NOW);
    expect(config.iceServers).toEqual([{ urls: ['stun:stun.l.google.com:19302'] }]);
    expect(config.enabled).toBe(true);
    expect(config.maxParticipants).toBe(4);
  });

  it('có TURN và bí mật: tên đăng nhập = hạn dùng:userId, mật khẩu = HMAC-SHA1 base64 đúng kiểu coturn use-auth-secret', () => {
    const config = buildIceConfig(
      { CALL_STUN_URLS: 'stun:turn.example.vn:3478', CALL_TURN_URLS: 'turn:turn.example.vn:3478?transport=udp, turns:turn.example.vn:5349', CALL_TURN_SECRET: 'bi-mat-chung', CALL_TURN_TTL_SECONDS: '600' },
      'user-1',
      NOW,
    );
    expect(config.ttlSeconds).toBe(600);
    const turn = config.iceServers[1]!;
    expect(turn.urls).toEqual(['turn:turn.example.vn:3478?transport=udp', 'turns:turn.example.vn:5349']);
    const expiry = Math.floor(NOW / 1000) + 600;
    expect(turn.username).toBe(`${expiry}:user-1`);
    expect(turn.credential).toBe(createHmac('sha1', 'bi-mat-chung').update(`${expiry}:user-1`).digest('base64'));
    expect(config.iceServers[0]).toEqual({ urls: ['stun:turn.example.vn:3478'] });
  });

  it('thiếu bí mật hoặc thiếu địa chỉ thì không phát thông tin TURN', () => {
    expect(buildIceConfig({ CALL_TURN_URLS: 'turn:x:3478' }, 'u', NOW).iceServers).toHaveLength(1);
    expect(buildIceConfig({ CALL_TURN_SECRET: 's' }, 'u', NOW).iceServers).toHaveLength(1);
  });

  it('thông tin TURN riêng từng người và đổi theo thời gian', () => {
    const a = turnCredentials('s', 'a', NOW, 3600);
    expect(a).not.toEqual(turnCredentials('s', 'b', NOW, 3600));
    expect(a).not.toEqual(turnCredentials('s', 'a', NOW + 5000, 3600));
  });

  it('cấu hình số người và bật/tắt: giá trị sai rơi về mặc định, kẹp trong khoảng cho phép', () => {
    expect(callMaxParticipants({ CALL_MAX_MESH_PARTICIPANTS: '6' })).toBe(6);
    expect(callMaxParticipants({ CALL_MAX_MESH_PARTICIPANTS: '1' })).toBe(4);
    expect(callMaxParticipants({ CALL_MAX_MESH_PARTICIPANTS: '50' })).toBe(4);
    expect(callMaxParticipants({ CALL_MAX_MESH_PARTICIPANTS: 'abc' })).toBe(4);
    expect(callEnabled({})).toBe(true);
    expect(callEnabled({ CALL_ENABLED: 'false' })).toBe(false);
    expect(callEnabled({ CALL_ENABLED: 'OFF' })).toBe(false);
    expect(buildIceConfig({ CALL_ENABLED: '0' }, 'u', NOW).enabled).toBe(false);
  });
});
