import type { SVGProps } from 'react';
import type { ChatReaction } from '@enterprise-platform/contracts-chat';

/** Cảm xúc thả nhanh: bấm nút tim cạnh tin hoặc bấm đúp vào tin. */
export const QUICK_REACTION: ChatReaction = 'love';

/**
 * Cảm xúc dạng khối: tim, like tô đặc. Giữ cho giao diện cũ (nút tim cạnh tin dùng icon nét tô đặc khi đang thả);
 * các icon cảm xúc bên dưới đã tự mang màu nên không dùng tập này.
 */
export const FILLED_REACTIONS: ReadonlySet<ChatReaction> = new Set(['like', 'love']);

type GlyphProps = Omit<SVGProps<SVGSVGElement>, 'children'>;

const SKIN = '#FFC83D';
const RIM = '#E39A00';
const INK = '#4A2C00';

function Face({ children, fill = SKIN, rim = RIM, ...props }: GlyphProps & { fill?: string; rim?: string; children: React.ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" width="1em" height="1em" {...props}>
      <circle cx="12" cy="12" r="10.5" fill={fill} stroke={rim} strokeWidth="1" />
      <ellipse cx="9" cy="6.2" rx="4.2" ry="2" fill="#fff" opacity="0.28" />
      {children}
    </svg>
  );
}

/** Cảm xúc vẽ bằng SVG đủ màu như Zalo (không dùng emoji hệ thống nên giống nhau trên mọi máy). */
const Like = (props: GlyphProps) => (
  <svg viewBox="0 0 24 24" width="1em" height="1em" {...props}>
    <path
      d="M7 10v12H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h3Zm0 0 3.45-6.9A3.13 3.13 0 0 1 14 5.88L13 10h6.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H7"
      fill={SKIN}
      stroke={RIM}
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    <path d="M9 10v11.5" stroke={RIM} strokeWidth="1.2" strokeLinecap="round" opacity="0.7" />
    <path d="M12.2 8.2 13 5.6" stroke="#fff" strokeWidth="1.2" strokeLinecap="round" opacity="0.55" />
  </svg>
);

const Love = (props: GlyphProps) => (
  <svg viewBox="0 0 24 24" width="1em" height="1em" {...props}>
    <path
      d="M12 21.6 3.9 13.5A5.7 5.7 0 0 1 12 5.4a5.7 5.7 0 0 1 8.1 8.1L12 21.6Z"
      fill="#F43F5E"
      stroke="#BE123C"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <path d="M6.6 9.4a3.1 3.1 0 0 1 3-2" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" opacity="0.55" />
  </svg>
);

const Haha = (props: GlyphProps) => (
  <Face {...props}>
    <path d="M6.4 10.2c.7-1.5 2.6-1.5 3.3 0M14.3 10.2c.7-1.5 2.6-1.5 3.3 0" fill="none" stroke={INK} strokeWidth="1.5" strokeLinecap="round" />
    <path d="M6 13h12a6 6 0 0 1-12 0Z" fill="#7A2E0E" />
    <path d="M9 18.2c.9-1.3 5.1-1.3 6 0a6 6 0 0 1-6 0Z" fill="#F87171" />
    <path d="M6.4 13.6h11.2" stroke="#fff" strokeWidth="1.3" strokeLinecap="round" />
  </Face>
);

const Wow = (props: GlyphProps) => (
  <Face {...props}>
    <circle cx="8.4" cy="10.2" r="1.7" fill={INK} />
    <circle cx="15.6" cy="10.2" r="1.7" fill={INK} />
    <path d="M6.2 6.8c.8-.9 2.2-1.2 3.4-.7M17.8 6.8c-.8-.9-2.2-1.2-3.4-.7" fill="none" stroke={INK} strokeWidth="1.3" strokeLinecap="round" />
    <ellipse cx="12" cy="16.6" rx="2.5" ry="3.2" fill="#7A2E0E" />
  </Face>
);

const Sad = (props: GlyphProps) => (
  <Face {...props}>
    <circle cx="8.4" cy="10.4" r="1.6" fill={INK} />
    <circle cx="15.6" cy="10.4" r="1.6" fill={INK} />
    <path d="M6.4 8c1-.7 2.2-.8 3.2-.3M17.6 8c-1-.7-2.2-.8-3.2-.3" fill="none" stroke={INK} strokeWidth="1.3" strokeLinecap="round" />
    <path d="M8.2 17.6c2.2-2.4 5.4-2.4 7.6 0" fill="none" stroke={INK} strokeWidth="1.6" strokeLinecap="round" />
    <path d="M17 12.6c1.1 1.6 1.5 2.6 1.5 3.3a1.5 1.5 0 0 1-3 0c0-.7.4-1.7 1.5-3.3Z" fill="#38BDF8" stroke="#0284C7" strokeWidth="0.8" />
  </Face>
);

const Angry = (props: GlyphProps) => (
  <Face fill="#F97316" rim="#C2410C" {...props}>
    <path d="M5.8 7.6 10.2 9.8M18.2 7.6 13.8 9.8" fill="none" stroke={INK} strokeWidth="1.8" strokeLinecap="round" />
    <circle cx="8.6" cy="11.6" r="1.5" fill={INK} />
    <circle cx="15.4" cy="11.6" r="1.5" fill={INK} />
    <path d="M8.2 18c2.2-2.2 5.4-2.2 7.6 0" fill="none" stroke={INK} strokeWidth="1.7" strokeLinecap="round" />
  </Face>
);

export const REACTION_ICONS: Readonly<Record<ChatReaction, (props: GlyphProps) => React.JSX.Element>> = {
  like: Like,
  love: Love,
  haha: Haha,
  wow: Wow,
  sad: Sad,
  angry: Angry,
};
