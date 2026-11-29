export const CONTENT_WARNING_LABELS = Object.freeze({
  nudity: 'ภาพเปลือย',
  sexual_content: 'เนื้อหาทางเพศ',
  explicit_sexual_content: 'เนื้อหาทางเพศแบบโจ่งแจ้ง',
  mild_violence: 'ฉากต่อสู้หรือความรุนแรงเล็กน้อย',
  violence: 'ความรุนแรง',
  gore: 'ภาพเลือดหรือบาดแผลรุนแรง',
  alcohol: 'มีการดื่มแอลกอฮอล์',
  smoking: 'มีการสูบบุหรี่',
  drugs: 'มีการใช้สารเสพติด',
  profanity: 'ภาษาหยาบคาย',
  hate_speech: 'ถ้อยคำสร้างความเกลียดชัง',
  dangerous_behavior: 'พฤติกรรมเสี่ยงหรือเป็นอันตราย',
  flashing_lights: 'แสงกะพริบอาจส่งผลต่อผู้ชมที่ไวต่อแสง',
});

export function normalizeContentWarnings(warnings) {
  if (!Array.isArray(warnings)) return [];
  return [...new Set(warnings.filter((warning) =>
    typeof warning === 'string' && Object.hasOwn(CONTENT_WARNING_LABELS, warning)
  ))];
}
