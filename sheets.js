const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');

const SA = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
const SPREADSHEET_ID        = '1IWF5gZ_w0EqbMu5uAHMF4w3I6PAgxbKb_aMeRQNDXgE'; // ห้องเช่า
const RUBBER_SPREADSHEET_ID = '12N5-WXFkoKg06K7F5rGA0bfjHJJZ06cIJ8oKy1WsmJ8'; // สวนยาง

async function getToken() {
  const now = Math.floor(Date.now() / 1000);
  const b64 = s => Buffer.from(typeof s === 'string' ? s : JSON.stringify(s)).toString('base64url');
  const header = b64({ alg: 'RS256', typ: 'JWT' });
  const claim  = b64({ iss: SA.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: 'https://oauth2.googleapis.com/token', exp: now + 3600, iat: now });
  const sign = crypto.createSign('RSA-SHA256');
  sign.update(`${header}.${claim}`);
  const sig = sign.sign(SA.private_key).toString('base64url');
  const jwt = `${header}.${claim}.${sig}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`
  });
  const data = await res.json();
  return data.access_token;
}

// หนึ่ง request อ่านแต่ละช่วงครั้งเดียว (Google จำกัดจำนวนการอ่านต่อนาที)
const requestStore = new AsyncLocalStorage();
function withReadCache(fn) {
  return requestStore.run({ reads: new Map(), attempted: 0, wrote: false }, fn);
}

const RETRY_DELAYS_MS = [1000, 3000];

function readError() {
  return new Error(requestStore.getStore()?.wrote
    ? 'อ่านข้อมูลไม่ได้ แต่มีการบันทึกไปแล้วบางส่วน กรุณาเช็คประวัติก่อนกดซ้ำ'
    : 'อ่านข้อมูลไม่ได้ ยังไม่ได้บันทึกอะไร กรุณาลองใหม่ใน 1 นาที');
}

// อ่านไม่สำเร็จต้อง error ห้ามคืนค่าว่าง ไม่งั้นบอทจะคิดยอดจากชีตว่าง
async function fetchValues(range, spreadsheetId) {
  for (let attempt = 0; ; attempt++) {
    let status = 'network';
    try {
      const token = await getToken();
      const res = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}`,
        { headers: { 'Authorization': `Bearer ${token}` } }
      );
      const data = await res.json();
      if (res.ok) return data.values || [];
      status = res.status;
      // ชีตแท็บยังไม่ถูกสร้าง = ว่างจริง
      if (status === 400 && /Unable to parse range/.test(data.error?.message || '')) return [];
    } catch (e) {
      console.error('Sheets read exception:', range, e.message);
    }
    console.error(`Sheets read failed (${status}): ${range}, attempt ${attempt + 1}`);
    const retryable = status === 'network' || status === 429 || status >= 500;
    if (!retryable || attempt >= RETRY_DELAYS_MS.length) throw readError();
    await new Promise(r => setTimeout(r, RETRY_DELAYS_MS[attempt]));
  }
}

async function getValues(range, spreadsheetId = SPREADSHEET_ID) {
  const store = requestStore.getStore();
  if (!store) return fetchValues(range, spreadsheetId);
  const key = `${spreadsheetId}|${range}`;
  if (!store.reads.has(key)) {
    const pending = fetchValues(range, spreadsheetId);
    store.reads.set(key, pending);
    pending.catch(() => store.reads.delete(key));
  }
  return store.reads.get(key);
}

function writeError(status) {
  // มีการเขียนหลายรายการใน request เดียว บางรายการอาจเข้าแล้ว
  if (requestStore.getStore()?.attempted > 1) {
    return new Error('บันทึกอาจไม่ครบทุกรายการ กรุณาเช็คประวัติก่อนกดซ้ำ');
  }
  // 4xx = Google ปฏิเสธ ไม่ได้เขียนแน่นอน / อย่างอื่นไม่รู้ว่าเข้าหรือไม่
  return new Error(status >= 400 && status < 500
    ? 'บันทึกไม่สำเร็จ กรุณาลองใหม่ใน 1 นาที'
    : 'ไม่แน่ใจว่าบันทึกสำเร็จหรือไม่ กรุณาเช็คประวัติก่อนกดซ้ำ');
}

// เขียนไม่สำเร็จต้อง error ห้ามปล่อยให้บอทตอบว่าบันทึกแล้ว (ไม่ retry กันรายการซ้ำ)
async function sendWrite(method, url, values) {
  const store = requestStore.getStore();
  if (store) store.attempted++;
  let res, data;
  try {
    const token = await getToken();
    res = await fetch(url, {
      method,
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: [values], majorDimension: 'ROWS' })
    });
    data = await res.json();
  } catch (e) {
    console.error('Sheets write exception:', e.message);
  }
  if (store) store.reads.clear(); // หลังเขียนต้องอ่านใหม่
  if (res?.ok && data) {
    if (store) store.wrote = true;
    return data;
  }
  console.error(`Sheets write failed (${res?.status || 'network'}): ${url}`, data?.error?.message || '');
  throw writeError(res?.status);
}

async function updateRange(range, values, spreadsheetId = SPREADSHEET_ID) {
  return sendWrite('PUT',
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
    values);
}

async function appendToSheet(range, values, spreadsheetId = SPREADSHEET_ID) {
  return sendWrite('POST',
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    values);
}

// ── ห้องเช่า ──────────────────────────────────────────────────────────────────

async function getLastMeters() {
  const rows = await getValues('น้ำไฟ_ห้อง3!A:J');
  const dataRows = rows.filter(r => r[0] && r[0] !== 'เดือน/ปี' && r[0] !== 'ตัวอย่าง');
  if (dataRows.length === 0) return { wPrev: 597, ePrev: 4851 };
  const last = dataRows[dataRows.length - 1];
  return {
    wPrev: parseInt(last[2]) || 597,
    ePrev: parseInt(last[6]) || 4851
  };
}

async function appendRent(values)      { return appendToSheet('รายรับ!A:F', values); }
async function appendWaterElec(values) { return appendToSheet('น้ำไฟ_ห้อง3!A:J', values); }

async function isWaterBillPaid(month) {
  if (!month) return false;
  const rows = await getValues('รายรับ!A:F');
  return rows.some(r => r[2] === 'ค่าน้ำไฟ' && r[5] === month);
}

async function getRecentIncome(n = 5) {
  const rows = await getValues('รายรับ!A:F');
  const data = rows.filter(r => r[0] && r[0] !== 'วันที่');
  return data.slice(-n);
}

async function getAllIncome() {
  const rows = await getValues('รายรับ!A:F');
  return rows.filter(r => r[0] && r[0] !== 'วันที่');
}

function nextMonthStr(ym) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m, 1); // m คือเดือนถัดไป (0-indexed เท่ากับเดือนปัจจุบัน+1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// ตัดเงินที่รับรวมเข้าบิลจากเก่าสุดไปใหม่สุด คืนยอดค้างของแต่ละบิล
// (ไม่พึ่งชื่อเดือนที่ tag ไว้ จ่ายรวมหลายเดือนหรือจ่ายบางส่วนก็ตัดถูก)
function allocateOldestFirst(amounts, totalPaid) {
  let remaining = totalPaid;
  return amounts.map(amount => {
    const applied = Math.min(amount, Math.max(0, remaining));
    remaining -= applied;
    return +(amount - applied).toFixed(2);
  });
}

// ค่าเช่า: เดือนเริ่มติดตาม + ยอดรับรวมของห้อง (เฉพาะรายการที่ tag เดือนแล้ว)
async function _getRentTracked(room) {
  const rows = await getValues('รายรับ!A:F');
  const data = rows.filter(r => r[0] && r[0] !== 'วันที่' && r[1] === room && r[2] === 'ค่าเช่า' && r[5]);
  return {
    start: data.map(r => r[5]).sort()[0] || null,
    total: data.reduce((s, r) => s + (parseFloat(r[3]) || 0), 0),
  };
}

// บัญชีรายเดือนตั้งแต่เดือนเริ่มถึงเดือนปัจจุบัน (ยาวต่อถ้ามีเงินจ่ายล่วงหน้า)
async function _getRentLedger(room, expectedAmount) {
  const { start, total } = await _getRentTracked(room);
  if (!start) return [];
  const currentMonth = new Date().toISOString().slice(0, 7);
  const months = [];
  for (let m = start; m <= currentMonth || months.length * expectedAmount < total; m = nextMonthStr(m)) {
    months.push(m);
  }
  const owed = allocateOldestFirst(months.map(() => expectedAmount), total);
  return months.map((month, i) => ({ month, owed: owed[i], paid: +(expectedAmount - owed[i]).toFixed(2) }));
}

async function getOldestUnpaidRentMonth(room, expectedAmount) {
  const ledger = await _getRentLedger(room, expectedAmount);
  if (!ledger.length) return new Date().toISOString().slice(0, 7);
  const open = ledger.find(e => e.owed > 0);
  return open ? open.month : nextMonthStr(ledger[ledger.length - 1].month);
}

async function getRentArrears(room, expectedAmount) {
  const currentMonth = new Date().toISOString().slice(0, 7);
  const months = (await _getRentLedger(room, expectedAmount))
    .filter(e => e.month <= currentMonth && e.owed > 0)
    .map(e => ({ month: e.month, owed: e.owed }));
  const totalOwed = +months.reduce((s, m) => s + m.owed, 0).toFixed(2);
  return { monthsOwed: months.length, totalOwed, months };
}

async function getRentHistory(room, expectedAmount, n = 6) {
  return (await _getRentLedger(room, expectedAmount)).slice(-n);
}

// จ่ายล่วงหน้าครอบคลุมเดือนนี้แล้วหรือยัง
async function isRentCoveredThisMonth(room, expectedAmount) {
  const currentMonth = new Date().toISOString().slice(0, 7);
  const entry = (await _getRentLedger(room, expectedAmount)).find(e => e.month === currentMonth);
  return !!entry && entry.owed <= 0;
}

async function getMonthlySummary() {
  const rows = await getValues('รายรับ!A:F');
  const data = rows.filter(r => r[0] && r[0] !== 'วันที่');
  const thisMonth = new Date().toISOString().slice(0, 7);
  const thisMonthRows = data.filter(r => r[0] && r[0].startsWith(thisMonth));
  const total = thisMonthRows.reduce((s, r) => s + (+r[3] || 0), 0);
  const byRoom = {};
  thisMonthRows.forEach(r => { byRoom[r[1]] = (byRoom[r[1]] || 0) + (+r[3] || 0); });
  return { total, byRoom, count: thisMonthRows.length };
}

async function getLastWaterElecBill() {
  const rows = await getValues('น้ำไฟ_ห้อง3!A:J');
  const data = rows.filter(r => r[0] && r[0] !== 'เดือน/ปี' && r[0] !== 'ตัวอย่าง');
  if (data.length === 0) return null;
  const last = data[data.length - 1];
  return {
    month:  last[0],
    wCost:  parseFloat(last[4]) || 0,
    eCost:  parseFloat(last[8]) || 0,
    total:  parseFloat(last[9]) || 0,
  };
}

// คืน [{month, wCost, eCost, total}] ทุกแถวที่มีข้อมูล (ใช้ตรวจยอดค้าง)
async function getAllWaterElecBills() {
  const rows = await getValues('น้ำไฟ_ห้อง3!A:J');
  return rows
    .filter(r => r[0] && r[0] !== 'เดือน/ปี' && r[0] !== 'ตัวอย่าง')
    .map(r => ({
      month: r[0],
      wCost: parseFloat(r[4]) || 0,
      eCost: parseFloat(r[8]) || 0,
      total: parseFloat(r[9]) || 0,
    }));
}

// ── สวนยาง ────────────────────────────────────────────────────────────────────

async function appendRubberSale(values) {
  return appendToSheet('ชีต1!A:M', values, RUBBER_SPREADSHEET_ID);
}

async function getWorkerBalance() {
  const rows = await getValues('ติดตามหนี้!A:F', RUBBER_SPREADSHEET_ID);
  const data = rows.filter(r => r[0] && r[0] !== 'วันที่');
  let balance = 0;
  for (const r of data) {
    balance += (parseFloat(r[2]) || 0) - (parseFloat(r[3]) || 0);
  }
  return +balance.toFixed(2);
}

async function appendDebtRecord(date, label, advance, repay, note = '') {
  const prevBal = await getWorkerBalance();
  const newBal  = +(prevBal + advance - repay).toFixed(2);
  return appendToSheet('ติดตามหนี้!A:F', [date, label, advance > 0 ? advance : 0, repay > 0 ? repay : 0, newBal, note], RUBBER_SPREADSHEET_ID);
}

async function getRubberSummary() {
  const rows = await getValues('ชีต1!A:M', RUBBER_SPREADSHEET_ID);
  const data = rows.filter(r => r[0] && r[0] !== 'วันที่' && r[1]);
  const thisYear = new Date().getFullYear().toString();
  const yearRows = data.filter(r => r[0] && r[0].startsWith(thisYear));
  const totalKgNet = yearRows.reduce((s, r) => s + (parseFloat(r[2]) || 0), 0);
  const totalBaht  = yearRows.reduce((s, r) => s + (parseFloat(r[4]) || 0), 0);
  const ownerBaht  = yearRows.reduce((s, r) => s + (parseFloat(r[5]) || 0), 0);
  const recent = data.slice(-3).reverse().map(r => ({
    date: r[0], gross: parseFloat(r[1]) || 0, net: parseFloat(r[2]) || 0,
    price: parseFloat(r[3]) || 0, total: parseFloat(r[4]) || 0, halfOwner: parseFloat(r[5]) || 0
  }));
  return { totalKgNet, totalBaht, ownerBaht, count: yearRows.length, recent, year: thisYear };
}

async function getRecentRubber(n = 5) {
  const rows = await getValues('ชีต1!A:M', RUBBER_SPREADSHEET_ID);
  const data = rows.filter(r => r[0] && r[0] !== 'วันที่' && r[1]);
  return data.slice(-n).reverse();
}

// ค่าใช้จ่าย_ยาง!A:F → วันที่ | ประเภท | ยอดรวม | เจ้าของออก | ไทออก | หมายเหตุ
async function appendRubberExpense(date, type, total, ownerAmt, workerAmt, note = '') {
  return appendToSheet('ค่าใช้จ่าย_ยาง!A:F', [date, type, total, ownerAmt, workerAmt, note], RUBBER_SPREADSHEET_ID);
}

async function getRubberExpenseSummary(year) {
  const rows = await getValues('ค่าใช้จ่าย_ยาง!A:F', RUBBER_SPREADSHEET_ID);
  const data = rows.filter(r => r[0] && r[0] !== 'วันที่' && String(r[0]).startsWith(year));
  const byType = {};
  let totalOwner = 0, totalWorker = 0;
  for (const r of data) {
    const type     = r[1] || 'อื่นๆ';
    const ownerAmt  = parseFloat(r[3]) || 0;
    const workerAmt = parseFloat(r[4]) || 0;
    if (!byType[type]) byType[type] = { owner: 0, worker: 0 };
    byType[type].owner  += ownerAmt;
    byType[type].worker += workerAmt;
    totalOwner  += ownerAmt;
    totalWorker += workerAmt;
  }
  return { byType, totalOwner, totalWorker };
}

async function getRecentRubberExpenses(n = 5) {
  const rows = await getValues('ค่าใช้จ่าย_ยาง!A:F', RUBBER_SPREADSHEET_ID);
  const data = rows.filter(r => r[0] && r[0] !== 'วันที่');
  return data.slice(-n).reverse().map(r => ({
    date: r[0], type: r[1], total: parseFloat(r[2]) || 0,
    ownerAmt: parseFloat(r[3]) || 0, workerAmt: parseFloat(r[4]) || 0, note: r[5] || ''
  }));
}

// ── หนี้ธนาคาร ธอส. ──────────────────────────────────────────────────────────
// หนี้_รับเงิน!A:E  → วันที่ | เดือน | ชื่อ | ยอดรับ | หมายเหตุ
// หนี้_ส่งธนาคาร!A:D → วันที่ | เดือน | ยอด  | หมายเหตุ

const BANK_START   = '2026-04'; // เดือนแรกที่เริ่มบันทึก
const BANK_SENT_START = '2026-05'; // เดือนแรกที่มีบันทึกส่งธนาคารในชีต (เม.ย. ส่งแล้วแต่ไม่ได้บันทึก)
const BANK_MONTHLY = 3575;
const BANK_MEMBERS = ['พี่หมา', 'พี่แมว', 'พี่อ๊อด', 'อู๊ด'];

function monthsCount(start, end) {
  const [sy, sm] = start.split('-').map(Number);
  const [ey, em] = end.split('-').map(Number);
  return Math.max(0, (ey - sy) * 12 + (em - sm) + 1);
}

async function appendBankPayment(name, amount, note = '') {
  const date  = new Date().toISOString().slice(0, 10);
  const month = date.slice(0, 7);
  return appendToSheet('หนี้_รับเงิน!A:E', [date, month, name, amount, note]);
}

async function appendBankSent(amount, note = '') {
  const date  = new Date().toISOString().slice(0, 10);
  const month = date.slice(0, 7);
  return appendToSheet('หนี้_ส่งธนาคาร!A:D', [date, month, amount, note]);
}

async function getBankStatus() {
  const [payRows, sentRows] = await Promise.all([
    getValues('หนี้_รับเงิน!A:E'),
    getValues('หนี้_ส่งธนาคาร!A:D')
  ]);
  const payments = payRows.filter(r => r[0] && r[0] !== 'วันที่');
  const sentData = sentRows.filter(r => r[0] && r[0] !== 'วันที่');

  const currentMonth = new Date().toISOString().slice(0, 7);
  const elapsed      = monthsCount(BANK_START, currentMonth);
  const totalOwed    = elapsed * BANK_MONTHLY;

  const members = {};
  for (const name of BANK_MEMBERS) {
    const allPaid  = payments.filter(r => r[2] === name).reduce((s, r) => s + (parseFloat(r[3]) || 0), 0);
    const thisPaid = payments.filter(r => r[2] === name && r[1] === currentMonth).reduce((s, r) => s + (parseFloat(r[3]) || 0), 0);
    const balance  = +(totalOwed - allPaid).toFixed(2);
    members[name]  = { allPaid, thisPaid, balance };
  }

  // ยอดส่งธนาคาร: ต้องส่งเดือนละ BANK_MONTHLY × จำนวนสมาชิก คิดสะสมตั้งแต่ BANK_SENT_START
  // (ส่งขาดเดือนไหนจะไม่หาย ส่งเกินจะหักยอดเดือนถัดไป)
  const bankRequired   = BANK_MONTHLY * BANK_MEMBERS.length;
  const sentThisMonth  = sentData.filter(r => r[1] === currentMonth);
  const bankSentAmount = sentThisMonth.reduce((s, r) => s + (parseFloat(r[2]) || 0), 0);
  const sentSinceStart = sentData
    .filter(r => r[1] >= BANK_SENT_START)
    .reduce((s, r) => s + (parseFloat(r[2]) || 0), 0);
  const sentRequired   = monthsCount(BANK_SENT_START, currentMonth) * bankRequired;
  const bankRemaining  = Math.max(0, +(sentRequired - sentSinceStart).toFixed(2));
  const bankSent       = bankRemaining <= 0;
  const totalCollected = Object.values(members).reduce((s, m) => s + m.thisPaid, 0);

  return { members, bankSent, bankSentAmount, bankRequired, bankRemaining, totalCollected, currentMonth };
}

async function getBankHistory(n = 3) {
  const rows = await getValues('หนี้_รับเงิน!A:E');
  const data = rows.filter(r => r[0] && r[0] !== 'วันที่');
  const byMonth = {};
  for (const r of data) {
    if (!byMonth[r[1]]) byMonth[r[1]] = {};
    byMonth[r[1]][r[2]] = (byMonth[r[1]][r[2]] || 0) + (parseFloat(r[3]) || 0);
  }
  const months = Object.keys(byMonth).sort().reverse().slice(0, n);
  return months.map(m => ({ month: m, payments: byMonth[m] }));
}

async function getBankOverdue() {
  const status = await getBankStatus();
  const overdues = [];
  for (const [name, info] of Object.entries(status.members)) {
    if (info.balance > 0) overdues.push(`  ${name}: ค้าง ฿${info.balance.toLocaleString('th-TH')}`);
  }
  if (status.bankRemaining > 0) overdues.push(`  ⚠️ ค้างส่งธนาคาร ฿${status.bankRemaining.toLocaleString('th-TH')}`);
  return overdues;
}

// ── ค่าน้ำพ่วง ────────────────────────────────────────────────────────────────
// น้ำ_พ่วง!A:I     → เดือน | ผู้เช่า | มิเตอร์เก่า | มิเตอร์ใหม่ | หน่วย | ราคา/หน่วย | ยอด | วันออกบิล | วันครบกำหนด
// น้ำ_รับเงิน!A:E  → วันที่ | ผู้เช่า | เดือน | ยอด | หมายเหตุ
// น้ำ_บิลหลัก!A:F  → วันที่ | เดือน | หน่วยรวม | ยอดรวม | สถานะ | วันจ่ายหมี่

const WATER_TENANTS = ['อารี', 'ไข่ดำ'];

async function getLastWaterSubMeter(tenant) {
  const rows = await getValues('น้ำ_พ่วง!A:I');
  const data = rows.filter(r => r[0] && r[0] !== 'เดือน' && r[1] === tenant);
  if (data.length === 0) return 0;
  return parseInt(data[data.length - 1][3]) || 0; // col D: มิเตอร์ใหม่
}

async function appendWaterBill(month, tenant, meterOld, meterNew, ratePerUnit, billDate, dueDate) {
  const units  = meterNew - meterOld;
  const amount = +(units * ratePerUnit).toFixed(2);
  return appendToSheet('น้ำ_พ่วง!A:I', [month, tenant, meterOld, meterNew, units, +ratePerUnit.toFixed(4), amount, billDate, dueDate]);
}

async function appendWaterMainBill(month, totalUnits, totalAmount) {
  const date        = new Date().toISOString().slice(0, 10);
  const ratePerUnit = +(totalAmount / totalUnits).toFixed(4);
  await appendToSheet('น้ำ_บิลหลัก!A:F', [date, month, totalUnits, totalAmount, 'ยังไม่จ่าย', '']);
  return ratePerUnit;
}

async function appendWaterPayment(tenant, month, amount) {
  const date = new Date().toISOString().slice(0, 10);
  return appendToSheet('น้ำ_รับเงิน!A:E', [date, tenant, month, amount, '']);
}

// บิลหลักเรียงเก่า→ใหม่ พร้อมยอดค้างหลังตัดเงินที่จ่ายหมี่ทั้งหมด
function _mainBillsWithOutstanding(rows) {
  const mains = rows
    .filter(r => r[0] && r[0] !== 'วันที่' && r[1] && !String(r[1]).includes('_paid'))
    .sort((a, b) => a[1].localeCompare(b[1]));
  const totalPaid = rows
    .filter(r => r[1] && String(r[1]).includes('_paid'))
    .reduce((s, r) => s + (parseFloat(r[3]) || 0), 0);
  const owed = allocateOldestFirst(mains.map(r => parseFloat(r[3]) || 0), totalPaid);
  return mains.map((row, i) => ({ row, outstanding: owed[i] }));
}

async function getOldestUnpaidMainMonth() {
  const rows = await getValues('น้ำ_บิลหลัก!A:F');
  const open = _mainBillsWithOutstanding(rows).find(b => b.outstanding > 0);
  return open ? open.row[1] : new Date().toISOString().slice(0, 7);
}

async function appendWaterMainPaid(amount) {
  const date  = new Date().toISOString().slice(0, 10);
  const month = await getOldestUnpaidMainMonth();
  return appendToSheet('น้ำ_บิลหลัก!A:F', [date, month + '_paid', 0, amount, 'จ่ายแล้ว', date]);
}

async function getWaterStatus() {
  const [billRows, payRows, mainRows] = await Promise.all([
    getValues('น้ำ_พ่วง!A:I'),
    getValues('น้ำ_รับเงิน!A:E'),
    getValues('น้ำ_บิลหลัก!A:F')
  ]);
  const bills    = billRows.filter(r => r[0] && r[0] !== 'เดือน');
  const payments = payRows.filter(r => r[0] && r[0] !== 'วันที่');

  const currentMonth = new Date().toISOString().slice(0, 7);

  const tenants = {};
  for (const tenant of WATER_TENANTS) {
    const billed   = bills.filter(r => r[1] === tenant).reduce((s, r) => s + (parseFloat(r[6]) || 0), 0);
    const paid     = payments.filter(r => r[1] === tenant).reduce((s, r) => s + (parseFloat(r[3]) || 0), 0);
    const balance  = +(billed - paid).toFixed(2);
    const lastBill = bills.filter(r => r[1] === tenant).slice(-1)[0] || null;
    const billedThisMonth = !!lastBill && lastBill[0] === currentMonth;
    tenants[tenant] = { billed, paid, balance, lastBill, billedThisMonth };
  }

  // สถานะบิลหลัก (จ่ายหมี่แล้วไหม)
  const mainBills = _mainBillsWithOutstanding(mainRows);
  const lastMain  = mainBills.length ? mainBills[mainBills.length - 1].row : null;
  const mainOwed  = +mainBills.reduce((s, b) => s + b.outstanding, 0).toFixed(2);

  return {
    tenants,
    lastMain: lastMain ? {
      month:       lastMain[1],
      totalUnits:  parseFloat(lastMain[2]) || 0,
      totalAmount: parseFloat(lastMain[3]) || 0,
      rate:        +((parseFloat(lastMain[3]) || 0) / Math.max(parseFloat(lastMain[2]) || 1, 1)).toFixed(4),
      owed:        mainOwed,
      paid:        mainOwed <= 0,
      isCurrentMonth: lastMain[1] === currentMonth
    } : null
  };
}

// บิลของผู้เช่าเรียงเก่า→ใหม่ พร้อมยอดค้างหลังตัดเงินที่รับทั้งหมด
async function _waterBillsWithOutstanding(tenant) {
  const [billRows, payRows] = await Promise.all([
    getValues('น้ำ_พ่วง!A:I'),
    getValues('น้ำ_รับเงิน!A:E')
  ]);
  const bills = billRows
    .filter(r => r[0] && r[0] !== 'เดือน' && r[1] === tenant)
    .sort((a, b) => a[0].localeCompare(b[0]));
  const totalPaid = payRows
    .filter(r => r[0] && r[0] !== 'วันที่' && r[1] === tenant)
    .reduce((s, r) => s + (parseFloat(r[3]) || 0), 0);
  const owed = allocateOldestFirst(bills.map(b => parseFloat(b[6]) || 0), totalPaid);
  return bills.map((row, i) => ({ row, outstanding: owed[i] }));
}

async function getWaterHistory(tenant, n = 3) {
  const bills = await _waterBillsWithOutstanding(tenant);
  return bills.slice(-n).reverse().map(({ row: b, outstanding }) => ({
    month:   b[0],
    meterOld: parseInt(b[2]) || 0,
    meterNew: parseInt(b[3]) || 0,
    units:    parseInt(b[4]) || 0,
    rate:     parseFloat(b[5]) || 0,
    amount:   parseFloat(b[6]) || 0,
    billDate: b[7],
    dueDate:  b[8],
    outstanding,
    paid:     outstanding <= 0
  }));
}

async function getWaterOverdue() {
  const status = await getWaterStatus();
  const overdues = [];
  for (const [tenant, info] of Object.entries(status.tenants)) {
    if (info.balance > 0) overdues.push(`  ${tenant}: ค้าง ฿${info.balance.toLocaleString('th-TH')}`);
  }
  if (status.lastMain && !status.lastMain.paid) {
    const owedHere = Object.values(status.tenants).reduce((s, t) => s + t.balance, 0);
    if (owedHere > 0) overdues.push('  ⚠️ ยังไม่ได้จ่ายหมี่');
  }
  return overdues;
}

async function getLastWaterRate() {
  const rows = await getValues('น้ำ_พ่วง!A:I');
  const bills = rows.filter(r => r[0] && r[0] !== 'เดือน');
  if (!bills.length) return null;
  const last = bills[bills.length - 1];
  return last[5] ? Math.round(parseFloat(last[5])) : null;
}

async function getOldestUnpaidWaterMonth(tenant) {
  const open = (await _waterBillsWithOutstanding(tenant)).find(b => b.outstanding > 0);
  return open ? open.row[0] : new Date().toISOString().slice(0, 7);
}

async function getLastWaterSubUnits() {
  const rows = await getValues('น้ำ_พ่วง!A:I');
  const bills = rows.filter(r => r[0] && r[0] !== 'เดือน');
  if (!bills.length) return null;
  const lastMonth = bills[bills.length - 1][0];
  return bills.filter(r => r[0] === lastMonth).reduce((s, r) => s + (parseInt(r[4]) || 0), 0);
}

async function appendWaterHouseBill(month, totalUnits, pwaBill) {
  const date    = new Date().toISOString().slice(0, 10);
  const rateAvg = +(pwaBill / totalUnits).toFixed(2);
  return appendToSheet('น้ำ_รวมบ้าน!A:D', [date, +totalUnits, +pwaBill, rateAvg]);
}

// บันทึกทุกครั้งที่มีการเรียก endpoint ที่ต้องใช้ DEBUG_KEY (audit trail)
async function appendAuditLog(method, path) {
  const timestamp = new Date().toISOString();
  return appendToSheet('AuditLog!A:C', [timestamp, method, path]);
}

module.exports = {
  getToken, getValues, updateRange, appendToSheet, withReadCache,
  // ห้องเช่า
  appendRent, appendWaterElec, getLastMeters, getRecentIncome, getAllIncome,
  getMonthlySummary, getLastWaterElecBill, getAllWaterElecBills, isWaterBillPaid,
  getOldestUnpaidRentMonth, getRentArrears, getRentHistory, isRentCoveredThisMonth,
  // สวนยาง
  appendRubberSale, getWorkerBalance, appendDebtRecord, getRubberSummary, getRecentRubber,
  appendRubberExpense, getRubberExpenseSummary, getRecentRubberExpenses,
  // หนี้ธนาคาร
  BANK_MEMBERS, BANK_MONTHLY,
  appendBankPayment, appendBankSent, getBankStatus, getBankHistory, getBankOverdue,
  // ค่าน้ำพ่วง
  WATER_TENANTS,
  getLastWaterSubMeter, appendWaterBill, appendWaterMainBill,
  appendWaterPayment, appendWaterMainPaid, getWaterStatus, getWaterHistory, getWaterOverdue,
  getLastWaterRate, getLastWaterSubUnits, getOldestUnpaidWaterMonth, appendWaterHouseBill, appendAuditLog,
};
