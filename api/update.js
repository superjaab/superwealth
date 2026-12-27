/**
 * POST /api/update
 * Body: { type, rowId, data }
 * Writes by COLUMN NAME (resilient to header reordering).
 */
const { google } = require('googleapis');
const { appendActivityLog } = require('./_logger');  // v15.44 — audit log
const { keepText, incomeTripFields, whtFields } = require('./_sheetText');

// v15.33 — keep only short http(s) URLs (drop base64 → avoids 50k-char cell error)
function _safeImgs(v) {
  const ok = x => typeof x === 'string' && /^https?:\/\//i.test(x.trim());
  let arr = [];
  try {
    if (Array.isArray(v)) arr = v;
    else if (typeof v === 'string' && v.trim().startsWith('[')) arr = JSON.parse(v);
  } catch {}
  return JSON.stringify((Array.isArray(arr) ? arr : []).filter(ok).map(x => x.trim()));
}

// v15.30 — up to 4 image columns (mirror of save.js) so edits show ALL images
const IMG_COLS = ['🖼 รูป1','🖼 รูป2','🖼 รูป3','🖼 รูป4'];
function _imageFormulaForUrl(url) {
  if (!url || typeof url !== 'string' || !/^https?:\/\//.test(url)) return '';
  const m = url.match(/\/d\/([a-zA-Z0-9_-]{20,})/) || url.match(/[?&]id=([a-zA-Z0-9_-]{20,})/);
  if (m) {
    const id    = m[1];
    const thumb = `https://drive.google.com/thumbnail?id=${id}&sz=w400`;
    const view  = `https://drive.google.com/file/d/${id}/view`;
    return `=HYPERLINK("${view}", IMAGE("${thumb}", 4, 96, 130))`;
  }
  return `=HYPERLINK("${url}", IMAGE("${url}", 4, 96, 130))`;
}
function _imageColValues(imageUrls) {
  let arr = [];
  try {
    if (Array.isArray(imageUrls)) arr = imageUrls;
    else if (typeof imageUrls === 'string' && imageUrls.trim().startsWith('[')) arr = JSON.parse(imageUrls);
  } catch {}
  const urls = (Array.isArray(arr) ? arr : []).filter(u => typeof u === 'string' && /^https?:\/\//.test(u));
  const out = {};
  IMG_COLS.forEach((col, i) => { out[col] = urls[i] ? _imageFormulaForUrl(urls[i]) : ''; });
  return out;
}

// Same as save.js — each type has a `data` function returning {column: value} object.
const CONFIGS = {
  truck: {
    name: 'TruckJobs',
    data: (d, ts, id) => ({
      timestamp: ts,
      jobDate: d.jobDate||'', jobTime: d.jobTime||'',
      plateNumber: d.plateNumber||'', driverName: d.driverName||'', driverPhone: d.driverPhone||'',
      origin: d.origin||'', destination: d.destination||'',
      originCustomer: d.originCustomer||'',  // v14.93 — was missing → caused field to be dropped on edit
      customerName: d.customerName||'', cargoList: d.cargoList||'',
      cargoWeight: +d.cargoWeight||0, tripCount: +d.tripCount||1, freightCost: +d.freightCost||0,
      jobStatus: d.jobStatus||'รอโหลด', remark: d.remark||'',
      imageUrls: _safeImgs(d.imageUrls), ocrText: d.ocrText||'', userAgent: d.userAgent||'',
      rowId: id,
      pickupDate: d.pickupDate||'', deliveryDate: d.deliveryDate||'',
      tripRound: +d.tripRound||0, paymentStatus: d.paymentStatus||'ค้างจ่าย'
    })
  },
  income: {
    name: 'Income',
    data: (d, ts, id) => ({
      timestamp: ts,
      incomeDate: d.incomeDate||'', incomeTime: d.incomeTime||'',
      docNumber: d.docNumber||'', customerName: incomeTripFields(d).customerName,  // v16.37 — ชื่อ + เลขรอบ
      incomeItem: d.incomeItem||'', amount: +d.amount||0,
      paymentMethod: d.paymentMethod||'เงินสด', remark: d.remark||'',
      imageUrls: _safeImgs(d.imageUrls), ocrText: d.ocrText||'', userAgent: d.userAgent||'',
      rowId: id,
      linkedTripRowId: d.linkedTripRowId||'', linkedTripRound: +d.linkedTripRound||0,
      // v16.35 — ไม่ได้ส่งมา (เช่น หน้าเว็บเวอร์ชันเก่าที่ยังเปิดค้าง) → undefined = คงค่าเดิมในชีต
      linkedTrips: incomeTripFields(d).linkedTrips,
      ...whtFields(d)  // v16.46 — ไม่ได้ส่งมา = คงค่าเดิม
    })
  },
  expense: {
    name: 'Expense',
    data: (d, ts, id) => ({
      timestamp: ts,
      expenseDate: d.expenseDate||'', expenseTime: d.expenseTime||'',
      docNumber: d.docNumber||'',  // v14.98 — was missing → caused field to be wiped on edit
      category: d.category||'', plateNumber: d.plateNumber||'',
      vendor: d.vendor||'', expenseDetail: d.expenseDetail||'',
      amount: +d.amount||0, paymentMethod: d.paymentMethod||'เงินสด',
      remark: d.remark||'',
      imageUrls: _safeImgs(d.imageUrls), ocrText: d.ocrText||'', userAgent: d.userAgent||'',
      rowId: id,
      linkedTripRowId: d.linkedTripRowId||'', linkedTripRound: +d.linkedTripRound||0,
      expenseItems: typeof d.expenseItems==='string' ? d.expenseItems : JSON.stringify(d.expenseItems||[])  // v15.50
    })
  },
  vehicle: {
    name: 'Vehicles',
    data: (d, ts, id) => ({
      timestamp: ts,
      plateNumber: d.plateNumber||'', vehicleType: d.vehicleType||'',
      brand: d.brand||'', model: d.model||'',
      year: d.year||'', loadCapacity: d.loadCapacity||'',
      color: d.color||'', chassisNo: d.chassisNo||'',
      regExpiry: d.regExpiry||'', prbExpiry: d.prbExpiry||'',
      insuranceExpiry: d.insuranceExpiry||'', inspectionExpiry: d.inspectionExpiry||'',
      cargoInsuranceExpiry: d.cargoInsuranceExpiry||'',  // v15.21
      notes: d.notes||'', rowId: id,
      assignedDriver: d.assignedDriver||'', assignedDriverPhone: d.assignedDriverPhone||'',
      vehicleValue: +d.vehicleValue||0,
      purchaseDate: d.purchaseDate||''
    })
  },
  driver: {
    name: 'Drivers',
    data: (d, ts, id) => ({
      timestamp: ts,
      driverName: d.driverName||'', driverPhone: d.driverPhone||'',
      idCard: d.idCard||'', licenseType: d.licenseType||'',
      licenseNumber: d.licenseNumber||'', licenseExpiry: d.licenseExpiry||'',
      address: d.address||'', emergencyContact: d.emergencyContact||'',
      emergencyPhone: d.emergencyPhone||'',
      status: d.status||'ทำงาน', notes: d.notes||'', rowId: id
    })
  },
  customer: {
    name: 'Customers',
    data: (d, ts, id) => ({
      timestamp: ts,
      customerName: d.customerName||'', contactName: d.contactName||'',
      phone: d.phone||'', email: d.email||'',
      address: d.address||'', taxId: d.taxId||'',
      paymentTerms: d.paymentTerms||'เงินสด', notes: d.notes||'',
      rowId: id, cargoItems: d.cargoItems||'',
      province: d.province||''  // v14.93 — was missing → caused field to be dropped on edit
    })
  },
  maintenance: {
    name: 'Maintenance',
    data: (d, ts, id) => ({
      timestamp: ts,
      maintenanceDate: d.maintenanceDate||'', plateNumber: d.plateNumber||'',
      maintenanceType: d.maintenanceType||'', description: d.description||'',
      cost: +d.cost||0, vendor: d.vendor||'',
      odometerKm: d.odometerKm||'', nextDueDate: d.nextDueDate||'',
      notes: d.notes||'',
      imageUrls: _safeImgs(d.imageUrls), userAgent: d.userAgent||'',
      rowId: id
    })
  },
  fuel: {
    name: 'FuelLog',
    data: (d, ts, id) => ({
      timestamp: ts,
      fuelDate: d.fuelDate||'', fuelTime: d.fuelTime||'',
      plateNumber: d.plateNumber||'',
      liters: +d.liters||0, pricePerLiter: +d.pricePerLiter||0, totalCost: +d.totalCost||0,
      odometerKm: d.odometerKm||'', fuelStation: d.fuelStation||'',
      paymentMethod: d.paymentMethod||'เงินสด',
      notes: d.notes||'', rowId: id
    })
  },
  invoice: {
    name: 'Invoices',
    // v15.13 — เพิ่ม payment-receipt fields ตรงกับ save.js
    data: (d, ts, id) => ({
      timestamp: ts,
      invoiceDate: d.invoiceDate||'', invoiceNumber: d.invoiceNumber||'',
      customerName: d.customerName||'',
      items: typeof d.items==='string' ? d.items : JSON.stringify(d.items||[]),
      subtotal: +d.subtotal||0, vatAmount: +d.vatAmount||0, total: +d.total||0,
      dueDate: d.dueDate||'', status: d.status||'รอชำระ',
      notes: d.notes||'', rowId: id,
      paymentDate:   d.paymentDate   || '',
      payeeName:     d.payeeName     || '',
      payeePlate:    d.payeePlate    || '',
      payeePosition: d.payeePosition || '',
      paymentMethod: d.paymentMethod || '',
      bankAccount:   d.bankAccount   || ''
    })
  },
  capital: {
    name: 'Capital',
    data: (d, ts, id) => ({
      timestamp: ts,
      accountType: d.accountType || 'bank',
      accountName: d.accountName || '',
      bankName: d.bankName || '',
      accountNumber: d.accountNumber || '',
      currentBalance: +d.currentBalance || 0,
      initialBalance: +d.initialBalance || +d.currentBalance || 0,
      startDate: d.startDate || d.addedDate || new Date().toISOString().slice(0,10),   // v16.24 — กันวันเริ่มต้นหายตอนแก้ไข (ให้ตรงกับ save.js)
      color: d.color || '#3b82f6',
      notes: d.notes || '',
      active: d.active === false ? 'false' : 'true',
      rowId: id
    })
  },
  // v15.14 — was missing → edit on capital movement returned "Invalid type"
  capitalMovement: {
    name: 'CapitalMovements',
    data: (d, ts, id) => ({
      timestamp: ts,
      docNumber: d.docNumber || '',
      movementDate: d.movementDate || '',
      accountRowId: d.accountRowId || '',
      accountName: d.accountName || '',
      movementType: d.movementType || 'deposit',
      amount: +d.amount || 0,
      note: d.note || '',
      rowId: id
    })
  }
};

const { requireSession } = require('./_session');  // v16.38
const { renamePlate } = require('./_plateRename');  // v16.41

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST')
    return res.status(405).json({ success:false, error:'Method not allowed' });
  const isRename = !!req.body && req.body.type === 'plateRename';
  if (!await requireSession(req, res, { admin: isRename })) return;

  const sheetId = process.env.SHEET_ID;
  if (!sheetId) return res.status(500).json({ success:false, error:'Missing SHEET_ID' });

  if (isRename) {
    try {
      const sheets = google.sheets({ version:'v4', auth: getAuth(['https://www.googleapis.com/auth/spreadsheets']) });
      const out = await renamePlate(sheets, sheetId, req.body);
      if (out.json.success && !req.body.dryRun && out.json.total)
        await appendActivityLog({ action:'update', type:'plateRename', data:{ from:req.body.from, to:req.body.to, ...out.json }, req });
      return res.status(out.status).json(out.json);
    } catch(e) { return res.status(500).json({ success:false, error:e.message }); }
  }

  const { type, rowId, data } = req.body || {};
  const cfg = CONFIGS[type];
  if (!cfg)   return res.status(400).json({ success:false, error:'Invalid type: ' + type });
  if (!rowId) return res.status(400).json({ success:false, error:'Missing rowId' });
  if (!data)  return res.status(400).json({ success:false, error:'Missing data' });

  try {
    const auth   = getAuth(['https://www.googleapis.com/auth/spreadsheets']);
    const sheets = google.sheets({ version:'v4', auth });

    const resp = await sheets.spreadsheets.values.get({
      spreadsheetId: sheetId, range: `${cfg.name}!A:AB`   // v16.24 — A:AB ครอบคลุม 28 คอลัมน์ (อ่าน+เขียน 🖼 รูป3/รูป4 ของ TruckJobs ได้ครบ)
    });
    const rows = resp.data.values || [];
    if (rows.length < 2) return res.status(404).json({ success:false, error:'No data in sheet' });

    // v14.93 — Auto-add missing columns based on what cfg.data() produces.
    // Without this, NEW fields (e.g. province, originCustomer) silently disappear on update.
    const sampleObj = cfg.data(data, '', '');
    const expectedKeys = Object.keys(sampleObj);
    // v15.29/30 — IMG_COLS are injected after cfg.data(), so add them here too for image types
    // (otherwise the columns are never created on update → thumbnails never written)
    if ('imageUrls' in sampleObj) {
      IMG_COLS.forEach(c => { if (!expectedKeys.includes(c)) expectedKeys.push(c); });
    }
    let headers = rows[0];
    const missing = expectedKeys.filter(k => !headers.includes(k));
    if (missing.length > 0) {
      headers = [...headers, ...missing];
      await sheets.spreadsheets.values.update({
        spreadsheetId: sheetId, range: `${cfg.name}!A1`,
        valueInputOption: 'RAW',
        requestBody: { values: [headers] }
      });
    }
    const rowIdIdx = headers.indexOf('rowId');
    if (rowIdIdx < 0) return res.status(400).json({ success:false, error:'Sheet has no rowId column' });

    const target = String(rowId || '').trim();
    let foundIdx = -1;
    for (let i = 1; i < rows.length; i++) {
      if (String(rows[i][rowIdIdx] || '').trim() === target) { foundIdx = i; break; }
    }
    if (foundIdx < 0) {   // v16.52
      const tsCol = headers.indexOf('timestamp');
      for (let i = 1; i < rows.length; i++) {
        if (tsCol >= 0 && String(rows[i][tsCol] || '').trim() === target) { foundIdx = i; break; }
      }
    }
    if (foundIdx < 0) return res.status(404).json({ success:false, error:'rowId not found: ' + target });

    // Preserve original timestamp (look up by header name, not position 0)
    const tsIdx = headers.indexOf('timestamp');
    const origTimestamp = (tsIdx >= 0 ? rows[foundIdx][tsIdx] : rows[foundIdx][0]) || new Date().toISOString();

    // Build new row by HEADER NAME (so any column order works)
    const dataObj = cfg.data(data, origTimestamp, rowId);
    // v15.27 — (re)build image-thumbnail formula. If no new images provided on this
    // edit, fall back to the imageUrls already stored in the row → re-saving any old
    // record backfills its thumbnail.
    if (headers.includes(IMG_COLS[0])) {
      let urls = data.imageUrls;
      if (urls === undefined) {
        const iuIdx = headers.indexOf('imageUrls');
        if (iuIdx >= 0) urls = rows[foundIdx][iuIdx];
      }
      Object.assign(dataObj, _imageColValues(urls));
    }
    const newRow = headers.map(h => {
      const v = dataObj[h];
      // If field is missing from dataObj, preserve original value to avoid wiping
      if (v === undefined) return keepText(rows[foundIdx][headers.indexOf(h)] || '');
      return v !== null ? keepText(v) : '';
    });

    const sheetRowNum = foundIdx + 1;
    const lastCol = colLetter(newRow.length);
    await sheets.spreadsheets.values.update({
      spreadsheetId: sheetId,
      range: `${cfg.name}!A${sheetRowNum}:${lastCol}${sheetRowNum}`,
      valueInputOption: 'USER_ENTERED',
      requestBody: { values: [newRow] }
    });

    // v15.44 — audit log (never blocks the update)
    await appendActivityLog({ action: 'update', type, rowId, data, req });

    return res.json({ success:true, message:'อัปเดตข้อมูลสำเร็จ' });
  } catch(e) {
    return res.status(500).json({ success:false, error:e.message });
  }
};

function getAuth(scopes) {
  const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!json) throw new Error('Missing GOOGLE_SERVICE_ACCOUNT_JSON');
  return new google.auth.GoogleAuth({ credentials:JSON.parse(json), scopes });
}

function colLetter(n) {
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
