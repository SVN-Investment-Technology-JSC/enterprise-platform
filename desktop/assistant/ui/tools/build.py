#!/usr/bin/env python3
"""Dựng `ui/index.html` từ `ui/index.src.html`: nhúng font Be Vietnam Pro (OFL, cùng font với web SVN ERP) và logo dạng base64.

Cửa sổ danh sách được nhúng vào app bằng `include_str!` nên phải là MỘT tệp tự đủ (WebView2 mở từ chuỗi, không tải được tệp đi kèm).
Chạy lại khi đổi `index.src.html`:  python3 desktop/assistant/ui/tools/build.py
Font lấy từ `ui/fonts/*.woff2` (xuất từ bản dựng của apps/web, `next/font/google` Be Vietnam Pro).
"""
import base64, pathlib, re

ROOT = pathlib.Path(__file__).resolve().parent.parent
FONTS = ROOT / 'fonts'
RANGES = {
    'vietnamese': 'U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB',
    'latin-ext': 'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF',
    'latin': 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD',
}

def font_css() -> str:
    blocks = []
    for path in sorted(FONTS.glob('bvp-*.woff2')):
        _, weight, subset = path.stem.split('-', 2)
        data = base64.b64encode(path.read_bytes()).decode()
        blocks.append(
            "@font-face{font-family:'Be Vietnam Pro';font-style:normal;font-weight:%s;font-display:block;"
            "src:url(data:font/woff2;base64,%s) format('woff2');unicode-range:%s}" % (weight, data, RANGES[subset])
        )
    return '\n'.join(blocks)

def main() -> None:
    source = (ROOT / 'index.src.html').read_text(encoding='utf-8')
    logo = base64.b64encode((ROOT.parent / 'assets' / 'icon.png').read_bytes()).decode()
    out = source.replace('/*{{FONTS}}*/', font_css()).replace('{{LOGO}}', 'data:image/png;base64,' + logo)
    assert '{{' not in out, 'còn chỗ giữ chỗ chưa thay'
    (ROOT / 'index.html').write_text(out, encoding='utf-8')
    print(f'index.html: {len(out) / 1024:.0f} KB')

if __name__ == '__main__':
    main()
