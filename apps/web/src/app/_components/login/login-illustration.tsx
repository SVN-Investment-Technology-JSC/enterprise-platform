import type { CSSProperties } from 'react';

const stop = (name: string, opacity = 1): CSSProperties => ({ stopColor: `var(${name})`, stopOpacity: opacity });
const fill = (name: string, opacity = 1): { fill: string; fillOpacity: number } => ({ fill: `var(${name})`, fillOpacity: opacity });

/**
 * Ảnh minh hoạ mặc định của trang đăng nhập: laptop hiện dashboard, cây trong chậu và chồng sách. Vẽ bằng SVG, mọi màu tô bằng biến
 * `--ept-login-*` nên đổi theo giao diện đăng nhập đã cấu hình. Trang trí thuần tuý nên ẩn với trình đọc màn hình.
 */
export function LoginIllustration({ className }: { readonly className?: string }) {
  return (
    <svg className={className} viewBox="0 0 520 380" role="presentation" aria-hidden focusable="false">
      <defs>
        <linearGradient id="lg-accent" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={stop('--ept-login-accent-from')} />
          <stop offset="1" style={stop('--ept-login-accent-to')} />
        </linearGradient>
        <linearGradient id="lg-glow" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={stop('--ept-login-wave', 0.35)} />
          <stop offset="1" style={stop('--ept-login-wave', 0)} />
        </linearGradient>
      </defs>

      {/* quầng sáng và bóng */}
      <ellipse cx="270" cy="338" rx="235" ry="22" fill="url(#lg-glow)" />

      {/* chồng sách */}
      <rect x="352" y="318" width="136" height="14" rx="3" fill="url(#lg-accent)" />
      <rect x="360" y="304" width="124" height="14" rx="3" style={fill('--ept-login-card')} stroke="var(--ept-login-wave)" strokeOpacity="0.4" />

      {/* thân laptop */}
      <path d="M62 318 L460 318 L490 336 L34 336 Z" style={fill('--ept-login-card')} stroke="var(--ept-login-wave)" strokeOpacity="0.35" />
      <path d="M44 330 L476 330 L490 336 L34 336 Z" style={fill('--ept-login-wave', 0.28)} />
      <rect x="236" y="321" width="48" height="5" rx="2.5" style={fill('--ept-login-wave', 0.35)} />

      {/* màn hình */}
      <rect x="92" y="44" width="336" height="276" rx="14" style={fill('--ept-login-title')} />
      <rect x="102" y="54" width="316" height="256" rx="8" style={fill('--ept-login-card')} />

      {/* thanh bên của dashboard */}
      <rect x="102" y="54" width="62" height="256" rx="8" style={fill('--ept-login-title')} />
      <rect x="112" y="68" width="30" height="8" rx="4" style={fill('--ept-login-card', 0.9)} />
      {[96, 114, 132, 150, 168, 186].map((y, index) => (
        <rect key={y} x="112" y={y} width={index === 0 ? 42 : 34} height="7" rx="3.5" style={index === 0 ? fill('--ept-login-accent-from') : fill('--ept-login-card', 0.35)} />
      ))}

      {/* thẻ số liệu */}
      {[0, 1, 2].map((index) => (
        <g key={index} transform={`translate(${176 + index * 78} 70)`}>
          <rect width="70" height="46" rx="8" style={fill('--ept-login-wave', 0.1)} />
          <rect x="8" y="9" width="14" height="14" rx="4" fill="url(#lg-accent)" />
          <rect x="28" y="12" width="30" height="8" rx="4" style={fill('--ept-login-title', 0.85)} />
          <rect x="8" y="32" width="38" height="5" rx="2.5" style={fill('--ept-login-muted', 0.6)} />
        </g>
      ))}

      {/* biểu đồ cột */}
      <rect x="176" y="128" width="148" height="170" rx="8" style={fill('--ept-login-wave', 0.08)} />
      {[34, 52, 44, 70, 62, 92, 84, 112].map((height, index) => (
        <rect key={index} x={188 + index * 16} y={284 - height} width="10" height={height} rx="3" fill="url(#lg-accent)" />
      ))}

      {/* biểu đồ tròn */}
      <rect x="332" y="128" width="86" height="170" rx="8" style={fill('--ept-login-wave', 0.08)} />
      <circle cx="375" cy="190" r="26" fill="none" stroke="var(--ept-login-wave)" strokeOpacity="0.25" strokeWidth="12" />
      <circle cx="375" cy="190" r="26" fill="none" stroke="url(#lg-accent)" strokeWidth="12" strokeDasharray="110 164" strokeLinecap="round" transform="rotate(-90 375 190)" />
      <rect x="346" y="246" width="58" height="6" rx="3" style={fill('--ept-login-muted', 0.55)} />
      <rect x="346" y="260" width="40" height="6" rx="3" style={fill('--ept-login-muted', 0.35)} />

      {/* cây trong chậu */}
      <g transform="translate(24 120)">
        <path d="M70 188 C 40 150 28 100 62 40 C 88 84 92 140 70 188 Z" style={fill('--ept-login-leaf')} />
        <path d="M74 188 C 84 140 104 96 150 74 C 150 124 120 168 74 188 Z" style={fill('--ept-login-leaf', 0.8)} />
        <path d="M68 190 C 40 170 6 150 -4 104 C 40 112 64 148 68 190 Z" style={fill('--ept-login-leaf', 0.9)} />
        <path d="M72 188 C 70 140 72 90 62 40" fill="none" stroke="var(--ept-login-card)" strokeOpacity="0.55" strokeWidth="2" />
        <path d="M38 186 L106 186 L98 232 Q96 240 88 240 L56 240 Q48 240 46 232 Z" style={fill('--ept-login-card')} stroke="var(--ept-login-wave)" strokeOpacity="0.35" />
        <rect x="38" y="186" width="68" height="9" rx="4" style={fill('--ept-login-wave', 0.25)} />
      </g>
    </svg>
  );
}

/** Đường sóng nền: các dải cong tô bằng màu sóng, đổi theo cấu hình. */
export function LoginWaves({ className }: { readonly className?: string }) {
  return (
    <svg className={className} viewBox="0 0 1600 900" preserveAspectRatio="none" role="presentation" aria-hidden focusable="false">
      <defs>
        <linearGradient id="lw-top" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={stop('--ept-login-wave', 0.55)} />
          <stop offset="1" style={stop('--ept-login-accent-to', 0.85)} />
        </linearGradient>
        <linearGradient id="lw-bottom" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" style={stop('--ept-login-accent-to', 0.7)} />
          <stop offset="1" style={stop('--ept-login-wave', 0.05)} />
        </linearGradient>
      </defs>
      <path d="M840 0 C 960 70 1000 200 1130 290 C 1260 380 1440 380 1600 300 L 1600 0 Z" fill="url(#lw-top)" />
      <path d="M700 0 C 840 60 880 170 990 250 C 1100 330 1230 360 1340 350" fill="none" stroke="var(--ept-login-wave)" strokeOpacity="0.28" strokeWidth="2" />
      <path d="M0 735 C 160 700 300 770 470 820 C 640 870 760 880 900 900 L 0 900 Z" fill="url(#lw-bottom)" />
      <path d="M0 690 C 180 650 330 730 510 780 C 690 830 840 850 1000 870" fill="none" stroke="var(--ept-login-wave)" strokeOpacity="0.3" strokeWidth="2" />
      <path d="M1600 560 C 1450 640 1350 700 1180 740 C 1050 770 960 800 900 900 L 1600 900 Z" style={fill('--ept-login-wave', 0.12)} />
    </svg>
  );
}
