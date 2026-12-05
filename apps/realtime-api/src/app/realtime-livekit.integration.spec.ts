import { createCallToken, liveKitConfig, LiveKitMediaAdmin } from './realtime-livekit';

/**
 * Tích hợp với MÁY CHỦ LIVEKIT THẬT. Chỉ chạy khi đặt `LIVEKIT_TEST_URL` (ví dụ `ws://127.0.0.1:17880`) cùng `LIVEKIT_TEST_KEY` và
 * `LIVEKIT_TEST_SECRET`; máy chủ thử dựng bằng `docker build -f infrastructure/livekit/Dockerfile` (xem docs/internal-calls.md). Kiểm: máy
 * chủ chấp nhận thẻ của ta và từ chối thẻ bị sửa, các thao tác quản trị phòng chạy được và đóng phòng không còn thì không lỗi.
 * Phần có người tham gia thật (phát tiếng, tắt mic, mời ra) cần thư viện WebRTC cho Node nên chạy thủ công, xem tài liệu.
 */
const url = process.env['LIVEKIT_TEST_URL'];
const key = process.env['LIVEKIT_TEST_KEY'];
const secret = process.env['LIVEKIT_TEST_SECRET'];
const suite = url && key && secret ? describe : describe.skip;

suite('LiveKit thật', () => {
  // Chỉ dựng khi chạy thật: thân `describe.skip` vẫn được chạy để đăng ký test.
  const config = () => liveKitConfig({ LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret })!;

  it('máy chủ chấp nhận thẻ do ta cấp và từ chối thẻ bị sửa', async () => {
    const token = await createCallToken(config(), { roomName: 'ep-test-room', identity: 'user-1', name: 'Người thử', ttlSeconds: 300 });
    const ok = await fetch(`${config().apiUrl}/rtc/validate?access_token=${encodeURIComponent(token)}`);
    expect(ok.status).toBe(200);
    const bad = await fetch(`${config().apiUrl}/rtc/validate?access_token=${encodeURIComponent(`${token}x`)}`);
    expect(bad.status).toBe(401);
  });

  it('đóng phòng đã đóng hoặc chưa từng có thì không lỗi; tắt mic/mời ra người không có trong phòng thì báo lỗi (để dịch vụ báo "unavailable")', async () => {
    const admin = new LiveKitMediaAdmin(config());
    await expect(admin.deleteRoom('ep-test-chua-tung-co')).resolves.toBeUndefined();
    await expect(admin.removeParticipant('ep-test-chua-tung-co', 'user-x')).rejects.toBeTruthy();
    await expect(admin.muteParticipant('ep-test-chua-tung-co', 'user-x')).rejects.toBeTruthy();
  });
});
