/**
 * v16.38 — ตรวจเซสชันล็อกอินก่อนให้ใช้ API ข้อมูล
 * หน้าเว็บส่ง header  Authorization: Bearer <sessionId>  (sessionId จาก /api/auth login)
 *
 *   if (!await requireSession(req, res)) return;                    // ผู้ใช้ที่ล็อกอิน
 *   if (!await requireSession(req, res, { admin: true })) return;   // เฉพาะแอดมิน
 */
const { google } = require('googleapis');

const TTL_MS = 60_000;       // จำผลที่ผ่านแล้ว 60 วิ/instance (admin ยกเลิกเซสชัน → มีผลใน ≤ 1 นาที)
const MIN_REREAD_MS = 2000;  // เว้นระยะอ่านชีตอย่างน้อยเท่านี้ (กันยิงสุ่มจนโควตา Sheets หมด)
let _snap = { at: 0, map: new Map() };
let _loading = null;

async function _load() {
  const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!json || !process.env.SHEET_ID) throw new Error('Missing server config');
  const auth = new google.auth.GoogleAuth({
    credentials: JSON.parse(json), scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly']
  });
  const at = Date.now();
  const r = await google.sheets({ version: 'v4', auth }).spreadsheets.values.get({
    spreadsheetId: process.env.SHEET_ID, range: 'AuthSessions!A:Z'
  });
  const [head = [], ...rows] = r.data.values || [];
  const sid = head.indexOf('sessionId'), code = head.indexOf('code'), rev = head.indexOf('revoked');
  const map = new Map();
  if (sid >= 0 && rev >= 0) rows.forEach(x => {
    if (x[sid] && String(x[rev]).toLowerCase() !== 'true') map.set(String(x[sid]), String(x[code] || '').trim());
  });
  _snap = { at, map };
}

async function _find(sid) {
  const arrived = Date.now();
  // ไม่รู้จัก → ต้องอ่านชีตที่เริ่มอ่าน "หลัง" คำขอมาถึงก่อนจึงปฏิเสธได้ (เพิ่งล็อกอินเสร็จจะได้ไม่โดน 401 ผิดๆ)
  while (_snap.map.has(sid) ? arrived - _snap.at > TTL_MS : _snap.at < arrived) {
    _loading = _loading || (async () => {
      const wait = _snap.at + MIN_REREAD_MS - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      await _load();
    })().finally(() => { _loading = null; });
    await _loading;
  }
  return _snap.map.get(sid);
}

async function requireSession(req, res, { admin = false } = {}) {
  const m = /^Bearer\s+(\S+)$/i.exec((req.headers && req.headers.authorization) || '');
  let code;
  try {
    if (m) code = await _find(m[1]);
  } catch (e) {   // ตรวจไม่ได้ ≠ ไม่ผ่าน → 503 หน้าเว็บจะไม่เตะผู้ใช้ออก
    console.error('[session] check failed:', e.message);
    res.status(503).json({ success: false, error: 'ตรวจสอบการเข้าสู่ระบบไม่ได้ชั่วคราว กรุณาลองใหม่' });
    return false;
  }
  if (code === undefined) {
    res.status(401).json({ success: false, error: 'กรุณาเข้าสู่ระบบใหม่ (หรือรีเฟรชหน้าเว็บ 1 ครั้ง)' });
    return false;
  }
  if (admin && !(process.env.ADMIN_CODE && code === String(process.env.ADMIN_CODE).trim())) {
    res.status(403).json({ success: false, error: 'เฉพาะแอดมินเท่านั้น' });
    return false;
  }
  return true;
}

module.exports = { requireSession };
