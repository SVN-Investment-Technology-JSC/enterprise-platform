'use client';

import { Mic, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ChatIconButton } from './chat-kit';
import styles from './voice-record.module.scss';

export interface VoiceRecorder {
  readonly recording: boolean;
  readonly seconds: number;
  readonly toggle: () => Promise<void>;
}

/**
 * Ghi âm trong ô soạn (mọi khung chat, docs/chat-thao-tac-chuan.md §5): bấm để bắt đầu, bấm lại để dừng và gửi. Tệp âm thanh gửi như tệp đính kèm
 * (`audio/webm` hoặc `audio/mp4` tuỳ trình duyệt). Lỗi (không có micro, chưa cho quyền) báo qua `onError`.
 */
export function useVoiceRecorder(onDone: (file: File) => Promise<void>, onError: (message: string) => void): VoiceRecorder {
  const [recorder, setRecorder] = useState<MediaRecorder>();
  const [seconds, setSeconds] = useState(0);
  const done = useRef(onDone);
  const fail = useRef(onError);
  done.current = onDone;
  fail.current = onError;
  useEffect(() => {
    if (!recorder) return undefined;
    setSeconds(0);
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [recorder]);
  // Rời khung chat khi đang ghi: tắt micro, không gửi.
  useEffect(
    () => () => {
      if (recorder && recorder.state !== 'inactive') {
        recorder.onstop = null;
        recorder.stop();
        recorder.stream.getTracks().forEach((track) => track.stop());
      }
    },
    [recorder],
  );
  const toggle = async () => {
    if (recorder) {
      recorder.stop();
      return;
    }
    try {
      if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices) throw new Error('Trình duyệt này không hỗ trợ ghi âm.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const next = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      next.ondataavailable = (event) => chunks.push(event.data);
      next.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        setRecorder(undefined);
        const type = (next.mimeType || 'audio/webm').split(';')[0] ?? 'audio/webm';
        const file = new File(chunks, `ghi-am-${Date.now()}.${type.includes('mp4') ? 'm4a' : 'webm'}`, { type });
        void done.current(file).catch((cause: unknown) => fail.current(cause instanceof Error ? cause.message : 'Không gửi được ghi âm.'));
      };
      next.start();
      setRecorder(next);
    } catch (cause) {
      fail.current(cause instanceof Error && cause.message ? (cause.name === 'NotAllowedError' ? 'Chưa có quyền dùng micro.' : cause.message) : 'Không bật được micro.');
    }
  };
  return { recording: Boolean(recorder), seconds, toggle };
}

/** Nút ghi âm cạnh nút Gửi (đặt vào `trailingTools` của ô soạn). */
export function VoiceRecordButton({ voice, disabled }: { voice: VoiceRecorder; disabled?: boolean }) {
  return (
    <ChatIconButton
      label={voice.recording ? 'Dừng và gửi ghi âm' : 'Ghi âm'}
      active={voice.recording}
      pressed={voice.recording}
      disabled={disabled}
      onClick={() => void voice.toggle()}
    >
      {voice.recording ? <Square aria-hidden="true" /> : <Mic aria-hidden="true" />}
    </ChatIconButton>
  );
}

/** Dòng trạng thái khi đang ghi: chấm đỏ nhấp nháy + thời lượng. */
export function VoiceRecordingStatus({ seconds }: { seconds: number }) {
  return (
    <span className={styles.recording} role="status">
      <span className={styles.recordDot} aria-hidden="true" /> Đang ghi âm {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}. Bấm nút vuông để gửi.
    </span>
  );
}
