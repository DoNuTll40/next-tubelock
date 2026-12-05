---
title: บันทึกการอัปเดต (Patch Notes)
group: ข้อมูลระบบและการอัปเดต
order: 4
updated: 5 ธันวาคม 2026
---

# บันทึกการอัปเดตระบบ (Patch Notes & Changelog)

> **สาระสำคัญ:** รายละเอียดการพัฒนา การปรับปรุงความเสถียร และการแก้ไขข้อผิดพลาดของระบบ TubeLock อย่างเป็นทางการ

---

## เวอร์ชัน 1.2.9 (Build 1.2.9.20261204 — 4 ธันวาคม 2026) — วิดีโอตัวอย่างอัตโนมัติบนหน้าปก (Desktop & Mobile), ปรับสี/เบลอแถบเมนูตรงกับ Header และโควตาพื้นที่ไม่จำกัดต่อบัญชี

### ฟีเจอร์ใหม่

- **พรีวิวคลิปบนฟีด** บนเดสก์ท็อปจะเล่นเมื่อชี้เมาส์ที่ภาพปก บนมือถือจะเล่นเมื่อหยุดเลื่อนให้การ์ดอยู่กลางจอ ปิดได้ที่ **การตั้งค่า → การเล่นและตัวเล่น**
- **ถอดซับต่อจากช่วงที่ค้าง** เมื่อการถอดซับ AI หยุดกลางทาง สามารถสั่งทำต่อหรือเริ่มใหม่ได้จาก Studio และหน้าอัปโหลด

### ปรับปรุง

- **แถบเมนูเข้ากับแถบหัวเว็บ** ปรับสี ความโปร่งแสง และเบลอให้สม่ำเสมอทั้งโหมดสว่างและโหมดมืด
- **แปลงคลิปยาว 2K และ 4K แบบขนาน** แบ่งคลิปเป็นช่วงเพื่อให้หลายเครื่องทำงานพร้อมกัน รองรับคลิป 60 fps
- **ดูสถานะการถอดซับได้ชัดขึ้น** แสดงจำนวนช่วงที่ทำเสร็จ สาเหตุที่หยุด และเวลาที่ลองใหม่ได้เมื่อโควตาหมด

### แก้บั๊ก

- **แก้การถอดซับค้างรอนานเมื่อโควตารายวันหมด** ระบบหยุดรอและแจ้งสถานะเพื่อลองทำต่อภายหลัง

<details>
<summary>รายละเอียดทางเทคนิค</summary>

#### **วิดีโอตัวอย่างอัตโนมัติบนหน้าปก (Hover & Mobile Feed Video Preview Reel)**

- เล่นวิดีโอตัวอย่างจริงแบบเคลื่อนไหวจากหลายช่วงตลอดทั้งคลิป (`6% → 92%`) บนหน้าปกการ์ดวิดีโอทันทีเมื่อชี้เมาส์บน **เดสก์ท็อป** (`150ms` intent delay) และเมื่อหยุดเลื่อนให้การ์ดอยู่กลางจอบน **มือถือ** (`380ms` settle สไตล์ YouTube ผ่าน `IntersectionObserver` ส่วนกลาง เล่นพร้อมกันสูงสุด 1 การ์ด)
- ใช้ Single-Shot Preview API (`/api/videos/[id]/preview`) ที่ดึงจาก RAM Cache → `sourceCache` → Neon `source_cache_br` / `m3u8_cache_br` + Microsoft Graph `$batch` รอบเดียว (ไม่ลิสต์ทั้งโฟลเดอร์) พร้อมสร้าง **Synthetic VOD HLS Highlight Playlist (`#EXT-X-DISCONTINUITY`)** ให้ `hls.js` pre-buffer ช่วงถัดไปล่วงหน้าผ่าน Cloudflare Worker CDN ทำให้โหลดเริ่มเล่นเร็วและเปลี่ยนช่วงได้ลื่นไม่สะดุด รองรับทั้งไฟล์ `preview.mp4` ที่สร้างอัตโนมัติใน Worker (พร้อม Workflow backfill คลิปเดิม) และสตรีม HLS เดิม
- แสดง **แถบแบ่งช่วงแบบมน (`rounded-full`)** ลื่น 60fps ด้านล่าง, คงป้ายเวลาเต็มของคลิปไว้ตามปกติ, แสดง **ตัวหมุนโหลดมุมขวาบน** ระหว่างโหลดหรือบัฟเฟอร์, เคารพสิทธิ์คลิปส่วนตัว/ล็อก 18+/โหมดประหยัดดาต้า/`prefers-reduced-motion`, และเพิ่มสวิตช์เปิด-ปิด **"เล่นวิดีโอตัวอย่างอัตโนมัติบนฟีด"** ใน **การตั้งค่า → การเล่นและตัวเล่น**

#### **ปรับสีพื้นหลัง ความโปร่งแสง และเบลอของแถบเมนูทุกจุดให้ตรงกับ Header**

- รวมมาตรฐานพื้นผิวกระจกฝ้า (`bg-[#FBF9F5]/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md border-[#EFECE6] dark:border-white/10 transition-colors duration-300`) ของแถบเมนูหลักทุกจุดให้ตรงกับ `Navbar` (`header`) ทั้งโหมดสว่างและโหมดมืด
- ปรับ **แถบหมวดหมู่หน้าแรก (`CategoryChips`)** โดยเอาเงา `shadow-xs` ที่เกินมาออก และเปลี่ยนแถบไล่สีตรงปุ่มลูกศรซ้าย/ขวาจากสีทึบเป็นโปร่งแสง (`/95` → `/75`) ให้เบลอต่อเนื่องตลอดแนว
- ปรับ **แถบเมนูด้านซ้าย (`Sidebar`)**, **แถบตัวกรองหน้าค้นหา (`/results`)**, **แถบหัวรองหน้าอัปโหลด (`/upload`)**, **แถบเมนูล่างมือถือ (`BottomNav`)**, และ **แถบกรองคลิปแนะนำบนมือถือ (`/watch`)** ให้สี ความโปร่งแสง ขอบเส้น และจังหวะเปลี่ยนธีมตรงกับ `header` ทั้งหมด

#### **โควตาพื้นที่จัดเก็บ "ไม่จำกัดต่อบัญชี" (Unlimited Per-Account Quota)**

- ปลดล็อกเพดานโควตาเริ่มต้นจาก `128 GB ต่อบัญชี` เป็น **ไม่จำกัดต่อบัญชี** (ใช้งานร่วมกับพื้นที่คลาวด์ OneDrive รวมได้เต็มที่ โดยยังคงเพดานความปลอดภัย **สูงสุด `64 GB` ต่อไฟล์** และยังตั้งค่าจำกัดเฉพาะระบบผ่าน `TUBELOCK_USER_STORAGE_GIB` ได้หากต้องการ)
- อัปเดตการ์ดโควตาบัญชีในหน้า **การตั้งค่า → พื้นที่จัดเก็บ OneDrive (`/settings?onedrive`)** และหน้า **อัปโหลด (`/upload`)** ให้แสดงสถานะ **ไม่จำกัดต่อบัญชี**, ยอดใช้งานจริงของบัญชีเทียบกับพื้นที่คลาวด์รวม, และเปิด Upload Session ได้ทันทีโดยไม่ติดบล็อก 128 GB เดิม

#### **แบ่งหั่น 2K QHD และ 4K UHD ขนานหลายเครื่องอัตโนมัติ (Sharded Parallel 2K/4K Transcoder + รองรับ 60fps)**

- เพิ่มขั้น **`plan-qhd` → `lane-qhd` (Parallel Matrix) → `merge-qhd`** และ **`plan-uhd` → `lane-uhd` (Parallel Matrix) → `merge-uhd`** ใน GitHub Actions ([transcode.yml](https://github.com/DoNuTll40/next-tubelock/blob/main/.github/workflows/transcode.yml)) เพื่อแบ่งคลิป 2K และ 4K ความยาวมาก (รวมถึงคลิป `60fps`) ออกเป็นช่วงตามขอบ segment 4 วินาที สูงสุด **6 เครื่องสำหรับ 2K** และ **8 เครื่องสำหรับ 4K** ทำให้คลิปยาว 1.5–4 ชั่วโมง (แม้เป็น 4K60fps) หั่นเสร็จภายใน **~2 ชั่วโมง** ภายใต้เพดาน 6 ชั่วโมงของ GitHub Actions โดยยังคงคุณภาพความคมชัดเดิมทุกประการ (`libx264 -preset fast` + `deblock=-1,-1` และ `libx265` True HDR10)
- เชื่อมไฟล์แต่ละ Shard กลับเป็น `1440p.m3u8` / `2160p.m3u8` (+ `_hdr.m3u8` เมื่อเป็น HDR) ฉบับเดียวด้วย `#EXT-X-DISCONTINUITY` (และ `#EXT-X-MAP` สำหรับ fMP4) เพื่อให้เล่นต่อเนื่องไร้รอยต่อ, ข้ามฟิลเตอร์ `scale` ส่วนเกินเมื่อต้นฉบับตรงขนาดอยู่แล้ว, และรองรับพารามิเตอร์ `only_lane` ทั้งเดี่ยวและหลายเลนพร้อมกัน (เช่น `"uhd"`, `"qhd"`, หรือ `"qhd,uhd"` / `"2k,4k"`) เพื่อสั่งซ่อมเฉพาะ 2K/4K แล้วรวมเข้าความละเอียดเดิมอัตโนมัติ

#### **ระบบ Checkpoint ถอดซับ AI รายช่วง, แจ้งรายละเอียดปัญหา/โควตาชัดเจน และสั่งทำต่อผ่าน UI**

- แก้ปัญหา `fetchWithRetry` ใน Worker ถอดซับ ([audio-subtitle-worker.js](https://github.com/DoNuTll40/next-tubelock/blob/main/scripts/audio-subtitle-worker.js)) ที่เคยนั่งรอ `Retry-After` ยาวเป็นชั่วโมงเมื่อโควตารายวัน `gemini-3.5-transcribe` หมด — เพิ่มเพดานรอไม่เกิน 2 นาที และตรวจจับ `HTTP 429` โควตารายวัน (RPD) ทันทีโดยไม่ปล่อยให้ GitHub Actions ค้างจนหมดเวลา พร้อมขยายเพดานเวลา workflow เป็น `180 นาที` สำหรับคลิปยาวพิเศษ
- เพิ่มระบบ **บันทึก Checkpoint รายช่วงอัตโนมัติ** (`subtitle_asr_checkpoint.json` บน OneDrive) โดยยังคงใช้ `gemini-3.5-transcribe` ล้วน 100% เพื่อความแม่นยำสูงสุด หากติดโควตารายวันหรือขัดข้องกลางทาง (เช่น ช่วงที่ 36/43) ระบบจะบันทึกความคืบหน้าทั้งหมดไว้และเปลี่ยนสถานะเป็น `paused_quota` พร้อมระบุรหัสปัญหา (`QUOTA_DAILY_EXCEEDED`, `RATE_LIMIT`, `TRANSLATE_ERROR` ฯลฯ), ช่วงที่หยุด, โมเดล, และเวลาโควตารีเซ็ตโดยประมาณลง `subtitle_meta`
- อัปเกรด **UI จัดการซับไตเติลทั้งใน Studio (`/videos/[id]/edit?tab=subtitles`) และหน้าอัปโหลด (`/upload`)** ให้แสดงแถบความคืบหน้าแบบสด (`X/Y ช่วง`), การ์ดแจ้งสาเหตุปัญหาและเวลานับถอยหลังรีเซ็ตโควตาแบบละเอียด, พร้อมปุ่มสั่ง **"ทำซับต่อจากช่วงที่ค้าง"** (`resumeMode: "resume"`) และ **"เริ่มถอดเสียงใหม่ตั้งแต่ต้น"** (`resumeMode: "fresh"`) ได้โดยตรงจากหน้าเว็บ

</details>

---

## เวอร์ชัน 1.2.8 Patch v5 (Build 1.2.8.20261204 — 4 ธันวาคม 2026) — ระบบคัดกรองเนื้อหา 18+ ออกจากฟีดหลัก, โควตาบัญชี 128 GB, อัปโหลดขนานหลายเส้นทาง และแผง Telemetry ละเอียด

### 1. โหมดการแสดงผลเนื้อหา 18+ แบบ 4 ระดับในหน้าตั้งค่า

- เปลี่ยนสวิตช์เปิดภาพปก 18+ เดิมใน **การตั้งค่า → ความเป็นส่วนตัวและความปลอดภัย** เป็นการ์ดเลือก 4 โหมด พร้อมภาพตัวอย่างพรีวิวและแอนิเมชันสไตล์เดียวกับการเลือกธีม ทั้งบนเดสก์ท็อปและมือถือ:
  - **ซ่อนจากฟีด (ค่าเริ่มต้น):** คัดวิดีโอเรตผู้ใหญ่ (`mature`) ออกทั้งหมดจากหน้าแรก ผลการค้นหา แนะนำคำค้น แฮชแท็ก หน้าช่อง และคลิปแนะนำข้างตัวเล่น โดยยังจัดการคลิปของตัวเองใน **คลังวิดีโอ (Studio)** ได้ตามปกติ
  - **แสดงแบบบังปก:** อนุญาตให้แสดงปนในฟีดได้โดยยังคงหน้ากาก 18+ และกดเปิดภาพปกทีละคลิปได้
  - **แสดงเต็มรูปแบบ:** แสดงปนในฟีดและเปิดภาพปกจริงโดยอัตโนมัติ
  - **เฉพาะฟีด 18+:** แสดงเฉพาะวิดีโอ 18+ อย่างเดียวในหน้าแรก ผลการค้นหา แฮชแท็ก หน้าช่อง และคลิปแนะนำ (ซ่อนคลิปทั่วไป และเปิดภาพปกจริงอัตโนมัติ)
- การปรับลดความเปิดเผย หรือสลับระหว่าง **แสดงเต็มรูปแบบ ↔ เฉพาะฟีด 18+** เมื่อปลดล็อกแล้ว ทำได้ทันทีในคลิกเดียวโดยคงระยะเวลานับถอยหลังเดิมไว้

### 2. ยืนยันอายุ 18+ ครั้งแรกของบัญชี และเลือกระยะเวลาเปิดแสดงผลตามอุปกรณ์

- เพิ่มหน้าต่างยืนยันเมื่อต้องการเปิดแสดงเนื้อหา 18+ ในฟีด โดยการเปิดครั้งแรกของบัญชีจะให้ยืนยันวัน เดือน และปีเกิด (รองรับ พ.ศ. พร้อม ค.ศ. ผ่านคอมโพเนนต์ `<Select>` ของระบบ) ตรวจสอบอายุครบ 18 ปีบริบูรณ์ฝั่งเซิร์ฟเวอร์ และบันทึกเฉพาะสถานะการยืนยันโดยไม่จัดเก็บวันเกิดจริงลงฐานข้อมูล
- เลือกระยะเวลาการเปิดแสดงผลเฉพาะอุปกรณ์ได้ 3 แบบ ได้แก่ **เฉพาะเซสชันนี้** *(แนะนำ — ปิดเบราว์เซอร์แล้วซ่อนกลับอัตโนมัติ)*, **เปิดไว้ 1 ชั่วโมง** *(นับถอยหลังและล็อกกลับอัตโนมัติเมื่อครบเวลา)* และ **เปิดไว้บนอุปกรณ์นี้** *(ไม่ซิงก์ข้ามเครื่อง และล้างสิทธิ์ทันทีเมื่อออกจากระบบ)*
- ออกแบบหน้าต่างยืนยันบนมือถือเป็น **Modal Bottom Sheet ตามแนวทาง Material Design 3** ด้วยมุมโค้งบน 28px, Drag Handle ขนาด 32×4dp พร้อมพื้นที่สัมผัส 48dp ที่ลากลงเพื่อปิดหรือแตะปิดได้ ลื่นระดับ GPU ด้วยกราฟ Emphasized Decelerate/Accelerate พร้อมล็อกสกรอลล์หน้าหลักระหว่างเปิดหน้าต่าง

### 3. คัดกรองฝั่งเซิร์ฟเวอร์ครบทุกจุด และปุ่มซ่อนด่วนบนหน้าแรก

- บังคับคัดกรองเนื้อหา 18+ ฝั่งเซิร์ฟเวอร์ทั้งในหน้าแรก (`/api/videos`), ผลการค้นหาและรายการแนะนำคำค้น, หน้าแฮชแท็ก (`/hashtag/[tag]`), หน้าช่อง (`/@handle`), คลิปแนะนำบนหน้าดูวิดีโอ (`/watch/[id]`), ภาพปก และพรีวิวสตรีม โดยผู้ชมที่ยังไม่เข้าสู่ระบบจะอยู่โหมดซ่อนจากฟีดเสมอ
- เพิ่มป้ายสถานะ **`18+ ในฟีด`** / **`เฉพาะฟีด 18+`** พร้อมเวลาที่เหลือและปุ่ม **`ซ่อน`** ด่วนตรงขวาสุดของแถบหมวดหมู่หน้าแรก กดแล้วซ่อนคลิป 18+ ออกจากฟีดทันทีและซิงก์ล้างแคชข้ามแท็บอัตโนมัติ

### 4. เพิ่มเพดานอัปโหลด 64 GB ต่อไฟล์ และ UI แสดงโควตาบัญชี 128 GB ต่อบัญชี

- เพิ่มขีดจำกัดการอัปโหลดเริ่มต้นจาก `10 GB` เป็น **สูงสุด `64 GB` ต่อไฟล์** และขยายโควตาพื้นที่จัดเก็บเป็น **`128 GB` ต่อบัญชี** (ยังปรับ override ได้ผ่าน `TUBELOCK_MAX_UPLOAD_GIB` และ `TUBELOCK_USER_STORAGE_GIB`) พร้อมระบุตัวเลขเพดานชัดเจนเมื่อไฟล์หรือโควตาเกินกำหนด
- เพิ่ม API `GET /api/upload/quota` และแนบข้อมูล `accountQuota` ใน `GET /api/onedrive/storage` คำนวณยอดใช้งานจริงรวมยอดจองระหว่างอัปโหลดตรงตามเงื่อนไขฝั่งฐานข้อมูล
- เพิ่มการ์ดแสดง **โควตาพื้นที่จัดเก็บของบัญชีฉัน (128 GB)** พร้อมแถบความคืบหน้า พื้นที่คงเหลือ และลิงก์จัดการพื้นที่ทั้งในหน้า **อัปโหลด (`/upload`)** (เช็กขนาดไฟล์และโควตาล่วงหน้าก่อนเริ่มอัปโหลด) และหน้า **การตั้งค่า → พื้นที่จัดเก็บ OneDrive (`/settings?onedrive`)**

### 5. อัปโหลดหลายเส้นทางขนาน (Parallel Multi-Part Upload) และแผงสถานะอัปโหลดแบบละเอียด

- เพิ่มระบบ **Parallel Multi-Part Upload** แบ่งไฟล์ขนาดใหญ่เป็น **`1 / 2 / 4 / 6` เส้นทางขนาน** (ค่าเริ่มต้น `4 เส้น` บนเดสก์ท็อป และจำกัด `2 เส้น` บนมือถือ) อัปโหลดขึ้นโฟลเดอร์ `/raw/{raw_file_name}/part_*.bin` บน OneDrive พร้อมกันเพื่อข้ามคอขวดการส่งทีละก้อนของ Microsoft Graph โดยไฟล์ขนาดต่ำกว่า `64 MiB` จะสลับเป็น 1 เส้นทางให้อัตโนมัติ
- เพิ่มขนาดก้อนสูงสุดเป็น **`59 MB`** (ชิดขอบ `320 KiB` ใต้เพดาน `60 MiB` ของ Graph), ส่ง `Blob` ตรงแบบ Zero-Copy ไม่สำเนาข้อมูลผ่าน `arrayBuffer()`, พร้อมระบบลองใหม่อัตโนมัติสูงสุด 4 ครั้งและตรวจสอบ `nextExpectedRanges` เพื่อต่อก้อนที่ขาดได้ทันที
- อัปเดต **GitHub Actions Workers** ทั้งหมด (แปลงไฟล์ HLS, สกัดภาพปก, AI Content Rating และสกัดเสียง/ซับไตเติล) ให้รองรับทั้งไฟล์เดี่ยวเดิมและโฟลเดอร์ Multi-Part โดยดาวน์โหลดทุกส่วนขนานกันแล้วเขียนลงตำแหน่งไบต์เป้าหมายในไฟล์เดียวโดยตรง (Zero-Copy) พร้อมตรวจยืนยันขนาดไฟล์ครบทุกไบต์
- อัปเกรด **แผงสถานะการอัปโหลด (Live Upload Telemetry)** ในหน้า `/upload` แสดงแถบความคืบหน้าอัปโหลดเฉพาะพร้อมทศนิยม 1 ตำแหน่ง, ยอดอัปโหลดและยอดคงเหลือแบบละเอียดระดับ **ทศนิยม 2 ตำแหน่งสำหรับ GB**, ความเร็วปัจจุบัน (`MB/s` และ `Mbps`), เวลาที่เหลือโดยประมาณ (**ETA**) พร้อมความเร็วเฉลี่ย, เวลาที่ใช้ไปแล้วแบบนับวินาทีจริง, จำนวนก้อนที่ส่งแล้ว และแถบสถานะรายเส้นทางแบบสด 2 คอลัมน์ รวมถึงแสดงสรุป `% • MB/s • ETA` บนแถบด้านบนโดยไม่ตัดข้อความขาด

### 6. เพิ่มภาพจาก URL ในอัลบั้มคำอธิบาย และเร่งความเร็วสกัดภาพ Sprite พร้อมตัวนับภาพสด

- เพิ่มปุ่ม **`เพิ่มจาก URL`** ภายในการ์ดภาพแนบ/อัลบั้มทุกใบในตัวแก้ไขคำอธิบาย (ทั้งหน้า **อัปโหลด** และ **Studio**) รวมถึงอัปเกรดปุ่ม **`แนบภาพจากลิงก์`** ให้วางลิงก์ **`https://`** ได้ทั้งแบบทีละภาพ (พร้อมคำบรรยาย) และหลายภาพพร้อมกัน `1 ลิงก์ต่อบรรทัด` (รองรับรูปแบบ `![คำบรรยาย](https://...)`) ผสมกับไฟล์ที่อัปโหลดจากเครื่องในอัลบั้มเดียวกันได้สูงสุด `50 รูปต่ออัลบั้ม`
- บันทึกการแก้ไขคำอธิบายและอัลบั้มภาพจากหน้า `/upload` ลงฐานข้อมูลทันทีเมื่อคลิปอยู่ในสถานะ `READY` แล้ว (พร้อมซิงก์ร่างเดิมที่แก้ค้างไว้ให้ตรงกับหน้า `/watch`)
- เปลี่ยนขั้นตอนสร้าง **Sprite Sheet 5×5 (25 ภาพ)** ใน GitHub Actions เป็นแบบ **Fast Input Seek ขนาน 4 เธรด** ทำให้วิดีโอยาวหลายชั่วโมงสกัดครบในหลักสิบวินาที พร้อมแจ้งจำนวนภาพทั้งหมดและรายงานความคืบหน้าสด (`ได้แล้ว X/25 ภาพ`, ภาพปก `X/3 ภาพ` และ Storyboard `X/Y ภาพ`) ทั้งบน Console และบันทึกกิจกรรมหน้าเว็บ

---

## เวอร์ชัน 1.2.8 Patch v4 (Build 1.2.8.20261128 — 28 พฤศจิกายน 2026) — Dolby Vision, Dolby Atmos, Hi-Res FLAC, ป้ายข้อมูลสตรีมหน้า Watch และหน้าตั้งค่าตัวเล่นใหม่

### 1. ภาพ Dolby Vision และเสียง Dolby Atmos / Hi-Res Lossless

- รองรับการแพ็กสตรีม **Dolby Vision Profile 8.1 (PQ)** และ **8.4 (HLG)** แบบ HLS fMP4 ที่ความละเอียดต้นฉบับทั้งการอัปโหลดใหม่และการเพิ่มเวอร์ชันใน Studio โดยตรวจยืนยัน RPU และ init segment ก่อนเผยแพร่ พร้อมสลับตัวถอดรหัสใน `hls.js` อัตโนมัติ
- เพิ่มตัวเลือกเสียง **Dolby Atmos (DD+)** ในเมนู **การตั้งค่า → คุณภาพเสียง** ทั้งบนมือถือและเดสก์ท็อป สำหรับต้นฉบับ HEVC ที่มีเสียง E-AC-3 JOC โดยตรวจความพร้อมของเบราว์เซอร์ผ่าน MSE คงตำแหน่งเวลาและสถานะเล่นเมื่อสลับโหมดเสียง และกดสลับกลับเป็นเสียงมาตรฐาน (AAC) ได้ตลอดเวลา
- ปรับปรุงระบบเล่นเสียง **Hi-Res Lossless** ให้รอบัฟเฟอร์เสียงต่อเนื่องก่อนเริ่มเล่นและซิงก์กับภาพโดยคงแทร็กที่เลือกไว้ งานแปลงใหม่สกัดเสียงเป็น **FLAC** ส่วนคลิปเดิมที่เป็น **PCM WAV** ยังเลือกฟังได้ตามปกติ พร้อมแสดง Buffer Health และสถานะแทร็กในหน้าสถิติ

### 2. ป้ายความสามารถภาพ/เสียง (Media Badges) และคำเตือนเนื้อหาบนหน้าดูวิดีโอ

- แสดงป้ายสัญลักษณ์สตรีมจริงในแถวหัวกล่องคำอธิบายบนหน้า Watch ทันทีโดยไม่ต้องกดขยาย ได้แก่ **`Dolby VISION`**, **`Dolby ATMOS`**, **`HDR` / `HLG`**, **`UHD` / `2K` / `FHD`**, **`Hi-Res`**, **`5.1` / `7.1`** และ **`CC`** (อ้างอิงจากแทร็กที่พร้อมเล่นจริงของเวอร์ชันที่กำลังรับชม)
- เพิ่ม Tooltip เมื่อชี้เมาส์หรือโฟกัสที่ป้ายแต่ละตัว เพื่อแสดงรายละเอียดโปรไฟล์สตรีมและแจ้งว่าจอแสดงผลหรือเบราว์เซอร์ปัจจุบันรองรับการถอดรหัสโหมดนั้นหรือไม่
- แสดงป้ายเรตอายุ (**`13+`**, **`16+`**, **`18+`**, **`R 18+`**) และป้ายเตือนความไวต่อแสงกะพริบ (**`⚡`**) พร้อมสรุปข้อความคำเตือนเนื้อหาภาษาไทยในส่วนขยายของกล่องคำอธิบายจากข้อมูลเรตและผลวิเคราะห์ AI Vision ที่มีอยู่

### 3. ปรับโฉมหน้าการตั้งค่า → การเล่นและตัวเล่น

- ออกแบบหน้าตั้งค่าตัวเล่นใหม่พร้อมภาพตัวอย่างเปรียบเทียบโหมด **พอดีเฟรม (Fit)** และ **เต็มพื้นที่ (Fill)** แบบเห็นผลทันที
- ปรับตัวเลือกความเร็วเริ่มต้น ระยะข้ามเวลาเมื่อแตะสองครั้ง แถบระดับเสียงเริ่มต้น และสวิตช์เล่นอัตโนมัติ/สถิติเครื่องเล่นให้ใช้งานง่ายและรองรับการเข้าถึงด้วยคีย์บอร์ดทั้งบนมือถือและเดสก์ท็อป

---

## เวอร์ชัน 1.2.8 Patch v3 (Build 1.2.8.20261127 — 27 พฤศจิกายน 2026) — ตัวแก้ไขและตัวอย่างคำอธิบายวิดีโอ

### 1. จัดรูปแบบคำอธิบายในหน้าอัปโหลดและ Studio

- เพิ่มตัวแก้ไขที่ใส่ตัวหนา ตัวเอียง หัวข้อ รายการ และลิงก์ได้ พร้อมสลับไปแก้ในโหมด Markdown
- แนบภาพเดี่ยวหรือสร้างอัลบั้ม แทรกไว้ระหว่างย่อหน้า ใส่คำบรรยายภาพ และจัดลำดับภาพในอัลบั้มได้
- รองรับการอัปโหลดไฟล์ภาพขนาดใหญ่ขึ้น และเพิ่มภาพได้สูงสุด 50 รูปต่ออัลบั้ม

### 2. ตัวอย่างผู้ชมแสดงตรงกับหน้าดูวิดีโอ

- ตัวอย่างในหน้าอัปโหลดและ Studio ใช้ฟอนต์ ขนาดและน้ำหนักตัวอักษร ความสูงบรรทัด ระยะย่อหน้า และรูปแบบหัวข้อ รายการ แฮชแท็ก และไทม์สแตมป์ชุดเดียวกับหน้าดูวิดีโอ ทั้งคำอธิบายที่จัดรูปแบบและคำอธิบายเดิม บรรทัดว่างที่เว้นไว้แสดงครบ
- ลิงก์เว็บแสดงเป็นป้ายทรงมนพร้อมไอคอนเว็บ เช่น `bfan.link/Jumborpen` โดยคงชื่อที่ตั้งไว้และปลายทางเต็มของลิงก์

### 3. อ่านคำอธิบายและดูภาพแนบบนหน้าดูวิดีโอ

- ตอนย่อแสดงคำอธิบายสูงสุดสองบรรทัด พร้อมจำนวนรูปในแถวเดียวกับปุ่ม **เพิ่มเติม** กดขยายเพื่อดูภาพตามตำแหน่งที่ผู้สร้างแทรกไว้ แล้วกดเปิดภาพเต็มเพื่อซูมหรือเลื่อนดูรูปในอัลบั้ม
- รูปที่อัปโหลดผ่าน TubeLock ใช้สิทธิ์การรับชมของวิดีโอ และหน้าค้นหากับหน้าแฮชแท็กใช้ข้อความคำอธิบายโดยตัดข้อมูลภาพแนบออก

---

## เวอร์ชัน 1.2.8 Patch v2 (Build 1.2.8.20261124 — 24 พฤศจิกายน 2026) — Floating Miniplayer, YouTube-Clean Mobile Player, Video Visibility, `/hashtag/[tag]`, `/@handle` Channels, Recommendation Engine v2 & Per-Day Watch History

### 1. เครื่องเล่นมินิเพลเยอร์ลอย (Floating Miniplayer) & ปรับโฉม Mobile Player สไตล์ YouTube
- **Floating Miniplayer แบบ YouTube (`GlobalPlayerContext.jsx`, `VideoPlayer.jsx`, `AppShell.jsx`):**
  - **Desktop:** ย่อคลิปลงมุมจอได้ ลากสลับได้ทั้ง 4 มุม, ย่อ-ขยายขนาดลื่น 60fps ตามสัดส่วนวิดีโอจริง, และกดเปลี่ยนคลิปอื่นเล่นต่อในจอเล็กได้ทันที
  - **Mobile & PWA:** เพิ่มโหมด PiP ลอยพร้อมแถบควบคุมด้านล่าง, กดดูคลิปอื่นจากมินิเพลเยอร์จะเด้งเข้าหน้า `/watch` ปกติ, คืนตำแหน่งสโครลหน้าแรกทันที (`0ms`) ด้วย feed cache, ปิด native pull-to-refresh ซ้ำซ้อน, และรองรับ OS Picture-in-Picture บนมือถือ
- **Mobile Player สไตล์ YouTube-Clean (`VideoPlayer.jsx`, `PlayerSettingsModal.jsx`):**
  - ถอด `backdrop-blur` ที่ทำให้เฟรมตกออก, ปรับแถบกรอชิดขอบล่างแบบ edge-to-edge พร้อมปุ่มกรอ `z-50` ไม่โดนตัดขอบ, แสดงภาพพรีวิวตอนลากกรอเต็มเฟรมวิดีโอบนมือถือ, ย้ายปุ่มปิดเสียง/PiP เข้าเมนูตั้งค่า, ตัดการแตะสองครั้งตรงกลางเพื่อเต็มจอออก, และแก้หน้าต่างตั้งค่า (Bottom Sheet) กระตุก/ดีดขึ้นด้านบน
- **แก้ปัญหา HLS หลุดหลังดูครบ ~30 นาที (`GlobalPlayerContext.jsx`, `VideoPlayer.jsx`):**
  - เพิ่มระบบรีเฟรชโทเค็น OneDrive อัตโนมัติเบื้องหลังทุก 22 นาที และ auto-recovery เมื่อเกิด `fragLoadError` โดยไม่ต้องรีเฟรชหน้า

### 2. ระบบสถานะการแสดงผลวิดีโอ (`public` / `unlisted` / `private`)
- **ครบทุกจุดตั้งแต่ Upload → Studio → Watch (`videoVisibility.js`, `StepPublish.jsx`, `StudioDetailsTab.jsx`, `videos/page.jsx`, `watch/[id]/page.jsx`):**
  - เพิ่มคอลัมน์ `visibility` (ค่าเริ่มต้น `'public'` สำหรับคลิปเดิมทั้งหมด)
  - หน้าแรก/ค้นหา/คลิปแนะนำกรองแสดงเฉพาะ `public`, วิดีโอ `unlisted` เข้าดูได้เฉพาะผู้มีลิงก์ (พร้อม `robots: noindex`), และวิดีโอ `private` ล็อกทั้งหน้า `/watch/[id]` และ `/api/videos/[id]/source` ให้ดูได้เฉพาะเจ้าของและผู้ดูแลระบบ

### 3. หน้าแฮชแท็ก (`/hashtag/[tag]`) & หน้าช่อง (`/@handle`) พร้อมระบบติดตามจริง
- **หน้าแฮชแท็ก (`/hashtag/[tag]`):** แสดงจำนวนวิดีโอและจำนวนช่อง, แท็บ `ทั้งหมด` | `Shorts`, และทำให้ `#tag` ทั้งในช่องแท็กและคำอธิบายคลิปบนหน้า Watch กดข้ามไปดูรวมคลิปได้ทันที (`DescriptionBox.jsx`)
- **หน้าช่อง `/@handle` + ระบบตั้งชื่อเช็คซ้ำเรียลไทม์ (`next.config.mjs`, `ChannelClient.jsx`, `ChannelHandleCard.jsx`, `api/user/handle`, `api/channels/[handle]`):**
  - รองรับ URL รูปแบบ `/@handle` (ผ่าน Next.js rewrite), มีหน้าช่องพร้อมแบนเนอร์/อวาตาร์/Bio, แท็บ `วิดีโอ [ล่าสุด/ยอดนิยม]` | `เพลย์ลิสต์` (ใช้ `PlaylistCard` ตัวเดียวกัน) | `เกี่ยวกับ`, ปุ่ม **ติดตาม** ที่บันทึกลงตาราง `subscriptions` จริงทั้งบนหน้าช่องและหน้า Watch, และระบบตั้งชื่อ `@handle` ใน **การตั้งค่า → บัญชีและโปรไฟล์** ที่ตรวจชื่อซ้ำแบบ case-insensitive ทันทีขณะพิมพ์

### 4. YouTube-Grade Recommendation Engine v2 & ประวัติการรับชมแยกตามวัน
- **Recommendation Engine v2 (`recommendationEngine.js`, `api/videos/route.js`, `api/videos/[id]/feedback`):**
  - ยกระดับการจัดอันดับฟีดหน้าแรกและคลิปแนะนำตาม 4 เสาหลักของ YouTube: **Personalization** (คำนวณสัดส่วนการดูจบ + recency decay + คลิปที่กดถูกใจ + ช่องที่ติดตาม), **Satisfaction & Fatigue** (ดันคลิปที่ดูค้าง 5–80% และลดการแสดงซ้ำคลิปที่เพิ่งดูจบ), **Diversity & 80/20 Explore** (กระจายช่องไม่ให้ติดกันเกิน 2 คลิป + แทรกคลิปใหม่ ~20%), และ **Safety Gate** (กรองเฉพาะ `public` และเคารพสิทธิ์ 18+)
  - เพิ่มปุ่ม **"ไม่สนใจ"** พร้อมปุ่ม **"เลิกทำ"** ในเมนู 3 จุดของ `VideoCard`
- **ประวัติการรับชมแยกตามวัน (`watch_history_log`, `api/history/route.js`, `HistoryClient.jsx`):**
  - เพิ่มตาราง `watch_history_log` แยกบันทึกตามวัน (เวลาไทย `Asia/Bangkok`) ทำให้เมื่อกลับมาดูคลิปเดิมในวันใหม่ **ประวัติของเมื่อวานจะไม่หายไป** และสามารถลบเฉพาะรายการของวันนั้นได้
- **ปรับโฉม `VideoCard` & เชื่อมภาพปก 18+ ครบทุกหน้า (`VideoCard.jsx`, `formatThaiMeta.js`, `PlaylistCard.jsx`, `WatchPlaylistPanel.jsx`, `PlaylistDetailClient.jsx`, `HistoryClient.jsx`):**
  - แสดงยอดดูย่อภาษาไทยและเวลาที่ผ่านมาด้วย `moment.js` สไตล์ YouTube, เปลี่ยนป้ายหลายเวอร์ชันเป็น `มี X แบบให้เลือก`, แก้ความสูงการ์ดยืดตามกัน (`self-start` / `items-start`), ให้เมนู 3 จุดพลิกขึ้นอัตโนมัติไม่หลุดขอบจอล่าง, และเชื่อม `usePosterPreference` ให้การเปิดภาพปก 18+ ทำงานตรงกันทั้งหน้าแรก, ช่อง, เพลย์ลิสต์, แผงเพลย์ลิสต์หน้า Watch และหน้าประวัติการรับชม

---

## เวอร์ชัน 1.2.8 Patch v1 (Build 1.2.8.20261123 — 23 พฤศจิกายน 2026) — 5x Parallel Lanes (Dedicated 4K), Hi-Res Lossless Audio (Full WAV / Auto-FLAC), Multi-Channel Surround (Mono–7.1) & Docs TOC Redesign

### 1. อัปเกรดเครื่องแปลง HLS ขนานเป็น 5 เครื่อง (5x Parallel Runners • แยกเครื่อง 2K และ 4K เดี่ยว)
- **จัดสรรความละเอียดใหม่แบบสมดุลสูงสุด (`.github/workflows/transcode.yml`, `scripts/transcode-worker.js`):**
  - แยกงานหนักอย่าง `1440p 2K` และ `2160p 4K` ออกจาก `720p` / `1080p` เพื่อให้ **เครื่อง 4K เริ่มหั่นตั้งแต่วินาทีแรกเต็ม 4 Cores / 16GB RAM** โดยไม่ต้องรอ 1080p เสร็จก่อน:
    - **Lane 1/5 (`fast_sd`):** `poster.jpg` + `144p` + Storyboards (→ ปลดล็อก `READY` ทันที) + `360p & 480p` + สกัดเสียง Hi-Res WAV/FLAC
    - **Lane 2/5 (`hd`):** `720p HD` เดี่ยวๆ
    - **Lane 3/5 (`fhd`):** `1080p Full HD` เดี่ยวๆ
    - **Lane 4/5 (`qhd`):** `1440p 2K` เดี่ยวๆ (remote `ffprobe` ข้ามใน ~15 วิโดยไม่ดาวน์โหลดไฟล์ถ้าต้นฉบับต่ำกว่า 2K)
    - **Lane 5/5 (`uhd`):** `2160p 4K` เดี่ยวๆ เต็มเครื่อง (remote `ffprobe` ข้ามใน ~15 วิโดยไม่ดาวน์โหลดไฟล์ถ้าต้นฉบับต่ำกว่า 4K)
    - **Finalize (`finalize`):** รอครบทั้ง 5 เครื่องแล้วซิงก์ `master.m3u8` ฉบับสมบูรณ์ + เคลียร์ `/raw/` + `100% READY`
  - ปรับน้ำหนัก `transcode_progress` ใหม่ (`fast_sd 25%`, `hd 15%`, `fhd 15%`, `qhd 15%`, `uhd 15%` + ฐาน `10%` → `95%` → `finalize 100%`), ปรับ `UPLOAD_CONCURRENCY = 3` ต่อเครื่อง (กัน Microsoft Graph 429) และตั้งโควตา `/dev/shm` สำหรับเครื่อง 2K/4K ให้ปลอดภัยจาก `ENOSPC`

### 2. อัปเกรด True HDR10 (MDCV/CLL), Multi-Tile AV1 Fast-Decode, Dual-Range SDR/HDR & ลด Drop Frame 4K
- **True HDR10 Static Metadata & Multi-Tile Fast-Decode (`scripts/transcode-worker.js`):**
  - ขยาย `ffprobe` (`-show_streams`) ให้ดึงค่า **`Mastering display metadata` (`MDCV`)** และ **`Content light level` (`MaxCLL` / `MaxFALL`)** จริงจากไฟล์ต้นฉบับ แล้วฉีดเข้า `-svtav1-params` (`enable-hdr=1:color-primaries=9:transfer-characteristics=16:matrix-coefficients=9:mastering-display=...:content-light=...`) เพื่อให้จอ HDR มือถือ/ทีวีปลดล็อกความสว่าง **Real HDR Peak Brightness** ได้จริง
  - เพิ่ม **AV1 Multi-Tile + Fast-Decode** (`tile-columns=2:tile-rows=1:fast-decode=1` สำหรับ 4K และ `tile-columns=1:tile-rows=1:fast-decode=1` สำหรับ 1080p/2K) ลดภาระการถอดรหัส 4K AV1 10-bit และแก้อาการ Drop Frame บนเครื่องที่ถอดรหัสด้วย CPU
- **Smart Dual-Range Tiering สไตล์ YouTube (ไม่ยัด HDR ให้ความละเอียดต่ำ `144p–720p`):**
  - สำหรับคลิปต้นฉบับ HDR: ชั้น **`144p / 360p / 480p / 720p`** (รวมถึง `poster.jpg` และ Storyboards) จะเข้ารหัสเป็น **H.264 8-bit SDR (`bt709`)** พร้อม **Hable HDR→SDR Tone-Mapping** (`zscale + tonemap=hable`) ในกล่อง `fMP4` เดียวกัน ช่วยปลดล็อก `144p READY` เร็วขึ้น ~8 เท่า (~30–45 วิ) และให้จอ SDR / เครื่องเก่าเล่นลื่น 0% Drop Frame ส่วนชั้น **`1080p HDR / 1440p HDR (2K) / 2160p HDR (4K)`** ยังคงเป็น **AV1 10-bit True HDR10** เต็มรูปแบบ
- **ตัดต้นตอ Drop Frame & รักษา Hardware HDR Overlay ฝั่ง Player (`AmbientLight.jsx`, `VideoPlayer.jsx`, `GlobalPlayerContext.jsx`):**
  - ปรับ `AmbientLight` ให้ดึงสีจาก Storyboard Sprite/Poster แทนการเรียก `ctx.drawImage(video)` เมื่อเล่นวิดีโอ 1080p/2K/4K หรือ HDR เพื่อตัดอาการ GPU Readback Stall ทุก 1.5 วินาที และรักษา **DX11 / Android SurfaceFlinger Hardware HDR Overlay** ไม่ให้หลุดลง SDR
  - ปิด Inner Ambient Backdrop และปลด `contain: paint layout` ในโหมด Fullscreen HDR เพื่อเปิดทางให้ OS โปรโมต `<video>` ขึ้น Hardware HDR Overlay โดยตรง
  - เพิ่ม **`capLevelOnFPSDrop: true`** (`fpsDroppedMonitoringThreshold: 0.15`) ใน `hls.js` และจำกัด Auto ABR บนจอ SDR (`<= 1080p`) เพื่อไม่ให้โหมด Auto ดัน 4K AV1 เกินความละเอียดจอโดยไม่จำเป็น (ผู้ใช้ยังเลือก `1440p HDR` / `2160p HDR` เองได้เสมอ)

### 3. ระบบเสียง Hi-Res Lossless แท้ (Full PCM WAV 16/24-bit สูงสุด 192 kHz + Auto-FLAC Fallback)
- **Smart Auto-Detect & Lossless Extraction (`scripts/transcode-worker.js`):**
  - ขยาย `ffprobe` ให้ตรวจสอบ `codec_name`, `profile`, `sample_fmt`, `sample_rate`, `bits_per_sample` และ `bits_per_raw_sample` ของแทร็กเสียงต้นฉบับอัตโนมัติ
  - **Smart Auto-Detect:** สกัดแทร็กเสียง Hi-Res Lossless เฉพาะเมื่อต้นฉบับเป็นเสียง Lossless / Hi-Res จริง (`FLAC`, `WAV/PCM`, `ALAC`, `TrueHD`, `MLP`, `DTS-HD MA`, `WavPack`, `APE`, `DSD` หรือ Sample Rate `> 48 kHz` / Bit-Depth `>= 24-bit`) โดยคง Sample Rate ต้นฉบับ (`44.1–192 kHz`) และ Bit-Depth (`16-bit / 24-bit`) แท้ไม่ทำ fake upsample และรันหลัง Pass SD ใน Lane 1 เพื่อไม่ให้หน่วงเวลาปลดล็อก `144p READY`
  - **Full PCM WAV + 1.5 GB Auto-FLAC Fallback:** สกัดไฟล์ดิบไร้การบีบอัด **`audio_hires.wav`** (`pcm_s24le` / `pcm_s16le`, รองรับ 1.0 Mono → 7.1 Surround) และหากขนาดประมาณการของ WAV เกิน `1.5 GB` ระบบจะสลับเป็น **`audio_hires.flac`** (Bit-Perfect Lossless คุณภาพตรงกับ WAV 100% ทุกบิตแต่ไฟล์เล็กกว่าเกือบครึ่ง) ให้อัตโนมัติ พร้อมอัปเกรด `uploadFileToOneDrive()` เป็นการอ่านสตรีมจากดิสก์ทีละ `10 MB` ไม่กิน RAM
  - ฝังแท็ก `#EXT-X-TUBELOCK-HIRES:FORMAT=...,FILE=...,BITS=...,RATE=...,CHANNELS=...,LAYOUT=...,BYTES=...` ลงใน `master.m3u8` และรวมชื่อไฟล์ Hi-Res เข้า Cold-Batch Fetch ของ `src/lib/videoSourceService.js` เพื่อพร้อมใช้งานทันทีโดยยิงตรงจาก OneDrive (รองรับ HTTP Byte-Range Seeking)
- **Synced Hi-Res Player Engine & Audiophile UI (`playbackResolver.js`, `GlobalPlayerContext.jsx`, `VideoPlayer.jsx`, `PlayerSettingsModal.jsx`, `PlayerStatsModal.jsx`):**
  - เพิ่มเอ็นจินเล่นไฟล์เสียง Hi-Res ผ่าน `<audio>` แบบซิงก์เวลาตรงเฟรมคู่กับ `<video>` (ปิดเสียงแทร็ก AAC ของ `<video>` อัตโนมัติกันเสียงซ้อน, ซิงก์ Play/Pause/Seek/Speed/Volume/Mute + Drift Watchdog `<= 120ms`, จดจำค่าเลือกผ่าน `localStorage` และสลับกลับเป็น AAC อัตโนมัติหากเน็ตไม่พอหรือโหลดไม่สำเร็จ)
  - เพิ่มเมนู **`คุณภาพเสียง`** พร้อมป้ายทอง **`Hi-Res WAV` / `Hi-Res FLAC`** ในเมนูตั้งค่า (เฟือง) ทั้ง Desktop และ Mobile ให้สลับระหว่าง **Hi-Res Lossless** กับ **มาตรฐาน (AAC)** ได้ทันที
  - อัปเกรดแถว **`Audio`** ใน Stats for Nerds ให้ไฮไลต์สีทองพร้อมแสดงสเปกจริง (เช่น `PCM WAV 24-bit/96kHz • 5.1 Surround (Lossless)`) และอ่านค่าระดับเสียงจริงจากแทร็ก Hi-Res

### 4. รองรับเสียงหลายแชนเนลเต็มระบบ (1.0 Mono → 7.1 Surround) & แก้บั๊ก DB Enum
- **Auto Multi-Channel Uniform Audio (`scripts/transcode-worker.js`):**
  - เข้ารหัสเสียง AAC-LC 48 kHz แบบ Uniform Audio เท่ากันทุกความละเอียด (`144p`–`2160p`) เพื่อไม่ให้ MSE สะดุดเวลาสลับความชัด:
    - **1.0 Mono:** `aformat=channel_layouts=mono` (`-ac 1`, `128k`)
    - **2.0 Stereo:** `aformat=channel_layouts=stereo` (`-ac 2`, `192k`)
    - **5.1 Surround (3–6ch):** `aformat=channel_layouts=5.1` (`-ac 6`, `384k`)
    - **7.1 Surround (7–8+ch):** `aformat=channel_layouts=7.1` (`-ac 8`, `512k`)
    - **Silent (ไม่มีเสียง):** ส่ง `-an` ข้ามแทร็กเสียงอัตโนมัติ
  - บันทึก `audio_channels` ลงตาราง `videos` / `video_versions` และฝังแท็ก `#EXT-X-TUBELOCK-AUDIO` ใน `master.m3u8`
- **แก้ไข `video_status` ENUM Cast ใน Worker (`scripts/transcode-worker.js`):**
  - แก้การอัปเดตคอลัมน์ `videos.status` ใน `updateLaneProgress` และ `setFinalDbStatus` ให้ cast เป็น `video_status` ENUM อย่างถูกต้อง (แก้ error `column "status" is of type video_status but expression is of type text`), เพิ่ม `hls_folder_path` และเพิ่ม guard ป้องกัน progress ping ซ้อนกัน

### 5. ปรับโฉมแถบสารบัญด้านขวาของหน้าเอกสาร (Docs TOC Redesign)
- **Release Timeline & Active Scrollspy (`DocsTableOfContents.jsx`, `MarkdownDocViewer.jsx`, `globals.css`):**
  - แยกแถบ `ON THIS PAGE` เป็นคอมโพเนนต์แบบโต้ตอบได้ พร้อม Scrollspy เส้นส้ม `#FF7A00` ไฮไลต์หัวข้อที่กำลังอ่าน, ปุ่ม **กลับขึ้นด้านบน**, ล้างเครื่องหมาย backtick ดิบออกจากสารบัญ และแปลงหัวข้อ Patch Notes เป็นการ์ดไทม์ไลน์ 2 แถว (`เลขเวอร์ชัน + วันที่แบบย่อ + สรุป 1 บรรทัด`)
  - เพิ่มคลาส `.no-scrollbar` และ `.docs-toc-scroll` แบบเส้นบาง `3px` เพื่อตัดปัญหาแถบ Scrollbar สีส้มขนาดใหญ่ที่ขอบขวา

---

## เวอร์ชัน 1.2.8 (Build 1.2.8.20261123 — 23 พฤศจิกายน 2026) — 3x Parallel HLS Transcoder, Smart Hybrid AV1 10-bit True HDR (fMP4), Sharpness Upgrade & Playlist / AI Subtitle Improvements

### 1. สถาปัตยกรรมหั่น HLS ขนาน 3 เครื่อง (3x Parallel Runners + Finalize Job)
- **แยกงานแปลงวิดีโอขนานกันบน GitHub Actions (`.github/workflows/transcode.yml`, `scripts/transcode-worker.js`):**
  - แตกงานหั่น HLS จาก 1 Runner เดี่ยวเป็น **3 Parallel Lanes** วิ่งพร้อมกันทันทีโดยไม่ต้องรอ `prepare`:
    - **Lane 1 (`lane-fast-sd`):** สร้าง `poster.jpg`, `144p` และ Storyboard SD/HD เพื่อปลดล็อกสถานะ `READY` ทันที แล้วหั่น `360p + 480p` ต่อ
    - **Lane 2 (`lane-hd`):** หั่น `720p HD` (และ `1440p 2K` หากต้นฉบับถึง) พร้อมตรวจความละเอียดด้วย remote `ffprobe` เพื่อข้ามการดาวน์โหลดไฟล์ดิบหากคลิปต่ำกว่า 720p
    - **Lane 3 (`lane-fhd`):** หั่น `1080p Full HD` (และ `2160p 4K` หากต้นฉบับถึง) พร้อม remote `ffprobe` ข้ามอัตโนมัติหากคลิปต่ำกว่า 1080p
    - **Finalize (`finalize`):** รอทั้ง 3 Lane จบ (`if: !cancelled()`) แล้วรวม `master.m3u8` ฉบับสมบูรณ์, ลบไฟล์ต้นฉบับ `/raw/` เมื่อทุก Lane สำเร็จและ AI Workers ไม่ได้ใช้งานอยู่ (หากมี Lane ล้มเหลวจะเก็บไฟล์ดิบไว้และรองรับกด Re-run failed jobs ต่อจากความละเอียดเดิมผ่าน `TRANSCODE_RUN_ID`)
- **ซิงก์ข้อมูลข้ามเครื่องแบบไร้ Race Condition และกันดิสก์เต็ม:**
  - เพิ่มคอลัมน์ JSONB `ready_qualities` และ `lane_progress` ใน `videos` และ `video_versions` อัปเดตแบบ Atomic ผ่าน PostgreSQL row-level locking เพื่อรวม `master.m3u8` ไม่ให้ทับกัน, ล็อกสถานะไม่ให้ถอยหลังจาก `READY` และคำนวณ `transcode_progress` แบบ Monotonic เดินหน้าอย่างเดียว
  - เคลียร์พื้นที่ขยะบน Ubuntu Runner เพิ่มพื้นที่ NVMe SSD ขึ้น `+30 GB` กันปัญหา `ENOSPC` สำหรับคลิปยาว 3–4 ชม., ปรับ `UPLOAD_CONCURRENCY = 4` ต่อเครื่อง (รวม 12) ป้องกัน Microsoft Graph 429 และเพิ่มระบบ retry เมื่อเกิด `409 Conflict` / `423 Locked`

### 2. ยกระดับความคมชัดของภาพ (คง Bitrate เดิม 100%) และ DX11 Hardware Overlay
- **ปรับจูน x264 สำหรับชั้น `720p / 1080p / 1440p / 2160p` (`scripts/transcode-worker.js`):**
  - คงสเปก Bitrate เดิมทุกชั้น (`200k / 600k / 1000k / 3500k / 8500k / 12000k / 20000k`) แต่ขยับ `-preset veryfast` → **`-preset fast`** เพื่อปลดล็อก `subme=6`, `trellis=1`, `ref=2`, `rc_lookahead=30` ให้ `psy-rd` รักษาความคมของพื้นผิวและขอบภาพทำงานจริง
  - เปลี่ยนตัวกรองย่อสเกลเป็น **`lanczos`** (`flags=lanczos`), ลดแรง Double-Deblocking ด้วย **`-x264-params deblock=-1,-1`** และแทนที่ `-sc_threshold 0` ด้วย **`-force_key_frames expr:gte(t,n_forced*4)`** เพื่อให้ยังตัดเซกเมนต์ 4 วินาทีเป๊ะแต่ใส่ I-frame ตรงจุดตัดฉากจริงได้ (`scenecut=40`)
  - เพิ่ม `-pix_fmt yuv420p` ให้ทุก Pass ของสาย SDR รองรับไฟล์ต้นฉบับ SDR 10-bit โดยไม่ติด Error
- **ปลดล็อก Hardware Video Overlay (`src/components/VideoPlayer.jsx`):**
  - นำ `backfaceVisibility: 'hidden'` และ `transform: 'none'` ที่ไม่จำเป็นออกจาก `<video>` ในโหมด `fit` / `fill` เพื่อช่วยให้ Chromium บน Windows โปรโมตวิดีโอขึ้น DX11 DirectComposition Hardware Overlay ได้ดีขึ้น

### 3. ระบบ Smart Hybrid True HDR (`AV1 10-bit` + `fMP4`) และ YouTube-Style HDR Player UI
- **ตรวจจับและเข้ารหัส HDR แท้อัตโนมัติ (`scripts/transcode-worker.js`, `.github/workflows/transcode.yml`):**
  - `ffprobe` ตรวจจับค่าสีต้นฉบับ (`color_transfer`, `color_primaries`, `color_space`, `pix_fmt`) อัตโนมัติ: คลิป **SDR** วิ่งสาย H.264 `.ts` เดิม 100% ส่วนคลิป **HDR (`smpte2084` PQ/HDR10 หรือ `arib-std-b67` HLG)** สลับไปเข้ารหัสเป็น **AV1 10-bit True HDR (`libsvtav1` + `yuv420p10le` + `bt2020nc` + `fMP4 .m4s` + `init_*.mp4`)** ทุกความละเอียด พร้อมฝัง `#EXT-X-VERSION:7`, `CODECS="av01.0...10..."` และ `VIDEO-RANGE=PQ/HLG` ใน `master.m3u8` และแปลงภาพปก/Storyboard เป็น `format=yuvj420p`
- **รองรับ HLS fMP4 เต็มระบบตั้งแต่ Cold-Start จนถึง Player (`videoSourceService.js`, `playbackResolver.js`, `GlobalPlayerContext.jsx`):**
  - เพิ่ม `isHlsSegmentFile()` ครอบคลุม `.ts`, `.m4s` และ `init_*.mp4` ใน Cloudflare Worker cache wrapper และอัปเกรด `extractInitialSegmentNames()` ให้ดึง `#EXT-X-MAP:URI="init_*.mp4"` ขึ้นมาก่อนเซกเมนต์แรกๆ ใน Graph `$batch`
  - อัปเกรด `rewriteSubPlaylistToBlobUrl()` และ Two-Phase Cold-Batch Hydration ให้แปลง `#EXT-X-MAP:URI="..."` และไฟล์ `.m4s` เป็น URL จริงได้ไร้รอยต่อ
- **ป้าย `HDR` แบบ YouTube และ Telemetry สีจริง (`videoUtils.js`, `VideoPlayer.jsx`, `PlayerStatsModal.jsx`):**
  - อ่าน `VIDEO-RANGE` (`PQ` / `HLG`) จาก `master.m3u8` แสดงป้าย **`1080p HDR` / `2160p60 HDR`** ในเมนูความละเอียด และขึ้นป้าย **`HDR`** บนปุ่มฟันเฟืองอัตโนมัติ
  - อัปเกรดหน้าต่าง **สถิติสำหรับเด็กเนิร์ด (Stats for Nerds)** ให้แสดงค่า `Color` ตามจริง (`bt2020 / smpte2084 (HDR10)`, `bt2020 / arib-std-b67 (HLG)`, หรือ `bt709 / bt709 (SDR)`) และ `Codec` (`AV01` / `H264`) แบบเรียลไทม์

### 4. ระบบเพลย์ลิสต์, ซับไตเติล AI และความเสถียรของระบบ
- **ระบบเพลย์ลิสต์ครบวงจร (Playlist System):** รองรับสร้าง/จัดลำดับเพลย์ลิสต์, แผงเพลย์ลิสต์ด้านข้างพร้อมดูดสีปกแบบไดนามิก (`Dynamic Cover Tinting`), M3 Mobile Bottom Sheet, ปุ่มเล่นวน/สุ่ม และหน้าจอนับถอยหลังเล่นคลิปถัดไปบน PC
- **ปรับปรุงเอนจินซับไตเติล AI (`audio-subtitle-worker.js`, `subtitleWorkflow.js`):** ใช้ `gemini-3.5-transcribe` ถอดเสียงแบบแบ่งช่วง VAD ลดอาการ drift/hallucination + แปลด้วย `gemini-4-neon`, ปรับ backoff กัน 429 และใช้เวลา `NOW()` ของ PostgreSQL ป้องกันปัญหาเครื่องท้องถิ่นเวลาเหลื่อมแล้วสั่งยกเลิกงานซับใหม่
- **แก้แคช `master.m3u8` ค้างระหว่าง Progressive Transcode & ปรับโหมดแนวนอนมือถือ:** ล้างแคชอัตโนมัติเมื่อมีระดับความชัดใหม่พร้อมใช้งาน, รองรับ Auto Full-Viewport เมื่อหมุนจอแนวนอนบนมือถือ และลดความถี่การบันทึกประวัติการรับชมลง Neon DB

---

## เวอร์ชัน 1.2.7 Patch v2 (Build 1.2.7.20261119 — 19 พฤศจิกายน 2026) — Global Singleton Video Player (`#movie_player`), Global Ambient Light & Player-First Instant Startup

### 1. สถาปัตยกรรม Global Singleton `#movie_player` + `AmbientLight`
- **Persistent Root Player (`GlobalPlayerContext.jsx` & `AppShell.jsx`):**
  - สร้าง `GlobalPlayerProvider`, `useGlobalPlayer()` และ `primeGlobalWatchVideo()` ครอบใต้ `SessionProvider` ใน `src/components/AppShell.jsx`
  - ใช้ `useSyncExternalStore` + `createPortal` เพื่อสร้างและรักษา DOM container `<div id="movie_player">` เพียงตัวเดียวตลอดอายุการเปิดแท็บ ครอบทั้ง `<AmbientLight>` และ `<VideoPlayer>` แล้วพักไว้ใน `#movie_player_parking` นอกจอเมื่อไม่ได้อยู่หน้า `/watch`
- **DOM Reparenting ไร้รอยต่อ (`dockPlayerSlot` / `undockPlayerSlot`):**
  - ปรับ `src/app/watch/[id]/WatchClient.jsx` ให้ถอด `<VideoPlayer>` และ `<AmbientLight>` ออก เหลือเป็น `<div id="player-primary-container" />` พร้อม fallback `aspectRatio` ระหว่างก่อน dock
  - เมื่อเข้าหน้า `/watch/[id]` ระบบจะย้าย `<div id="movie_player">` ด้วย `appendChild` ใน `useLayoutEffect` และเรียก `hydrateWatchPage(...)` เพื่อผสานข้อมูลจาก SSR (`description`, `versions`, `subtitle_tracks`) โดย **ไม่รีสตาร์ทสตรีมที่กำลังโหลดอยู่** และจะย้ายกลับพร้อมสั่งหยุดเล่นอัตโนมัติเมื่อออกจาก `/watch` (ยกเว้นขณะเปิด OS Picture-in-Picture ค้างไว้)

### 2. Player-First Startup ตั้งแต่จังหวะกดคลิก (`t = 0ms`)
- **Prewarm + Click Priming ครบทุกจุด (`VideoCard.jsx`, `HistoryClient.jsx`, `ResultsClient.jsx`):**
  - เพิ่มการเรียก `preloadHlsModule()` ควบคู่กับ `prewarmVideoSourceClient()` ตอนชี้/กด และเพิ่ม click handler (`primeGlobalWatchVideo`) บนการ์ดวิดีโอทุกแบบ ให้ Global `#movie_player` เริ่มถอดรหัส manifest และบัฟเฟอร์ไฟล์ทันทีตั้งแต่จังหวะกดคลิกโดยไม่ต้องรอผล SSR ของหน้า `/watch/[id]` เสร็จก่อน
  - แยก `initStream()` ใน `GlobalPlayerContext.jsx` ให้ไม่รอผล metadata `/api/videos/[id]` บน critical path ก่อนสร้าง Blob URL และเริ่ม `hls.js`

### 3. Safe Parking, Audio Recovery & Zero-Reload Protection (`VideoPlayer.jsx`, `PlayerBottomBar.jsx`, `GlobalPlayerContext.jsx`, `VideoCard.jsx`, `ResultsClient.jsx`)
- **ควบคุมสถานะเมื่อถูกจอดนอกหน้า Watch (`isActive` + `isActiveRef`):** ปิดคีย์ลัด, ปิดเมนู/context menu, พัก `MediaSession` และป้องกันไม่ให้ `attemptAutoPlay` หรือ `onPause` auto-resume แอบเล่นต่อเบื้องหลังเมื่อออกจาก `/watch`
- **ป้องกันการรีเซ็ต `hls.js` ตอน SSR Hydrate:** เก็บ `resolution` ใน `resolutionRef` และนำออกจาก dependency array ของ `initHls` พร้อมรีเซ็ต `lastReportedRatioRef` / `detectedRatio` ทุกครั้งที่สลับ `videoId`
- **แก้ปัญหาเสียงหายเวลาสลับคลิป & ปุ่มเปิด/ปิดเสียงบนมือถือ/PWA:** ปรับ `attemptAutoPlay` ไม่ให้ปิดเสียง (`v.muted = true`) เมื่อเกิด `AbortError` ระหว่างเปลี่ยนคลิป, ให้ `MANIFEST_PARSED` เรียกเล่นเฉพาะเมื่อ `v.readyState >= 2`, เพิ่ม `isUserMutedRef` คืนค่าเสียงอัตโนมัติในคลิปถัดไป และเพิ่มปุ่ม `<Volume2>` / `<VolumeX>` ข้างแถบเวลาใน `PlayerBottomBar.jsx` ทั้งโหมดแนวตั้งและเต็มจอ (ติดไฮไลต์สีส้มเมื่อถูกปิดเสียง)
- **กำจัดเสียงตัด/กระแทกระหว่างสลับคลิป & True In-Place Switching (`GlobalPlayerContext.jsx`, `VideoPlayer.jsx`, `VideoCard.jsx`):**
  - ปรับ `VideoCard.jsx` ให้สลับคลิปผ่าน `primeGlobalWatchVideo(..., { inPlace: true, replace })` → `handleSelectVideo()` ทันทีเมื่อกำลังอยู่บน `/watch/` อยู่แล้ว (อัปเดต URL, `document.title` และสลับคลิปเก่ากลับเข้า `relatedVideos` โดยไม่ unmount `WatchClient`)
  - เพิ่ม `reparentPlayerHost()` ใช้ `Element.moveBefore()` (fallback `appendChild`) เพื่อย้าย `#movie_player` แบบอะตอมิกโดยไม่ตัด pipeline ของ `<video>` และถอด `v.play()` ออกจาก `dockPlayerSlot`
  - ถอด attribute `autoPlay` ออกจากแท็ก `<video>`, คุมระดับเสียงเป็น `v.volume = 0` + `v.muted = true` (`silenceAndPauseCurrentVideo()`) ตลอดช่วงเปลี่ยนสตรีม/รื้อ `hls.js` และเลื่อนการคืนเสียงไปยัง `restoreAudioAfterTransition()` ใน `attemptAutoPlay()` / `togglePlay()` / `onPlaying` พร้อมตัด `v.currentTime = 0` ที่ซ้ำซ้อน
- **แก้ไข Lint Error เดิมใน `ResultsClient.jsx`:** ลบการเรียก `setLoading(true)` ซ้ำซ้อนใน `useEffect`, ย้ายฐานเวลา `Date.now()` ออกจากการ render และ escape อัญประกาศใน JSX ให้ผ่าน `eslint` ด้วย 0 errors

### 4. ระบบแนะนำวิดีโอแบบหลายสัญญาณ & YouTube-Style Mobile End Screen / Fullscreen UI
- **Multi-Signal YouTube-Grade Recommendation Engine (`src/lib/recommendationEngine.js`, `src/app/watch/[id]/page.jsx`, `src/context/GlobalPlayerContext.jsx`, `src/app/watch/[id]/WatchClient.jsx`, `src/components/player/PlayerEndScreen.jsx`):**
  - สร้างเอนจินจัดอันดับคลิปแนะนำ `extractVideoSignals()` + `rankRelatedVideos()` (พร้อม bounded signal cache 400 รายการ) ประมวลผลเร็วระดับ O(N log N) ให้ลื่นไหลทุกอุปกรณ์ โดยแยกขอบเขตเนื้อหา 18+ อย่างชัดเจน, คำนวณความใกล้เคียงด้านหมวดหมู่/ดนตรี/ศิลปิน/คำสำคัญ/Bigram ภาษาไทย, สัดส่วนความยาวคลิป, สถานะการรับชม, ป้องกันคลิปซ้ำในเซสชัน (`sessionWatchedIds`) และลดอันดับคลิปก่อนหน้า (`lastVideoId` `-160` คะแนน)
  - ขยายคลัง SSR ใน `/watch/[id]` จาก 12 เป็น 48 คลิป, สะสมรายการใน `candidatePoolRef` (สูงสุด 200 รายการ) ภายใน `GlobalPlayerContext.jsx`, จัดอันดับใหม่ทันทีเมื่อสลับคลิปแบบ in-place หรือเมื่อ metadata เสริมโหลดเสร็จ และแสดงผลด้านขวาที่ 20 รายการเพื่อรักษาความเบาของ DOM
- **YouTube-Style Mobile End Screen (`"วิดีโอแนะนำ"` / `"รายการถัดไป"`) & Symmetric Fullscreen UI (`PlayerEndScreen.jsx`, `PlayerCenterControls.jsx`, `PlayerTopBar.jsx`, `PlayerBottomBar.jsx`, `VideoPlayer.jsx`):**
  - เพิ่มหน้าจอจบคลิปเฉพาะโหมดมือถือ/PWA (`isMobileView`) แบบโปร่งสบายตาแสดง `"วิดีโอแนะนำ"` 1 คลิปเด่นพร้อมปุ่ม `"ปิด"` / `"เล่นเลย"` และปุ่ม `X` โดยคงหน้าจอจบ 3 การ์ดบน PC Desktop ไว้เหมือนเดิมทั้งหมด
  - เมื่อผู้ใช้ปิด `"วิดีโอแนะนำ"` บนมือถือ จะสลับไปแสดงปุ่มควบคุมกลางจอ (`SkipBack` / `RotateCcw` เล่นซ้ำ / `SkipForward` คลิปถัดไป) และการ์ด `"รายการถัดไป"` มุมซ้ายบนในโหมด Fullscreen
  - นำ `--player-safe-left` / `--player-safe-right` ออกจากกรอบ Fullscreen ใน `VideoPlayer.jsx` และปรับ `PlayerTopBar.jsx` / `PlayerBottomBar.jsx` เป็น `px-2.5 sm:px-6` สมมาตรทั้งซ้าย-ขวา เพื่อให้แถบควบคุมยืดชิดขอบเต็มจอพอดีกับวิดีโอแม้บนหน้าจอ PWA ที่มี dot camera cutout

---

## เวอร์ชัน 1.2.7 (Build 1.2.7.20261119 — 19 พฤศจิกายน 2026) — ปรับแต่งประสิทธิภาพการ Render, SSR Cache, Bundle Splitting และ GPU Compositing ของหน้า `/watch/[id]`

### 1. Server-Side Rendering & Session Caching (ลดงานซ้ำฝั่งเซิร์ฟเวอร์และ Neon DB)
- **Cached Server Session (`React.cache()` + 30s TTL Map):** เพิ่ม `getCachedServerSession()` และ `evictCachedServerSession(token)` ใน `src/lib/access.js` (bounded cache สูงสุด 500 รายการ, TTL 30 วินาที) เพื่อให้ `src/app/layout.jsx` และ `src/app/watch/[id]/page.jsx` ใช้ผลลัพธ์ session เดียวกันภายใน request และลด query ซ้ำไปยัง Neon DB พร้อมสั่งล้าง cache ทันทีเมื่อ logout ใน `src/app/api/auth/logout/route.js`
- **Parallel SSR Queries:** ปรับ `src/app/watch/[id]/page.jsx` ให้เรียก `getCachedServerSession()` ขนานกับ `cookies()` และรวม query วิดีโอหลัก (`getVideoById`), เวอร์ชันวิดีโอ (`getVideoVersions`) และรายการวิดีโอแนะนำ (`relatedRows`) เข้าใน `Promise.all(...)` ชุดเดียวกัน

### 2. Critical Path Fonts, JS Bundle & Dynamic Imports (ลด Render-Blocking และ Initial JS)
- **Non-blocking Font Loading:** นำ `@import url(...)` ที่บล็อกการ render ออกจาก `src/app/globals.css` แล้วเปลี่ยนไปใช้ `<link rel="preconnect">`, `<link rel="dns-prefetch">` ไปยัง `https://donut-font.vercel.app` และ `<link rel="stylesheet">` ใน `src/app/layout.jsx`
- **Package Import Optimization:** เปิดใช้งาน `experimental.optimizePackageImports: ['lucide-react', 'framer-motion']` ใน `next.config.mjs`
- **Zero GSAP / Framer Motion on Player Hot Path:**
  - แทนที่ `gsap` / `@gsap/react` ใน `src/components/player/DoubleTapArrows.jsx` ด้วย CSS `@keyframes dt-arrow-left` และ `@keyframes dt-arrow-right` บน GPU compositor
  - แทนที่ `framer-motion` ใน `src/components/player/PlayerCenterControls.jsx` ด้วยแอนิเมชัน CSS ล้วนและปุ่ม `<button>` ปกติ
- **Code-Splitting Modal & Overlay ของ Player:** โหลด `PlayerSettingsModal`, `PlayerStatsModal`, `PlayerContextMenu` และ `PlayerEndScreen` แบบ `next/dynamic(..., { ssr: false })` ใน `src/components/VideoPlayer.jsx`
- **Preload `hls.js` แบบ Deduped:** เพิ่ม `preloadHlsModule()` ใน `src/lib/playbackResolver.js` เพื่อโหลดโมดูล `hls.js` ล่วงหน้าขนานกับการเรียก `/source` ใน `src/app/watch/[id]/WatchClient.jsx`

### 3. Direct DOM Player Scrubber & Zero Re-render Playback (ลด React Re-renders ระหว่างเล่นวิดีโอ)
- **Direct DOM Scrubber & Time Display:** ปรับ `src/components/player/PlayerScrubber.jsx`, `src/components/player/PlayerBottomBar.jsx` และ `src/components/VideoPlayer.jsx` ให้ควบคุมความคืบหน้า (`progressBarRef`, `hoverBarRef`, `scrubberKnobRef`, `timeDisplayRef`) ผ่าน DOM โดยตรงและซิงก์ผ่าน `useLayoutEffect` เมื่อเปลี่ยน layout ช่วยตัด React state ที่เคยอัปเดตทุกวินาทีหรือทุกการขยับเมาส์ออกทั้งหมด
- **Lazy Subtitle Settings Fetch & No-Spurious-Write:** เพิ่มการตรวจสอบ `hasSession`, หน่วง `GET /api/user/subtitle-settings` 1,200ms พร้อม cache 5 นาที (`subSettingsCache`) และใช้ `userChangedSubPrefsRef` เพื่อไม่ให้เกิดการยิง `POST` ลงฐานข้อมูลโดยไม่จำเป็นตอน mount
- **Defer Navbar Search Fetches:** ปรับ `src/components/navbar/SearchDropdown.jsx` ให้เลื่อนการเรียก `/api/search/history` และ `/api/videos` ไปทำเมื่อเปิด dropdown (`isOpen`) เท่านั้น พร้อม cache ระดับโมดูล 120 วินาที

### 4. Client Hydration, Paint & GPU Compositing (`/watch/[id]` & Related Grid)
- **Single-Mount Related Videos + Content Visibility:** ปรับ `src/app/watch/[id]/WatchClient.jsx` ให้ mount รายการวิดีโอแนะนำเพียงชุดเดียวตามหน้าจอผ่าน `useSyncExternalStore` (`min-width: 1024px`) และใส่ `contentVisibility: 'auto'` สำหรับรายการลำดับ `idx >= 4`, เพิ่ม `fetchPriority="high"` และ `decoding="async"` ให้รูปปกเริ่มต้น พร้อม hoist `formatDuration`, ครอบ handlers ด้วย `useCallback` และจำกัด `ResizeObserver` ฝั่ง mobile
- **Memoization & Lazy Modal/Color Extraction:** ครอบ `DescriptionBox` และ `VideoCard` ด้วย `React.memo`, ใส่ `loading="lazy" decoding="async"` ใน `VideoCard`, เลื่อน `extractDominantColor` ไปทำเมื่อ `onMouseEnter`/`onFocus` (`ensureDominantColor()`) และ mount `<DeleteVideoModal />` เฉพาะเมื่อเปิดใช้งาน
- **Optimized Ambient Light Canvas:** ปรับ `src/components/player/AmbientLight.jsx` ให้ตรวจสิทธิ์ CORS canvas (`getImageData`) เพียงครั้งเดียวผ่าน `corsCheckedRef`, ข้ามการวาดซ้ำเมื่อแท็บถูกซ่อน (`document.hidden`), จอเล็กกว่า 640px หรือหยุดเล่นหลังวาดเฟรมแรก พร้อมเพิ่ม `visibilitychange` listener และเปลี่ยน `will-change-transform` เป็น `will-change-[opacity]`

---

## เวอร์ชัน 1.2.6 (Build 1.2.6.20261119 — 19 พฤศจิกายน 2026) — เร่งความเร็ว TTFF สตรีม HLS, ประหยัด Neon Free Tier, บังคับระบุภาษาซับ และปรับ Responsive UI

### 1. เร่งความเร็วการเปิดวิดีโอ (TTFF Optimization) ภายใต้ Free Tier ($0)
- **Two-Phase Microsoft Graph `$batch` Cold Start (`videoSourceService.js`, `playbackResolver.js`, `WatchClient.jsx`, `VideoPlayer.jsx`):**
  - สำหรับคลิปที่ไม่เคยเปิดหรือแคชหมดอายุ (โดยเฉพาะคลิปยาวที่มี 500–4,300+ ไฟล์) ระบบจะขอเซ็นลิงก์เฉพาะ 12 chunk แรกครบทุกความละเอียดใน 1 คำขอ `$batch` (~400–600 ms แทนการรอเซ็นครบทั้งโฟลเดอร์ 2–16 วินาที) เพื่อให้วิดีโอเริ่มเล่นเฟรมแรกทันที
  - โหลดรายการลิงก์เต็มทั้งโฟลเดอร์พร้อมบันทึกลงแคช Neon DB ในเบื้องหลังผ่าน `after()` (`maxDuration = 60`) แล้วสลับลิงก์ตรงเข้าสู่ `hls.js` แบบไร้รอยต่อด้วย custom `fLoader` (`SegmentHydrationLoader`) โดยไม่รบกวนผู้ใช้
- **Fast-Start ABR บน Player (`VideoPlayer.jsx`):**
  - ตั้งค่า `autoStartLoad: false` และ `testBandwidth: false` เพื่อเริ่มโหลด chunk แรกที่ระดับ 360p/480p (ไฟล์เล็ก โหลดและถอดรหัสเฟรมแรกไวมาก) จากนั้นให้ Auto ABR ดันขึ้น 1080p/4K อัตโนมัติตั้งแต่ chunk ถัดไป (ยังคงเคารพความละเอียดที่ผู้ใช้เลือกค้างไว้ใน `localStorage`)
- **แยกคอลัมน์ `m3u8_cache_br` & SSR Warm Handoff (`videoSourceService.js`, `watch/[id]/page.jsx`):**
  - เก็บเนื้อหา `.m3u8` ขนาดเล็กมาก (~1–7 KB) แยกต่างหากใน `videos` และ `video_versions` ทำให้ไม่ต้องโหลด `.m3u8` จาก SharePoint ซ้ำตอน Cold Miss และฝั่งเบราว์เซอร์สร้าง Blob URL ได้ภายใน ~6–11 ms
  - ส่งข้อมูล source ที่อุ่นอยู่ใน RAM จาก SSR เข้า `WatchClient` ทันที และเพิ่ม `<link rel="preconnect">` ไปยัง Cloudflare Worker ใน `layout.jsx`
  - รองรับตัวแปร `ONEDRIVE_DRIVE_ID` ใน environment (`onedriveServer.js`) เพื่อตัดคำขอ `/users/.../drive` ตอน Cold Start (~500 ms)
- **แคช Session ใน Middleware และ `/streams/` แบบ Cache-First (`proxy.js`, `logout/route.js`, `streams/[...path]/route.js`):**
  - แคชผลการตรวจ `user_sessions` ในหน่วยความจำ 60 วินาที (และล้างทันทีตอนออกจากระบบ) ลดเวลา `proxy.ts` จาก 250–1,364 ms เหลือ ~4–6 ms และลดจำนวน query ไป Neon DB ลง ~95%
  - ปรับ `/streams/[...path]` ให้ตรวจสอบ `sourceCache` ก่อนเชื่อมต่อ Neon DB ทำให้ redirect ไฟล์ได้ใน `< 1 ms` โดยไม่ยิง DB

### 2. ลดปริมาณ Neon DB Network Transfer (Egress)
- **ข้ามการดึง `source_cache_br` ที่หมดอายุตอน Cold Miss:** ลดข้อมูลที่ส่งออกจาก Neon DB จาก 180–653 KB เหลือเฉพาะ `m3u8_cache_br` (~1–7 KB หรือลดลง ~98%) พร้อมขยายอายุแคช HLS ที่แปลงเสร็จแล้วเป็น 50 นาที
- **ตัดการส่งซับไตเติลซ้ำซ้อน (`watch/[id]/page.jsx`, `api/videos/[id]/route.js`):** เมื่อวิดีโอมีข้อมูล `subtitle_tracks` แล้ว จะไม่ส่ง `subtitle_srt` และ `subtitle_vtt` รุ่นเก่าซ้ำอีก ช่วยลด Neon Egress ฝั่งซับลง ~50%

### 3. ซับไตเติล AI, ภาษาต้นฉบับวิดีโอ และระบบหลายเวอร์ชัน
- **บังคับระบุภาษาต้นฉบับของวิดีโอ (`source_language`):** เพิ่มตัวเลือกภาษาต้นฉบับในขั้นตอนอัปโหลด (Upload Studio) และหน้าแก้ไขวิดีโอ เพื่อส่งให้ Worker ถอดเสียงได้ตรงภาษาจริง ไม่หลุดไปภาษาอื่น
- **อัปเกรด Subtitle Worker เป็น Parallel Gemini 3.8 Flash (`scripts/audio-subtitle-worker.js`, `scripts/gemini-transcribe.js`):** ประมวลผลช่วงเสียงแบบขนาน (ลดเวลาถอดเสียงลงมาก) พร้อมระบบกู้คืนเฉพาะช่วงที่ถอดผิดภาษาด้วย `gemini-3.5-transcribe` และปรับการเว้นวรรคภาษาไทย/CJK ให้สะอาดขึ้น
- **ระบบวิดีโอหลายเวอร์ชัน (Multi-Version Videos):** รองรับการสลับเวอร์ชันวิดีโอภายในเมนูตั้งค่า Player พร้อมพรีเซ็ต `Remove Mosaics` และจัดการเวอร์ชันในหน้า Studio

### 4. Responsive UI/UX และ Benchmark Lab
- **ปรับเลย์เอาต์หน้าจอแท็บเล็ตและ Split-screen (`Navbar.jsx`, `WatchClient.jsx`):**
  - เปลี่ยนช่องค้นหาบน Navbar เป็น Flexbox ไม่ทับซ้อนปุ่มด้านขวาในความกว้าง `768px–1279px` และยุบป้ายชื่อผู้ใช้เป็น Avatar อัตโนมัติเมื่อจอแคบ
  - จัดแนว breakpoint ของ sticky player ให้ตรงกับ Navbar (`md:`), ปรับ AmbientLight ให้ไล่แสงเนียนขึ้น และแสดงรายการวิดีโอแนะนำบนแท็บเล็ตเป็นกริด 2 คอลัมน์
- **ปรับปรุง Benchmark Lab (`/benchmark`):**
  - แสดง `Server-Timing` แยกเวลาฝั่งเซิร์ฟเวอร์และสถานะแคช (`cold-batch`, `memory-hit`, `db-hit`, `X-TubeLock-Cache`), ไม่ดาวน์โหลด chunk แรกซ้ำซ้อนในขั้น MSE Decode และป้องกันหน้าเว็บ crash เมื่อ Neon DB timeout ชั่วคราว

---

## 17 พฤศจิกายน 2026 — คลังวิดีโอ, หน้าแก้ไข, ซับไตเติล AI และ Neon

### คลังวิดีโอและหน้าแก้ไข

- เจ้าของวิดีโอและผู้ดูแลเปิดหน้าแก้ไขจากคลังวิดีโอ หน้ารับชม หรือหน้าคิวได้ตามสิทธิ์
- หน้าแก้ไขรวมข้อมูลวิดีโอ ภาพปก แทร็กซับ ตัวอย่างวิดีโอ และสถานะการแปลงไว้ในที่เดียว
- การ์ดถอดซับใช้ร่วมกับหน้าอัปโหลด และรองรับการสร้างซับใหม่จากเสียงที่เก็บไว้หรือ HLS
- แสดงผลประเมินเรตและล็อกการเปลี่ยนเรตหลังประเมินเสร็จ

### ซับไตเติล AI

- ถอดซับตามภาษาที่พูดก่อน คลิปภาษาไทยได้แทร็กเดียว ส่วนคลิปภาษาต่างประเทศได้แทร็กต้นฉบับและแทร็กแปลไทยแยกกัน
- หากผลถอดเสียงบางช่วงเป็นไทยแต่ช่วงอื่นพบภาษาต่างประเทศ ระบบจะฟังช่วงนั้นใหม่ก่อนรวมแทร็กต้นฉบับ และรับเฉพาะ `original_srt` ในขั้นถอดเสียง
- เมื่อสั่งสร้างซับใหม่ ระบบใช้ `audio.mp3` ที่เก็บใน OneDrive ถ้ายังไม่มี จะสกัดจาก MP4 หรือจาก HLS เมื่อ MP4 ถูกลบ แล้วบันทึกเสียงไว้ก่อนเริ่มถอดซับ

### การอ่านข้อมูลจาก Neon

- Upload Studio ส่งซับและบันทึก worker กลับมาเมื่อข้อมูลเปลี่ยน และตัด `source_cache` ออกจากผล query สถานะ
- Benchmark Lab ให้ PostgreSQL คำนวณขนาดข้อมูลและนับไฟล์ ลดการอ่านข้อมูลแคชทั้งชุดเพื่อทำรายงาน

### แถบเมนูแบบย่อบนเดสก์ท็อป

- จัดลำดับและแบ่งกลุ่มเมนูให้ตรงกับแถบเมนูตัวเต็ม พร้อมใช้สีไฮไลต์เดียวกันในธีมสว่างและมืด
- กระชับระยะห่างระหว่างไอคอนกับชื่อเมนู เพิ่มกรอบโฟกัสสำหรับการใช้คีย์บอร์ด และนำป้ายเวอร์ชันเก่าด้านล่างออก

### งานที่อยู่ระหว่างทดสอบ

- บันทึกแนวทางส่งสถานะงานจาก GitHub Actions ไปยัง Upload Studio และหน้าคิวผ่าน WebSocket ไว้สำหรับการทดลอง

---

## เวอร์ชัน 1.2.5 (Build 1.2.5.20261113 — 13 พฤศจิกายน 2026) — แก้ไขความแม่นยำไทม์ไลน์ซับไตเติล ระบบแปล AI และเสถียรภาพ Worker

### 1. ระบบซับไตเติล AI และการซิงก์ไทม์ไลน์ให้ตรงเสียง (`subtitleUtils.js`, `audio-subtitle-worker.js`, `VideoPlayer.jsx`)
- **ตัวแยกคิว SRT/VTT แบบทนทานต่อรูปแบบเพี้ยน (`src/lib/subtitleUtils.js`):**
  - รองรับไทม์โค้ดที่ AI ย่อหลักวินาทีหรือคั่นมิลลิวินาทีด้วยโคลอน (`00:54:0,500`, `01:01:200`), ซ่อมไทม์โค้ดหรือลูกศรที่ถูกตัดขึ้นบรรทัดใหม่ (`--\n>`, `00:05:\n0,910`), และแตกคิวที่ถูกยุบต่อเป็นแถวเดียวกลับมาเป็นคิวอิสระพร้อมตัดเลขลำดับคิว/ค่าจัดตำแหน่ง WebVTT ส่วนเกิน
- **ซิงก์ไทม์ไลน์เสียงและวิดีโออย่างแม่นยำ (`alignChunkCuesToWindow` & `normalizeSubtitleTimeline`):**
  - แยกไฟล์เสียงต้นทางด้วย `-af aresample=async=1:first_pts=0` พร้อมสกัด PCM `.wav` สำหรับตัดช่วงเสียงแบบ sample-exact ลดอาการเวลาคลาดเคลื่อนสะสมในคลิปยาว
  - ตรวจจับและจัดตำแหน่งไทม์โค้ดของแต่ละช่วงอัตโนมัติ (ป้องกันการบวก offset ซ้ำหรือหลุดช่วง), ปรับความยาวประโยคที่ยืดค้างผิดปกติ, ลบรอยต่อซ้ำซ้อน, และจัดเรียงคิวไม่ให้เวลาทับซ้อนกันก่อนบันทึกเป็น `.SRT` และ `.VTT`
  - อัปเดต `parseSubtitleCues` และ `findActiveSubtitleCue` (`playerUtils.js`) บนตัวเล่นวิดีโอ `VideoPlayer.jsx` ให้ค้นหาคิวล่าสุดตาม `currentTime` แบบ Binary Search เพื่อไม่ให้คิวเก่าค้างทับคำพูดใหม่
- **แปลภาษาไทยแบบล็อกรหัส `id` 1-ต่อ-1 (`subtitlePrompts.js` & `translateCuesToThaiWithGemini`):**
  - ปรับขั้นที่ 2 จากการให้ AI เขียน SRT ซ้ำทั้งไฟล์เป็นการแปล JSON `{ "id", "text" }` ชุดละ `65` ประโยค โดยล็อกเวลาจากขั้นที่ 1 100% พร้อมแบ่งครึ่งส่งซ้ำอัตโนมัติเมื่อได้คำแปลไม่ครบ และกำชับขั้นที่ 1 ไม่ให้แปลคำพูดภาษาต่างประเทศเป็นภาษาไทยปนในแทร็กต้นฉบับ
- **ป้องกันอาการค้างนานระหว่างสลับโมเดล AI (`callGeminiWithFallback` & `buildRequestBodyForModel`):**
  - ปิดโหมดคิดลึก (`thinkingBudget: 0` / `thinkingLevel: 'minimal'`) บนโมเดลสำรองตระกูล Gemini 2.5 และ Gemini 3 เพื่อลดเวลาตอบกลับจากหลายนาทีเหลือหลักสิบวินาที พร้อมลด Timeout ต่อคำขอลงเหลือ `95s` (ไม่รอซ้ำซ้อน) และส่ง Heartbeat Log สถานะขึ้น DB/Console ทุก `18s` ระหว่างรอผล

### 2. ความเสถียรของ Worker แปลงสตรีม HLS, หน้าต่างแจ้งเตือนสื่อ และระบบ AI จัดเรตเนื้อหา
- **แสดงภาพปกและชื่อช่องบนแถบแจ้งเตือนเล่นสื่อ (`VideoPlayer.jsx` & `playerUtils.js`):** เชื่อมต่อ Media Session API (`MediaMetadata`, `playbackState`, `setPositionState` และปุ่มควบคุม `play`/`pause`/`seekbackward`/`seekforward`/`seekto`) ให้แถบแจ้งเตือนบน Android/เดสก์ท็อปและหูฟังบลูทูธแสดงภาพ Thumbnail ของวิดีโอ (ผ่าน `/api/og/*.jpg` ที่ไม่มีปัญหารีไดเรกต์/Content-Disposition พร้อมปิดบังเป็นไอคอนแอปสำหรับวิดีโอ 18+ ที่ซ่อนภาพปก), ชื่อคลิปสะอาด และชื่อช่องแทนชื่อแท็บกับโลโก้เว็บ
- **จัดตำแหน่งซับให้อยู่ในกรอบภาพจริงและปรับระยะบรรทัด (`computeSubtitleBoxLayout` & `computeSubtitleStyles`):** คำนวณพื้นที่ภาพวิดีโอจริงผ่าน `ResizeObserver` เพื่อยกซับขึ้นมาอยู่ในกรอบภาพบนมือถือจอยาว (20:9) หรือวิดีโอที่ติดขอบดำด้านบน-ล่าง และรวมซับ 2 บรรทัดให้อยู่ในกล่องโค้งมนเดียวกันด้วย `lineHeight: 1.44` เพื่อลดช่องว่างห่างผิดส่วนระหว่างบรรทัด
- **จำกัดการแสดงภาพปกเนื้อหา 18+ เฉพาะผู้ที่เข้าสู่ระบบ (`SessionContext`, `VideoCard.jsx`, `PlayerEndScreen.jsx`, `/api/videos/[id]/poster`):** ซ่อนปุ่ม `"แสดงภาพปก"` และปิดสวิตช์ตั้งค่าภาพปก 18+ เมื่อยังไม่เข้าสู่ระบบ พร้อมตรวจสิทธิ์ `getSessionUserId()` ที่ฝั่งเซิร์ฟเวอร์ (`/api/videos/[id]/poster` และ `?previews=1` บน `/api/videos/[id]/source`)
- **แก้ไข `ReferenceError: vidNum is not defined` (`scripts/transcode-worker.js`):** ประกาศ `vidNum` ที่ขอบเขตระดับโมดูลพร้อมรักษาสถานะความคืบหน้าแบบเดินหน้าอย่างต่อเนื่องระหว่างการแปลง HLS
- **ปรับปรุงหน้าพรีวิวจัดเรตและความเสถียรโควตา AI (`StepRatingVision.jsx` & `scripts/sprite-rating-worker.js`):** ปรับการแสดงผลภาพตาราง 5x5 ของคลิปแนวตั้งให้เต็มกรอบ ปรับปรุงการตัดคำภาษาไทยบนหน้า UI และจัดลำดับความสำคัญโมเดล Gemini รุ่นโควตา 500 RPD ก่อนสลับใช้โมเดลสำรอง

---

## เวอร์ชัน 1.2.4 (Build 1.2.4.20261111 — 11 พฤศจิกายน 2026) — สิทธิ์การจัดการวิดีโอและความเสถียรของคิวอัปโหลด

### บัญชีและสิทธิ์การเข้าถึง

- เจ้าของวิดีโอและผู้ดูแลจัดการวิดีโอและงานอัปโหลดที่ตนมีสิทธิ์ได้ การซิงก์คลัง OneDrive การแก้ค่าตั้งส่วนกลาง และ API อัปโหลด HLS รุ่นเดิมต้องใช้บัญชีผู้ดูแล
- เพิ่มการตรวจคำขอเข้าสู่ระบบ Google และ LINE และจำกัดการส่งต่อหลังเข้าสู่ระบบให้อยู่บนเว็บไซต์เดียวกัน
- หน้ารับชมและ API สาธารณะกรองวิดีโอที่ยังไม่พร้อมเผยแพร่ และตัดอีเมลผู้ลงออกจากฟีดและข้อมูลวิดีโอสาธารณะ

### อัปโหลดและประมวลผล

- ป้องกันคำขอพร้อมกันเริ่มงานแปลงวิดีโอซ้ำ และแสดงสถานะล้มเหลวเมื่อส่งงานหลักไป GitHub Actions ไม่สำเร็จ
- ตรวจลำดับและขนาดรวมของไฟล์ HLS แบบแบ่งชิ้นก่อนระบุว่าอัปโหลดครบ
- หน้าตั้งค่าแสดงข้อผิดพลาดเมื่อเซิร์ฟเวอร์ปฏิเสธการบันทึกค่าตั้งส่วนกลาง

### สำหรับผู้ดูแลระบบ

ตั้งค่า `TUBELOCK_ADMIN_USER_IDS` ใน environment ของ deployment โดยใช้ `users.id` จาก Neon คั่นด้วยเครื่องหมายจุลภาค งานที่ต้องใช้สิทธิ์ผู้ดูแลจะตอบ `403` เมื่อยังไม่ได้กำหนดค่า

---

## เวอร์ชัน 1.2.3 (Build 1.2.3.20261110 — 10 พฤศจิกายน 2026) — Dual-Track AI Subtitle Translation, Specific Dialect Identification & 18+ Mature Thumbnail Blur Filter

แพตช์อัปเดตระบบถอดเสียงและแปลซับไตเติลภาษาต่างประเทศแบบ 2 แทร็กอัตโนมัติ (ภาษาไทย + ภาษาต้นฉบับระบุสำเนียงเฉพาะเจาะจง), ตัวสลับแทร็กซับไตเติลบน Player, ระบบเบลอภาพปกวิดีโอ 18+ / เนื้อหาเฉพาะผู้ใหญ่บนทุกหน้าฟีดพร้อมตัวเลือกปลดล็อกในหน้าตั้งค่า, การป้องกันข้อผิดพลาด Safety Filter ของ Gemini และระบบล็อกปุ่มป้องกันการส่งซ้ำขึ้น GitHub Actions

### 1. ระบบถอดเสียงและแปลซับไตเติล AI สองภาษา (Dual-Track Subtitles & Dialect Identification)
- **การระบุภาษาต้นฉบับและสำเนียงอย่างเจาะจง (`scripts/audio-subtitle-worker.js`):** ปรับคำสั่ง Gemini AI ให้วิเคราะห์เสียงพูดหลักอย่างละเอียด หากเป็นภาษาจีนจะระบุชัดเจน เช่น `จีนกลาง (ตัวย่อ)`, `จีนกลาง (ตัวเต็ม)`, `จีนกวางตุ้ง`, `จีนไต้หวัน` รวมถึงภาษาอื่นๆ เช่น `ญี่ปุ่น`, `อังกฤษ`, `เกาหลี`, `เวียดนาม`
- **สร้างคำบรรยาย 2 แทร็กพร้อมกัน (Synchronized Dual Tracks):**
  - **แทร็กที่ 1 — `ไทย (แปลอัตโนมัติ)`:** แปลบทสนทนาเป็นภาษาไทยอย่างเป็นธรรมชาติ สละสลวย ถูกต้องตามอารมณ์และบริบท
  - **แทร็กที่ 2 — `[ภาษาต้นฉบับ] (สร้างอัตโนมัติ)`:** ถอดเสียงภาษาต้นฉบับที่พูดจริงในวิดีโออย่างแม่นยำ
  - ทั้งสองแทร็กใช้ไทม์โค้ดเดียวกันตรงเป๊ะ ช่วยให้ผู้ชมสลับแทร็กไปมาบน Player ได้อย่างราบรื่น
  - หากเสียงต้นฉบับเป็นภาษาไทยอยู่แล้ว ระบบจะสร้างแทร็กเดียวคือ `ไทย (สร้างอัตโนมัติ)`
- **จัดเก็บโครงสร้าง Multi-Track ลงฐานข้อมูล (`videos.subtitle_tracks JSONB`):** เพิ่มคอลัมน์ `subtitle_tracks` ใน Neon DB เก็บแทร็กคำบรรยายทั้งหมด พร้อมบันทึกไฟล์ขึ้น OneDrive (`subtitles.srt`, `subtitles.vtt`, `subtitles_original.srt`, `subtitles_original.vtt`)
- **เมนูสลับภาษาซับไตเติลบน Player (`PlayerSettingsModal.jsx` & `VideoPlayer.jsx`):** รองรับการแสดงรายการแทร็กคำบรรยายที่มีทั้งหมดแบบไดนามิก ทั้งในโหมด Mobile Bottom Sheet และ Desktop เมนู ให้ผู้ใช้เลือกสลับระหว่าง `ปิด`, `ไทย (แปลอัตโนมัติ)` และ `[ภาษาต้นฉบับ] (สร้างอัตโนมัติ)` ได้ทันที

### 2. ระบบเบลอภาพปก 18+ / เนื้อหาเฉพาะผู้ใหญ่ & การตั้งค่าความปลอดภัย (Mature Thumbnail Blur)
- **เบลอภาพปกวิดีโอเรต 18+ และ Mature อัตโนมัติ (`VideoCard.jsx`):** วิดีโอที่มีเรตติ้ง `18+`, `mature`, `restricted` หรือหมวดหมู่ `adult` จะถูกเบลอภาพปกแบบนุ่มนวล (`blur-2xl`) บนทุกหน้าฟีด (หน้าแรก, แนะนำ, ค้นหา) เพื่อความปลอดภัยและความเป็นส่วนตัว
- **ป้ายเตือน 🔞 และตัวเลือกเปิดดูภาพชั่วคราว:** แสดง Overlay แจ้งเตือนเนื้อหา 18+ บนภาพปก พร้อมปุ่ม `แตะเพื่อแสดงภาพปก` เพื่อให้ผู้ใช้สามารถคลิกดูภาพปกเป็นรายคลิปได้ทันทีโดยไม่ต้องเปลี่ยนการตั้งค่าหลัก
- **สวิตช์เปิด/ปิดในหน้าตั้งค่า (`/settings?general`):** เพิ่มหัวข้อ **"ความปลอดภัยและการควบคุมเนื้อหา (Content Safety & Age Verification)"** พร้อมสวิตช์ **"แสดงภาพปกเนื้อหา 18+ และหมวดผู้ใหญ่ (Adult Content Display)"** บันทึกค่าลง `localStorage` และตาราง `app_settings` บน Neon DB ทันที

### 3. การดักจับความปลอดภัยของ Gemini & ระบบป้องกันการกดปุ่มซ้ำ
- **Safety Filter Fallback Interception (`scripts/sprite-rating-worker.js`):** หาก Gemini AI บล็อกการวิเคราะห์ภาพด้วยเหตุผล `SAFETY` หรือเนื้อหาทางเพศ (`HARM_CATEGORY_SEXUALLY_EXPLICIT`), ระบบจะตีความเป็นเรต `mature` (เนื้อหาจำกัดเฉพาะผู้ใหญ่) ทันที เพื่อป้องกันไม่ให้คลิปที่มีเนื้อหาทางเพศหลุดรอดไปเป็นเรต "ทั่วไป (All Ages)"
- **Synchronous Ref Locks & Button Debounce:** ล็อกการกดปุ่มสั่ง Action ซ้ำๆ พร้อมแสดง Spinner หมุน และป้องกันไม่ให้ส่ง Action ซ้ำไปยัง GitHub Actions หากมีงานค้างอยู่ไม่เกิน 45–60 วินาที
- **ปุ่มยกเลิกการอัปโหลด:** เพิ่มปุ่มยกเลิกข้ามหน้าอัปโหลด สามารถหยุดกระบวนการและลบไฟล์ออกจากระบบได้ทุกขั้นตอน

### 4. แก้ไขข้อผิดพลาดการรับชมวิดีโอ (Watch 404 Fix & Undefined Slug Sanitization)
- **แก้ไขปัญหาเปิดดูวิดีโอแล้วติดหน้า 404 (Watch SSR Schema Resilience):** ปรับปรุง `getVideoById` และ `relatedRows` ใน `src/app/watch/[id]/page.jsx` ให้มี Fallback Query (`SELECT v.*`) แบบอัตโนมัติ ป้องกันไม่ให้เกิดหน้า 404 เมื่อตารางฐานข้อมูลเกิดความไม่สอดคล้องของ Schema พร้อมรัน Migration คอลัมน์ `subtitle_tracks` และ `content_rating` บน Neon DB เรียบร้อย ทุกวิดีโอสามารถเปิดรับชมและเล่นได้ทันที
- **แก้ไขบั๊ก Base62 Alphabet ตกหล่นอักษร 'r' ที่ดัชนี 61 (`src/lib/videoUtils.js`):** ตรวจพบต้นตอที่แท้จริงของคำว่า `undefined` ในรหัสวิดีโอ เกิดจากชุดตัวอักษร `B62_ALPHABET` มีเพียง 61 ตัวอักษร (ขาดตัว `'r'`) เมื่อตัวเลขวิดีโอถูกแฮชจนเหลือเศษ `61` จะเกิด `undefined` เช่น วิดีโอ ID 826 กลายเป็น `v_vXJfHtundefined` ได้ทำการเติม `'r'` ให้ครบ 62 ตัวอักษรสมบูรณ์ 100% พร้อมระบบ Auto-Healing ใน `decodeVideoSlug` และการ Redirect อัตโนมัติไปยัง URL ที่ถูกต้อง (`/watch/v_vXJfHtr`) สามารถรับชมได้ทันทีโดยไม่ติด 404
- **ป้องกันและทำความสะอาดรหัสวิดีโอ (Undefined Slug Sanitization):** ปรับปรุง `VideoCard.jsx`, `ResultsClient.jsx`, `HistoryClient.jsx`, `WatchClient.jsx`, `StepPublish.jsx`, `PlayerStatsModal.jsx` และ `src/proxy.js` ให้ตรวจสอบความถูกต้องของ ID/Slug และหากมีการเข้าเส้นทาง `/watch/undefined` หรือ `/watch/null` จะถูก Redirect กลับหน้าแรกทันที ไม่ติดหน้า 404

### 5. ปรับปรุง UI แผงการตั้งค่า & ความคมชัดของปุ่มเปิด/ปิดคำบรรยาย (Settings Menu Spacing & CC Visibility)
- **ปรับปรุงความคมชัดของปุ่ม CC ไม่ให้จางมัว (`PlayerBottomBar.jsx` & `CcSubtitleIcon.jsx`):**
  - แก้ไขสีของปุ่ม CC ขณะปิดคำบรรยาย จากเดิมที่ใช้สีโปร่งแสงจางมาก (`text-zinc-400/50`) ให้เป็นสีสว่างคมชัด (`text-zinc-100` / `text-zinc-200`) มองเห็นได้ชัดเจนบนทุกพื้นผิววิดีโอทันทีโดยไม่ต้องนำเมาส์ไป Hover
  - เพิ่มแถบขีดสีส้ม (`#FF7A00`) ด้านล่างปุ่ม CC เมื่อเปิดใช้งานคำบรรยาย เหมือนมาตรฐาน YouTube
  - ปรับความหนาของเส้นไอคอนเป็น `strokeWidth="2.2"` เพื่อความคมชัดเป็นพิเศษ
  - ปรับรูปทรงปุ่ม CC ให้เป็นสี่เหลี่ยมโค้งมน (`rounded-xl`) เข้าชุดกับปุ่มการตั้งค่า (Settings), หน้าต่างลอย (PiP) และปุ่มเต็มจอ (Fullscreen)
- **ขยายความกว้างและแก้ปัญหาเมนูการตั้งค่าแออัด (`PlayerSettingsModal.jsx`):**
  - ขยายความกว้างของหน้าต่างป๊อปอัปบน Desktop เป็น `w-[330px] sm:w-[350px]` พร้อมเพิ่มช่องว่าง `gap-4` และระยะขอบ `px-5 py-3.5`
  - ป้องกันข้อความหัวข้อและค่าตัวเลือก (เช่น `คุณภาพ` กับ `อัตโนมัติ (2160p)`) ชิดติดกัน โดยเว้นระยะห่างหายใจอย่างสมดุล สวยงาม ไม่แออัด
  - ปรับชื่อหัวข้อในเมนูจาก `คำบรรยาย (CC)` ให้เหลือเพียง `คำบรรยาย` สั้นกระชับ และปรับไอคอนในเมนูให้เป็นโครงร่าง (Outlined) สม่ำเสมอทุกแถว

### 6. แก้ไขปัญหาคำบรรยายหลายบรรทัดและการซ้อนทับของส่วนควบคุม (Subtitle Line Spacing, Vertical Positioning & Player Overlay Fix)
- **แก้ไขปัญหากล่องข้อความคำบรรยายซ้อนทับกัน (Subtitle Line Overlap Fix — `playerUtils.js`):**
  - แก้ไขปัญหาขอบกล่องข้อความคำบรรยายชนหรือเกยทับกันเมื่อข้อความยาวจนตัดขึ้นบรรทัดใหม่ อันเกิดจากระยะเบียด Padding แนวตั้งที่มากเกินไป (`0.32em`) ชนกับระยะบรรทัด
  - ปรับค่า `lineHeight` จาก `1.75` เป็น `1.85` และลด Padding แนวตั้งลงเหลือ `0.12em 0.45em` (ความหนาแนวตั้งเพียง ~2.4px และแนวนอน ~9px) ทำให้กล่องพื้นหลังดำโปร่งแสงโอบรัดตัวหนังสือพอดี โดยไม่ชนหรือเบียดกับสระบน-ล่างและวรรณยุกต์ภาษาไทย
  - ปรับความโค้งมนของขอบกล่องเป็น `borderRadius: 4px` ให้โค้งเนียนตาตามมาตรฐาน YouTube
- **รองรับการแยกบรรทัดคำบรรยายอิสระ (`VideoPlayer.jsx`):**
  - ปรับปรุงคอมโพเนนต์แสดงคำบรรยายให้รองรับข้อความที่มีการขึ้นบรรทัดใหม่ (`\n`) โดยแยกแต่ละบรรทัดลงใน `<span>` อิสระภายใต้โครงสร้าง `flex flex-col items-center gap-1.5` ทำให้แต่ละบรรทัดมีกล่องพื้นหลังของตัวเองและมีช่องว่างคั่น 6px อย่างเป็นระเบียบ สวยงาม และไม่มีทางซ้อนทับกัน
- **ปรับระดับความสูงของคำบรรยายไม่ให้ลอยบังใบหน้า/กึ่งกลางจอ (`VideoPlayer.jsx`):**
  - ปรับตำแหน่งแนวตั้งของคำบรรยายขณะที่แถบควบคุมแสดงอยู่ จากเดิมที่ถูกดันขึ้นสูงผิดปกติถึง `bottom-20` (80px ซึ่งลอยขึ้นไปถึงกลางตัว/ใบหน้าตัวละครในวิดีโอ) ให้ลดลงมาอยู่ที่ `bottom-13 sm:bottom-14` (52–56px) ซึ่งลอยอยู่เหนือเส้นแถบเวลาสีส้มและปุ่มควบคุมเพียง 4–8px พอดี ไม่บดบังตัวละครในคลิป
  - เมื่อแถบควบคุมซ่อนตัวขณะกำลังเล่น จะเลื่อนระดับลงมาอย่างนุ่มนวลอยู่ที่ `bottom-3 sm:bottom-4` (12–16px) ชิดขอบล่างของหน้าจอ
- **แก้ไขปัญหาชื่อคลิปวิดีโอเลื่อนทะลุขึ้นมาซ้อนใต้แถบควบคุม (Sticky Header Bleed-Through Fix):**
  - แก้ไขคลาสของ `playerWrapperRef` ใน `WatchClient.jsx` โดยลบ `md:bg-transparent` ออก และกำหนดให้พื้นหลังเป็นสีดำทึบ `bg-black` ตลอดเวลาที่อยู่ในโหมด Sticky (`< lg`) ป้องกันไม่ให้ชื่อคลิปหรือข้อมูลด้านล่างเลื่อนทะลุผ่านขึ้นมาซ้อนหลังแถบควบคุม
  - กำหนดพื้นหลังของ Video Player Canvas ใน `VideoPlayer.jsx` ให้เป็นสีดำทึบ `bg-black` เพื่อป้องกันแสงหรือข้อความด้านหลังลอดเข้ามา
  - เพิ่มความทึบของแถบไล่เฉดสีดำด้านล่าง (`PlayerBottomBar.jsx`) เป็น `from-black/85 via-black/40` เพื่อให้ปุ่มควบคุมและแถบเลื่อนเวลาคมชัดโดดเด่น อ่านง่าย และป้องกันภาพพื้นหลังรบกวน 100%

### 7. แก้ไขข้อผิดพลาดการดึงข้อมูลเรตติ้ง 18+ และแคชของ Feed (18+ Content Rating & Realtime Cache Synchronization)
- **บังคับส่งข้อมูล `content_rating` บนทุก API ฟีด (`/api/videos` & `/api/history`):**
  - แก้ไขปัญหาฝั่งไคลเอนต์ไม่ได้รับฟิลด์ `content_rating` ทำให้ฟังก์ชัน `isMatureVideo` ตีความเป็น `false` เสมอ และไม่ทำการเบลอภาพปกแม้จะสั่งปิดการแสดงผลภาพ 18+ ในหน้าตั้งค่าแล้วก็ตาม
  - เพิ่ม `v.content_rating` ลงใน SQL Query ของ `/api/history` ทั้งโหมดค้นหาและโหมดปกติ เพื่อให้ภาพปกในหน้าประวัติการรับชมเบลอตามการตั้งค่าความปลอดภัยอย่างถูกต้อง
  - กำหนด Header `Cache-Control: no-cache, no-store, max-age=0, must-revalidate` ให้กับ `/api/videos` ป้องกันเบราว์เซอร์นำผลลัพธ์เก่าที่ไม่มีเรตติ้งมาแสดง
  - เพิ่มตัวเลือก `{ cache: 'no-store' }` ให้กับการเรียก `fetch('/api/videos')` ใน `src/app/page.jsx` และ `src/app/results/ResultsClient.jsx` เพื่อให้หน้าแรกและหน้าผลการค้นหาได้รับข้อมูลเรตติ้งล่าสุดจากเซิร์ฟเวอร์แบบเรียลไทม์เสมอ ไม่ค้างแคชในเบราว์เซอร์

---

## เวอร์ชัน 1.2.2 (Build 1.2.2.20261109 — 9 พฤศจิกายน 2026) — Fast Cold-Start Playback, 3-Workflow GitHub Actions Studio, YouTube-Style Subtitle (CC) Settings & Uniform HLS Audio

แพตช์อัปเดตยกระดับความเร็วในการเปิดดูวิดีโอครั้งแรก (Cold-Start), แยกสถาปัตยกรรม GitHub Actions ออกเป็น 3 ระบบอิสระ, ระบบตั้งค่าคำบรรยาย (Subtitle / CC Settings) แบบ YouTube ครบวงจรพร้อมบันทึกผูกกับบัญชีผู้ใช้ในตาราง `users`, อัปโหลดขึ้น OneDrive ทันทีเมื่อเลือกไฟล์พร้อมปุ่มยกเลิก และล็อกคุณภาพเสียง HLS ให้เท่ากันทุกความละเอียด

### ระบบคำบรรยาย (CC) & หน้าตั้งค่ารูปแบบซับไตเติลแบบ YouTube ครบวงจร
- **Direct Database Subtitle Engine (`parseSubtitleCues`):** รองรับการอ่านและแปลงซับไตเติลทั้งรูปแบบ `.srt` และ `.vtt` จากฐานข้อมูล (`subtitle_srt` / `subtitle_vtt`) โดยตรง รวมถึงกรณีที่ข้อความในฐานข้อมูลถูกยุบรวมเป็นบรรทัดเดียว (Single-line collapsed timestamps) พร้อมแสดงผลซิงค์ตามเวลาวิดีโอจริงและคีย์ลัดปุ่ม `C`
- **ปุ่มไอคอน CC มาตรฐาน YouTube 2 สถานะ (`CcSubtitleIcon.jsx`):** แสดงไอคอนกรอบสี่เหลี่ยมโปร่งเส้นประ 2 บรรทัดเมื่อปิดซับไตเติล และเปลี่ยนเป็นไอคอนสี่เหลี่ยมทึบสีขาวเจาะร่องเส้นประ (`fillRule="evenodd"`) พร้อมแถบขีดสีส้มด้านล่างเมื่อเปิดใช้งานคำบรรยาย
- **เมนูตั้งค่าคำบรรยายและหน้า `< ตัวเลือก` ปรับแต่งซับไตเติลครบ 9 หมวด (`PlayerSettingsModal.jsx`):**
  - **ชุดแบบอักษร (Font Family):** เพิ่มฟอนต์ระบบ **`Graphik Thai Loop (ฟอนต์ระบบ)`** เป็นค่าเริ่มต้น พร้อมตัวเลือกมาตรฐาน YouTube ครบชุด (`Sans-Serif แบบความกว้างคงที่`, `Sans-Serif แบบปรับไปตามเนื้อที่ที่มี`, `Serif แบบความกว้างคงที่`, `Serif แบบปรับไปตามเนื้อที่ที่มี`, `ตัวเขียนแบบเป็นกันเอง`, `ตัวเขียนติดกัน`, `ตัวพิมพ์เล็กขนาดเท่ากัน`)
  - **สีแบบอักษร, สีพื้นหลัง และสีหน้าต่าง:** เลือกปรับได้ 8 เฉดสี (สีขาว, สีเหลือง, สีเขียว, สีฟ้า, สีน้ำเงิน, สีม่วงแดง, สีแดง, สีดำ)
  - **ขนาดตัวอักษร & ความสูงกรอบพื้นหลัง:** ปรับขนาดได้ตั้งแต่ `50%`, `75%`, `100%`, `150%`, `200%`, `300%` ถึง `400%` พร้อมปรับความสูง (`padding: 0.32em 0.55em`, `lineHeight: 1.75`) ให้รองรับสระและวรรณยุกต์ภาษาไทยได้สวยงามไม่ชิดขอบ
  - **ความทึบแสง & รูปแบบขอบตัวอักษร:** ปรับความทึบแสงของพื้นหลัง หน้าต่าง และตัวอักษร (`0%` – `100%`) รวมถึงรูปแบบขอบตัวอักษร (`ไม่มี`, `เงาตกกระทบ`, `นูน`, `บุ๋ม`, `ขอบเส้น`) และปุ่ม `รีเซ็ต` คืนค่าเริ่มต้นพร้อมแสดงผลตัวอย่างแบบ Live Preview ทันทีขณะปรับแต่ง
- **บันทึกการตั้งค่าซับไตเติลรายบุคคลลงตาราง `users` (`/api/user/subtitle-settings`):** เพิ่มคอลัมน์ `subtitle_settings (JSONB)` ในตาราง `users` บนฐานข้อมูล Neon DB เพื่อจดจำรูปแบบฟอนต์ สี ขนาด และสถานะเปิด/ปิดซับไตเติลแยกตามบัญชีผู้ใช้งานแต่ละคนอย่างถาวร

### การเร่งความเร็วการเปิดดูวิดีโอ (Fast Cold-Start & Zero-Roundtrip HLS)
- **แก้ไขพารามิเตอร์ Microsoft Graph API (`select` vs `$select`):** แก้ไขบั๊กใน `src/lib/videoSourceService.js` จากการใช้ `&$select=name,@microsoft.graph.downloadUrl` (ซึ่งทำให้ Graph API ตัด `@microsoft.graph.downloadUrl` ทิ้งและต้องดึงข้อมูลซ้ำใหม่ทั้งหมด) เป็น `&select=id,name,@microsoft.graph.downloadUrl` ลดเวลาโหลดโฟลเดอร์ OneDrive ครั้งแรกจาก **15.7 วินาที (3.55 MB)** เหลือเพียง **~2.2 วินาที (1.2 MB)**
- **Server-Side `.m3u8` Content Preloading:** ดึงและแคชเนื้อหาไฟล์ `.m3u8` ทุกความละเอียดพร้อมกันตั้งแต่ฝั่งเซิร์ฟเวอร์ (`item.content`) และส่งต่อให้เบราว์เซอร์สร้าง Blob URL ได้ทันที (0ms) โดยไม่ต้องยิง HTTP Request เพิ่มไปยัง OneDrive อีก 6–8 รอบ
- **ลดขนาด JSON Payload ของ `/api/videos/[id]/source` ลง 50%:** ตัดฟิลด์ `source_cache` ซ้ำซ้อนออกจาก `resultData.video` ลดขนาดข้อมูลจาก 2.36 MB เหลือ 1.26 MB
- **SSR + Hover + Feed Pre-warming:** เพิ่มระบบเตรียมแคชล่วงหน้าทั้งตอนโหลดหน้าฟีด (`after()`), ตอนชี้เมาส์หรือแตะการ์ดวิดีโอ (`onMouseEnter` / `onTouchStart`), และระหว่างเรนเดอร์หน้า Watch บนเซิร์ฟเวอร์ ทำให้การเปิดดูวิดีโอตอบสนองในระดับ **23–58 มิลลิวินาที**

### สถาปัตยกรรม 3 GitHub Actions แยกอิสระ & ระบบ AI ผ่าน `.env`
- **Action ตัวที่ 1 — ถอดไฟล์เสียง & สร้างซับไตเติลด้วย AI (`extract-audio-subtitles.yml`):** ดึงวิดีโอจาก OneDrive มาสกัดแทร็กเสียงด้วย FFmpeg แล้วส่งให้โมเดล Gemini AI ถอดเสียงเป็นไฟล์ `.srt` และ `.vtt` อัปโหลดเก็บเข้า OneDrive และบันทึกลงฐานข้อมูล Neon DB
- **Action ตัวที่ 2 — Detailed Sprite Sheet Grid (5x5 • 25 เฟรม) & AI ตรวจเรตเนื้อหา (`sprite-content-rating.yml`):** สร้างตารางภาพ Sprite Sheet 25 เฟรมความละเอียดสูงพร้อม Timestamp ครอบคลุมทั้งวิดีโอ ส่งให้ Gemini Vision AI ประเมินความปลอดภัยและตรวจสอบเปรียบเทียบกับเรตเนื้อหาที่ผู้ใช้เลือก (`VERIFIED_MATCH` / `MISMATCH_WARNING`) หรือให้ AI เลือกเรตเนื้อหาให้อัตโนมัติ (`AI AUTO`)
- **Action ตัวที่ 3 — หั่น HLS Multi-bitrate คุณภาพเสียงเดียวกันทุกความชัด (`transcode.yml`):** ปรับการเข้ารหัสเสียงของทุกความละเอียด (`144p` ถึง `4K`) ให้ใช้สเปกเสียงเดียวกันทั้งหมดคือ **AAC 192kbps, 48kHz, Stereo (`-c:a aac -b:a 192k -ar 48000 -ac 2`)** แปลงเฉพาะความละเอียดภาพ เพื่อป้องกันปัญหาเสียงดรอปหรือสะดุดเมื่อสลับความชัดระหว่างรับชม
- **ตั้งค่า AI Key และชื่อรุ่นโมเดลผ่าน `.env` (`GEMINI_API_KEY` & `GEMINI_MODEL_NAME`):** รองรับการกำหนดคีย์และรุ่นโมเดล AI (เช่น `GEMINI_MODEL_NAME=gemini-3.5-flesh-lite`) จากไฟล์ `.env` โดยตรง ไม่ต้องกรอก API Key ในหน้าเว็บ

### ระบบอัปโหลดขึ้น OneDrive ทันทีเมื่อเลือกไฟล์ & ปุ่มยกเลิกการอัปโหลด
- **Immediate OneDrive Background Upload:** ทันทีที่เลือกไฟล์วิดีโอในหน้า `/upload` ระบบจะเริ่มอัปโหลดไฟล์ต้นฉบับขึ้น OneDrive (`/raw/`) ทันทีโดยอัตโนมัติ เพื่อให้ GitHub Actions สามารถดึงไฟล์ไปประมวลผลได้ทันที
- **ปุ่มยกเลิกการอัปโหลดและลบไฟล์จาก OneDrive (`handleCancelUpload`):** เพิ่มปุ่มยกเลิกการอัปโหลดที่สามารถหยุดการส่งไฟล์ (`XHR abort`), ยกเลิก Upload Session ของ Microsoft Graph และลบไฟล์ต้นฉบับรวมถึงข้อมูลออกจาก OneDrive และฐานข้อมูลได้ทันทีหากเลือกไฟล์ผิด

---

## เวอร์ชัน 1.2.1 (Build 1.2.1.20261022 — 22 ตุลาคม 2026) — Open Graph, Social Preview & Documentation

แพตช์อัปเดตปรับปรุงการแชร์ลิงก์โซเชียลมีเดีย ระบบศูนย์เอกสาร และการแสดงผลข้อมูลสถานะระบบ

### การแก้ไขระบบ Open Graph & Social Preview Cards
- **แก้ไข Proxy Crawler Bypass:** ปรับปรุง `src/proxy.js` ไม่ให้ Redirect Web Crawlers และ Social Bots (Facebook, Twitterbot, Discordbot, Googlebot ฯลฯ) ไปหน้า `/login` เมื่อเข้าถึงเส้นทาง `/watch/...`, `/images/...` และ `/api/og/...`
- **Dynamic Video Metadata & Image Optimization:** ปรับปรุง `generateMetadata` ในหน้า Watch ตัดความยาว Title ไม่เกิน 58 ตัวอักษรตามมาตรฐาน Google SERP และ Social Cards, บีบอัด `description` ให้กระชับ, และระบุ Canonical URL ชัดเจน
- **Dedicated 1200x630 OG Image Endpoint (/api/og/[id]):** พัฒนาระบบตัดย่อและปรับขนาดภาพโปสเตอร์เป็น 1200x630px JPEG ขนาด ~35 KB ผ่าน Sharp และ In-Memory Cache ความเร็วสูง แก้ไขปัญหารูปขนาด 4K และปัญหา WhatsApp บล็อกภาพขนาดเกิน 500 KB
- **Twitter Site & Creator Tags:** ระบุ `twitter:site` และ `twitter:creator` (`@tubelock`) ครบถ้วนตามมาตรฐาน Twitter Cards
- **ลดขนาด HTML Payload หน้ารับชม:** ปรับแต่ง Query รายการวิดีโอที่เกี่ยวข้องไม่ดึงฟิลด์ Description ขนาดใหญ่ และตัดการแนบ Data URI ในเซิร์ฟเวอร์เรนเดอร์ ช่วยลดขนาด HTML จาก ~408 KB เหลือต่ำกว่า 150 KB เพิ่มความเร็วในการประมวลผลบนมือถือและการดาวน์โหลดของบ็อตค้นหา

### ระบบศูนย์เอกสารไดนามิก & หน้ารวมประวัติการอัปเดต (/tubelock/*)
- **เพิ่มหน้าบันทึกการอัปเดต (Patch Notes):** เพิ่มหน้าเอกสารประวัติเวอร์ชันและการปรับปรุงระบบที่ `/tubelock/patchnote`
- **เพิ่มการแสดงผลเวลาอัปเดต (Updated at):** แสดงข้อมูล "อัปเดตเมื่อ: [วันที่]" ทั้งบริเวณ Breadcrumb ส่วนบน และส่วนท้ายของหน้าเอกสารถัดจาก `Source: docs/*.md`
- **ปรับแต่งไอคอนและสไตล์เอกสาร:** ลบอิโมจิและตกแต่งสไตล์ Release Notes ให้สะอาดตา เรียบง่าย เป็นทางการตามมาตรฐานวิศวกรรมซอฟต์แวร์

### การซิงค์เลขเวอร์ชันทั้งระบบ (Single Source of Truth)
- **รวมศูนย์เลขเวอร์ชัน:** สร้าง `src/lib/version.js` ซิงค์เลขเวอร์ชัน `v1.2.1.20261022` ตรงกันทุกจุด ทั้ง Sidebar หลัก, Mobile Drawer, หน้าการตั้งค่า และหน้า 404

---

## เวอร์ชัน 1.2.0 (ตุลาคม 2026) — YouTube-Style Live Search & Seek Feedback

การอัปเดตเพิ่มประสิทธิภาพระบบค้นหาและฟีดแบ็กการควบคุมเครื่องเล่น

### ระบบค้นหาอัจฉริยะ YouTube-Style Live Search
- **Instant Search Dropdown:** ค้นหาวิดีโอแบบเรียลไทม์ แสดงคำแนะนำและหมวดหมู่ทันทีขณะพิมพ์
- **Account Search History:** บันทึกประวัติการค้นหาผูกกับบัญชีผู้ใช้ สามารถลบรายการค้นหาทีละรายการหรือล้างทั้งหมดได้
- **Dedicated Results Page (/results):** หน้ารวมผลการค้นหาพร้อมตัวกรองหมวดหมู่และโครงร่าง Skeleton Loading ระหว่างรอโหลดข้อมูล

### เอฟเฟกต์คลื่นเสียง Seek Wave Feedback
- **Player Seek Feedback:** เพิ่มเอฟเฟกต์แอนิเมชันลูกคลื่น Visual Waveform เมื่อผู้ใช้งานกดปุ่มข้ามเวลา (เดินหน้า/ถอยหลัง 10 วินาที) ตอบสนองต่อการควบคุมได้ชัดเจนยิ่งขึ้น

---

## เวอร์ชัน 1.1.0 (ตุลาคม 2026) — Player Experience & Video Routing

ยกระดับประสิทธิภาพของเครื่องเล่นวิดีโอ การทำงานแบบไร้รอยต่อ และความปลอดภัยของ URL

### YouTube-Style 3-Card End Screen
- **แผงแนะนำท้ายคลิป:** แสดงการ์ดแนะนำวิดีโอที่เกี่ยวข้อง 3 รายการในช่วงท้ายของคลิป
- **Dynamic Ambient Glow:** ขอบการ์ดจะเรืองแสงตามเฉดสีหลักของภาพโปสเตอร์วิดีโอเมื่อนำเมาส์ไปชี้ (Hover)

### Continuous Fullscreen Mode
- **รักษาสถานะเต็มจอต่อเนื่อง:** เมื่อเปิดวิดีโอโหมดเต็มจอ (Fullscreen) แล้วกดเปลี่ยนไปดูวิดีโอถัดไป วิดีโอใหม่จะเล่นในโหมดเต็มจอต่อเนื่องทันที ไม่หลุดกลับเป็นหน้าต่างปกติ

### Instant Poster Backdrop & Auto-Replay
- **ปุ่มเล่นซ้ำกลางจอ (Replay):** ปรับปรุงปุ่มกลางจอให้แสดงไอคอนเล่นซ้ำอย่างชัดเจนเมื่อวิดีโอเล่นจบ
- **Instant Backdrop:** แสดงภาพ Poster ทันทีระหว่างการสลับวิดีโอ เพื่อลดอาการจอดำหรือหน้าจอกระพริบขณะดึงสตรีม HLS

### Cinematic Fade to Black
- **เฟดจอดำช่วงท้าย:** ค่อยๆ ปรับความสว่างของภาพให้มืดลงอย่างนุ่มนวลในช่วง 0.8 วินาทีสุดท้ายก่อนจบคลิป

### ระบบ Slug เข้ารหัส (v_[prefix][hash])
- **Unguessable Video URLs:** เปลี่ยน URL จากเลขอันดับวิดีโอแบบเปิดเผย (`/watch/837`) มาเป็น Slug เข้ารหัสฐาน 62 เช่น `/watch/v_mX1DGCh`
- **หมวดหมู่ในตัว (Category Prefix):** สัญลักษณ์อักษรนำหน้าบอกหมวดหมู่ เช่น `m` สำหรับเพลง, `g` สำหรับเกม, `c` สำหรับภาพยนตร์ และ `s` สำหรับคลิปสั้น
- **Backward Compatibility:** รองรับการเข้าถึงผ่านเลข ID เดิมโดยระบบจะทำการ Redirect มายัง Slug ใหม่อัตโนมัติ

---

## เวอร์ชัน 1.0.0 (ตุลาคม 2026) — Official Base Platform Release

การเปิดตัวอย่างเป็นทางการของแพลตฟอร์ม TubeLock พร้อมสถาปัตยกรรมสตรีมมิ่งไร้โฆษณา

### สถาปัตยกรรมตัวกลาง OneDrive (Storage Intermediary)
- **ไม่เก็บไฟล์คลิปเต็มต้นฉบับ:** ระบบทำหน้าที่เป็นเพียงตัวกลางในการสตรีมชิ้นส่วนไฟล์ (`.m3u8`, `.ts`) โดยไฟล์มาสเตอร์ดั้งเดิมจะอยู่กับเจ้าของผลงาน 100%
- **Signed URLs จำกัดเวลา:** การดึงชิ้นส่วนวิดีโอทำผ่านลิงก์ชั่วคราว ปลอดภัยจากการคัดลอกหรือ Hotlinking ภายนอก

### ฟีเจอร์หลักของเครื่องเล่น TubeLock
- **Client-Side HLS Engine:** ถอดรหัสและสตรีมวิดีโอระดับ Full HD ถึง 4K ได้ลื่นไหลผ่านเบราว์เซอร์
- **Ambient Mode (แสงไฟรอบจอ):** ระบบวิเคราะห์สีของวิดีโอแบบไดนามิก และฉายแสง Ambient เรืองรองรอบเฟรมเครื่องเล่น
- **Storyboard Scrub Preview:** เลื่อนเมาส์บนไทม์ไลน์เพื่อดูตัวอย่างเฟรมภาพวิดีโอล่วงหน้าแบบคมชัด
- **Stats for Nerds (แผงสถิติละเอียด):** ตรวจสอบ Codec (AV1, HEVC, H.264), ความละเอียด, เฟรมเรต, สัญญาณภาพ, และสถานะบัฟเฟอร์แบบเรียลไทม์

### การจัดการบัญชีและความเป็นส่วนตัว
- **OAuth 2.0 Integration:** เข้าสู่ระบบด้วยบัญชี Google หรือ LINE อย่างปลอดภัย
- **Watch History & Resume:** จดจำจุดเวลาที่รับชมค้างไว้ และบันทึกประวัติการรับชมเฉพาะบุคคล
- **Data Privacy Control:** ผู้ใช้สามารถลบประวัติ ล้างข้อมูลส่วนตัว หรือรีเซ็ตบัญชีได้ตลอดเวลาผ่านหน้าการตั้งค่า
