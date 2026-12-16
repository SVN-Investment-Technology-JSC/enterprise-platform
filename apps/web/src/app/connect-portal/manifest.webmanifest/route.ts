/** PWA tối thiểu của cổng khách: cài được lên màn hình chính, mở thẳng vào cổng. */
export function GET(): Response {
  return Response.json(
    {
      name: 'SVN Connect',
      short_name: 'Connect',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#ffffff',
      theme_color: '#2563eb',
      lang: 'vi',
      icons: [
        { src: '/brand-icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/brand-icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
    },
    { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'public, max-age=3600' } },
  );
}
