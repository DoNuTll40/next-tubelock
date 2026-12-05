import Link from 'next/link';
import { ArrowLeft, MonitorDown, Smartphone } from 'lucide-react';
import BrowserMediaImage from '@/components/BrowserMediaImage';
import InstallActions from './InstallActions';
import styles from './InstallPage.module.css';

export const metadata = {
  title: { absolute: 'ติดตั้ง TubeLock' },
  description: 'ติดตั้ง TubeLock เพื่อเปิดจากหน้าจอโฮมบน iPhone, Android หรือจากเดสก์ท็อป',
};

export default function InstallPage() {
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <Link href="/" className={styles.back}>
          <ArrowLeft size={16} aria-hidden="true" />
          กลับไปที่ฟีด
        </Link>
      </header>

      <section className={styles.content} aria-labelledby="install-title">
        <div className={styles.intro}>
          <div className={styles.identity}>
            <BrowserMediaImage src="/images/pwa-192.png" alt="" width={58} height={58} />
            <div>
              <h1 id="install-title">ติดตั้ง TubeLock</h1>
              <p>เปิด TubeLock จากหน้าจอโฮมหรือเดสก์ท็อป</p>
            </div>
          </div>
          <div className={styles.actions}>
            <InstallActions
              className={styles.installButton}
              statusClassName={styles.installStatus}
              iphoneLinkClassName={styles.iphoneLink}
            />
          </div>
        </div>

        <div className={styles.details}>
          <section className={styles.guide} aria-labelledby="guide-title">
            <h2 id="guide-title">วิธีติดตั้ง</h2>

            <section id="iphone-install" className={styles.platform} tabIndex={-1}>
              <h3><Smartphone size={17} aria-hidden="true" /> iPhone และ iPad</h3>
              <ol className={styles.steps}>
                <li>เปิดหน้านี้ใน Safari แล้วแตะ <strong>แชร์</strong></li>
                <li>เลือก <strong>เพิ่มไปยังหน้าจอโฮม</strong></li>
                <li>เลือก <strong>เปิดเป็นเว็บแอป</strong> ถ้ามี แล้วแตะ <strong>เพิ่ม</strong></li>
              </ol>
            </section>

            <section id="browser-install" className={styles.platform} tabIndex={-1}>
              <h3><MonitorDown size={17} aria-hidden="true" /> Chrome บนคอมและ Android</h3>
              <ol className={styles.steps}>
                <li>กดไอคอนติดตั้งในแถบที่อยู่ หรือเปิดเมนู <strong>⋮</strong></li>
                <li>เลือก <strong>ติดตั้ง TubeLock</strong> หรือ <strong>เพิ่มลงในหน้าจอหลัก</strong></li>
              </ol>
            </section>
          </section>

          <div className={styles.previews}>
            <figure>
              <BrowserMediaImage
                src="/images/install/player-desktop.jpg"
                alt="TubeLock ขณะเล่นวิดีโอบนคอม"
                width={1280}
                height={720}
                decoding="async"
                fetchPriority="high"
              />
              <figcaption>ตัวเล่นบนคอม</figcaption>
            </figure>
            <figure>
              <BrowserMediaImage
                src="/images/install/feed-mobile.jpg"
                alt="รายการวิดีโอในฟีด TubeLock บนมือถือ"
                width={412}
                height={823}
                decoding="async"
              />
              <figcaption>ฟีดบนมือถือ</figcaption>
            </figure>
          </div>
        </div>
      </section>
    </main>
  );
}
