'use client';

import {
  COLOR_STEPS,
  FAMILY_DEFAULT_BASE,
  UI_THEME_ROLES,
  colorRamp,
  uiThemeCss,
  type UiThemeOverrides,
  type UiThemeTab,
} from '@enterprise-platform/contracts-identity';
import { Bell, Download, GitBranch, Home, LayoutDashboard, Palette, Plus, Search, Trash2, Users } from 'lucide-react';
import { useMemo, type CSSProperties, type ReactNode } from 'react';

type Family = 'primary' | 'info' | 'success' | 'warning' | 'danger';

const FAMILY_LABELS: Readonly<Record<Family, string>> = {
  primary: 'Chủ đạo',
  info: 'Thông tin',
  success: 'Thành công',
  warning: 'Cảnh báo',
  danger: 'Lỗi',
};

/** Khoá cấu hình của màu gốc từng họ (họ chủ đạo lưu ở `accent`). */
const FAMILY_KEYS: Readonly<Record<Family, string>> = { primary: 'accent', info: 'info', success: 'success', warning: 'warning', danger: 'danger' };

const family = (name: Family, step: number, fallback: string) => `var(--ept-${name}-${step}, ${fallback})`;
const roleSize = (id: string, scale: string) => `var(--ept-role-${id}-size, var(${scale}))`;
const roleWeight = (id: string, weight: number) => `var(--ept-role-${id}-weight, ${weight})`;
const iconBox = (level: 'xs' | 'sm' | 'md' | 'lg' | 'xl', fallback: number): CSSProperties => ({
  width: `var(--ept-icon-${level}, ${fallback}px)`,
  height: `var(--ept-icon-${level}, ${fallback}px)`,
});

function rampOf(overrides: UiThemeOverrides, name: Family) {
  return colorRamp(overrides[FAMILY_KEYS[name]] ?? FAMILY_DEFAULT_BASE[name]);
}

/** Dải 11 sắc độ của một họ màu. */
function RampStrip({ name, overrides }: { readonly name: Family; readonly overrides: UiThemeOverrides }) {
  const ramp = rampOf(overrides, name);
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
      <span style={{ width: 70 }}>{FAMILY_LABELS[name]}</span>
      <div role="img" aria-label={`Sắc độ họ ${FAMILY_LABELS[name]}`} style={{ display: 'flex', flex: 1, height: 20, overflow: 'hidden', borderRadius: 4, border: '1px solid #e2e8f0' }}>
        {COLOR_STEPS.map((step) => (
          <span key={step} title={`${step}: ${ramp[step]}`} style={{ flex: 1, background: ramp[step] }} />
        ))}
      </div>
    </div>
  );
}

function Chip({ name, text, overrides }: { readonly name: Exclude<Family, 'primary'>; readonly text: string; readonly overrides: UiThemeOverrides }) {
  const ramp = rampOf(overrides, name);
  return (
    <span
      style={{
        background: family(name, 100, ramp[100]),
        color: family(name, 700, ramp[700]),
        border: `1px solid ${family(name, 200, ramp[200])}`,
        borderRadius: 999,
        padding: '1px 8px',
        fontSize: roleSize('badge', '--fs-caption'),
        fontWeight: roleWeight('badge', 600),
      }}
    >
      {text}
    </span>
  );
}

const buttonBase = (extra: CSSProperties): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  border: 0,
  borderRadius: 8,
  padding: '6px 12px',
  fontSize: roleSize('button', '--fs-small'),
  fontWeight: roleWeight('button', 600),
  ...extra,
});

function Heading({ children }: { readonly children: ReactNode }) {
  return <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase', color: '#64748b', margin: '12px 0 6px' }}>{children}</div>;
}

function ColorsDemo({ overrides }: { readonly overrides: UiThemeOverrides }) {
  const muted = overrides['textMuted'] ?? '#6b7280';
  const border = overrides['border'] ?? '#eef0f3';
  return (
    <>
      <Heading>Nút</Heading>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button type="button" style={buttonBase({ background: family('primary', 500, '#ffc90a'), color: 'var(--ept-primary-contrast, #18181b)' })}>
          <Plus style={iconBox('md', 16)} aria-hidden /> Giao việc
        </button>
        <button type="button" style={buttonBase({ background: 'transparent', color: family('info', 700, '#1d4ed8'), border: `1px solid ${family('info', 300, '#93c5fd')}` })}>
          <Download style={iconBox('md', 16)} aria-hidden /> Xuất Excel
        </button>
        <button type="button" style={buttonBase({ background: family('danger', 500, '#dc2626'), color: 'var(--ept-danger-contrast, #fff)' })}>
          <Trash2 style={iconBox('sm', 14)} aria-hidden /> Xoá
        </button>
      </div>
      <Heading>Trạng thái</Heading>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <Chip name="info" text="Thông tin" overrides={overrides} />
        <Chip name="success" text="Hoàn thành" overrides={overrides} />
        <Chip name="warning" text="Sắp hết hạn" overrides={overrides} />
        <Chip name="danger" text="Quá hạn" overrides={overrides} />
      </div>
      <Heading>Menu và tab</Heading>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8, background: family('primary', 100, '#fff4c2'), fontSize: roleSize('nav-item', '--fs-body'), fontWeight: roleWeight('nav-item', 500) }}>
        <LayoutDashboard style={iconBox('lg', 20)} aria-hidden /> Bảng điều khiển (đang chọn)
        <span style={{ marginLeft: 'auto', background: family('danger', 500, '#dc2626'), color: 'var(--ept-danger-contrast, #fff)', borderRadius: 999, padding: '0 6px', fontSize: roleSize('badge', '--fs-caption') }}>26</span>
      </div>
      <div role="tablist" style={{ display: 'flex', gap: 12, marginTop: 8, borderBottom: `1px solid ${border}`, fontSize: roleSize('tab', '--fs-small'), fontWeight: roleWeight('tab', 600) }}>
        <span style={{ borderBottom: `2px solid ${family('primary', 500, '#ffc90a')}`, padding: '4px 0' }}>Đang xử lý</span>
        <span style={{ color: muted, padding: '4px 0' }}>Hoàn thành</span>
      </div>
      <p style={{ margin: '10px 0 0', fontSize: 'var(--fs-body, 14px)', color: overrides['textSub'] ?? '#4b5563' }}>
        Chữ phụ, <a style={{ color: family('info', 700, '#1d4ed8') }}>một liên kết</a> và <span style={{ color: muted }}>chữ mờ</span>.
      </p>
      <Heading>Sắc độ sinh từ màu gốc</Heading>
      <div style={{ display: 'grid', gap: 6 }}>
        {(Object.keys(FAMILY_LABELS) as Family[]).map((name) => (
          <RampStrip key={name} name={name} overrides={overrides} />
        ))}
      </div>
    </>
  );
}

function TextDemo({ overrides }: { readonly overrides: UiThemeOverrides }) {
  const rows: readonly { readonly level: string; readonly fallback: number; readonly text: string; readonly weight: number }[] = [
    { level: '--fs-heading', fallback: 20, text: 'Tiêu đề trang', weight: 700 },
    { level: '--fs-title', fallback: 16, text: 'Tiêu đề thẻ, hộp thoại', weight: 600 },
    { level: '--fs-body', fallback: 14, text: 'Nội dung chính của màn hình, mục menu, ô nhập', weight: 400 },
    { level: '--fs-small', fallback: 13, text: 'Ô bảng, mô tả, nút nhỏ', weight: 400 },
    { level: '--fs-caption', fallback: 12, text: 'Ghi chú, huy hiệu, tiêu đề cột', weight: 400 },
  ];
  const px = (key: string, fallback: number) => overrides[key] ?? String(fallback);
  const keys: Record<string, string> = { '--fs-heading': 'fsHeading', '--fs-title': 'fsTitle', '--fs-body': 'fsBody', '--fs-small': 'fsSmall', '--fs-caption': 'fsCaption' };
  return (
    <>
      <Heading>Các mốc cỡ chữ</Heading>
      {rows.map((row) => (
        <div key={row.level} style={{ display: 'flex', alignItems: 'baseline', gap: 8, padding: '4px 0', borderBottom: '1px solid #f1f5f9' }}>
          <span style={{ width: 36, fontSize: 11, color: '#64748b' }}>{px(keys[row.level] as string, row.fallback)}px</span>
          <span style={{ fontSize: `var(${row.level}, ${row.fallback}px)`, fontWeight: row.weight }}>{row.text}</span>
        </div>
      ))}
      <Heading>Đoạn văn mẫu</Heading>
      <p style={{ margin: 0, fontSize: 'var(--fs-body, 14px)', lineHeight: 1.5 }}>
        Quy trình thanh toán chi phí dự án: Nguyễn Hoàng Phúc, đề nghị 17.212.400 đ, ngày 02/12/2026. Ăn, ơ, ư, đ, ê, ô: đủ dấu tiếng Việt.
      </p>
    </>
  );
}

function RolesDemo({ activeRole }: { readonly activeRole: string | null }) {
  const sample = (id: string): ReactNode => {
    const style = { fontSize: roleSize(id, '--fs-body'), fontWeight: roleWeight(id, 500) } as CSSProperties;
    switch (id) {
      case 'page-title':
        return <span style={style}>Tiêu đề trang</span>;
      case 'section-title':
        return <span style={style}>Tiêu đề khối</span>;
      case 'nav-group':
        return <span style={{ ...style, textTransform: 'uppercase' }}>Quản lý</span>;
      case 'nav-item':
        return <span style={style}>Bảng điều khiển</span>;
      case 'badge':
        return <span style={{ ...style, background: '#e2e8f0', borderRadius: 999, padding: '0 8px' }}>Đang xử lý</span>;
      case 'button':
        return <span style={{ ...style, border: '1px solid #cbd5e1', borderRadius: 8, padding: '3px 10px' }}>Lưu</span>;
      case 'label':
        return <span style={style}>Họ và tên</span>;
      case 'input':
        return <span style={{ ...style, border: '1px solid #cbd5e1', borderRadius: 6, padding: '2px 8px' }}>Nguyễn Văn A</span>;
      case 'tab':
        return <span style={{ ...style, borderBottom: '2px solid #94a3b8' }}>Đang xử lý</span>;
      default:
        return <span style={style}>Trang chủ › Quy trình</span>;
    }
  };
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      {UI_THEME_ROLES.filter((role) => !role.area).map((role) => {
        const active = role.id === activeRole;
        return (
          <div
            key={role.id}
            data-active={active ? 'true' : undefined}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '5px 8px',
              borderRadius: 8,
              outline: active ? `2px solid ${family('primary', 500, '#ffc90a')}` : '1px solid transparent',
              background: active ? family('primary', 50, '#fffbeb') : 'transparent',
            }}
          >
            <span style={{ width: 110, fontSize: 11, color: '#64748b' }}>{role.label}</span>
            {sample(role.id)}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Demo thanh menu trái: dựng lại đúng bố cục thật (người dùng, tìm nhanh, nhóm, mục, ứng dụng đang dùng). Mỗi loại chữ có nhãn
 * tên gọi bên phải; đang chỉnh vai trò nào thì vai trò đó được làm nổi bật.
 */
function MenuDemo({ activeRole }: { readonly activeRole: string | null }) {
  const mark = (id: string): CSSProperties => ({
    borderRadius: 6,
    outline: id === activeRole ? `2px solid ${family('primary', 500, '#ffc90a')}` : '1px solid transparent',
    background: id === activeRole ? family('primary', 50, '#fffbeb') : 'transparent',
  });
  const tag = (id: string) => {
    const role = UI_THEME_ROLES.find((entry) => entry.id === id);
    return (
      <span data-role-tag={id} style={{ marginLeft: 'auto', fontSize: 10, color: '#94a3b8', whiteSpace: 'nowrap' }}>
        {role?.label}
      </span>
    );
  };
  const text = (id: string, scale: string, weight: number): CSSProperties => ({ fontSize: roleSize(id, scale), fontWeight: roleWeight(id, weight) });
  const group = (title: string) => (
    <div style={{ display: 'flex', alignItems: 'center', padding: '10px 4px 2px', ...mark('nav-group') }}>
      <span style={{ ...text('nav-group', '--fs-caption', 700), textTransform: 'uppercase', color: '#64748b' }}>{title}</span>
      {tag('nav-group')}
    </div>
  );
  const item = (label: string, Icon: typeof LayoutDashboard, active = false) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 6px', background: active ? '#f1f5f9' : 'transparent', ...(active ? {} : {}), ...mark('nav-item') }}>
      <Icon style={{ width: 'var(--ept-icon-lg, 20px)', height: 'var(--ept-icon-lg, 20px)' }} aria-hidden />
      <span style={{ ...text('nav-item', '--fs-body', active ? 700 : 500) }}>{label}</span>
      {tag('nav-item')}
    </div>
  );
  const tile = (abbr: string, label: string, bg: string, fg: string) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 6px' }}>
      <span style={{ display: 'grid', placeItems: 'center', minWidth: 34, height: 24, borderRadius: 6, background: bg, color: fg, ...text('nav-tile', '--fs-caption', 800), ...mark('nav-tile') }}>{abbr}</span>
      <span style={text('nav-item', '--fs-body', 500)}>{label}</span>
    </div>
  );
  return (
    <div style={{ display: 'grid', gap: 2, maxWidth: 300 }} aria-label="Demo thanh menu trái">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '2px 4px' }}>
        <span style={{ display: 'grid', placeItems: 'center', width: 34, height: 34, borderRadius: 999, background: '#fde68a', fontWeight: 700, fontSize: 12 }}>AD</span>
        <span style={{ display: 'grid' }}>
          <span style={{ ...text('nav-user', '--fs-body', 600), ...mark('nav-user'), display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            admin <span style={{ fontSize: 10, color: '#94a3b8', fontWeight: 400 }}>{UI_THEME_ROLES.find((entry) => entry.id === 'nav-user')?.label}</span>
          </span>
          <span style={{ ...text('nav-user-sub', '--fs-caption', 400), color: '#64748b', ...mark('nav-user-sub'), display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            Quản trị viên · SAVINA <span style={{ fontSize: 10, color: '#94a3b8' }}>{UI_THEME_ROLES.find((entry) => entry.id === 'nav-user-sub')?.label}</span>
          </span>
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '6px 0 2px', padding: '6px 10px', border: '1px solid #e2e8f0', borderRadius: 10, color: '#64748b', ...mark('nav-search') }}>
        <Search style={{ width: 'var(--ept-icon-md, 16px)', height: 'var(--ept-icon-md, 16px)' }} aria-hidden />
        <span style={text('nav-search', '--fs-body', 400)}>Tìm nhanh</span>
        <kbd style={{ ...text('nav-search', '--fs-caption', 400), border: '1px solid #e2e8f0', borderRadius: 5, padding: '0 5px' }}>Ctrl K</kbd>
        {tag('nav-search')}
      </div>
      {group('Tổ chức và bộ máy')}
      {item('Sơ đồ tổ chức', GitBranch)}
      {group('Quản trị danh tính')}
      {item('Tài khoản người dùng', Users)}
      {item('Giao diện hệ thống', Palette, true)}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 4px 2px', ...mark('nav-group') }}>
        <span style={{ ...text('nav-group', '--fs-caption', 700), textTransform: 'uppercase', color: '#64748b' }}>Ứng dụng đang dùng</span>
        <span style={{ ...text('nav-count', '--fs-caption', 600), background: '#e2e8f0', borderRadius: 999, padding: '0 7px', ...mark('nav-count') }}>11</span>
        <span style={{ marginLeft: 'auto', fontSize: 10, color: '#94a3b8' }}>{UI_THEME_ROLES.find((entry) => entry.id === 'nav-count')?.label}</span>
      </div>
      {tile('MT', 'Bảo trì', family('warning', 100, '#fef3c7'), family('warning', 800, '#92400e'))}
      {tile('WS', 'Dự án và Công việc', '#e2e8f0', '#334155')}
      <div style={{ display: 'flex', padding: '0 6px' }}>{tag('nav-tile')}</div>
    </div>
  );
}

function IconsDemo({ overrides }: { readonly overrides: UiThemeOverrides }) {
  const levels = [
    { level: 'xs' as const, key: 'iconXs', label: 'Rất nhỏ', fallback: 12, Icon: Search },
    { level: 'sm' as const, key: 'iconSm', label: 'Nhỏ', fallback: 14, Icon: Bell },
    { level: 'md' as const, key: 'iconMd', label: 'Vừa', fallback: 16, Icon: Users },
    { level: 'lg' as const, key: 'iconLg', label: 'Lớn', fallback: 20, Icon: Home },
    { level: 'xl' as const, key: 'iconXl', label: 'Rất lớn', fallback: 24, Icon: LayoutDashboard },
  ];
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 14 }}>
        {levels.map(({ level, key, label, fallback, Icon }) => (
          <div key={level} style={{ display: 'grid', justifyItems: 'center', gap: 4 }}>
            <Icon style={iconBox(level, fallback)} aria-label={`Icon ${label}`} />
            <span style={{ fontSize: 11, color: '#64748b' }}>{label}</span>
            <span style={{ fontSize: 11, fontWeight: 600 }}>{overrides[key] ?? fallback}px</span>
          </div>
        ))}
      </div>
      <Heading>Trong nút</Heading>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" style={buttonBase({ background: family('primary', 500, '#ffc90a'), color: 'var(--ept-primary-contrast, #18181b)' })}>
          <Plus style={iconBox('md', 16)} aria-hidden /> Thêm mới
        </button>
        <button type="button" style={buttonBase({ background: '#f1f5f9', color: '#334155' })}>
          <Search style={iconBox('sm', 14)} aria-hidden /> Tìm
        </button>
      </div>
    </>
  );
}

function TablesDemo() {
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
      <thead>
        <tr>
          <th style={{ textAlign: 'left', padding: '0 10px', height: 'var(--ep-th-height, 36px)' }}>Mã</th>
          <th style={{ textAlign: 'left', padding: '0 10px' }}>Tên công việc</th>
          <th style={{ textAlign: 'left', padding: '0 10px' }}>Trạng thái</th>
        </tr>
      </thead>
      <tbody>
        {[
          ['CV001', 'Kiểm định định kỳ', 'Đang xử lý'],
          ['CV002', 'Thanh toán vé máy bay', 'Hoàn thành'],
          ['CV003', 'Chuẩn bị hồ sơ', 'Chờ duyệt'],
        ].map((row) => (
          <tr key={row[0]}>
            {row.map((cell) => (
              <td key={cell} style={{ padding: '0 10px', height: 'var(--ep-row-height, 40px)', borderTop: '1px solid var(--ep-table-border, #eef0f3)' }}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Khung xem trước riêng của từng tab. Các biến CSS chỉ đặt trên khung này nên giao diện thật không đổi cho tới khi bấm Lưu;
 * mọi mục đã chỉnh (chưa lưu) hiện ngay ở đây.
 */
export function AppearanceDemo({ tab, overrides, activeRole }: { readonly tab: UiThemeTab['id']; readonly overrides: UiThemeOverrides; readonly activeRole: string | null }) {
  const { vars } = useMemo(() => uiThemeCss(overrides), [overrides]);
  const style = { ...vars, fontFamily: 'var(--font-sans, inherit)' } as CSSProperties;
  return (
    <div
      aria-label="Xem trước giao diện"
      data-demo={tab}
      className="rounded-xl border p-4"
      style={{ ...style, background: overrides['surface'] ?? '#ffffff', color: overrides['text'] ?? '#18181b', borderColor: overrides['borderStrong'] ?? '#e5e7eb' }}
    >
      {tab === 'colors' ? <ColorsDemo overrides={overrides} /> : null}
      {tab === 'text' ? <TextDemo overrides={overrides} /> : null}
      {tab === 'roles' ? <RolesDemo activeRole={activeRole} /> : null}
      {tab === 'menu' ? <MenuDemo activeRole={activeRole} /> : null}
      {tab === 'icons' ? <IconsDemo overrides={overrides} /> : null}
      {tab === 'tables' ? <TablesDemo /> : null}
    </div>
  );
}
