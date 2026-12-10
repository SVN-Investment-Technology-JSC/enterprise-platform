//@ts-check

const path = require('node:path');

/** @type {import('next').NextConfig} */
const nextConfig = {
  agentRules: false,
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
