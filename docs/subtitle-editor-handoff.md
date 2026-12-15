# ส่งต่องาน TubeLock Subtitle Editor

อัปเดตวันที่ 15 ธันวาคม 2026 ตัวแก้ซับรองรับทั้งคลื่นเสียงในหน้าเดิมและพื้นที่ตัดซับเต็มจอ โดยใช้ตัวเล่นและข้อมูลซับร่วมกัน

## ลองใช้งาน

เปิด [วิดีโอ 839](http://localhost:3000/videos/839/edit?tab=subtitles) หรือ [วิดีโอ 952](http://localhost:3000/videos/952/edit?tab=subtitles) ด้วยบัญชีที่แก้ไขวิดีโอได้ กด ตัดซับเต็มจอ สำหรับคลื่นเสียงต้องมีไฟล์ audio.mp3 จาก worker หลีกเลี่ยงการบันทึกทับซับจริงระหว่างตรวจ

- ลากเส้นแบ่งสามจุดระหว่างรายการกับวิดีโอ ระหว่างรายการกับช่องแก้ และเหนือไทม์ไลน์ ดับเบิลคลิกหรือกด Enter เพื่อคืนค่าของเส้นนั้น ใช้ลูกศรปรับและ Home/End ไปขอบเขต
- เก็บขนาดแยก desktop/mobile ที่ localStorage ใต้ tubelock:subtitle-layout:v1: เฉพาะสัดส่วนแนวตั้งระหว่างสองคอลัมน์เก็บเป็นอัตราส่วน ความสูงเก็บเป็นพิกเซล
- แถบเสียงและตัวเลือก Auto หรือระดับจาก HLS อยู่ในแถบควบคุมไทม์ไลน์ MP4 และ native HLS ที่เลือกแทร็กเองไม่ได้จะแสดงความละเอียดจริง
- กด แทรกซับ ข้างช่องค้นหา ถ้าซับเดิมทับหัวอ่านจะเสนอช่องว่างใกล้สุด กด Ctrl+Enter เพื่อเพิ่มหรือ Esc ยกเลิก ต้องกดบันทึกอีกครั้งจึงเขียนลงระบบ
- กด ? ดูคีย์ลัด Space เล่นหรือหยุด ล้อเมาส์เลื่อน Ctrl + ล้อเมาส์ซูม F ดูทั้งคลิป

## จุดแก้ไขหลัก

- src/app/videos/[id]/edit/page.jsx และ src/components/studio/StudioSubtitlesTab.jsx ส่ง state ร่วมกับ player และบันทึกผ่าน commitCueList เดิม
- src/components/studio/SubtitleWorkspace.jsx และ CSS module จัดผัง หัวหน้า โฟกัส และเชื่อมตัวเล่นกับซับ
- SubtitleSplitter.jsx และ src/lib/subtitleLayout.mjs คุมการลาก ขอบเขตและการจำขนาด
- SubtitleWaveform.jsx, SubtitleVolume.jsx, SubtitleOverview.jsx และ CSS modules จัดไทม์ไลน์และแถบเสียง
- StudioMiniPlayer.jsx และ src/components/MiniVideoPlayer.jsx ควบคุมระดับ HLS การเล่น และปิด UI บนภาพในโหมดเต็มจอ
- SubtitleInsert.jsx และ src/lib/subtitleInsert.mjs ตรวจช่วงซับใหม่
- src/app/api/videos/[id]/subtitle-audio/route.js และ src/lib/subtitleAudio.mjs อ่านเสียงจาก OneDrive ตามสิทธิ์เจ้าของหรือแอดมินและแคชคลื่นเสียง

## การตรวจ

ลองใน Chrome ด้วย HLS จำลอง 240p/360p/720p และซับ 58 ประโยคแล้ว ลากทั้งสามเส้น โหลดหน้าใหม่ คืนค่าด้วยดับเบิลคลิก แทรกซับเป็น 59 ประโยค เลิกทำ ยกเลิก เลื่อนเสียง และตรวจ layout 1536×740, 1280×650, 390×844 ผ่าน ยังไม่ได้ทดสอบกับ OneDrive หรือข้อมูลจริงของวิดีโอ 839/952

รัน npm.cmd test, npm.cmd run lint -- src scripts tests, npm.cmd run build และ git diff --check ก่อนส่งขึ้น GitHub ตรวจ git status --short ให้รวมไฟล์ใหม่ด้วย อ่าน AGENTS.md และคู่มือ Next.js ใน node_modules/next/dist/docs ก่อนแก้ต่อ
