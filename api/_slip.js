/**
 * v16.44 — อ่านวันที่/เวลา/บันทึกช่วยจำ จากข้อความ OCR ของสลิปธนาคาร
 * ปัญหาเดิม: OCR อ่านเดือนไทยเป็นอักษรอังกฤษ (ธ.ค. → "S.A.", พ.ย. → "W.d.", น. → "U.") → หาวันที่ไม่เจอ
 * วิธีแก้: รหัสอ้างอิงของสลิปขึ้นต้นด้วยวันเวลาโอน และเป็นตัวเลขล้วน OCR จึงอ่านไม่เพี้ยน
 */
const pad = n => String(n).padStart(2, '0');
function validDate(y, m, d, now) {   // ต้องมีจริง ไม่อยู่ในอนาคต และไม่เก่าเกิน 3 ปี
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  if (t - now > 2 * 864e5 || now - t > 3 * 366 * 864e5) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}
const validTime = (h, m) => (+h <= 23 && +m <= 59 ? `${pad(+h)}:${pad(+m)}` : null);

function fromRef(text, now) {
  const m = text.match(/(?:อ้างอิง|เลขที่รายการ|Ref(?:erence)?|Transaction)[^\n\dA-Z]{0,25}(?:(?:ID|No\.?|Code)[:.\s]*)?\n?\s*([A-Z]{0,4})(\d{10,})/i);
  if (!m) return {};
  const n = m[2];
  const make = (y, mo, d, h, mi) => { const date = validDate(+y, +mo, +d, now); return date ? { date, time: h === undefined ? null : validTime(h, mi) } : null; };
  let a;
  if (/^20\d{2}/.test(n) && (a = make(n.slice(0, 4), n.slice(4, 6), n.slice(6, 8)))) return a;                       // 20260401…
  if (!m[1] && n.length >= 14 && (a = make('20' + n.slice(0, 2), n.slice(2, 4), n.slice(4, 6), n.slice(6, 8), n.slice(8, 10))) && a.time) return a;   // 2612241312…
  if (/^DCR$/i.test(m[1])) {                                                                                          // DCR + ปี 2 หลัก + วันที่เท่าไรของปี
    const t = new Date(Date.UTC(2000 + +n.slice(0, 2), 0, +n.slice(2, 5)));
    if ((a = make(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()))) return a;
  }
  return {};
}

// บันทึกช่วยจำ: สลิปหลายธนาคารพิมพ์ป้ายกับค่าคนละฝั่ง OCR จึงได้ค่ามาหลังบรรทัดรหัสอ้างอิง
const MEMO = /^[\s•|]*(?:บันทึก(?:ช่วยจ(?:ำ|ํา)|เพิ่มเติม)|ข้อความช่วยจ(?:ำ|ํา)|Memo\b|Note\b)\s*[:：.]?\s*(.*)$/i;
const NOT_MEMO = /อ้างอิง|เลขที่รายการ|^หมวดหมู่|^ค่าธรรมเนียม|^จำนวน(?:เงิน)?|^วันที่|^สแกน|ตรวจสอบสลิป|^ผู้รับ|^จาก$|^ไปยัง$|Ref(?:erence)?\b|^[^\wก-๙]*$|^[A-Z]{0,4}\d{10,}\w*$|^(?:ttb|tlb|tto|tub|utb|jub|scb|kbank|k\+|bbl|ktb|bay|gsb|baac)$|^20\d\d$|^รักแม่$|^รักพ่อ$/i;
function findMemo(text) {
  if (!/โอน|พร้อมเพย์|transfer|อ้างอิง|สำเร็จ/i.test(text)) return { memo: '', rest: text };   // ไม่ใช่สลิป
  const lines = text.split(/\r?\n/).map(l => l.trim());
  const i = lines.findIndex(l => MEMO.test(l));
  if (i < 0) return { memo: '', rest: text };
  const own = lines[i].match(MEMO)[1].trim();
  const after = lines.slice(i + 1).filter(l => l && !NOT_MEMO.test(l));
  let vals = own && !NOT_MEMO.test(own) ? [own] : after;
  const hasThai = l => /[ก-ฮ]/.test(l);
  if (vals.some(hasThai)) vals = vals.filter(l => hasThai(l) || /\d/.test(l));   // ลายพื้นหลังสลิป เช่น "Love you", "THAILAND"
  const memo = vals.slice(0, 3).join(' ').replace(/\s+/g, ' ').slice(0, 200);
  return { memo, rest: lines.filter((l, k) => k !== i && !(k > i && vals.includes(l))).join('\n') };   // rest = ไว้หาวันที่ (วันที่ในบันทึกช่วยจำไม่ใช่วันโอน)
}

// เวลาที่พิมพ์ต่อท้ายวันที่บนสลิป: "69, 15:23 น." หรือที่อ่านเพี้ยน "69, 15:23 U."
function printedTime(text) {
  const m = text.match(/\b(?:25|20)?\d{2}\s*,\s*(\d{1,2})[:.](\d{2})\b/) || text.match(/\b20\d{2}\s*,?\s+(\d{1,2})[:.](\d{2})\s*(?:น|U\b)/);
  return m ? validTime(m[1], m[2]) : null;
}

module.exports = { fromRef, findMemo, printedTime, validDate };
