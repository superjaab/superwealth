/**
 * GET /api/get-data?type=income|expense|truck|vehicle|driver|customer|maintenance|fuel|invoice|all
 *                   &dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD
 * Returns { success, data: { [type]: [...rows] } }
 */
const { google } = require('googleapis');
const { fixPhone, PHONE_COLS, baseCustomer } = require('./_sheetText');

const SHEET_MAP = {
  income:          { name:'Income',           dateCol:'incomeDate'      },
  expense:         { name:'Expense',          dateCol:'expenseDate'     },
  truck:           { name:'TruckJobs',        dateCol:'jobDate'         },
  vehicle:         { name:'Vehicles',         dateCol:null              },
  driver:          { name:'Drivers',          dateCol:null              },
  customer:        { name:'Customers',        dateCol:null              },
  maintenance:     { name:'Maintenance',      dateCol:'maintenanceDate' },
  fuel:            { name:'FuelLog',          dateCol:'fuelDate'        },
  invoice:         { name:'Invoices',         dateCol:'invoiceDate'     },
  capital:         { name:'Capital',          dateCol:null              },
  capitalMovement: { name:'CapitalMovements', dateCol:'movementDate'    },
  quickDefaults:   { name:'QuickDefaults',    dateCol:null              },
  tripPair:        { name:'TripPairs',        dateCol:null              },
  bankCheck:       { name:'BankChecks',       dateCol:null              }   // v16.48
};
// ชีตที่สร้างตอนบันทึกครั้งแรก — ยังไม่มี = ว่าง (ไม่ใช่ error)
const OPTIONAL = ['tripPair','bankCheck','maintenance','fuel','invoice','capitalMovement'];

// 'all' = the three main transaction sheets (used by summary tab)
const ALL_TYPES = ['income','expense','truck'];

const { requireSession } = require('./_session');  // v16.38

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET')
    return res.status(405).json({ success:false, error:'Method not allowed' });
  if (!await requireSession(req, res)) return;

  const sheetId = process.env.SHEET_ID;
  if (!sheetId) return res.status(500).json({ success:false, error:'Missing SHEET_ID' });

  const { type='all', dateFrom, dateTo } = req.query;
  const targets = type === 'all' ? ALL_TYPES : [...new Set(String(type).split(','))];   // v16.48 — ขอหลายชีตในครั้งเดียวได้ (a,b,c)

  if (targets.some(t => !SHEET_MAP[t]))
    return res.status(400).json({ success:false, error:'Invalid type: '+type });

  try {
    const auth = getAuth(['https://www.googleapis.com/auth/spreadsheets.readonly']);
    const sheets = google.sheets({ version:'v4', auth });

    // ─── Single batchGet — ดึงทุก range พร้อมกันใน 1 API call (เร็วกว่า 3x) ───
    const rangeOf = ts => ts.map(t => `${SHEET_MAP[t].name}!A:AB`);   // v16.24 — A:AB (28 คอลัมน์) ครอบคลุม 🖼 รูป3/รูป4 ของ TruckJobs
    const read = async ts => ts.length ? (await sheets.spreadsheets.values.batchGet({
      spreadsheetId: sheetId, ranges: rangeOf(ts)
    })).data.valueRanges || [] : [];
    let valueRanges;
    try { valueRanges = await read(targets); }
    catch (e) {
      if (!/Unable to parse range/i.test(e.message) || !targets.some(t => OPTIONAL.includes(t))) throw e;
      const must = targets.filter(t => !OPTIONAL.includes(t)), got = await read(must);
      const opt = await Promise.all(targets.filter(t => OPTIONAL.includes(t)).map(async t => {
        try { return [t, (await read([t]))[0]]; }
        catch (e2) { if (/Unable to parse range/i.test(e2.message)) return [t, null]; throw e2; }
      }));
      valueRanges = targets.map(t => must.includes(t) ? got[must.indexOf(t)] : opt.find(o => o[0] === t)[1]);
    }

    const result = {};
    targets.forEach((t, i) => {
      const { dateCol } = SHEET_MAP[t];
      const rows = (valueRanges[i] && valueRanges[i].values) || [];
      if (rows.length < 2) { result[t] = []; return; }
      const headers = rows[0];
      let data = rows.slice(1).map(row => {
        const obj = {};
        headers.forEach((h, j) => { obj[h] = row[j] !== undefined ? row[j] : ''; });
        PHONE_COLS.forEach(c => { if (obj[c]) obj[c] = fixPhone(obj[c]); });
        // v16.37 — ในชีตเป็น "ชื่อ รอบ N" แต่ส่งชื่อเดิมให้หน้าเว็บ (ฟอร์มแก้ไข/ยอดต่อลูกค้าไม่เพี้ยน)
        if (t === 'income') obj.customerName = baseCustomer(obj.customerName, obj.linkedTripRound, obj.linkedTrips);
        return obj;
      });
      if (dateCol && (dateFrom || dateTo)) {
        data = data.filter(r => {
          const d = r[dateCol] || '';
          if (dateFrom && d < dateFrom) return false;
          if (dateTo   && d > dateTo)   return false;
          return true;
        });
      }
      result[t] = data;
    });

    // v16.43 — ห้ามจำข้อมูลเก่า: เดิม stale-while-revalidate ทำให้หลังบันทึก/แก้ไขยังเห็นค่าเก่าได้ ~35 วิ
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Authorization');
    return res.json({ success:true, data:result });
  } catch(e) {
    return res.status(500).json({ success:false, error:e.message });
  }
};

function getAuth(scopes) {
  const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!json) throw new Error('Missing GOOGLE_SERVICE_ACCOUNT_JSON');
  return new google.auth.GoogleAuth({ credentials:JSON.parse(json), scopes });
}
