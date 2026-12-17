export const pushGroups = [
  ['วิดีโอใหม่จากช่องที่ติดตาม', ['new_video']],
  ['ผู้ติดตามใหม่', ['new_follower']],
  ['การกดถูกใจ', ['like']],
  ['ความคิดเห็นและการตอบกลับ', ['comment', 'reply']],
  ['การแปลงวิดีโอ', ['transcode_ready', 'transcode_failed']],
  ['การสร้างคำบรรยาย', ['subtitle_ready', 'subtitle_failed']],
  ['ประกาศจาก TubeLock', ['announcement']],
];

export const pushKinds = pushGroups.flatMap(([, kinds]) => kinds);
