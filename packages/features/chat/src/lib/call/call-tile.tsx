'use client';

import { Hand, Mic, MicOff, Pin, PinOff } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { UserAvatar } from '../user-avatar';
import styles from './call.module.scss';
import type { AttachableTrack, CallParticipantView } from './call-room';

/** Gắn một luồng hình LiveKit vào thẻ <video> và gỡ ra khi đổi/đóng. */
export function TrackVideo({ track }: { readonly track: AttachableTrack }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [track]);
  return <video ref={ref} autoPlay playsInline muted />;
}

/**
 * Một ô người tham gia: hình camera (hoặc ảnh đại diện khi tắt camera), tên, mic tắt, giơ tay, viền xanh khi đang nói. `screen`: vẽ luồng
 * chia sẻ màn hình của người đó (tỉ lệ giữ nguyên, không cắt).
 */
export function ParticipantTile({
  participant,
  name,
  screen = false,
  pinned = false,
  onPin,
}: {
  readonly participant: CallParticipantView;
  readonly name: string;
  readonly screen?: boolean;
  readonly pinned?: boolean;
  readonly onPin?: () => void;
}) {
  const track = screen ? participant.screenTrack : participant.cameraTrack;
  const classes = [
    styles.tile,
    participant.speaking && !screen ? styles.tileSpeaking : '',
    screen ? styles.tileScreen : '',
    participant.isLocal && !screen ? styles.tileMirror : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className={classes} data-testid={`tile-${participant.identity}${screen ? '-screen' : ''}`}>
      {track ? (
        <TrackVideo track={track} />
      ) : (
        <span className={styles.tileAvatar}>
          <UserAvatar userId={participant.identity} name={name} size={72} />
        </span>
      )}
      <span className={styles.tileName}>
        {!screen && !participant.micOn ? <MicOff aria-label="Đã tắt micro" /> : !screen ? <Mic aria-hidden="true" /> : null}
        {screen ? `Màn hình của ${name}` : participant.isLocal ? `${name} (Bạn)` : name}
      </span>
      <span className={styles.tileIcons}>
        {participant.hand && !screen ? (
          <span className={`${styles.tileBadge} ${styles.tileHand}`} role="img" aria-label="Đang giơ tay">
            <Hand aria-hidden="true" />
          </span>
        ) : null}
      </span>
      {onPin ? (
        <button type="button" className={`${styles.round} ${styles.tilePin}`} aria-label={pinned ? `Bỏ ghim ${name}` : `Ghim ${name}`} title={pinned ? `Bỏ ghim ${name}` : `Ghim ${name} làm khung chính`} onClick={onPin}>
          {pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
        </button>
      ) : null}
    </div>
  );
}
