//@ts-check

const path = require('node:path');

/**
 * Mã định danh bản dựng, tạo MỘT lần lúc cấu hình được nạp để lúc build nhúng cùng một giá trị vào JS trình duyệt lẫn mã máy chủ
 * (`env` bên dưới được thay thẳng vào mã lúc build, `node server.js` không tính lại). Trang chat mở lâu so mã này với
 * `/api/web-build` để tự tải lại khi máy chủ có bản mới (docs/desktop-assistant.md).
 */
const BUILD_ID =
  [process.env.BUILD_ID, process.env.GITHUB_SHA, process.env.SOURCE_COMMIT]
    .map((value) => value?.trim())
    .find(Boolean) ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** @type {import('next').NextConfig} */
const nextConfig = {
  agentRules: false,
  generateBuildId: async () => BUILD_ID,
  env: { NEXT_PUBLIC_BUILD_ID: BUILD_ID },
  // Next 16 chặn request dev đến từ origin khác localhost. Không khai báo thì
  // mở trang qua IP LAN sẽ không hydrate được và form rơi về submit GET thuần.
  allowedDevOrigins: [
    ...(process.env.DEV_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
    '192.168.88.16',
    '192.168.88.16:3000',
    '192.168.88.16:3004',
    '192.168.88.16:4200',
  ],
  output:
    process.env.NEXT_BUILD_OUTPUT === 'standalone' ? 'standalone' : undefined,
  outputFileTracingRoot: path.join(__dirname, '../..'),
  turbopack: {
    root: path.resolve(__dirname, '../..'),
  },
  poweredByHeader: false,
  typedRoutes: true,
  experimental: {
    optimizePackageImports: [
      'antd',
      '@ant-design/icons',
      'lucide-react',
      '@enterprise-platform/shared-ui',
    ],
  },
  async headers() {
    return [
      {
        // Nhãn dán chat (Lottie, không đổi nội dung theo tên tệp): cho trình duyệt giữ lâu.
        source: '/stickers/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
    ];
  },
  async rewrites() {
    const apiBaseUrl = (process.env.API_BASE_URL ?? 'http://localhost:3333')
      .trim()
      .replace(/\/$/, '');
    const procedureApiBaseUrl = (
      process.env.PROCEDURE_API_BASE_URL ?? 'http://localhost:3334'
    )
      .trim()
      .replace(/\/$/, '');
    const hrmApiBaseUrl = (
      process.env.HRM_API_BASE_URL ?? 'http://localhost:3339'
    )
      .trim()
      .replace(/\/$/, '');
    const inventoryApiBaseUrl = (
      process.env.INVENTORY_API_BASE_URL ?? 'http://localhost:3336'
    )
      .trim()
      .replace(/\/$/, '');

    return [
      {
        source: '/api/hrm/:path*',
        destination: `${hrmApiBaseUrl}/api/hrm/:path*`,
      },
      {
        source: '/api/procedure/:path*',
        destination: `${procedureApiBaseUrl}/api/procedure/:path*`,
      },
      {
        source: '/api/inventory/:path*',
        destination: `${inventoryApiBaseUrl}/api/inventory/:path*`,
      },
      {
        source: '/api/:path*',
        destination: `${apiBaseUrl}/api/:path*`,
      },
    ];
  },
};

module.exports = nextConfig;
