export default function manifest() {
  return {
    id: '/',
    name: 'TubeLock',
    short_name: 'TubeLock',
    description: 'เปิด TubeLock จากไอคอนบนเครื่อง แล้วดูวิดีโอต่อในหน้าต่างแอป',
    lang: 'th',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait-primary',
    background_color: '#0F0F0F',
    theme_color: '#0F0F0F',
    icons: [192, 512].map((size) => ({
      src: `/images/pwa-${size}.png?v=2`,
      sizes: `${size}x${size}`,
      type: 'image/png',
      purpose: 'any',
    })),
    screenshots: [
      {
        src: '/images/install/feed-mobile.jpg',
        sizes: '412x823',
        type: 'image/jpeg',
        form_factor: 'narrow',
        label: 'หน้าฟีด TubeLock บนมือถือ',
      },
      {
        src: '/images/install/player-desktop.jpg',
        sizes: '1280x720',
        type: 'image/jpeg',
        form_factor: 'wide',
        label: 'ตัวเล่นวิดีโอ TubeLock บนเดสก์ท็อป',
      },
    ],
  };
}
