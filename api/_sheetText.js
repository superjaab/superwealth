/**
 * v16.37 — ข้อความที่เขียนลง/อ่านจากชีต (ใช้ร่วมกันใน save / update / get-data / line-webhook)
 */

// ── เลขที่ขึ้นต้นด้วย 0 (เบอร์โทร, เลขบัญชี ฯลฯ) ──
// USER_ENTERED ทำให้ Sheets แปลง "0812345678" เป็นตัวเลขแล้วตัด 0 ทิ้ง → ใส่ ' นำหน้าให้เก็บเป็นข้อความ
// (Sheets ไม่แสดง ' และ API อ่านกลับมาไม่มี ')
function keepText(v) {
  return typeof v === 'string' && /^(0|\+)\d+$/.test(v.trim()) ? "'" + v.trim() : v;
}

// เบอร์เก่าที่ 0 หายไปแล้ว: มือถือเหลือ 9 หลัก (6/8/9…) เบอร์บ้านเหลือ 8 หลัก (2–7…) → เติม 0 ตอนอ่าน
const PHONE_COLS = ['driverPhone', 'phone', 'emergencyPhone', 'assignedDriverPhone'];
function fixPhone(v) {
  const s = String(v == null ? '' : v).trim();
  return /^([689]\d{8}|[2-7]\d{7})$/.test(s) ? '0' + s : v;
}

// ── รายรับ: ยอดแยกตามรอบ + ชื่อลูกค้าพร้อมเลขรอบ ──
function parseTrips(v) {
  let arr = v;
  if (typeof v === 'string') { try { arr = JSON.parse(v); } catch { return []; } }
  if (!Array.isArray(arr)) return [];
  return arr
    .filter(x => x && x.rowId && +x.amount > 0)
    .map(x => ({ rowId: String(x.rowId), round: +x.round || 0, amount: +x.amount, customer: String(x.customer || '').trim(),
      ...(+x.gross > 0 ? { gross: +x.gross } : {}) }));   // v16.46 — ยอดเต็มของรอบก่อนหัก ณ ที่จ่าย
}

// "A รอบ 3, 4, B รอบ 5" — ลูกค้าเดียวกันรวมเลขรอบไว้ด้วยกัน
function _tripsLabel(trips) {
  const by = new Map();
  trips.forEach(t => by.set(t.customer, [...(by.get(t.customer) || []), t.round || '?']));
  return [...by].map(([c, rounds]) => `${c} รอบ ${rounds.sort((a, b) => a - b).join(', ')}`.trim()).join(', ');
}

// v16.47 — ชื่อลูกค้าทุกรอบ (ไม่ซ้ำ) แบบที่แสดงในฟอร์ม: "A, B, C"
function _tripNames(trips) { return [...new Set(trips.map(t => t.customer).filter(Boolean))].join(', '); }

// ชื่อในชีต → ชื่อเดิมที่ไม่มีเลขรอบ (ตัดเฉพาะเมื่อตรงกับที่ระบบเติมไว้เป๊ะ ๆ)
function baseCustomer(name, round, linkedTrips) {
  const s = String(name || '').trim();
  const trips = parseTrips(linkedTrips);
  if (trips.length) {
    const label = _tripsLabel(trips);
    if (s === label) return _tripNames(trips);
    if (s.endsWith(` (${label})`)) return s.slice(0, -label.length - 3);
  }
  const single = ` รอบ ${+round || 0}`;
  return +round && s.endsWith(single) ? s.slice(0, -single.length) : s;
}

// คืน { customerName, linkedTrips } สำหรับเขียนลงชีต
function incomeTripFields(d) {
  const base = baseCustomer(d.customerName, d.linkedTripRound, d.linkedTrips);
  const raw = parseTrips(d.linkedTrips);
  const fallback = base && base === _tripNames(raw) ? raw.find(t => t.customer).customer : base;
  const trips = raw.map(t => ({ ...t, customer: t.customer || fallback }));
  // หน้าเว็บเวอร์ชันเก่าไม่ได้ส่ง linkedTrips มา → undefined = คงค่าเดิมในชีต
  const linkedTrips = d.linkedTrips === undefined ? undefined : trips.length ? JSON.stringify(trips) : '';
  let customerName = base;
  if (trips.length) {
    const label = _tripsLabel(trips);
    // ชื่อที่กรอกไม่ตรงกับลูกค้าของรอบไหนเลย (เช่น ผู้โอนแทน) → เก็บไว้หน้าวงเล็บ ไม่ทิ้ง
    customerName = !base || base === _tripNames(raw) || base === _tripNames(trips) || trips.some(t => t.customer === base) ? label : `${base} (${label})`;
  } else if (+d.linkedTripRound) {
    customerName = `${base} รอบ ${+d.linkedTripRound}`.trim();
  }
  return { customerName, linkedTrips };
}

// v16.46 — ภาษีหัก ณ ที่จ่าย: '' = ไม่หัก · undefined = หน้าเว็บเวอร์ชันเก่าไม่ได้ส่งมา (update คงค่าเดิม)
function whtFields(d) {
  if (d.whtRate === undefined) return { whtRate: undefined, whtAmount: undefined };
  const rate = +d.whtRate, tax = +d.whtAmount;
  return rate > 0 && rate < 100 && tax > 0 ? { whtRate: rate, whtAmount: tax } : { whtRate: '', whtAmount: '' };
}

module.exports = { whtFields, keepText, fixPhone, PHONE_COLS, baseCustomer, incomeTripFields };
