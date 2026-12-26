/**
 * v16.41 — เปลี่ยนทะเบียนรถทั้งระบบ (เรียกผ่าน POST /api/update  type:'plateRename' เฉพาะแอดมิน)
 *   { from, to, dryRun:true }  → นับว่ามีกี่ช่องในชีตไหนบ้าง ไม่แก้อะไร
 *   { from, to }               → จดค่าเดิมลงชีต PlateRenames ก่อน แล้วแก้เฉพาะช่องที่มีทะเบียนนั้น และอ่านซ้ำตรวจผล
 * ไม่แตะ: ActivityLog (ประวัติ), ข้อความ OCR จากรูปบิล, รหัสอ้างอิง, ช่องที่เป็นสูตร
 */
const LOG = 'PlateRenames';
const LOG_HEADERS = ['timestamp', 'from', 'to', 'sheet', 'cell', 'rowId', 'column', 'oldValue', 'newValue'];
const SHEETS = ['TruckJobs', 'Expense', 'Income', 'Vehicles', 'Maintenance', 'FuelLog', 'Invoices',
  'QuickDefaults', 'Customers', 'Drivers', 'CapitalMovements'];
const PLATE_COLS = ['plateNumber', 'payeePlate'];
const TEXT_COLS = ['remark', 'notes', 'note', 'description', 'expenseDetail', 'expenseItems', 'incomeItem',
  'cargoList', 'items', 'payload', 'vendor'];

const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function split(plate) {   // "70-3333 มุกดาหาร" → เลข + จังหวัด
  const m = clean(plate).match(/^(.*\d)\s*(\D*)$/);
  return m ? { num: m[1].trim(), prov: m[2].trim() } : null;
}
function colLetter(n) { let s = ''; while (n > 0) { s = String.fromCharCode(65 + (n - 1) % 26) + s; n = Math.floor((n - 1) / 26); } return s; }

function matcher(from, to) {
  const f = split(from), t = split(to);
  const num = f.num.split(/\s*-\s*/).map(esc).join('\\s*-\\s*');
  const provs = [...new Set([f.prov, t.prov].filter(Boolean))].map(esc);
  const prov = provs.length ? `(?:\\s*(?:${provs.join('|')}))?` : '';
  const cell = new RegExp(`^${num}${prov}$`), sameNum = new RegExp(`^${num}(?!\\d)`);
  const inText = new RegExp(`(?<![\\d-])${num}(?![\\d-])${prov}`, 'g');
  return { isPlate: v => cell.test(clean(v)), sameNumber: v => sameNum.test(clean(v)), text: v => v.replace(inText, () => to) };
}

async function scan(sheets, spreadsheetId, from, to) {
  const m = matcher(from, to);
  const meta = await sheets.spreadsheets.get({ spreadsheetId });
  const have = new Set(meta.data.sheets.map(s => s.properties.title));
  const names = SHEETS.filter(n => have.has(n));
  const r = await sheets.spreadsheets.values.batchGet({
    spreadsheetId, ranges: names.map(n => `${n}!A:AZ`), valueRenderOption: 'FORMULA'   // เห็นสูตรเป็นสูตร จะได้ไม่เขียนทับ
  });
  const changes = [], others = {};
  let targetInVehicles = false, sourceInVehicles = false;
  names.forEach((sheet, i) => {
    const rows = (r.data.valueRanges[i] || {}).values || [], head = rows[0] || [], idCol = head.indexOf('rowId');
    rows.slice(1).forEach((row, ri) => head.forEach((col, ci) => {
      const old = row[ci], isPlateCol = PLATE_COLS.includes(col);
      if (typeof old !== 'string' || !old || old[0] === '=' || !(isPlateCol || TEXT_COLS.includes(col))) return;
      let next = old;
      if (isPlateCol) {
        if (sheet === 'Vehicles' && clean(old) === to) targetInVehicles = true;
        if (m.isPlate(old)) next = to;
        else if (m.sameNumber(old)) others[clean(old)] = (others[clean(old)] || 0) + 1;   // เลขเดียวกันแต่จังหวัดอื่น = อาจเป็นรถคนละคัน
      } else next = m.text(old);
      if (next === old) return;
      if (sheet === 'Vehicles' && isPlateCol) sourceInVehicles = true;
      changes.push({ sheet, cell: colLetter(ci + 1) + (ri + 2), rowId: (idCol >= 0 && row[idCol]) || '', col, old, next });
    }));
  });
  return { changes, others, targetInVehicles, sourceInVehicles, hasLog: have.has(LOG) };
}

const summary = s => {
  const bySheet = {};
  s.changes.forEach(c => { bySheet[c.sheet] = (bySheet[c.sheet] || 0) + 1; });
  return { total: s.changes.length, bySheet, others: s.others, duplicateVehicle: s.targetInVehicles && s.sourceInVehicles };
};

async function renamePlate(sheets, spreadsheetId, body) {
  const from = clean(body.from), to = clean(body.to);
  const bad = error => ({ status: 400, json: { success: false, error } });
  if (!split(from) || !split(to)) return bad('กรุณาระบุทะเบียนเดิมและทะเบียนใหม่ให้ถูกต้อง');
  if (to.length > 20 || /["\\=<>]/.test(from + to)) return bad('ทะเบียนใหม่ยาวเกินไปหรือมีอักขระที่ใช้ไม่ได้');
  if (from === to) return bad('ทะเบียนเดิมกับทะเบียนใหม่เหมือนกัน');
  if (split(from).num === split(to).num && matcher(from, to).text(to) !== to) return bad('ทะเบียนใหม่ไม่ถูกต้อง');

  const before = await scan(sheets, spreadsheetId, from, to);
  if (body.dryRun) return { status: 200, json: { success: true, ...summary(before) } };
  if (!before.changes.length) return { status: 200, json: { success: true, ...summary(before), remaining: 0 } };

  // 1) จดค่าเดิมทุกช่องไว้ก่อน — จดไม่ได้ = ไม่แก้
  if (!before.hasLog) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests: [{ addSheet: { properties: { title: LOG } } }] } });
    await sheets.spreadsheets.values.update({ spreadsheetId, range: `${LOG}!A1`, valueInputOption: 'RAW', requestBody: { values: [LOG_HEADERS] } });
  }
  const ts = new Date().toISOString();
  await sheets.spreadsheets.values.append({
    spreadsheetId, range: `${LOG}!A:I`, valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS',
    requestBody: { values: before.changes.map(c => [ts, from, to, c.sheet, c.cell, c.rowId, c.col, c.old, c.next]) }
  });
  // 2) ระหว่างนั้นมีคนเพิ่ม/ลบแถว → ตำแหน่งช่องเลื่อน ห้ามเขียน
  const again = await scan(sheets, spreadsheetId, from, to);
  if (JSON.stringify(again.changes) !== JSON.stringify(before.changes))
    return { status: 409, json: { success: false, error: 'มีคนแก้ข้อมูลในชีตพอดี ยังไม่ได้เปลี่ยนอะไร กรุณากดใหม่อีกครั้ง' } };
  // 3) เขียนทุกช่องในคำสั่งเดียว
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: { valueInputOption: 'RAW', data: before.changes.map(c => ({ range: `${c.sheet}!${c.cell}`, values: [[c.next]] })) }
  });
  // 4) อ่านซ้ำว่าไม่เหลือ
  const after = await scan(sheets, spreadsheetId, from, to);
  return { status: 200, json: { success: true, ...summary(before), remaining: after.changes.length } };
}

module.exports = { renamePlate };
