'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Camera, CameraOff, Mic, MicOff, Volume2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PreviewIntent } from './call-controller';
import {
  canChooseSpeaker,
  deviceLabel,
  describeMediaProblem,
  listDevices,
  mediaSupported,
  openPreviewStream,
  playTestTone,
  stopStream,
  watchLevel,
  UNSUPPORTED_ERROR,
  type DeviceLists,
  type DevicePrefs,
  type MediaProblemInfo,
} from './call-media';
import styles from './call.module.scss';

interface Props {
  readonly intent: PreviewIntent;
  readonly prefs: DevicePrefs;
  readonly devices: DeviceLists;
  readonly nameOf: (userId: string) => string;
  /** Đang chạy trong trợ lý máy tính: quyền do Windows cấp, hướng dẫn khác với trình duyệt. */
  readonly inAssistant?: boolean;
  readonly onConfirm: (choice: DevicePrefs) => void;
  readonly onCancel: () => void;
}

type Permission = 'checking' | 'granted' | 'ask';

async function permissionState(name: 'microphone' | 'camera'): Promise<PermissionState | 'unknown'> {
  try {
    const status = await navigator.permissions.query({ name: name as PermissionName });
    return status.state;
  } catch {
    return 'unknown';
  }
}

const speakerOptions = (list: DeviceLists) => [
  { value: '', label: 'Mặc định của hệ thống' },
  ...list.speakers.map((device, index) => ({ value: device.deviceId, label: deviceLabel(device, index, 'speaker') })),
];

/**
 * Màn "Xem trước" trước khi vào cuộc gọi/họp (như Zoom/Meet): giải thích vì sao cần quyền rồi mới xin, xem camera, thanh đo mic, chọn
 * micro/camera/loa (có nút thử loa), bật/tắt mic và camera TRƯỚC khi vào. Từ chối quyền, không có thiết bị, thiết bị bị ứng dụng khác chiếm
 * đều có hướng dẫn riêng; luôn có lối "vào mà không dùng mic/camera" (chỉ nghe/xem). Luồng xem trước được tắt hẳn trước khi vào phòng.
 */
export function CallPreJoin({ intent, prefs, devices, nameOf, inAssistant = false, onConfirm, onCancel }: Props) {
  const [micOn, setMicOn] = useState(prefs.micOn);
  const [cameraOn, setCameraOn] = useState(prefs.cameraOn);
  const [micId, setMicId] = useState(prefs.micId ?? '');
  const [cameraId, setCameraId] = useState(prefs.cameraId ?? '');
  const [speakerId, setSpeakerId] = useState(prefs.speakerId ?? '');
  const [list, setList] = useState<DeviceLists>(devices);
  const [permission, setPermission] = useState<Permission>('checking');
  const [micProblem, setMicProblem] = useState<MediaProblemInfo | null>(null);
  const [cameraProblem, setCameraProblem] = useState<MediaProblemInfo | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [level, setLevel] = useState(0);
  const [testing, setTesting] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const alive = useRef(true);

  const title = intent.kind === 'start' ? intent.title : intent.kind === 'meeting' ? intent.meeting.title : nameOf(intent.call.initiatorId);
  const media = intent.kind === 'start' ? intent.media : intent.kind === 'meeting' ? 'video' : intent.call.media;

  const refreshList = useCallback(async () => {
    const next = await listDevices();
    if (alive.current) setList(next);
  }, []);

  /** Mở luồng xem trước theo mic/camera đang chọn; mic và camera được thử riêng để biết cái nào lỗi. */
  const acquire = useCallback(
    async (wantMic: boolean, wantCamera: boolean, mic: string, camera: string) => {
      stopStream(streamRef.current);
      streamRef.current = null;
      setStream(null);
      setMicProblem(null);
      setCameraProblem(null);
      if (!wantMic && !wantCamera) return;
      if (!mediaSupported()) {
        const info = describeMediaProblem(UNSUPPORTED_ERROR, 'both', inAssistant);
        if (wantMic) setMicProblem(info);
        if (wantCamera) setCameraProblem(info);
        return;
      }
      const tracks: MediaStreamTrack[] = [];
      if (wantMic) {
        try {
          tracks.push(...(await openPreviewStream({ mic: { deviceId: mic || undefined } })).getTracks());
        } catch (error) {
          if (alive.current) setMicProblem(describeMediaProblem(error, 'mic', inAssistant));
        }
      }
      if (wantCamera) {
        try {
          tracks.push(...(await openPreviewStream({ camera: { deviceId: camera || undefined } })).getTracks());
        } catch (error) {
          if (alive.current) setCameraProblem(describeMediaProblem(error, 'camera', inAssistant));
        }
      }
      if (!alive.current) {
        for (const track of tracks) track.stop();
        return;
      }
      if (tracks.length > 0) {
        const next = new MediaStream(tracks);
        streamRef.current = next;
        setStream(next);
        setPermission('granted');
      }
      void refreshList();
    },
    [inAssistant, refreshList],
  );

  // Vào màn: nếu quyền đã được cấp (hoặc trong trợ lý, nơi app tự cấp) thì xem trước ngay; chưa thì giải thích trước rồi mới xin.
  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    void (async () => {
      if (!mediaSupported()) {
        setPermission('granted');
        await acquire(prefs.micOn, prefs.cameraOn, prefs.micId ?? '', prefs.cameraId ?? '');
        return;
      }
      const [mic, camera] = await Promise.all([permissionState('microphone'), permissionState('camera')]);
      if (cancelled) return;
      const granted = inAssistant || (mic === 'granted' && (!prefs.cameraOn || camera === 'granted'));
      if (granted) {
        setPermission('granted');
        await acquire(prefs.micOn, prefs.cameraOn, prefs.micId ?? '', prefs.cameraId ?? '');
      } else {
        setPermission('ask');
        void refreshList();
      }
    })();
    return () => {
      cancelled = true;
      alive.current = false;
      stopStream(streamRef.current);
      streamRef.current = null;
    };
    // Chỉ chạy khi mở màn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cắm/rút thiết bị khi đang xem trước: cập nhật danh sách, thiết bị đang chọn biến mất thì về mặc định.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.addEventListener) return undefined;
    const onChange = () => void refreshList();
    navigator.mediaDevices.addEventListener('devicechange', onChange);
    return () => navigator.mediaDevices.removeEventListener('devicechange', onChange);
  }, [refreshList]);
  useEffect(() => {
    const gone = (id: string, items: readonly MediaDeviceInfo[]) => id && items.length > 0 && !items.some((device) => device.deviceId === id);
    if (gone(micId, list.mics)) {
      setMicId('');
      void acquire(micOn, cameraOn, '', cameraId);
    }
    if (gone(cameraId, list.cameras)) {
      setCameraId('');
      void acquire(micOn, cameraOn, micId, '');
    }
    if (gone(speakerId, list.speakers)) setSpeakerId('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list]);

  useEffect(() => {
    if (video.current) video.current.srcObject = stream && stream.getVideoTracks().length > 0 ? stream : null;
  }, [stream]);

  useEffect(() => {
    setLevel(0);
    if (!stream || !micOn || stream.getAudioTracks().length === 0) return undefined;
    return watchLevel(stream, setLevel);
  }, [stream, micOn]);

  const request = () => {
    setPermission('granted');
    void acquire(micOn, cameraOn, micId, cameraId);
  };

  const toggleMic = () => {
    const next = !micOn;
    setMicOn(next);
    if (permission === 'granted') void acquire(next, cameraOn, micId, cameraId);
  };
  const toggleCamera = () => {
    const next = !cameraOn;
    setCameraOn(next);
    if (permission === 'granted') void acquire(micOn, next, micId, cameraId);
  };
  const pickMic = (id: string) => {
    setMicId(id);
    if (permission === 'granted' && micOn) void acquire(micOn, cameraOn, id, cameraId);
  };
  const pickCamera = (id: string) => {
    setCameraId(id);
    if (permission === 'granted' && cameraOn) void acquire(micOn, cameraOn, micId, id);
  };

  const finish = (choice: DevicePrefs) => {
    stopStream(streamRef.current);
    streamRef.current = null;
    setStream(null);
    onConfirm(choice);
  };

  const join = () =>
    finish({
      // Mic/camera bị lỗi thì vào mà không bật (người dùng sửa xong bật lại trong cuộc gọi).
      micOn: micOn && !micProblem,
      cameraOn: cameraOn && !cameraProblem,
      ...(micId ? { micId } : {}),
      ...(cameraId ? { cameraId } : {}),
      ...(speakerId ? { speakerId } : {}),
    });
  const joinListenOnly = () => finish({ micOn: false, cameraOn: false, ...(speakerId ? { speakerId } : {}) });

  const runSpeakerTest = async () => {
    setTesting(true);
    try {
      await playTestTone(speakerId || undefined);
    } catch {
      // Trình duyệt chặn phát tiếng: bỏ qua.
    } finally {
      if (alive.current) setTesting(false);
    }
  };

  const micOptions = useMemo(() => [{ value: '', label: 'Mặc định của hệ thống' }, ...list.mics.map((device, index) => ({ value: device.deviceId, label: deviceLabel(device, index, 'mic') }))], [list.mics]);
  const cameraOptions = useMemo(() => [{ value: '', label: 'Mặc định của hệ thống' }, ...list.cameras.map((device, index) => ({ value: device.deviceId, label: deviceLabel(device, index, 'camera') }))], [list.cameras]);
  const problems = [micProblem, cameraProblem].filter((entry): entry is MediaProblemInfo => entry !== null);
  const hasVideo = Boolean(stream && stream.getVideoTracks().length > 0);
  const joinLabel = intent.kind === 'start' ? (media === 'video' ? 'Gọi video' : 'Gọi thoại') : 'Tham gia';

  return (
    <div className={styles.backdrop} role="dialog" aria-modal="true" aria-label={intent.kind === 'meeting' ? 'Xem trước trước khi vào cuộc họp' : 'Xem trước trước khi vào cuộc gọi'}>
      <div className={styles.prejoin}>
        <div>
          <div className={styles.previewBox}>
            {hasVideo && cameraOn ? (
              <video ref={video} autoPlay playsInline muted aria-label="Xem trước camera" />
            ) : (
              <p className={styles.previewNote}>{cameraOn ? 'Chưa có hình từ camera.' : 'Camera đang tắt. Người khác sẽ không thấy hình của bạn.'}</p>
            )}
            <div className={styles.previewToggles}>
              <button type="button" className={`${styles.round} ${!micOn ? styles.roundOff : ''}`} aria-pressed={micOn} aria-label={micOn ? 'Tắt micro' : 'Bật micro'} title={micOn ? 'Tắt micro khi vào cuộc gọi' : 'Bật micro khi vào cuộc gọi'} onClick={toggleMic}>
                {micOn ? <Mic aria-hidden="true" /> : <MicOff aria-hidden="true" />}
              </button>
              <button type="button" className={`${styles.round} ${!cameraOn ? styles.roundOff : ''}`} aria-pressed={cameraOn} aria-label={cameraOn ? 'Tắt camera' : 'Bật camera'} title={cameraOn ? 'Tắt camera khi vào cuộc gọi' : 'Bật camera khi vào cuộc gọi'} onClick={toggleCamera}>
                {cameraOn ? <Camera aria-hidden="true" /> : <CameraOff aria-hidden="true" />}
              </button>
            </div>
          </div>
        </div>

        <div>
          <h2>{intent.kind === 'start' ? `Gọi ${title}` : intent.kind === 'meeting' ? `Tham gia cuộc họp "${title}"` : `${title} đang gọi bạn`}</h2>
          <p className={styles.explain}>
            {permission === 'ask'
              ? 'Để người khác nghe và thấy bạn, ứng dụng cần dùng micro và camera. Bấm "Bật micro và camera", trình duyệt sẽ hỏi quyền. Bạn vẫn có thể vào mà chỉ nghe và xem.'
              : 'Kiểm tra micro, camera và loa trước khi vào. Bạn có thể đổi thiết bị bất cứ lúc nào trong cuộc gọi.'}
          </p>

          {permission === 'ask' ? (
            <div className={styles.rowEnd}>
              <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={request}>
                Bật micro và camera
              </button>
            </div>
          ) : (
            <>
              <div className={styles.field}>
                <span>Micro</span>
                <SearchableSelect options={micOptions} value={micId} onChange={pickMic} searchInDropdown hideDropdownSearch height={36} disabled={list.mics.length === 0 && permission === 'granted' && !micOn} />
                <div className={styles.meter} role="meter" aria-label="Mức âm thanh micro" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}>
                  <i style={{ width: `${Math.round(level * 100)}%` }} />
                </div>
              </div>
              <div className={styles.field}>
                <span>Camera</span>
                <SearchableSelect options={cameraOptions} value={cameraId} onChange={pickCamera} searchInDropdown hideDropdownSearch height={36} />
              </div>
              {canChooseSpeaker() ? (
                <div className={styles.field}>
                  <span>Loa</span>
                  <SearchableSelect options={speakerOptions(list)} value={speakerId} onChange={setSpeakerId} searchInDropdown hideDropdownSearch height={36} />
                </div>
              ) : null}
              <div className={styles.rowEnd} style={{ justifyContent: 'flex-start', marginTop: 10 }}>
                <button type="button" className={styles.btn} onClick={() => void runSpeakerTest()} disabled={testing}>
                  <Volume2 aria-hidden="true" /> {testing ? 'Đang phát...' : 'Thử loa'}
                </button>
              </div>
            </>
          )}

          {problems.map((problem) => (
            <div key={problem.message} className={styles.problem} role="alert">
              <strong>{problem.message}</strong>
              <ol>
                {problem.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </div>
          ))}

          <div className={styles.rowEnd}>
            {problems.length > 0 ? (
              <button type="button" className={styles.btn} onClick={() => void acquire(micOn, cameraOn, micId, cameraId)}>
                Thử lại
              </button>
            ) : null}
            <button type="button" className={styles.btn} onClick={onCancel}>
              Huỷ
            </button>
            {problems.length > 0 || permission === 'ask' ? (
              <button type="button" className={styles.btn} onClick={joinListenOnly}>
                Vào mà không dùng mic/camera
              </button>
            ) : null}
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={join} disabled={permission === 'checking'}>
              {joinLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
