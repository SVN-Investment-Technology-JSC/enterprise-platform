/** @jest-environment jsdom */
import { CHAT_AUDIO_CONTENT_TYPES, isChatAllowedType } from '@enterprise-platform/contracts-chat';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AudioClip } from './attachments';
import { useVoiceRecorder, VoiceRecordButton, VoiceRecordingStatus } from './voice-record';

jest.mock('./chat-api', () => ({ chatApi: { attachmentUrl: jest.fn() } }));

describe('ghi âm trong chat', () => {
  it('chat nội bộ nhận tệp âm thanh (app gửi audio/mp4, trình duyệt audio/webm)', () => {
    expect(isChatAllowedType('audio/mp4')).toBe(true);
    expect(isChatAllowedType('audio/webm')).toBe(true);
    expect(CHAT_AUDIO_CONTENT_TYPES).toContain('audio/mpeg');
  });

  it('trình duyệt không có micro: báo lỗi tiếng Việt, không ghi', async () => {
    const errors: string[] = [];
    function Harness() {
      const voice = useVoiceRecorder(async () => undefined, (message) => errors.push(message));
      return <VoiceRecordButton voice={voice} />;
    }
    render(<Harness />);
    const button = screen.getByRole('button', { name: 'Ghi âm' });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(errors).toEqual(['Trình duyệt này không hỗ trợ ghi âm.']);
    expect(screen.getByRole('button', { name: 'Ghi âm' })).toBeTruthy();
  });

  it('ghi xong thì gửi một tệp âm thanh; đang ghi đổi nút thành "Dừng và gửi ghi âm" và hiện thời lượng', async () => {
    const tracks = [{ stop: jest.fn() }];
    const stream = { getTracks: () => tracks } as unknown as MediaStream;
    class FakeRecorder {
      static last: FakeRecorder | undefined;
      mimeType = 'audio/webm;codecs=opus';
      state: 'inactive' | 'recording' = 'inactive';
      stream = stream;
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor() {
        FakeRecorder.last = this;
      }
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['x'], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder;
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: jest.fn().mockResolvedValue(stream) } });
    const sent: File[] = [];
    function Harness() {
      const voice = useVoiceRecorder(async (file) => void sent.push(file), () => undefined);
      return (
        <>
          <VoiceRecordButton voice={voice} />
          {voice.recording ? <VoiceRecordingStatus seconds={voice.seconds} /> : null}
        </>
      );
    }
    render(<Harness />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Ghi âm' }));
    });
    expect(screen.getByRole('button', { name: 'Dừng và gửi ghi âm' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Đang ghi âm 0:00');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Dừng và gửi ghi âm' }));
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.type).toBe('audio/webm');
    expect(sent[0]?.name).toMatch(/^ghi-am-\d+\.webm$/);
    expect(tracks[0]?.stop).toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('tin nhắn thoại trong dải tin', () => {
  it('chưa xin link cho tới khi bấm "Nghe"; bấm thì phát bằng trình phát của trình duyệt', async () => {
    const { chatApi } = jest.requireMock('./chat-api') as { chatApi: { attachmentUrl: jest.Mock } };
    chatApi.attachmentUrl.mockResolvedValue({ url: 'https://kho.test/a.webm', expiresAt: new Date(Date.now() + 600_000).toISOString() });
    render(<AudioClip attachment={{ id: 'a1', fileName: 'ghi-am.webm', contentType: 'audio/webm', sizeBytes: 10, isImage: false }} />);
    expect(chatApi.attachmentUrl).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Nghe ghi-am.webm' }));
    });
    expect(document.querySelector('audio')?.getAttribute('src')).toBe('https://kho.test/a.webm');
  });
});
