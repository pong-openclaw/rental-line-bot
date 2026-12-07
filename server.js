const express = require('express');
const crypto  = require('crypto');
const {
  appendRent, appendWaterElec, getLastMeters, getRecentIncome, getAllIncome,
  getMonthlySummary, getLastWaterElecBill, getAllWaterElecBills, isWaterBillPaid,
  getOldestUnpaidRentMonth, getRentArrears, getRentHistory, isRentCoveredThisMonth,
  appendRubberSale, getWorkerBalance, appendDebtRecord, getRubberSummary, getRecentRubber,
  appendRubberExpense, getRubberExpenseSummary, getRecentRubberExpenses,
  BANK_MEMBERS, BANK_MONTHLY,
  appendBankPayment, appendBankSent, getBankStatus, getBankHistory, getBankOverdue,
  WATER_TENANTS,
  getLastWaterSubMeter, appendWaterBill, appendWaterMainBill,
  appendWaterPayment, appendWaterMainPaid, getWaterStatus, getWaterHistory, getWaterOverdue,
  getLastWaterRate, getLastWaterSubUnits, getOldestUnpaidWaterMonth, appendWaterHouseBill, appendAuditLog,
  updateRange, getValues, withReadCache,
} = require('./sheets');

const app  = express();
const PORT = process.env.PORT || 3000;
const TOKEN  = process.env.LINE_CHANNEL_ACCESS_TOKEN;
const SECRET = process.env.LINE_CHANNEL_SECRET;

app.use('/webhook', express.raw({ type: '*/*' }));
app.use(express.json());

// ── ป้องกัน endpoint ทั้งหมด ต้องมี key ก่อนถึงจะเรียกได้ (default-deny) ──────────
// อนุญาตแบบไม่ต้องมี key เฉพาะ webhook (มี signature verify แยกอยู่แล้ว) กับหน้า health check
const PUBLIC_PATHS = new Set(['/webhook', '/']);
app.use((req, res, next) => {
  if (PUBLIC_PATHS.has(req.path)) return next();
  const key = process.env.DEBUG_KEY;
  if (!key) return res.status(500).send('❌ DEBUG_KEY ยังไม่ได้ตั้งค่าใน environment');
  if (req.headers['x-debug-key'] !== key) return res.status(403).send('❌ Forbidden — ต้องใส่ header x-debug-key ให้ถูกต้อง');
  appendAuditLog(req.method, req.path).catch(e => console.error('appendAuditLog error:', e.message));
  next();
});

// แคชการอ่านชีตแยกต่อ request (อยู่หลัง auth เพื่อไม่นับการเขียน AuditLog)
app.use((req, res, next) => withReadCache(next));

// ── LINE helpers ──────────────────────────────────────────────────────────────
function verifySig(body, sig) {
  return crypto.createHmac('sha256', SECRET).update(body).digest('base64') === sig;
}
let _lastReply = null;
const QR_RENTAL = { items: [
  { type:'action', action:{ type:'message', label:'💰 รับเงิน',   text:'รับเงิน' } },
  { type:'action', action:{ type:'message', label:'💧 น้ำ/ไฟ',    text:'บันทึกมิเตอร์' } },
  { type:'action', action:{ type:'message', label:'⏰ ยอดค้าง',   text:'ยอดค้าง' } },
  { type:'action', action:{ type:'message', label:'📊 สรุป',      text:'สรุป' } },
  { type:'action', action:{ type:'message', label:'📋 ประวัติ',   text:'ประวัติรายรับ' } },
]};
const QR_INCOME = { items: [
  { type:'action', action:{ type:'message', label:'🏠 ค่าเช่า',   text:'ค่าเช่า' } },
  { type:'action', action:{ type:'message', label:'💧 ค่าน้ำ/ไฟ', text:'ค่าน้ำไฟ' } },
  { type:'action', action:{ type:'message', label:'📋 ประวัติ',   text:'ประวัติรายรับ' } },
  { type:'action', action:{ type:'message', label:'↩️ กลับ',      text:'ห้องเช่า' } },
]};
const QR_ROOMS = { items: [
  { type:'action', action:{ type:'message', label:'ห้อง 1 ฿3,500',  text:'รับค่าเช่าห้อง 1 3500' } },
  { type:'action', action:{ type:'message', label:'ห้อง 2 ฿1,000',  text:'รับค่าเช่าห้อง 2 1000' } },
  { type:'action', action:{ type:'message', label:'ห้อง 3 ฿8,000',  text:'รับค่าเช่าห้อง 3 8000' } },
  { type:'action', action:{ type:'message', label:'คอนโด ฿10,000',  text:'รับค่าเช่าคอนโด 10000' } },
  { type:'action', action:{ type:'message', label:'↩️ กลับ',        text:'รับเงิน' } },
]};
const QR_RUBBER = { items: [
  { type:'action', action:{ type:'message', label:'🌿 ขายยาง',      text:'ขายยาง' } },
  { type:'action', action:{ type:'message', label:'🌱 ค่าปุ๋ย',      text:'ค่าปุ๋ย' } },
  { type:'action', action:{ type:'message', label:'⛽ ค่าน้ำมัน',    text:'ค่าน้ำมัน' } },
  { type:'action', action:{ type:'message', label:'👷 เบิกเงิน',     text:'เบิกเงิน' } },
  { type:'action', action:{ type:'message', label:'💵 คืนเงิน',      text:'คืนเงิน' } },
  { type:'action', action:{ type:'message', label:'💳 ยอดค้างไท',   text:'ยอดค้างไท' } },
  { type:'action', action:{ type:'message', label:'📜 ประวัติยาง',  text:'ประวัติยาง' } },
  { type:'action', action:{ type:'message', label:'📊 สรุปยาง',     text:'สรุปยาง' } },
]};
const QR_GUIDED = { items: [
  { type:'action', action:{ type:'message', label:'❌ ยกเลิก', text:'ยกเลิก' } },
]};
const QR_BANK = { items: [
  { type:'action', action:{ type:'message', label:'💵 รับเงิน',     text:'รับเงินหนี้บ้าน' } },
  { type:'action', action:{ type:'message', label:'⏰ ยอดค้าง',     text:'ยอดค้างบ้าน' } },
  { type:'action', action:{ type:'message', label:'🏦 ส่งธนาคาร',   text:'ส่งธนาคารแล้ว' } },
  { type:'action', action:{ type:'message', label:'📜 ประวัติ',     text:'ประวัติหนี้บ้าน' } },
]};
const QR_WATER = { items: [
  { type:'action', action:{ type:'message', label:'📋 ออกบิลประปา',    text:'ออกบิลประปา' } },
  { type:'action', action:{ type:'message', label:'💵 รับเงินอารี',      text:'รับเงินน้ำอารี' } },
  { type:'action', action:{ type:'message', label:'💵 รับเงินไข่ดำ',     text:'รับเงินน้ำไข่ดำ' } },
  { type:'action', action:{ type:'message', label:'🧾 บิลอารีล่าสุด',   text:'บิลอารีล่าสุด' } },
  { type:'action', action:{ type:'message', label:'🧾 บิลไข่ดำล่าสุด',  text:'บิลไข่ดำล่าสุด' } },
  { type:'action', action:{ type:'message', label:'⏰ ยอดค้าง',         text:'ยอดค้างน้ำ' } },
  { type:'action', action:{ type:'message', label:'💰 จ่ายหมี่แล้ว',    text:'จ่ายหมี่แล้ว' } },
  { type:'action', action:{ type:'message', label:'📜 ประวัติอารี',     text:'ประวัติน้ำอารี' } },
  { type:'action', action:{ type:'message', label:'📜 ประวัติไข่ดำ',    text:'ประวัติน้ำไข่ดำ' } },
]};

// เก็บ userId เจ้าของเพื่อส่ง push notification
let OWNER_ID = process.env.LINE_OWNER_ID || null;

async function push(userId, text, qr = null) {
  const message = { type: 'text', text };
  if (qr) message.quickReply = qr;
  await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ to: userId, messages: [message] })
  });
}

async function reply(replyToken, text, qr = QR_RENTAL) {
  const message = { type: 'text', text, quickReply: qr };
  const res = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ replyToken, messages: [message] })
  });
  const data = await res.json();
  _lastReply = { status: res.status, ok: res.ok, data, time: new Date().toISOString() };
  if (!res.ok) console.log('❌ Reply error:', JSON.stringify(data));
  else console.log('✅ Reply sent');
}

// ส่งหลายข้อความในครั้งเดียว (สูงสุด 5) — ข้อความสุดท้ายแนบ quickReply
async function replyMulti(replyToken, texts, qr = QR_RENTAL) {
  const messages = texts.map((text, i) => {
    const msg = { type: 'text', text };
    if (i === texts.length - 1) msg.quickReply = qr;
    return msg;
  });
  const res = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ replyToken, messages })
  });
  const data = await res.json();
  _lastReply = { status: res.status, ok: res.ok, data, time: new Date().toISOString() };
  if (!res.ok) console.log('❌ ReplyMulti error:', JSON.stringify(data));
  else console.log('✅ ReplyMulti sent');
}

// ── PWA Standalone Rate (ประปาทุ่งตะโก ชุมพร) ──────────────────────────────
const PWA_FIXED = 133; // ค่าบริการ บาท/เดือน (คำนวณจากบิลจริง 5 เดือน)
function pwaStandalone(units) {
  let v = Math.min(units, 10) * 10.20;
  if (units > 10) v += Math.min(units - 10, 10) * 16.00;
  if (units > 20) v += Math.min(units - 20, 10) * 19.00;
  if (units > 30) v += Math.min(units - 30, 20) * 21.50;
  if (units > 50) v += (units - 50) * 21.60;
  return +(v + PWA_FIXED).toFixed(2);
}

// ── Parsers ───────────────────────────────────────────────────────────────────
const ROOMS = {
  'คอนโด':  { key: 'คอนโด',  rent: 10000, dueDay: 21, pattern: /คอนโด|kiara|10[,.]?000/i },
  'ห้อง 3': { key: 'ห้อง 3', rent: 8000,  dueDay: 5,  pattern: /ห้อง\s*3|สานิตย์|8[,.]?000/i },
  'ห้อง 1': { key: 'ห้อง 1', rent: 3500,  dueDay: 16, pattern: /ห้อง\s*1|3[,.]?500/i },
  'ห้อง 2': { key: 'ห้อง 2', rent: 1000,  dueDay: 5,  pattern: /ห้อง\s*2(?!0)|(?<!\d)1[,.]?000(?!\d)/i },
};

function detectRoom(text) {
  for (const [name, info] of Object.entries(ROOMS)) {
    if (info.pattern.test(text)) return name;
  }
  return null;
}

function detectAmount(text) {
  const all = text.match(/\d[\d,]*/g);
  if (!all) return null;
  const nums = all.map(s => parseInt(s.replace(/,/g, ''))).filter(n => n >= 100);
  return nums.length > 0 ? nums[0] : null;
}

function detectDate(text) {
  const m = text.match(/(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})/);
  if (m) {
    let y = parseInt(m[3]);
    if (y < 100) y += 2000;
    return `${y}-${String(m[2]).padStart(2,'0')}-${String(m[1]).padStart(2,'0')}`;
  }
  return new Date().toISOString().slice(0, 10);
}

function detectMeters(text) {
  const w = text.match(/น้ำ\s*(\d+)/);
  const e = text.match(/ไฟ\s*(\d+)/);
  if (w && e) return { water: parseInt(w[1]), elec: parseInt(e[1]) };
  return null;
}

// ── Date formatters ───────────────────────────────────────────────────────────
const TH_MONTHS = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
function thaiMonth(iso) {
  const d = new Date(iso);
  return `${TH_MONTHS[d.getMonth()]} ${d.getFullYear() + 543}`;
}
function thaiDate(iso) {
  const d = new Date(iso);
  return `${d.getDate()} ${TH_MONTHS[d.getMonth()]} ${d.getFullYear() + 543}`;
}
function fmt(n) { return Number(n).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

// สถานะค่าเช่ารอบเดือนนี้: 🕒 ยังไม่ถึงกำหนด (รวมวันครบกำหนด) / ❌ ต้องตาม / ✅ รับแล้ว
async function rentCycleStatus(byRoom, indent = '  ') {
  const thaiNow = new Date(Date.now() + 7 * 3600 * 1000);
  const month = thaiNow.toISOString().slice(0, 7);
  const day = thaiNow.getUTCDate();
  const monthName = TH_MONTHS[Number(month.slice(5)) - 1];
  const baht = n => `฿${n.toLocaleString('th-TH')}`;
  const rooms = Object.entries(ROOMS).sort((a, b) => a[1].dueDay - b[1].dueDay || a[0].localeCompare(b[0], 'th'));

  const lines = await Promise.all(rooms.map(async ([room, { rent, dueDay }]) => {
    const ledger = await getRentHistory(room, rent, 120);
    const out = ledger
      .filter(e => e.month < month && e.owed > 0)
      .map(e => `❌ ${room} ${baht(e.owed)} ค้างเดือน ${TH_MONTHS[Number(e.month.slice(5)) - 1]}`);
    const current = ledger.find(e => e.month === month);
    const owed = current ? current.owed : Math.max(0, rent - (byRoom[room] || 0));
    if (owed <= 0)          out.push(`✅ ${room} ${baht(rent)} รับแล้ว`);
    else if (day <= dueDay) out.push(`🕒 ${room} ${baht(owed)} ครบกำหนด ${dueDay} ${monthName}`);
    else                    out.push(`❌ ${room} ${baht(owed)} เลยกำหนด (${dueDay} ${monthName})`);
    return out;
  }));

  return { title: `🏠 ค่าเช่า รอบ ${monthName}`, lines: lines.flat().map(l => indent + l) };
}

// สรุปสถานะส่งธนาคาร (ส่งจริงเท่าไร / ค้างส่งเท่าไร) ใช้ร่วมกันทุกหน้าจอ
function bankSendSummary(s, indent = '') {
  let lines;
  if (s.bankRemaining <= 0) {
    lines = [s.bankSentAmount > 0 ? `✅ ส่งธนาคารครบ ฿${fmt(s.bankSentAmount)}` : '✅ ไม่มียอดค้างส่งธนาคาร'];
  } else if (s.bankSentAmount <= 0) {
    lines = [`⏳ ยังไม่ส่งธนาคาร (ค้างส่ง ฿${fmt(s.bankRemaining)})`];
  } else {
    lines = [
      `📤 ส่งธนาคารเดือนนี้ ฿${fmt(s.bankSentAmount)} / ฿${fmt(s.bankRequired)}`,
      `⏳ ค้างส่งอีก ฿${fmt(s.bankRemaining)}`,
    ];
  }
  return lines.map(l => indent + l).join('\n');
}

function buildWaterPreview(s) {
  const { areeUnits, kaidamUnits, totalUnits, pwaBill, meeUnits, meeStandalone, calcRate, lastRate, lastSubUnits, isNear, rateWarning, month, rate } = s;
  const areeAmt   = areeUnits * rate;
  const kaidamAmt = kaidamUnits * rate;
  const meeAmt    = +(pwaBill - areeAmt - kaidamAmt).toFixed(2);
  const meeRate   = +(meeAmt / meeUnits).toFixed(2);
  const TH_M = ['','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
  const [my, mm] = month.split('-');
  const monthThai = TH_M[parseInt(mm)] + ' ' + (parseInt(my) + 543);
  let note = '';
  if (lastRate && lastRate !== calcRate) note = `\n\n💡 สูตร: ฿${calcRate}/หน่วย | เดือนที่แล้ว: ฿${lastRate}/หน่วย`;
  if (isNear) note += `\n📊 หน่วยใกล้เคียงเดือนก่อน (${lastSubUnits}→${areeUnits + kaidamUnits} หน่วย) → แนะนำคงอัตราเดิม`;
  if (rateWarning) note += `\n\n⚠️ อัตราจากสูตรผิดปกติ (฿${calcRate}/หน่วย) กรุณาตรวจสอบหน่วย/ยอด PWA ที่กรอกก่อนยืนยัน`;
  return `💧 ตัวอย่างบิลประปา ${monthThai}\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `📊 PWA รวม ${totalUnits} หน่วย: ฿${fmt(pwaBill)}\n\n` +
    `🏠 หมี่  : ${meeUnits} หน่วย → ฿${fmt(meeAmt)} (฿${meeRate}/หน่วย)\n` +
    `   (อัตราประปาเดี่ยว: ฿${fmt(meeStandalone)})\n` +
    `👤 อารี  : ${areeUnits} หน่วย × ฿${rate} = ฿${fmt(areeAmt)}\n` +
    `👤 ไข่ดำ : ${kaidamUnits} หน่วย × ฿${rate} = ฿${fmt(kaidamAmt)}\n` +
    `━━━━━━━━━━━━━━━━━━━━` + note;
}

// ── Webhook ───────────────────────────────────────────────────────────────────
// ── Session state (guided input) ─────────────────────────────────────────────
const SESSION = new Map(); // userId → { step, data }
const SECTION = new Map(); // userId → 'rental'|'rubber'|'bank'|'water' (คงอยู่ข้ามคำสั่ง)

function sectionQR(userId) {
  const s = SECTION.get(userId);
  if (s === 'bank')   return QR_BANK;
  if (s === 'water')  return QR_WATER;
  if (s === 'rubber') return QR_RUBBER;
  return QR_RENTAL;
}

let _lastHook = null;

// ── จำกัดผู้ใช้: ตั้ง ALLOWED_USER_IDS (คั่นด้วย ,) ใน Render ถ้ายังไม่ตั้ง ใช้ได้ทุกคนเหมือนเดิม ──
const QR_MY_ID = { items: [{ type:'action', action:{ type:'message', label:'🪪 ไอดีของฉัน', text:'ไอดีของฉัน' } }] };
function allowedUserIds() {
  return (process.env.ALLOWED_USER_IDS || '').split(/[\s,]+/).filter(Boolean);
}
function isAllowedUser(userId) {
  const list = allowedUserIds();
  return !list.length || list.includes(userId) || userId === process.env.LINE_OWNER_ID;
}

app.post('/webhook', async (req, res) => {
  res.sendStatus(200);
  const sig = req.headers['x-line-signature'];
  const computed = SECRET ? crypto.createHmac('sha256', SECRET).update(req.body).digest('base64') : 'NO_SECRET';
  _lastHook = { time: new Date().toISOString(), sig, computed, match: sig === computed, body: req.body.toString().slice(0, 300) };
  let sigOk = false;
  try { sigOk = verifySig(req.body, sig); } catch(e) { console.log('❌ verifySig threw:', e.message); }
  if (!sigOk) {
    console.log('❌ Signature mismatch — sig:', sig);
    return;
  }
  console.log('✅ Webhook received');

  const events = JSON.parse(req.body.toString()).events || [];

  for (const ev of events) {
    if (ev.type !== 'message' || ev.message.type !== 'text') continue;
    const text   = ev.message.text.trim();
    const rt     = ev.replyToken;
    const userId = ev.source?.userId || 'unknown';
    if (/^ไอดีของฉัน$/.test(text)) {
      await replyMulti(rt, ['🪪 รหัสผู้ใช้ของคุณอยู่ในข้อความถัดไป', userId], QR_MY_ID).catch(e => console.error('reply id error:', e.message));
      continue;
    }
    if (!isAllowedUser(userId)) {
      await reply(rt, '🔒 บอทนี้ใช้ได้เฉพาะผู้ที่ได้รับอนุญาต', QR_MY_ID).catch(e => console.error('reply deny error:', e.message));
      continue;
    }
    // เก็บ userId เจ้าของ (เฉพาะผู้ได้รับอนุญาต)
    if (!OWNER_ID) OWNER_ID = userId;
    // คำสั่งหลัก — ล้าง session ทิ้งก่อนเสมอ
    const MAIN_CMDS = /^(ห้องเช่า|สวนยาง|ภาพรวม|ค่าเช่า|เช่า|รับเงิน|ค่าน้ำไฟ|ประวัติรายรับ|สรุป|รายรับ|มิเตอร์|ยอดค้าง|ยอดค้างไท|ประวัติยาง|สรุปยาง|ขายยาง|เบิกเงิน|คืนเงิน|บันทึกมิเตอร์|รับเงินแล้ว|หนี้บ้าน|รับเงินหนี้บ้าน|ยอดค้างบ้าน|ส่งธนาคารแล้ว|ประวัติหนี้บ้าน|น้ำพ่วง|ออกบิลประปา|บันทึกน้ำพ่วง|ยอดค้างน้ำ|จ่ายหมี่แล้ว|ประวัติน้ำอารี|ประวัติน้ำไข่ดำ|ยอดค้างทั้งหมด|สรุปทั้งหมด|help|ช่วย|วิธีใช้|menu|เมนู)$/i;
    if (MAIN_CMDS.test(text)) SESSION.delete(userId);
    let sess = SESSION.get(userId);

    try {
      // ── ยกเลิก guided flow ───────────────────────────────────────────────
      if (/^ยกเลิก$/i.test(text)) {
        SESSION.delete(userId);
        await reply(rt, '↩️ ยกเลิกแล้วครับ', QR_RENTAL);
        continue;
      }

      // ── Guided: รอมิเตอร์น้ำ ─────────────────────────────────────────────
      if (sess?.step === 'water') {
        const w = parseInt(text.replace(/,/g,''));
        if (isNaN(w)) { await reply(rt, '❌ ใส่แค่ตัวเลขครับ เช่น 603', QR_GUIDED); continue; }
        SESSION.set(userId, { step: 'elec', water: w, wPrev: sess.wPrev, ePrev: sess.ePrev });
        await reply(rt, `⚡ มิเตอร์ไฟ = ? (ครั้งก่อน: ${sess.ePrev})`, QR_GUIDED);
        continue;
      }

      // ── Guided: รอมิเตอร์ไฟ ─────────────────────────────────────────────
      if (sess?.step === 'elec') {
        const e = parseInt(text.replace(/,/g,''));
        if (isNaN(e)) { await reply(rt, '❌ ใส่แค่ตัวเลขครับ เช่น 4900', QR_GUIDED); continue; }
        SESSION.delete(userId);
        const wPrev = sess.wPrev, ePrev = sess.ePrev;
        const wUnits = sess.water - wPrev;
        const eUnits = e - ePrev;
        const wCost  = +(wUnits * 19.3 * 1.07).toFixed(2);
        const eCost  = +(eUnits * 3.85 * 1.32).toFixed(2);
        const total  = +(wCost + eCost).toFixed(2);
        const date   = new Date().toISOString().slice(0, 10);
        const month  = thaiMonth(date);
        await appendWaterElec([month, wPrev, sess.water, wUnits, wCost, ePrev, e, eUnits, eCost, total]);
        // เก็บยอดไว้รอกด "รับเงินแล้ว"
        SESSION.set(userId, { step: 'pending_payment', total, date, room: 'ห้อง 3' });
        const billUrl = `https://pong-openclaw.github.io/farm-dashboard/bill.html`
          + `?wPrev=${wPrev}&wCurr=${sess.water}&ePrev=${ePrev}&eCurr=${e}`
          + `&date=${date}&status=original`
          + `&tenant=%E0%B8%99%E0%B8%B2%E0%B8%A2+%E0%B8%AA%E0%B8%B2%E0%B8%99%E0%B8%B4%E0%B8%95%E0%B8%A2%E0%B9%8C+%E0%B8%9A%E0%B8%B1%E0%B8%A7%E0%B8%AA%E0%B8%87%E0%B8%84%E0%B9%8C`;
        const qr = { items: [
          { type:'action', action:{ type:'message', label:`✅ รับเงินแล้ว ฿${fmt(total)}`, text:'รับเงินแล้ว' } },
          ...QR_RENTAL.items
        ]};
        const msg = { type:'text', quickReply: qr, text:
          `✅ บันทึกค่าน้ำไฟแล้ว\n\n`
          + `💧 น้ำ: ${wPrev}→${sess.water} = ${wUnits} หน่วย → ฿${fmt(wCost)}\n`
          + `⚡ ไฟ: ${ePrev}→${e} = ${eUnits} หน่วย → ฿${fmt(eCost)}\n`
          + `💰 รวม: ฿${fmt(total)}\n\n`
          + `🖨️ บิล:\n${billUrl}`
        };
        await fetch('https://api.line.me/v2/bot/message/reply',{
          method:'POST', headers:{'Authorization':`Bearer ${TOKEN}`,'Content-Type':'application/json'},
          body: JSON.stringify({ replyToken: rt, messages: [msg] })
        });
        continue;
      }

      // ── รับเงินค่าน้ำไฟแล้ว (ใช้ได้ตลอด ดึงยอดจาก Sheets) ───────────────
      if (/รับเงินแล้ว/i.test(text)) {
        const bill = await getLastWaterElecBill();
        if (!bill) { await reply(rt, '❌ ไม่พบข้อมูลบิลครับ'); continue; }
        const date = new Date().toISOString().slice(0, 10);
        await appendRent([date, 'ห้อง 3', 'ค่าน้ำไฟ', bill.total, 'รับแล้ว', bill.month]);
        SESSION.delete(userId);
        await reply(rt, `✅ บันทึกรับเงิน ฿${fmt(bill.total)} ค่าน้ำไฟ ห้อง 3 (${bill.month}) แล้วครับ`);
        continue;
      }

      // ── มิเตอร์น้ำไฟ ──────────────────────────────────────────────────────
      const meters = detectMeters(text);
      if (meters) {
        const { wPrev, ePrev } = await getLastMeters();
        const wUnits = meters.water - wPrev;
        const eUnits = meters.elec  - ePrev;
        const wCost  = +(wUnits * 19.3 * 1.07).toFixed(2);
        const eCost  = +(eUnits * 3.85 * 1.32).toFixed(2);
        const total  = +(wCost + eCost).toFixed(2);
        const date   = detectDate(text);
        const month  = thaiMonth(date);

        await appendWaterElec([month, wPrev, meters.water, wUnits, wCost, ePrev, meters.elec, eUnits, eCost, total]);

        const billUrl = `https://pong-openclaw.github.io/farm-dashboard/bill.html`
          + `?wPrev=${wPrev}&wCurr=${meters.water}&ePrev=${ePrev}&eCurr=${meters.elec}`
          + `&date=${date}&status=original`
          + `&tenant=%E0%B8%99%E0%B8%B2%E0%B8%A2+%E0%B8%AA%E0%B8%B2%E0%B8%99%E0%B8%B4%E0%B8%95%E0%B8%A2%E0%B9%8C+%E0%B8%9A%E0%B8%B1%E0%B8%A7%E0%B8%AA%E0%B8%87%E0%B8%84%E0%B9%8C`;

        await reply(rt,
          `✅ บันทึกค่าน้ำไฟแล้ว\n\n`
          + `💧 น้ำ: ${wPrev}→${meters.water} = ${wUnits} หน่วย → ฿${fmt(wCost)}\n`
          + `⚡ ไฟ: ${ePrev}→${meters.elec} = ${eUnits} หน่วย → ฿${fmt(eCost)}\n`
          + `💰 รวม: ฿${fmt(total)}\n\n`
          + `🖨️ บิล (กดพิมพ์ได้เลย):\n${billUrl}`
        );
        continue;
      }

      // ── ตั้ง section ตามเมนูที่กด ────────────────────────────────────────────
      if (/^ห้องเช่า|รับเงิน|ค่าเช่า|ยอดค้าง|สรุป|ประวัติรายรับ|ประวัติเช่า|บันทึกมิเตอร์$/i.test(text)) SECTION.set(userId, 'rental');
      else if (/^สวนยาง|ขายยาง|เบิกเงิน|คืนเงิน|ยอดค้างไท|ประวัติยาง|สรุปยาง|ค่าปุ๋ย|ค่าน้ำมัน$/i.test(text)) SECTION.set(userId, 'rubber');
      else if (/^หนี้บ้าน|รับเงินหนี้บ้าน|เลือกรับเงิน|ยอดค้างบ้าน|ส่งธนาคารแล้ว|ประวัติหนี้บ้าน$/i.test(text)) SECTION.set(userId, 'bank');
      else if (/^น้ำพ่วง|ออกบิลประปา|บันทึกน้ำพ่วง|ยอดค้างน้ำ|จ่ายหมี่แล้ว|ประวัติน้ำอารี|ประวัติน้ำไข่ดำ|บิลอารีล่าสุด|บิลไข่ดำล่าสุด|รับเงินน้ำอารี|รับเงินน้ำไข่ดำ$/i.test(text)) SECTION.set(userId, 'water');
      else if (/^ยอดค้างทั้งหมด|สรุปทั้งหมด$/i.test(text)) SECTION.set(userId, 'rental');

      // ── Rich Menu: ห้องเช่า ──────────────────────────────────────────────
      if (/^ห้องเช่า$/i.test(text)) {
        const qr = { items: [
          { type:'action', action:{ type:'message', label:'💰 รับเงิน',   text:'รับเงิน' } },
          { type:'action', action:{ type:'message', label:'💧 น้ำ/ไฟ',    text:'บันทึกมิเตอร์' } },
          { type:'action', action:{ type:'message', label:'⏰ ยอดค้าง',   text:'ยอดค้าง' } },
          { type:'action', action:{ type:'message', label:'📊 สรุป',      text:'สรุป' } },
          { type:'action', action:{ type:'message', label:'📋 ประวัติ',   text:'ประวัติรายรับ' } },
        ]};
        await fetch('https://api.line.me/v2/bot/message/reply', {
          method:'POST', headers:{ Authorization:`Bearer ${TOKEN}`, 'Content-Type':'application/json' },
          body: JSON.stringify({ replyToken: rt, messages: [{ type:'text', text:'🏠 ห้องเช่า — เลือกได้เลยครับ', quickReply: qr }] })
        });
        continue;
      }

      // ── รับเงิน (sub-menu หลัก) ──────────────────────────────────────────
      if (/^รับเงิน$/i.test(text)) {
        await fetch('https://api.line.me/v2/bot/message/reply', {
          method:'POST', headers:{ Authorization:`Bearer ${TOKEN}`, 'Content-Type':'application/json' },
          body: JSON.stringify({ replyToken: rt, messages: [{ type:'text', text:'💰 รายรับ — เลือกประเภทครับ', quickReply: QR_INCOME }] })
        });
        continue;
      }

      // ── ค่าน้ำไฟ → รับเงินแล้วทันที ─────────────────────────────────────
      if (/^ค่าน้ำไฟ$/i.test(text)) {
        const bill = await getLastWaterElecBill();
        if (!bill) { await reply(rt, '❌ ยังไม่มีบิลค่าน้ำไฟครับ', QR_INCOME); continue; }
        await fetch('https://api.line.me/v2/bot/message/reply', {
          method:'POST', headers:{ Authorization:`Bearer ${TOKEN}`, 'Content-Type':'application/json' },
          body: JSON.stringify({ replyToken: rt, messages: [{ type:'text',
            text: `💧 ค่าน้ำ/ไฟ บิลล่าสุด\n\n📅 ${bill.month}\n💰 ฿${fmt(bill.total)}\n\nรับเงินแล้วหรือยัง?`,
            quickReply: { items: [
              { type:'action', action:{ type:'message', label:`✅ รับแล้ว ฿${fmt(bill.total)}`, text:'รับเงินแล้ว' } },
              { type:'action', action:{ type:'message', label:'↩️ กลับ', text:'รับเงิน' } },
            ]}
          }] })
        });
        continue;
      }

      // ── ประวัติรายรับ ─────────────────────────────────────────────────────
      if (/^ประวัติรายรับ$/i.test(text)) {
        const rows = await getRecentIncome(8);
        if (rows.length === 0) { await reply(rt, 'ยังไม่มีรายรับครับ', QR_RENTAL); continue; }
        const lines = rows.map(r => {
          const type = r[2] === 'ค่าน้ำไฟ' ? ' · 💧น้ำ/ไฟ' : '';
          return `  ${r[0]} · ${r[1]}${type} · ฿${(+r[3]).toLocaleString('th-TH')}`;
        }).join('\n');
        await reply(rt, `📋 ประวัติรายรับล่าสุด\n\n${lines}`, QR_RENTAL);
        continue;
      }

      // ── ประวัติเช่ารายห้อง (แสดงเฉพาะเดือนที่ tag แล้ว หลังเริ่มระบบ month-tracking) ──
      if (/^ประวัติเช่า/i.test(text)) {
        const room = detectRoom(text);
        if (!room) { await reply(rt, '❌ ระบุห้องด้วยครับ เช่น "ประวัติเช่าห้อง3" หรือ "ประวัติเช่าคอนโด"', QR_RENTAL); continue; }
        const [history, arrears] = await Promise.all([
          getRentHistory(room, ROOMS[room].rent, 6),
          getRentArrears(room, ROOMS[room].rent),
        ]);
        if (history.length === 0) {
          await reply(rt, `📜 ${room} — ยังไม่มีประวัติที่ระบบติดตามเดือน (เริ่มนับตั้งแต่การรับเงินครั้งถัดไป)`, QR_RENTAL);
          continue;
        }
        const lines = history.map(h => {
          const status = h.paid >= ROOMS[room].rent ? '✅' : '❌';
          return `  ${status} ${h.month} — ฿${h.paid.toLocaleString('th-TH')} / ฿${ROOMS[room].rent.toLocaleString('th-TH')}`;
        }).join('\n');
        await reply(rt,
          `📜 ประวัติค่าเช่า${room}\n\n${lines}` +
          (arrears.monthsOwed > 0 ? `\n\n⚠️ ค้างสะสม ${arrears.monthsOwed} เดือน รวม ฿${arrears.totalOwed.toLocaleString('th-TH')}` : '\n\n🎉 ไม่มีค้าง'),
          QR_RENTAL
        );
        continue;
      }

      // ── Rich Menu: สวนยาง ─────────────────────────────────────────────────
      if (/^สวนยาง$/i.test(text)) {
        await reply(rt, '🌿 สวนยาง — เลือกได้เลยครับ', QR_RUBBER);
        continue;
      }

      // ── สวนยาง: ขายยาง (guided 4 ขั้น) ──────────────────────────────────
      if (/^ขายยาง$/i.test(text)) {
        SESSION.set(userId, { step: 'rubber_gross' });
        await reply(rt, '🌿 ขายยาง (ขั้น 1/5)\n\n⚖️ น้ำหนักรวม (กก.)? เช่น 365', QR_GUIDED);
        continue;
      }
      if (sess?.step === 'rubber_gross') {
        const gross = parseFloat(text.replace(/,/g, ''));
        if (isNaN(gross) || gross <= 0) { await reply(rt, '❌ ใส่ตัวเลขครับ เช่น 365', QR_GUIDED); continue; }
        SESSION.set(userId, { ...sess, step: 'rubber_moisture', gross });
        await reply(rt, `📝 รวม ${gross} กก. (ขั้น 2/5)\n\n💧 ร้านหักน้ำหนัก (กก.)? เช่น 73`, QR_GUIDED);
        continue;
      }
      if (sess?.step === 'rubber_moisture') {
        const deductKg = parseFloat(text.replace(/,/g, ''));
        if (isNaN(deductKg) || deductKg < 0 || deductKg >= sess.gross) { await reply(rt, `❌ ใส่ กก. ที่หัก (ต้องน้อยกว่า ${sess.gross}) ครับ เช่น 73`, QR_GUIDED); continue; }
        const net = +(sess.gross - deductKg).toFixed(1);
        SESSION.set(userId, { ...sess, step: 'rubber_price', deductKg, net });
        await reply(rt, `📝 หัก ${deductKg} กก. → สุทธิ ${net} กก. (ขั้น 3/5)\n\n💵 ราคา/กก.? เช่น 38`, QR_GUIDED);
        continue;
      }
      if (sess?.step === 'rubber_price') {
        const price = parseFloat(text.replace(/,/g, ''));
        if (isNaN(price) || price <= 0) { await reply(rt, '❌ ใส่ตัวเลขครับ เช่น 38', QR_GUIDED); continue; }
        const total      = +(sess.net * price).toFixed(2);
        const halfOwner  = +(total / 2).toFixed(2);
        const halfWorker = +(total - halfOwner).toFixed(2);
        SESSION.set(userId, { ...sess, step: 'rubber_repay', price, total, halfOwner, halfWorker });
        await reply(rt,
          `📝 ยอดขาย ฿${fmt(total)} (ขั้น 4/5)\n`
          + `  🏠 เจ้าของ ฿${fmt(halfOwner)}\n`
          + `  👷 ไท ฿${fmt(halfWorker)}\n\n`
          + `⚠️ ยังไม่บันทึก — ตอบต่ออีก 2 ข้อ\n`
          + `💳 ไทคืนเงินรอบนี้? (บาท หรือ 0)`,
          QR_GUIDED
        );
        continue;
      }
      if (sess?.step === 'rubber_repay') {
        const repay = parseFloat(text.replace(/,/g, '')) || 0;
        if (isNaN(repay) || repay < 0) { await reply(rt, '❌ ใส่ตัวเลขครับ หรือ 0', QR_GUIDED); continue; }
        SESSION.set(userId, { ...sess, step: 'rubber_advance', repay });
        await reply(rt, `📝 คืน ฿${fmt(repay)} (ขั้น 5/5)\n\n📥 ไทเบิกใหม่รอบนี้? (บาท หรือ 0)`, QR_GUIDED);
        continue;
      }
      if (sess?.step === 'rubber_advance') {
        const advance = parseFloat(text.replace(/,/g, '')) || 0;
        if (isNaN(advance) || advance < 0) { await reply(rt, '❌ ใส่ตัวเลขครับ หรือ 0', QR_GUIDED); continue; }
        SESSION.delete(userId);
        const { gross, deductKg, net, price, total, halfOwner, halfWorker, repay } = sess;
        const toOwner    = +(halfOwner + repay).toFixed(2);
        const workerNet  = +(halfWorker - repay).toFixed(2);
        const date       = new Date().toISOString().slice(0, 10);
        const moisture   = +(deductKg / gross * 100).toFixed(2);
        const note       = `หัก ${deductKg} กก. (${moisture}%)`;
        // A-M: วันที่, รวม, สุทธิ, ราคา, ยอดขาย, เจ้าของ, คนตัด, คืน, โอนเจ้าของ, คนตัดสุทธิ, ความชื้น%, หมายเหตุ, เบิกใหม่
        await appendRubberSale([date, gross, net, price, total, halfOwner, halfWorker, repay, toOwner, workerNet, moisture, note, advance || '']);
        // อัปเดต ติดตามหนี้
        if (repay > 0) await appendDebtRecord(date, `คืนหนี้ รอบ ${date}`, 0, repay, '');
        if (advance > 0) await appendDebtRecord(date, `เบิกใหม่ รอบ ${date}`, advance, 0, '');
        const bal = await getWorkerBalance();
        await reply(rt,
          `✅ บันทึกขายยางแล้ว\n\n`
          + `⚖️ ${gross} กก. หัก ${deductKg} กก. → สุทธิ ${net} กก.\n`
          + `💵 ฿${price}/กก. = ฿${fmt(total)}\n`
          + `🏠 โอนเจ้าของ: ฿${fmt(toOwner)}\n`
          + `👷 ไทได้รับ: ฿${fmt(workerNet)}\n\n`
          + `💳 ยอดค้างไท: ฿${fmt(bal)}`,
          QR_RUBBER
        );
        continue;
      }

      // ── สวนยาง: เบิกเงินไท (กลางรอบ) ───────────────────────────────────
      if (/^เบิกเงิน$/i.test(text)) {
        SESSION.set(userId, { step: 'worker_draw' });
        await reply(rt, '👷 ไท เบิกเงินเท่าไหร่? (บาท)', QR_GUIDED);
        continue;
      }
      if (sess?.step === 'worker_draw') {
        const amt = parseFloat(text.replace(/,/g, ''));
        if (isNaN(amt) || amt <= 0) { await reply(rt, '❌ ใส่ตัวเลขครับ', QR_GUIDED); continue; }
        SESSION.delete(userId);
        const date = new Date().toISOString().slice(0, 10);
        await appendRubberSale([date, '', '', '', '', '', '', '', '', '', '', 'เบิกกลางรอบ', amt]);
        await appendDebtRecord(date, 'เบิกกลางรอบ', amt, 0, 'คนงานเบิกเงิน (ระหว่างรอบ)');
        const bal = await getWorkerBalance();
        await reply(rt, `✅ ไท เบิก ฿${fmt(amt)} แล้ว\n💳 ยอดค้างไท: ฿${fmt(bal)}`, QR_RUBBER);
        continue;
      }

      // ── สวนยาง: คืนเงินไท (กลางรอบ) ─────────────────────────────────────
      if (/^คืนเงิน$/i.test(text)) {
        SESSION.set(userId, { step: 'worker_repay' });
        await reply(rt, '💵 ไท คืนเงินเท่าไหร่? (บาท)', QR_GUIDED);
        continue;
      }
      if (sess?.step === 'worker_repay') {
        const amt = parseFloat(text.replace(/,/g, ''));
        if (isNaN(amt) || amt <= 0) { await reply(rt, '❌ ใส่ตัวเลขครับ', QR_GUIDED); continue; }
        SESSION.delete(userId);
        const date = new Date().toISOString().slice(0, 10);
        await appendRubberSale([date, '', '', '', '', '', '', amt, '', '', '', 'คืนกลางรอบ', '']);
        await appendDebtRecord(date, 'คืนกลางรอบ', 0, amt, '');
        const bal = await getWorkerBalance();
        await reply(rt, `✅ ไท คืน ฿${fmt(amt)} แล้ว\n💳 ยอดค้างไท: ฿${fmt(bal)}`, QR_RUBBER);
        continue;
      }

      // ── สวนยาง: ค่าปุ๋ย ─────────────────────────────────────────────────────
      if (/^ค่าปุ๋ย$/i.test(text)) {
        SESSION.set(userId, { step: 'rubber_fertilizer' });
        await reply(rt, '🌱 ค่าปุ๋ย\n\n💰 ยอดรวมค่าปุ๋ย (฿)? เช่น 2000', QR_GUIDED);
        continue;
      }
      if (sess?.step === 'rubber_fertilizer') {
        const total = parseFloat(text.replace(/,/g, ''));
        if (isNaN(total) || total <= 0) { await reply(rt, '❌ ใส่ตัวเลขครับ เช่น 2000', QR_GUIDED); continue; }
        SESSION.delete(userId);
        const half = +(total / 2).toFixed(2);
        const date = new Date().toISOString().slice(0, 10);
        await Promise.all([
          appendRubberExpense(date, 'ค่าปุ๋ย', total, half, half, ''),
          appendDebtRecord(date, 'ค่าปุ๋ย', half, 0, `ค่าปุ๋ยรวม ฿${fmt(total)}`),
        ]);
        const bal = await getWorkerBalance();
        await reply(rt,
          `✅ บันทึกค่าปุ๋ย ฿${fmt(total)} แล้วครับ\n\n`
          + `🏠 เจ้าของออก: ฿${fmt(half)}\n`
          + `👷 ไทออก: ฿${fmt(half)} (บันทึกเป็นหนี้)\n\n`
          + `💳 ยอดค้างไท: ฿${fmt(bal)}`,
          QR_RUBBER
        );
        continue;
      }

      // ── สวนยาง: ค่าน้ำมัน ───────────────────────────────────────────────────
      if (/^ค่าน้ำมัน$/i.test(text)) {
        SESSION.set(userId, { step: 'rubber_fuel' });
        await reply(rt, '⛽ ค่าน้ำมัน\n\n💰 ยอดค่าน้ำมัน (฿)? เช่น 300', QR_GUIDED);
        continue;
      }
      if (sess?.step === 'rubber_fuel') {
        const total = parseFloat(text.replace(/,/g, ''));
        if (isNaN(total) || total <= 0) { await reply(rt, '❌ ใส่ตัวเลขครับ เช่น 300', QR_GUIDED); continue; }
        SESSION.delete(userId);
        const date = new Date().toISOString().slice(0, 10);
        await appendRubberExpense(date, 'ค่าน้ำมัน', total, total, 0, '');
        await reply(rt,
          `✅ บันทึกค่าน้ำมัน ฿${fmt(total)} แล้วครับ\n\n`
          + `🏠 เจ้าของออก: ฿${fmt(total)}\n`
          + `👷 ไทออก: ฿0`,
          QR_RUBBER
        );
        continue;
      }

      // ── สวนยาง: ยอดค้างไท ────────────────────────────────────────────────
      if (/^ยอดค้างไท$/i.test(text)) {
        const bal = await getWorkerBalance();
        await reply(rt,
          `💳 ยอดค้างไท\n\n`
          + (bal > 0 ? `❌ ไท ค้างอยู่: ฿${fmt(bal)}`
            : bal < 0 ? `✅ จ่ายเกิน ฿${fmt(Math.abs(bal))} (ไท ยังมีเครดิต)`
            : `✅ ไม่มียอดค้าง`),
          QR_RUBBER
        );
        continue;
      }

      // ── สวนยาง: ประวัติยาง ───────────────────────────────────────────────
      if (/^ประวัติยาง$/i.test(text)) {
        const rows = await getRecentRubber(12);
        if (rows.length === 0) { await reply(rt, '🌿 ยังไม่มีประวัติขายยางครับ', QR_RUBBER); continue; }
        const TH_M = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
        const lines = rows.map(r => {
          const d = new Date(r[0]);
          return `📅 ${d.getDate()} ${TH_M[d.getMonth()]} ${d.getFullYear()+543}\n   ⚖️ (${r[1]})${r[2]}×${r[3]}=${fmt(r[4])}(${fmt(r[5])})`;
        });
        const bal = await getWorkerBalance();
        await reply(rt, `📜 ประวัติขายยางล่าสุด\n\n${lines.join('\n\n')}\n\n💳 ยอดค้างไท: ฿${fmt(bal)}`, QR_RUBBER);
        continue;
      }

      // ── สวนยาง: สรุปยาง ──────────────────────────────────────────────────
      if (/^สรุปยาง$/i.test(text)) {
        const [sum, exp, bal] = await Promise.all([
          getRubberSummary(), getRubberExpenseSummary(new Date().getFullYear().toString()), getWorkerBalance()
        ]);
        const TH_M = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
        const recentLines = sum.recent.map(r => {
          const d = new Date(r.date);
          return `  • ${d.getDate()} ${TH_M[d.getMonth()]} ${d.getFullYear()+543}: (${r.gross})${r.net}×${r.price}=${fmt(r.total)}(${fmt(r.halfOwner)})`;
        }).join('\n');
        const expLines = Object.entries(exp.byType)
          .map(([type, v]) => `  ${type}: ฿${fmt(v.owner)}`)
          .join('\n');
        const netProfit = +(sum.ownerBaht - exp.totalOwner).toFixed(2);
        await reply(rt,
          `🌿 สรุปสวนยาง ปี ${sum.year}\n\n`
          + `📦 รายรับ\n`
          + `  ขาย ${sum.count} รอบ — ${sum.totalKgNet.toLocaleString('th-TH')} กก.\n`
          + `  ยอดขายรวม: ฿${fmt(sum.totalBaht)}\n`
          + `  เจ้าของได้รับ (50%): ฿${fmt(sum.ownerBaht)}\n`
          + (recentLines ? `\n📅 รอบล่าสุด:\n${recentLines}\n` : '')
          + (expLines ? `\n💸 ต้นทุนเจ้าของ\n${expLines}\n  รวม: ฿${fmt(exp.totalOwner)}\n` : '\n💸 ต้นทุนเจ้าของ: ยังไม่มี\n')
          + `\n💰 กำไรสุทธิ: ฿${fmt(netProfit)}\n`
          + `\n👷 ยอดค้างไท: ฿${fmt(bal)}`,
          QR_RUBBER
        );
        continue;
      }

      // ── Rich Menu: ภาพรวม ─────────────────────────────────────────────────
      if (/^ภาพรวม$/i.test(text)) {
        const THAI_MONTHS = ['','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
        const monthName = THAI_MONTHS[new Date().getMonth() + 1];
        const [sum, bankStatus, wStatus, rubberRows, rubBal, weBill] = await Promise.all([
          getMonthlySummary(), getBankStatus(), getWaterStatus(), getRecentRubber(3), getWorkerBalance(),
          getLastWaterElecBill()
        ]);
        const wePaid = weBill ? await isWaterBillPaid(weBill.month) : false;

        // 🏠 ห้องเช่า
        const rentStatus = await rentCycleStatus(sum.byRoom);

        // 🌿 สวนยาง
        const TH_M = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
        const rubLines = rubberRows.length > 0
          ? rubberRows.map(r => {
              const d = new Date(r[0]);
              return `  • ${d.getDate()} ${TH_M[d.getMonth()]} — (${r[1]})${r[2]}×${r[3]}=${fmt(r[4])}(${fmt(r[5])})`;
            }).join('\n')
          : '  ยังไม่มีข้อมูล';

        // 🏦 หนี้บ้าน — ใช้ logic เดียวกับ handler หนี้บ้าน (ดูเดือนนี้)
        const bankLines = BANK_MEMBERS.map(n => {
          const m = bankStatus.members[n];
          if (m.thisPaid >= BANK_MONTHLY) return `✅ ${n}`;
          if (m.thisPaid > 0)             return `⚠️ ${n}`;
          return `❌ ${n}`;
        }).join(' | ');
        const bankSentLine = bankSendSummary(bankStatus, '  ');
        // แสดงยอดค้างสะสม (ถ้ามี)
        const arrearEntries = BANK_MEMBERS
          .filter(n => bankStatus.members[n].balance > 0)
          .map(n => `${n} ฿${fmt(bankStatus.members[n].balance)}`);
        const arrearLine = arrearEntries.length > 0 ? `\n  ⚠️ ค้างสะสม: ${arrearEntries.join(', ')}` : '';

        // 💧 ค่าน้ำพ่วง — แยก "ยังไม่ออกบิล" ออกจาก "ออกบิลแล้วแต่ยังไม่จ่าย"
        const waterLines = WATER_TENANTS.map(t => {
          const info = wStatus.tenants[t];
          if (!info || info.billed === 0) return `  ❓ ${t} — ยังไม่ออกบิล`;
          const b = info.balance || 0;
          if (b > 0) return `  ❌ ${t} — ค้าง ฿${fmt(b)}`;
          return info.billedThisMonth ? `  ✅ ${t} — จ่ายแล้ว` : `  ❓ ${t} — ยังไม่ออกบิลเดือนนี้`;
        }).join('\n');
        const mainLine = wStatus.lastMain
          ? (wStatus.lastMain.paid
              ? (wStatus.lastMain.isCurrentMonth ? `  ✅ จ่ายหมี่แล้ว` : `  📋 ยังไม่มีบิลเดือนนี้`)
              : `  ⏳ ยังไม่จ่ายหมี่ (฿${fmt(wStatus.lastMain.owed)})`)
          : `  📋 ยังไม่มีบิล`;

        const currentMonthTH = thaiMonth(new Date().toISOString().slice(0, 10));
        const weLine = !weBill
          ? `  💡 น้ำ/ไฟ: ยังไม่มีบิล`
          : !wePaid
            ? `  💡 น้ำ/ไฟ ${weBill.month}: ฿${fmt(weBill.wCost)}+฿${fmt(weBill.eCost)} = ฿${fmt(weBill.total)} ⏳ยังไม่รับ`
            : weBill.month === currentMonthTH
              ? `  💡 น้ำ/ไฟ ${weBill.month}: ฿${fmt(weBill.wCost)}+฿${fmt(weBill.eCost)} = ฿${fmt(weBill.total)} ✅รับแล้ว`
              : `  💡 น้ำ/ไฟ ${currentMonthTH}: ยังไม่สรุปบิล (ล่าสุด ${weBill.month} ✅จ่ายแล้ว)`;

        await reply(rt,
          `📊 ภาพรวม — ${monthName}\n`
          + `━━━━━━━━━━━━━━━━━━━━\n`
          + `${rentStatus.title}\n${rentStatus.lines.join('\n')}\n`
          + `${weLine}\n`
          + `  💰 รวม ฿${sum.total.toLocaleString('th-TH')}\n`
          + `\n🌿 สวนยาง (${rubberRows.length} รอบล่าสุด)\n${rubLines}\n`
          + `  💳 ยอดค้างไท: ฿${fmt(rubBal)}\n`
          + `\n🏦 หนี้บ้าน\n  ${bankLines}\n${bankSentLine}${arrearLine}\n`
          + `\n💧 ค่าน้ำพ่วง\n${waterLines}\n${mainLine}`
        );
        continue;
      }

      // ── ค่าเช่า → แสดงปุ่มห้อง ──────────────────────────────────────────
      if (/^ค่าเช่า$|^เช่า$/i.test(text)) {
        await fetch('https://api.line.me/v2/bot/message/reply', {
          method:'POST', headers:{ Authorization:`Bearer ${TOKEN}`, 'Content-Type':'application/json' },
          body: JSON.stringify({ replyToken: rt, messages: [{ type:'text', text:'🏠 เลือกห้องที่รับเงินครับ', quickReply: QR_ROOMS }] })
        });
        continue;
      }

      // ── ค่าเช่า ────────────────────────────────────────────────────────────
      if (/ค่าเช่า|จ่ายแล้ว|รับค่า|โอนแล้ว/i.test(text) || (/รับเงิน/i.test(text) && !/หนี้|น้ำ|พี่หมา|พี่แมว|พี่อ๊อด|อู๊ด/i.test(text))) {
        const room   = detectRoom(text);
        const amount = detectAmount(text);
        const date   = detectDate(text);

        if (room && amount) {
          const expectedAmt = ROOMS[room]?.rent || amount;
          const billMonth   = await getOldestUnpaidRentMonth(room, expectedAmt);
          await appendRent([date, room, 'ค่าเช่า', amount, 'รับแล้ว', billMonth]);
          await reply(rt, `✅ บันทึกค่าเช่า${room} ฿${amount.toLocaleString('th-TH')} วันที่ ${thaiDate(date)} แล้วครับ\n(ตัดยอดเดือน ${thaiMonth(billMonth + '-01')})`, QR_INCOME);
        } else {
          await reply(rt,
            `⚠️ ระบุห้องหรือจำนวนไม่ได้ ลองใหม่ครับ เช่น:\n`
            + `"รับค่าเช่าคอนโด 10000 วันที่ 22/04/26"\n`
            + `"รับค่าเช่าห้อง3 8000 5/4/26"`,
            QR_ROOMS
          );
        }
        continue;
      }

      // ── Help ───────────────────────────────────────────────────────────────
      if (/help|ช่วย|วิธีใช้|menu|เมนู/i.test(text)) {
        await reply(rt,
          `📋 ระบบบัญชีห้องเช่า\n\n`
          + `📊 ดูข้อมูล:\n`
          + `"สรุป" → รายรับเดือนนี้ + มิเตอร์\n`
          + `"รายรับ" → รายการล่าสุด 5 รายการ\n`
          + `"มิเตอร์" → มิเตอร์น้ำ/ไฟปัจจุบัน\n\n`
          + `💰 บันทึกค่าเช่า:\n`
          + `"รับค่าเช่าคอนโด 10000 22/04/26"\n`
          + `"รับค่าเช่าห้อง3 8000 5/4/26"\n\n`
          + `🔢 บันทึกมิเตอร์ + สร้างบิล:\n`
          + `"น้ำ 603 ไฟ 4900"\n\n`
          + `🏠 ห้องทั้งหมด:\n`
          + `• ห้อง 1 → 3,500/เดือน\n`
          + `• ห้อง 2 → 1,000/เดือน\n`
          + `• ห้อง 3 (สานิตย์) → 8,000/เดือน\n`
          + `• คอนโด (KIARA) → 10,000/เดือน`
        );
        continue;
      }

      // ── เริ่ม guided มิเตอร์ ─────────────────────────────────────────────
      if (/บันทึกมิเตอร์|ใส่มิเตอร์|มิเตอร์ใหม่/i.test(text)) {
        const { wPrev, ePrev } = await getLastMeters();
        SESSION.set(userId, { step: 'water', wPrev, ePrev });
        await reply(rt, `💧 มิเตอร์น้ำ = ? (ครั้งก่อน: ${wPrev})`, QR_GUIDED);
        continue;
      }

      // ── สรุปเดือนนี้ ──────────────────────────────────────────────────────
      if (/สรุป|summary|ภาพรวม/i.test(text)) {
        const [sum, meters] = await Promise.all([getMonthlySummary(), getLastMeters()]);
        const roomLines = Object.entries(sum.byRoom).map(([r, a]) => `  • ${r}: ฿${a.toLocaleString('th-TH')}`).join('\n');
        await reply(rt,
          `📊 สรุปเดือนนี้\n\n`
          + `💰 รายรับ: ฿${sum.total.toLocaleString('th-TH')} (${sum.count} รายการ)\n`
          + (roomLines ? roomLines + '\n' : '')
          + `\n💧 มิเตอร์น้ำปัจจุบัน: ${meters.wPrev}\n`
          + `⚡ มิเตอร์ไฟปัจจุบัน: ${meters.ePrev}`
        );
        continue;
      }

      // ── รายรับล่าสุด ──────────────────────────────────────────────────────
      if ((/รายรับ/i.test(text) || (/ล่าสุด/i.test(text) && !/บิล(อารี|ไข่ดำ)/i.test(text))) || (/ประวัติ/i.test(text) && !/น้ำ|ยาง|หนี้/i.test(text))) {
        const rows = await getRecentIncome(5);
        if (rows.length === 0) { await reply(rt, 'ยังไม่มีรายรับครับ'); continue; }
        const lines = rows.map(r => `  ${r[0]} · ${r[1]} · ฿${(+r[3]).toLocaleString('th-TH')}`).join('\n');
        await reply(rt, `💰 รายรับล่าสุด 5 รายการ:\n\n${lines}`);
        continue;
      }

      // ── มิเตอร์ ───────────────────────────────────────────────────────────
      if (/มิเตอร์|meter/i.test(text)) {
        const m = await getLastMeters();
        await reply(rt, `🔢 มิเตอร์ปัจจุบัน\n\n💧 น้ำ: ${m.wPrev}\n⚡ ไฟ: ${m.ePrev}`);
        continue;
      }

      // ══════════════════════════════════════════════════════════════════════
      // ── หนี้ธนาคาร ธอส. ────────────────────────────────────────────────
      // ══════════════════════════════════════════════════════════════════════

      if (/^หนี้บ้าน$/i.test(text)) {
        const status = await getBankStatus();
        const THAI_MONTHS = ['','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
        const now = new Date();
        const monthName = THAI_MONTHS[now.getMonth() + 1];
        const lines = BANK_MEMBERS.map(name => {
          const m = status.members[name];
          const thisMon = m.thisPaid;
          if (thisMon >= BANK_MONTHLY) return `✅ ${name} — ฿${fmt(thisMon)} ครบแล้ว`;
          if (thisMon > 0)             return `⚠️ ${name} — ฿${fmt(thisMon)} / ${fmt(BANK_MONTHLY)} (ค้าง ฿${fmt(BANK_MONTHLY - thisMon)})`;
          return `❌ ${name} — ยังไม่จ่าย (ค้าง ฿${fmt(m.balance)})`;
        });
        const totalUnpaid = Object.values(status.members).filter(m => m.balance > 0).reduce((s, m) => s + m.balance, 0);
        await reply(rt,
          `🏦 หนี้ธนาคาร ธอส. — ${monthName}\n\n`
          + lines.join('\n')
          + `\n\n💰 รวมได้เดือนนี้: ฿${fmt(status.totalCollected)} / ฿${fmt(BANK_MONTHLY * 4)}`
          + '\n' + bankSendSummary(status)
          + (totalUnpaid > 0 ? `\n\n💳 ยอดค้างสะสมทั้งหมด: ฿${fmt(totalUnpaid)}` : ''),
          QR_BANK
        );
        continue;
      }

      // รับเงินหนี้บ้าน → เลือกชื่อ
      if (/^รับเงินหนี้บ้าน$/i.test(text)) {
        const qr = { items: BANK_MEMBERS.map(n => ({
          type:'action', action:{ type:'message', label:n, text:`เลือกรับเงิน ${n}` }
        })).concat([{ type:'action', action:{ type:'message', label:'↩️ กลับ', text:'หนี้บ้าน' } }]) };
        await fetch('https://api.line.me/v2/bot/message/reply', {
          method:'POST', headers:{ Authorization:`Bearer ${TOKEN}`, 'Content-Type':'application/json' },
          body: JSON.stringify({ replyToken: rt, messages: [{ type:'text', text:'💵 เลือกคนที่รับเงินครับ', quickReply: qr }] })
        });
        continue;
      }

      // กดชื่อสมาชิก → แสดงตัวเลือก จ่ายครบ / ระบุจำนวน
      {
        const mBankName = text.match(/^เลือกรับเงิน\s*(พี่หมา|พี่แมว|พี่อ๊อด|อู๊ด)$/i);
        if (mBankName) {
          const name = mBankName[1];
          SECTION.set(userId, 'bank');
          const status = await getBankStatus();
          const balance = status.members[name].balance;
          SESSION.set(userId, { step: 'bank_pay_name', name });
          const qr = { items: [
            { type:'action', action:{ type:'message', label:`✅ จ่ายครบ ฿${fmt(BANK_MONTHLY)}`, text:'จ่ายเต็ม' } },
            { type:'action', action:{ type:'message', label:'✏️ ระบุจำนวน', text:'ระบุจำนวน' } },
            { type:'action', action:{ type:'message', label:'❌ ยกเลิก', text:'ยกเลิก' } },
          ]};
          await reply(rt, `💵 รับเงิน${name}\n💳 ยอดค้าง: ฿${fmt(balance)}\n\nเลือกได้เลยครับ`, qr);
          continue;
        }
      }

      // กด "จ่ายเต็ม" → บันทึกเต็มจำนวนทันที
      if (/^จ่ายเต็ม$/i.test(text) && sess?.step === 'bank_pay_name') {
        SESSION.delete(userId);
        const { name } = sess;
        await appendBankPayment(name, BANK_MONTHLY);
        const status = await getBankStatus();
        const balance = status.members[name].balance;
        await reply(rt,
          `✅ รับเงิน${name} ฿${fmt(BANK_MONTHLY)} แล้วครับ\n`
          + (balance <= 0 ? `🎉 ${name} ไม่มียอดค้างแล้ว` : `💳 ${name} ยังค้างอยู่: ฿${fmt(balance)}`),
          QR_BANK
        );
        continue;
      }

      // กด "ระบุจำนวน" → ถามตัวเลข
      if (/^ระบุจำนวน$/i.test(text) && sess?.step === 'bank_pay_name') {
        SESSION.set(userId, { step: 'bank_pay_amount', name: sess.name });
        await reply(rt, `✏️ พิมพ์จำนวนที่รับครับ (บาท)`, QR_GUIDED);
        continue;
      }

      // guided: รอจำนวนเงิน
      if (sess?.step === 'bank_pay_amount') {
        const amt = parseFloat(text.replace(/,/g, ''));
        if (isNaN(amt) || amt <= 0) { await reply(rt, '❌ ใส่ตัวเลขครับ เช่น 2000', QR_GUIDED); continue; }
        SESSION.delete(userId);
        const { name } = sess;
        await appendBankPayment(name, amt);
        const status = await getBankStatus();
        const balance = status.members[name].balance;
        await reply(rt,
          `✅ รับเงิน${name} ฿${fmt(amt)} แล้วครับ\n`
          + (balance <= 0 ? `🎉 ${name} ไม่มียอดค้างแล้ว` : `💳 ${name} ยังค้างอยู่: ฿${fmt(balance)}`),
          QR_BANK
        );
        continue;
      }

      // พิมพ์เองตรงๆ: "รับเงินพี่หมา 3575"
      {
        const mBank = text.match(/^รับเงิน(พี่หมา|พี่แมว|พี่อ๊อด|อู๊ด)\s+(\d[\d,]*)/i);
        if (mBank) {
          const name   = mBank[1];
          const amount = parseInt(mBank[2].replace(/,/g, ''));
          SECTION.set(userId, 'bank');
          await appendBankPayment(name, amount);
          const status = await getBankStatus();
          const balance = status.members[name].balance;
          await reply(rt,
            `✅ รับเงิน${name} ฿${fmt(amount)} แล้วครับ\n`
            + (balance <= 0 ? `🎉 ${name} ไม่มียอดค้างแล้ว` : `💳 ${name} ยังค้างอยู่: ฿${fmt(balance)}`),
            QR_BANK
          );
          continue;
        }
      }

      if (/^ยอดค้างบ้าน$/i.test(text)) {
        const status = await getBankStatus();
        const THAI_MONTHS = ['','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
        const monthName = THAI_MONTHS[new Date().getMonth() + 1];
        const lines = BANK_MEMBERS.map(name => {
          const b = status.members[name].balance;
          return b <= 0 ? `✅ ${name} — ไม่มียอดค้าง` : `❌ ${name} — ค้าง ฿${fmt(b)}`;
        });
        await reply(rt,
          `⏰ ยอดค้างหนี้บ้าน — ${monthName}\n\n` + lines.join('\n')
          + '\n\n' + bankSendSummary(status),
          QR_BANK
        );
        continue;
      }

      if (/^ส่งธนาคารแล้ว$/i.test(text)) {
        const status = await getBankStatus();
        if (status.bankRemaining <= 0) {
          await reply(rt, `✅ ส่งธนาคารครบแล้วครับ\n` + bankSendSummary(status), QR_BANK);
          continue;
        }
        SESSION.set(userId, { step: 'bank_sent_amount' });
        const remainText = String(+status.bankRemaining.toFixed(2));
        const qr = { items: [
          { type:'action', action:{ type:'message', label:`✅ ส่งครบ ฿${fmt(status.bankRemaining)}`, text: remainText } },
          ...QR_GUIDED.items,
        ]};
        await reply(rt,
          `🏦 ส่งธนาคารเท่าไหร่ครับ?\n` + bankSendSummary(status),
          qr
        );
        continue;
      }
      if (sess?.step === 'bank_sent_amount') {
        const amt = parseFloat(text.replace(/,/g, ''));
        if (isNaN(amt) || amt <= 0) { await reply(rt, '❌ ใส่ตัวเลขครับ', QR_GUIDED); continue; }
        SESSION.delete(userId);
        await appendBankSent(amt);
        const status = await getBankStatus();
        await reply(rt, `✅ บันทึกส่งธนาคาร ฿${fmt(amt)} แล้วครับ\n` + bankSendSummary(status), QR_BANK);
        continue;
      }

      if (/^ประวัติหนี้บ้าน$/i.test(text)) {
        const history = await getBankHistory(3);
        if (history.length === 0) { await reply(rt, '📜 ยังไม่มีประวัติครับ', QR_BANK); continue; }
        const THAI_MONTHS = ['','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
        const lines = history.map(h => {
          const [y, m] = h.month.split('-');
          const mName = THAI_MONTHS[parseInt(m)];
          const entries = BANK_MEMBERS.map(name => {
            const p = h.payments[name] || 0;
            return p > 0 ? `  ${name}: ฿${fmt(p)}` : `  ${name}: ❌`;
          }).join('\n');
          return `📅 ${mName} ${parseInt(y)+543}\n${entries}`;
        });
        await reply(rt, `📜 ประวัติหนี้บ้าน\n\n` + lines.join('\n\n'), QR_BANK);
        continue;
      }

      // ══════════════════════════════════════════════════════════════════════
      // ── ค่าน้ำพ่วง ─────────────────────────────────────────────────────
      // ══════════════════════════════════════════════════════════════════════

      if (/^น้ำพ่วง$/i.test(text)) {
        const wStatus = await getWaterStatus();
        const lines = WATER_TENANTS.map(t => {
          const b = wStatus.tenants[t]?.balance || 0;
          return b <= 0 ? `✅ ${t} — ไม่มียอดค้าง` : `❌ ${t} — ค้าง ฿${fmt(b)}`;
        });
        const mainInfo = wStatus.lastMain
          ? (wStatus.lastMain.paid ? `✅ จ่ายหมี่แล้ว` : `⏳ ยังไม่จ่ายหมี่ (฿${fmt(wStatus.lastMain.owed)})`)
          : `📋 ยังไม่มีบิล`;
        await reply(rt,
          `💧 ค่าน้ำพ่วง\n\n` + lines.join('\n') + `\n\n${mainInfo}`,
          QR_WATER
        );
        continue;
      }

      // ── ออกบิลประปา: 4-step flow + preview ──────────────────────────────────
      if (/^ออกบิลประปา$|^บันทึกน้ำพ่วง$/i.test(text)) {
        const prevAree = await getLastWaterSubMeter('อารี');
        SESSION.set(userId, { step: 'water_bill_aree', prevAree });
        await reply(rt, `💧 ออกบิลประปา\n\nขั้นที่ 1/4\n💧 มิเตอร์อารีครั้งนี้?\n(ครั้งก่อน: ${prevAree})`, QR_GUIDED);
        continue;
      }
      if (sess?.step === 'water_bill_aree') {
        const m = parseInt(text.replace(/,/g, ''));
        if (isNaN(m) || m < sess.prevAree) { await reply(rt, `❌ ต้องมากกว่า ${sess.prevAree} ครับ`, QR_GUIDED); continue; }
        const prevKaidam = await getLastWaterSubMeter('ไข่ดำ');
        SESSION.set(userId, { ...sess, step: 'water_bill_kaidam', areeMeter: m, prevKaidam });
        await reply(rt, `✅ อารี: ${sess.prevAree} → ${m} (${m - sess.prevAree} หน่วย)\n\nขั้นที่ 2/4\n💧 มิเตอร์ไข่ดำครั้งนี้?\n(ครั้งก่อน: ${prevKaidam})`, QR_GUIDED);
        continue;
      }
      if (sess?.step === 'water_bill_kaidam') {
        const m = parseInt(text.replace(/,/g, ''));
        if (isNaN(m) || m < sess.prevKaidam) { await reply(rt, `❌ ต้องมากกว่า ${sess.prevKaidam} ครับ`, QR_GUIDED); continue; }
        SESSION.set(userId, { ...sess, step: 'water_bill_total_units', kaidamMeter: m });
        const areeU = sess.areeMeter - sess.prevAree;
        const kaidamU = m - sess.prevKaidam;
        await reply(rt, `✅ ไข่ดำ: ${sess.prevKaidam} → ${m} (${kaidamU} หน่วย)\n\nขั้นที่ 3/4\n🏠 หน่วยรวมบ้านทั้งหมด (จากบิล PWA)?\n(อารี+ไข่ดำ รวม ${areeU + kaidamU} หน่วย)`, QR_GUIDED);
        continue;
      }
      if (sess?.step === 'water_bill_total_units') {
        const totalUnits  = parseInt(text.replace(/,/g, ''));
        const areeUnits   = sess.areeMeter - sess.prevAree;
        const kaidamUnits = sess.kaidamMeter - sess.prevKaidam;
        const subUnits    = areeUnits + kaidamUnits;
        if (isNaN(totalUnits) || totalUnits <= subUnits) {
          await reply(rt, `❌ ต้องมากกว่า ${subUnits} หน่วย (อารี+ไข่ดำ) ครับ`, QR_GUIDED);
          continue;
        }
        SESSION.set(userId, { ...sess, step: 'water_bill_pwa_amount', totalUnits });
        await reply(rt, `✅ รวมบ้าน: ${totalUnits} หน่วย (หมี่: ${totalUnits - subUnits} หน่วย)\n\nขั้นที่ 4/4\n💰 ยอดบิล PWA รวม (บาท)?`, QR_GUIDED);
        continue;
      }
      if (sess?.step === 'water_bill_pwa_amount') {
        const pwaBill = parseFloat(text.replace(/,/g, ''));
        if (isNaN(pwaBill) || pwaBill <= 0) { await reply(rt, '❌ ใส่ยอดเงิน เช่น 1334.93', QR_GUIDED); continue; }
        const { prevAree, areeMeter, prevKaidam, kaidamMeter, totalUnits } = sess;
        const areeUnits   = areeMeter - prevAree;
        const kaidamUnits = kaidamMeter - prevKaidam;
        const subUnits    = areeUnits + kaidamUnits;
        if (subUnits === 0) {
          SESSION.delete(userId);
          await reply(rt, `❌ อารี+ไข่ดำ ไม่มีการใช้น้ำเดือนนี้เลย (0 หน่วย) คำนวณอัตราไม่ได้\nกรุณาตรวจสอบมิเตอร์แล้วเริ่ม "ออกบิลประปา" ใหม่ครับ`, QR_WATER);
          continue;
        }
        const meeUnits    = totalUnits - subUnits;
        const meeStandalone = pwaStandalone(meeUnits);
        const calcRate    = Math.floor((pwaBill - meeStandalone) / subUnits);
        const rateWarning = !Number.isFinite(calcRate) || calcRate < 0 || calcRate > 100;
        const [lastRate, lastSubUnits] = await Promise.all([getLastWaterRate(), getLastWaterSubUnits()]);
        const nearPct     = lastSubUnits ? Math.abs(subUnits - lastSubUnits) / lastSubUnits : null;
        const isNear      = !!(lastRate && nearPct !== null && nearPct <= 0.15);
        const defaultRate = isNear ? lastRate : calcRate;
        const today       = new Date().toISOString().slice(0, 10);
        const month       = today.slice(0, 7);
        const dueD        = new Date(today); dueD.setDate(dueD.getDate() + 7);
        const dueDateStr  = dueD.toISOString().slice(0, 10);
        const newSess = {
          step: 'water_bill_preview', activeRate: defaultRate,
          prevAree, areeMeter, areeUnits, prevKaidam, kaidamMeter, kaidamUnits,
          subUnits, meeUnits, totalUnits, pwaBill, meeStandalone, calcRate, lastRate, lastSubUnits, isNear, rateWarning,
          month, today, dueDateStr,
        };
        SESSION.set(userId, newSess);
        const preview = buildWaterPreview({ ...newSess, rate: defaultRate });
        const qr = { items: [
          { type:'action', action:{ type:'message', label:`✅ ยืนยัน ฿${defaultRate}/หน่วย`,        text:'ยืนยันบันทึกน้ำ' } },
          ...(lastRate && lastRate !== defaultRate ? [{ type:'action', action:{ type:'message', label:`↩️ คง ฿${lastRate}/หน่วย`, text:'ใช้อัตราเดิมน้ำ' } }] : []),
          ...(calcRate !== defaultRate ? [{ type:'action', action:{ type:'message', label:`🔄 สูตร ฿${calcRate}/หน่วย`, text:'ใช้สูตรน้ำ' } }] : []),
          { type:'action', action:{ type:'message', label:'✏️ แก้อัตรา',                           text:'แก้อัตราน้ำ' } },
          { type:'action', action:{ type:'message', label:'❌ ยกเลิก',                              text:'ยกเลิก' } },
        ]};
        await reply(rt, preview, qr);
        continue;
      }
      if (sess?.step === 'water_bill_preview') {
        const showPreview = async (rate) => {
          SESSION.set(userId, { ...sess, activeRate: rate });
          const preview = buildWaterPreview({ ...sess, rate });
          const qr = { items: [
            { type:'action', action:{ type:'message', label:`✅ ยืนยัน ฿${rate}/หน่วย`,             text:'ยืนยันบันทึกน้ำ' } },
            ...(sess.lastRate && sess.lastRate !== rate ? [{ type:'action', action:{ type:'message', label:`↩️ คง ฿${sess.lastRate}/หน่วย`, text:'ใช้อัตราเดิมน้ำ' } }] : []),
            ...(sess.calcRate !== rate ? [{ type:'action', action:{ type:'message', label:`🔄 สูตร ฿${sess.calcRate}/หน่วย`, text:'ใช้สูตรน้ำ' } }] : []),
            { type:'action', action:{ type:'message', label:'✏️ แก้อัตรา',                          text:'แก้อัตราน้ำ' } },
            { type:'action', action:{ type:'message', label:'❌ ยกเลิก',                             text:'ยกเลิก' } },
          ]};
          await reply(rt, preview, qr);
        };
        if (text === 'ใช้อัตราเดิมน้ำ' && sess.lastRate) { await showPreview(sess.lastRate); continue; }
        if (text === 'ใช้สูตรน้ำ')                        { await showPreview(sess.calcRate); continue; }
        if (text === 'แก้อัตราน้ำ') {
          SESSION.set(userId, { ...sess, step: 'water_bill_custom_rate' });
          await reply(rt, '✏️ ใส่อัตรา บาท/หน่วย ที่ต้องการ (เช่น 23)', QR_GUIDED);
          continue;
        }
        if (text === 'ยืนยันบันทึกน้ำ') {
          SESSION.delete(userId);
          const { prevAree, areeMeter, areeUnits, prevKaidam, kaidamMeter, kaidamUnits,
                  subUnits, meeUnits, totalUnits, pwaBill, month, today, dueDateStr, activeRate } = sess;
          const rate      = activeRate;
          const areeAmt   = areeUnits * rate;
          const kaidamAmt = kaidamUnits * rate;
          const meeAmt    = +(pwaBill - areeAmt - kaidamAmt).toFixed(2);
          const subTotal  = +(areeAmt + kaidamAmt).toFixed(2);
          await Promise.all([
            appendWaterMainBill(month, subUnits, subTotal),
            appendWaterBill(month, 'อารี',  prevAree,   areeMeter,   rate, today, dueDateStr),
            appendWaterBill(month, 'ไข่ดำ', prevKaidam, kaidamMeter, rate, today, dueDateStr),
            appendWaterHouseBill(month, totalUnits, pwaBill),
          ]);
          const TH_M = ['','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
          const [my, mm] = month.split('-');
          const monthThai = TH_M[parseInt(mm)] + ' ' + (parseInt(my) + 543);
          const dueD      = new Date(dueDateStr);
          const dueThai   = `${dueD.getDate()} ${TH_M[dueD.getMonth()+1]} ${dueD.getFullYear()+543}`;
          const billAree   = `━━━━━━━━━━━━━━━━━━━━\n💧 ใบแจ้งค่าน้ำประปา\n━━━━━━━━━━━━━━━━━━━━\nเดือน: ${monthThai}\nผู้เช่า: อารี\n\n📊 การใช้น้ำ\nมิเตอร์ครั้งก่อน : ${prevAree}\nมิเตอร์ครั้งนี้  : ${areeMeter}\nหน่วยที่ใช้      : ${areeUnits} หน่วย\nราคาต่อหน่วย     : ฿${rate}\n\n💰 ยอดชำระ: ฿${fmt(areeAmt)}\n\n📅 ชำระภายใน: ${dueThai}\n📍 ชำระที่: หมี่ (ห้องด้านหน้า)\n━━━━━━━━━━━━━━━━━━━━`;
          const billKaidam = `━━━━━━━━━━━━━━━━━━━━\n💧 ใบแจ้งค่าน้ำประปา\n━━━━━━━━━━━━━━━━━━━━\nเดือน: ${monthThai}\nผู้เช่า: ไข่ดำ\n\n📊 การใช้น้ำ\nมิเตอร์ครั้งก่อน : ${prevKaidam}\nมิเตอร์ครั้งนี้  : ${kaidamMeter}\nหน่วยที่ใช้      : ${kaidamUnits} หน่วย\nราคาต่อหน่วย     : ฿${rate}\n\n💰 ยอดชำระ: ฿${fmt(kaidamAmt)}\n\n📅 ชำระภายใน: ${dueThai}\n📍 ชำระที่: หมี่ (ห้องด้านหน้า)\n━━━━━━━━━━━━━━━━━━━━`;
          const billMee    = `━━━━━━━━━━━━━━━━━━━━\n💧 สรุปค่าน้ำพ่วง\n━━━━━━━━━━━━━━━━━━━━\nเดือน: ${monthThai}\nบิล PWA: ${totalUnits} หน่วย = ฿${fmt(pwaBill)}\n\n👤 อารี  : ${areeUnits} หน่วย × ฿${rate} = ฿${fmt(areeAmt)}\n👤 ไข่ดำ : ${kaidamUnits} หน่วย × ฿${rate} = ฿${fmt(kaidamAmt)}\n\n💰 รวมที่จะได้รับ: ฿${fmt(subTotal)}\n🏠 ส่วนหมี่: ${meeUnits} หน่วย = ฿${fmt(meeAmt)}\n\n📅 ภายใน: ${dueThai}\n━━━━━━━━━━━━━━━━━━━━`;
          await replyMulti(rt, [billAree, billKaidam, billMee], QR_WATER);
          continue;
        }
      }
      if (sess?.step === 'water_bill_custom_rate') {
        const customRate = parseInt(text.replace(/,/g, ''));
        if (isNaN(customRate) || customRate < 1) { await reply(rt, '❌ ใส่ตัวเลขจำนวนเต็ม เช่น 23', QR_GUIDED); continue; }
        const newSess = { ...sess, step: 'water_bill_preview', activeRate: customRate };
        SESSION.set(userId, newSess);
        const preview = buildWaterPreview({ ...newSess, rate: customRate });
        const qr = { items: [
          { type:'action', action:{ type:'message', label:`✅ ยืนยัน ฿${customRate}/หน่วย`,          text:'ยืนยันบันทึกน้ำ' } },
          ...(sess.lastRate && sess.lastRate !== customRate ? [{ type:'action', action:{ type:'message', label:`↩️ คง ฿${sess.lastRate}/หน่วย`, text:'ใช้อัตราเดิมน้ำ' } }] : []),
          ...(sess.calcRate !== customRate ? [{ type:'action', action:{ type:'message', label:`🔄 สูตร ฿${sess.calcRate}/หน่วย`, text:'ใช้สูตรน้ำ' } }] : []),
          { type:'action', action:{ type:'message', label:'✏️ แก้อัตรา',                             text:'แก้อัตราน้ำ' } },
          { type:'action', action:{ type:'message', label:'❌ ยกเลิก',                               text:'ยกเลิก' } },
        ]};
        await reply(rt, preview, qr);
        continue;
      }


      // รับเงินน้ำ: กดปุ่ม "รับเงินน้ำอารี/ไข่ดำ" (ไม่มีจำนวน) → guided
      {
        const mBtn = text.match(/^รับเงินน้ำ(อารี|ไข่ดำ)$/i);
        if (mBtn) {
          const tenant = mBtn[1];
          const wStatus = await getWaterStatus();
          const balance = wStatus.tenants[tenant]?.balance || 0;
          if (balance <= 0) {
            await reply(rt, `✅ ${tenant} ไม่มียอดค้างแล้วครับ`, QR_WATER); continue;
          }
          SESSION.set(userId, { step: 'water_receive', tenant });
          const qr = { items: [
            { type:'action', action:{ type:'message', label:`✅ รับครบ ฿${fmt(balance)}`, text: String(Math.round(balance)) } },
            { type:'action', action:{ type:'message', label:'❌ ยกเลิก', text:'ยกเลิก' } },
          ]};
          await reply(rt, `💵 รับเงินน้ำ${tenant}\n💳 ยอดค้าง: ฿${fmt(balance)}\n\nรับเท่าไหร่ครับ?`, qr);
          continue;
        }
      }
      // guided: รอจำนวนรับเงินน้ำ
      if (sess?.step === 'water_receive') {
        const amt = parseFloat(text.replace(/,/g, ''));
        if (isNaN(amt) || amt <= 0) { await reply(rt, '❌ ใส่ตัวเลขครับ', QR_GUIDED); continue; }
        SESSION.delete(userId);
        const { tenant } = sess;
        const month = await getOldestUnpaidWaterMonth(tenant);
        await appendWaterPayment(tenant, month, amt);
        const wStatus = await getWaterStatus();
        const balance = wStatus.tenants[tenant]?.balance || 0;
        await reply(rt,
          `✅ รับเงินน้ำ${tenant} ฿${fmt(amt)} แล้วครับ\n`
          + (balance <= 0 ? `🎉 ${tenant} ไม่มียอดค้างแล้ว` : `💳 ${tenant} ยังค้างอยู่: ฿${fmt(balance)}`),
          QR_WATER
        );
        continue;
      }
      // รับเงินน้ำ: พิมพ์ตรง "รับเงินน้ำอารี 164"
      {
        const mWater = text.match(/^รับเงินน้ำ(อารี|ไข่ดำ)\s+(\d[\d,]*)/i);
        if (mWater) {
          const tenant = mWater[1];
          const amount = parseInt(mWater[2].replace(/,/g, ''));
          const month  = await getOldestUnpaidWaterMonth(tenant);
          await appendWaterPayment(tenant, month, amount);
          const wStatus = await getWaterStatus();
          const balance = wStatus.tenants[tenant]?.balance || 0;
          await reply(rt,
            `✅ รับเงินน้ำ${tenant} ฿${fmt(amount)} แล้วครับ\n`
            + (balance <= 0 ? `🎉 ${tenant} ไม่มียอดค้างแล้ว` : `💳 ${tenant} ยังค้างอยู่: ฿${fmt(balance)}`),
            QR_WATER
          );
          continue;
        }
      }

      if (/^จ่ายหมี่แล้ว$/i.test(text)) {
        const wStatus = await getWaterStatus();
        if (wStatus.lastMain?.paid) {
          await reply(rt, `✅ บันทึกจ่ายหมี่แล้วครับ`, QR_WATER); continue;
        }
        SESSION.set(userId, { step: 'water_main_paid' });
        const owing = wStatus.lastMain?.owed || 0;
        await reply(rt, `💧 จ่ายหมี่เท่าไหร่ครับ?${owing > 0 ? ` (ค้าง ฿${fmt(owing)})` : ''}`, QR_GUIDED);
        continue;
      }
      if (sess?.step === 'water_main_paid') {
        const amt = parseFloat(text.replace(/,/g, ''));
        if (isNaN(amt) || amt <= 0) { await reply(rt, '❌ ใส่ตัวเลขครับ', QR_GUIDED); continue; }
        SESSION.delete(userId);
        await appendWaterMainPaid(amt);
        await reply(rt, `✅ บันทึกจ่ายหมี่ ฿${fmt(amt)} แล้วครับ`, QR_WATER);
        continue;
      }

      if (/^ยอดค้างน้ำ$/i.test(text)) {
        const wStatus = await getWaterStatus();
        const lines = WATER_TENANTS.map(t => {
          const b = wStatus.tenants[t]?.balance || 0;
          return b <= 0 ? `✅ ${t} — ไม่มียอดค้าง` : `❌ ${t} — ค้าง ฿${fmt(b)}`;
        });
        const mainLine = wStatus.lastMain
          ? (wStatus.lastMain.paid ? `✅ จ่ายหมี่แล้ว` : `❌ ยังไม่จ่ายหมี่ (฿${fmt(wStatus.lastMain.owed)})`)
          : '';
        await reply(rt,
          `💧 ยอดค้างค่าน้ำพ่วง\n\n` + lines.join('\n') + (mainLine ? '\n' + mainLine : ''),
          QR_WATER
        );
        continue;
      }

      if (/^ประวัติน้ำ(อารี|ไข่ดำ)$/i.test(text)) {
        const tenant  = text.match(/^ประวัติน้ำ(อารี|ไข่ดำ)$/i)[1];
        const history = await getWaterHistory(tenant, 3);
        if (history.length === 0) { await reply(rt, `📜 ยังไม่มีประวัติค่าน้ำ${tenant}ครับ`, QR_WATER); continue; }
        const lines = history.map(h =>
          `📅 ${h.month}\n  มิเตอร์: ${h.meterOld}→${h.meterNew} (${h.units} หน่วย)\n  ฿${fmt(h.amount)} ${h.paid ? '✅ จ่ายแล้ว' : h.outstanding < h.amount ? `⚠️ ค้างอีก ฿${fmt(h.outstanding)}` : '❌ ค้าง'}`
        );
        await reply(rt, `📜 ประวัติค่าน้ำ${tenant}\n\n` + lines.join('\n\n'), QR_WATER);
        continue;
      }

      // ── บิลล่าสุด อารี / ไข่ดำ ────────────────────────────────────────────
      if (/^บิล(อารี|ไข่ดำ)ล่าสุด$/i.test(text)) {
        const tenant  = text.match(/^บิล(อารี|ไข่ดำ)ล่าสุด$/i)[1];
        const history = await getWaterHistory(tenant, 1);
        if (history.length === 0) { await reply(rt, `❌ ยังไม่มีบิล${tenant}ครับ`, QR_WATER); continue; }
        const h = history[0];
        const TH_M = ['','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
        const [my, mm] = h.month.split('-');
        const monthThai = TH_M[parseInt(mm)] + ' ' + (parseInt(my) + 543);
        const dueD      = new Date(h.dueDate);
        const dueThai   = h.dueDate ? `${dueD.getDate()} ${TH_M[dueD.getMonth()+1]} ${dueD.getFullYear()+543}` : '-';
        const bill = `━━━━━━━━━━━━━━━━━━━━\n💧 ใบแจ้งค่าน้ำประปา\n━━━━━━━━━━━━━━━━━━━━\nเดือน: ${monthThai}\nผู้เช่า: ${tenant}\n\n📊 การใช้น้ำ\nมิเตอร์ครั้งก่อน : ${h.meterOld}\nมิเตอร์ครั้งนี้  : ${h.meterNew}\nหน่วยที่ใช้      : ${h.units} หน่วย\nราคาต่อหน่วย     : ฿${h.rate}\n\n💰 ยอดชำระ: ฿${fmt(h.amount)}\n${!h.paid && h.outstanding < h.amount ? `คงค้าง: ฿${fmt(h.outstanding)}\n` : ''}${h.paid ? '✅ ชำระแล้ว' : `📅 ชำระภายใน: ${dueThai}`}\n📍 ชำระที่: หมี่ (ห้องด้านหน้า)\n━━━━━━━━━━━━━━━━━━━━`;
        await reply(rt, bill, QR_WATER);
        continue;
      }

      // ── ยอดค้างทั้งหมด ─────────────────────────────────────────────────────────
      if (/^ยอดค้าง$|^ยอดค้างทั้งหมด$|^สรุปทั้งหมด$/i.test(text)) {
        const THAI_MONTHS_F = ['','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
        const today     = new Date();
        const todayDay  = today.getDate();
        const todayStr  = today.toISOString().slice(0,10);
        const monthName = THAI_MONTHS_F[today.getMonth() + 1];

        const [allIncome, bankStatus, rubBal, areeHist, kaidamHist, weBills] = await Promise.all([
          getAllIncome(), getBankStatus(), getWorkerBalance(),
          getWaterHistory('อารี', 12), getWaterHistory('ไข่ดำ', 12),
          getAllWaterElecBills()
        ]);

        // ── 🏠 ค่าเช่า: รูปแบบเดียวกับ "ภาพรวม" ──────
        const rentStatus = await rentCycleStatus((await getMonthlySummary()).byRoom);

        // ── 💡 น้ำ/ไฟ ห้อง 3: ตรวจบิลที่ยังไม่รับเงิน ──────────────────────────
        const paidWeMonths = new Set(
          allIncome.filter(r => r[2] === 'ค่าน้ำไฟ').map(r => r[5]).filter(Boolean)
        );
        const weOverdue = weBills
          .filter(b => !paidWeMonths.has(b.month))
          .map(b => `  ❌ น้ำ/ไฟ ${b.month}: ฿${fmt(b.wCost)}+฿${fmt(b.eCost)} = ฿${fmt(b.total)}`);

        const currentMonthTH = thaiMonth(todayStr);
        const lastWeBill = weBills.slice(-1)[0] || null;
        let weStatusLines;
        if (weOverdue.length > 0) {
          weStatusLines = weOverdue;
        } else if (lastWeBill && lastWeBill.month !== currentMonthTH && paidWeMonths.has(lastWeBill.month)) {
          weStatusLines = [`  📋 น้ำ/ไฟ ${currentMonthTH}: ยังไม่สรุปบิล (ล่าสุด ${lastWeBill.month} ✅จ่ายแล้ว)`];
        } else {
          weStatusLines = [`  ✅ น้ำ/ไฟ ไม่มียอดค้าง`];
        }

        // ── 🏦 หนี้บ้าน: ยอดค้างสะสม ─────────────────────────────────────────
        const bankOverdue = [];
        for (const name of BANK_MEMBERS) {
          let bal = bankStatus.members[name].balance;
          if (todayDay <= 6) bal = Math.max(0, bal - BANK_MONTHLY); // ยังไม่ถึงกำหนดเดือนนี้
          if (bal > 0) bankOverdue.push(`  ❌ ${name} — ค้าง ฿${fmt(bal)}`);
        }
        let bankSendOwed = bankStatus.bankRemaining;
        if (todayDay <= 6) bankSendOwed = Math.max(0, bankSendOwed - bankStatus.bankRequired); // ยังไม่ถึงกำหนดเดือนนี้
        if (bankSendOwed > 0) bankOverdue.push(`  ⏳ ค้างส่งธนาคาร ฿${fmt(bankSendOwed)}`);

        // ── 💧 ค่าน้ำพ่วง: ตรวจ dueDate ──────────────────────────────────────
        const waterOverdue = [];
        for (const [tenant, hist] of [['อารี', areeHist], ['ไข่ดำ', kaidamHist]]) {
          let owed = 0; const months = [];
          for (const h of hist) {
            if (!h.paid && h.dueDate && h.dueDate < todayStr) { owed += h.outstanding; months.push(h.month); }
          }
          if (owed > 0) waterOverdue.push(`  ❌ ${tenant} — ฿${fmt(owed)} (${months.join(', ')})`);
        }

        const msg = [
          `💰 ยอดค้างทั้งหมด — ${monthName}`,
          `━━━━━━━━━━━━━━━━━━━━`,
          rentStatus.title,
          ...rentStatus.lines,
          ...weStatusLines,
          ``,
          `🌿 สวนยาง`,
          rubBal > 0 ? `  💳 ยอดเบิกไทค้าง: ฿${fmt(rubBal)}` : `  ✅ ไม่มียอดค้างไท`,
          ``,
          `🏦 หนี้บ้าน`,
          ...(bankOverdue.length > 0 ? bankOverdue : [`  ✅ ไม่มียอดค้าง`]),
          ``,
          `💧 ค่าน้ำพ่วง`,
          ...(waterOverdue.length > 0 ? waterOverdue : [`  ✅ ไม่มียอดค้าง`]),
        ];
        await reply(rt, msg.join('\n'), sectionQR(userId));
        continue;
      }

      // ── Fallback ───────────────────────────────────────────────────────────
      await reply(rt, `ไม่เข้าใจครับ 😅 พิมพ์ "help" เพื่อดูวิธีใช้`, sectionQR(userId));

    } catch (err) {
      console.error('Error:', err);
      await reply(rt, `❌ เกิดข้อผิดพลาด: ${err.message}`, sectionQR(userId));
    }
  }
});

app.get('/last-hook', (req, res) => res.json({ hook: _lastHook, reply: _lastReply }));

// ── Setup Rich Menu (เรียกครั้งเดียว) ────────────────────────────────────────
app.get('/setup-richmenu', async (req, res) => {
  try {
    const fs = require('fs'), path = require('path');
    const imgPath = path.join(__dirname, 'richmenu.png');
    if (!fs.existsSync(imgPath)) return res.status(404).send('richmenu.png not found');

    // ลบเมนูเก่า
    const list = await fetch('https://api.line.me/v2/bot/richmenu/list', { headers: { Authorization: `Bearer ${TOKEN}` } }).then(r => r.json());
    for (const m of (list.richmenus || [])) {
      await fetch(`https://api.line.me/v2/bot/richmenu/${m.richMenuId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${TOKEN}` } });
    }

    // สร้าง Rich Menu 2×3
    const menuRes = await fetch('https://api.line.me/v2/bot/richmenu', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        size: { width: 2500, height: 1686 }, selected: true,
        name: 'Main Menu 2x3', chatBarText: '📋 เมนู',
        areas: [
          { bounds: { x: 0,    y: 0,   width: 833,  height: 843 }, action: { type: 'message', text: 'ห้องเช่า' } },
          { bounds: { x: 833,  y: 0,   width: 834,  height: 843 }, action: { type: 'message', text: 'สวนยาง'  } },
          { bounds: { x: 1667, y: 0,   width: 833,  height: 843 }, action: { type: 'message', text: 'ภาพรวม'  } },
          { bounds: { x: 0,    y: 843, width: 833,  height: 843 }, action: { type: 'message', text: 'หนี้บ้าน' } },
          { bounds: { x: 833,  y: 843, width: 834,  height: 843 }, action: { type: 'message', text: 'น้ำพ่วง'  } },
          { bounds: { x: 1667, y: 843, width: 833,  height: 843 }, action: { type: 'message', text: 'ยอดค้างทั้งหมด' } },
        ]
      })
    }).then(r => r.json());
    if (!menuRes.richMenuId) return res.status(500).json({ error: menuRes });

    // Upload รูป
    const imgData = fs.readFileSync(imgPath);
    await fetch(`https://api-data.line.me/v2/bot/richmenu/${menuRes.richMenuId}/content`, {
      method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'image/png' }, body: imgData
    });

    // ตั้ง default
    await fetch(`https://api.line.me/v2/bot/user/all/richmenu/${menuRes.richMenuId}`, {
      method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }
    });

    res.send('✅ Rich Menu พร้อมแล้ว! id: ' + menuRes.richMenuId);
  } catch (e) { res.status(500).send('❌ ' + e.message); }
});

app.get('/debug-water', async (req, res) => {
  try {
    const [sub, main, house, nuan, pay] = await Promise.all([
      getValues('น้ำ_พ่วง!A:I'),
      getValues('น้ำ_บิลหลัก!A:F'),
      getValues('น้ำ_รวมบ้าน!A:D'),
      getValues('น้ำ_พี่นวล!A:D'),
      getValues('น้ำ_รับเงิน!A:E'),
    ]);
    res.json({ sub, main, house, nuan, pay });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/debug-audit-log', async (req, res) => {
  try {
    const rows = await getValues('AuditLog!A:C');
    res.json({ rows: rows.slice(-50) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/debug-rubber', async (req, res) => {
  try {
    const crypto = require('crypto');
    const SA = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    const RUBBER_ID = '12N5-WXFkoKg06K7F5rGA0bfjHJJZ06cIJ8oKy1WsmJ8';
    // get token
    const now = Math.floor(Date.now()/1000);
    const b64 = s => Buffer.from(typeof s==='string'?s:JSON.stringify(s)).toString('base64url');
    const header = b64({alg:'RS256',typ:'JWT'});
    const claim  = b64({iss:SA.client_email,scope:'https://www.googleapis.com/auth/spreadsheets',aud:'https://oauth2.googleapis.com/token',exp:now+3600,iat:now});
    const sign = crypto.createSign('RSA-SHA256'); sign.update(`${header}.${claim}`);
    const jwt = `${header}.${claim}.${sign.sign(SA.private_key).toString('base64url')}`;
    const tokRes = await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:`grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`});
    const tokData = await tokRes.json();
    if (!tokData.access_token) return res.json({error:'token failed', tokData});
    // test read ติดตามหนี้
    const r1 = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${RUBBER_ID}/values/${encodeURIComponent('ติดตามหนี้!A:F')}`,{headers:{Authorization:`Bearer ${tokData.access_token}`}});
    const d1 = await r1.json();
    // test read ชีต1
    const r2 = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${RUBBER_ID}/values/${encodeURIComponent('ชีต1!A:E')}`,{headers:{Authorization:`Bearer ${tokData.access_token}`}});
    const d2 = await r2.json();
    res.json({ token_ok: true, debt_rows: d1.values?.length||0, debt_error: d1.error, sheet1_rows: d2.values?.length||0, sheet1_error: d2.error, rubber_id: RUBBER_ID });
  } catch(e) { res.status(500).json({ error: e.message }); }
});
// ── Init Headers (เรียกครั้งเดียว) ───────────────────────────────────────────
// ── บันทึกจ่ายครบเมษา 2569 (ใช้ครั้งเดียว) ──────────────────────────────────
app.get('/seed-april-paid', async (req, res) => {
  try {
    const results = [];
    for (const name of BANK_MEMBERS) {
      await appendBankPayment(name, BANK_MONTHLY, 'บันทึกย้อนหลัง เม.ย. 2569');
      results.push(`✅ ${name} ฿${BANK_MONTHLY}`);
    }
    res.send('บันทึกเมษาครบแล้วครับ:\n' + results.join('\n'));
  } catch (e) { res.status(500).send('❌ ' + e.message); }
});

app.get('/init-sheets', async (req, res) => {
  try {
    const { appendToSheet } = require('./sheets');
    const results = [];

    const tabs = [
      { range: 'หนี้_รับเงิน!A1',   values: ['วันที่', 'เดือน', 'ชื่อ', 'ยอด', 'หมายเหตุ'] },
      { range: 'หนี้_ส่งธนาคาร!A1', values: ['วันที่', 'เดือน', 'ยอด', 'หมายเหตุ'] },
      { range: 'น้ำ_พ่วง!A1',       values: ['เดือน', 'ผู้เช่า', 'มิเตอร์เก่า', 'มิเตอร์ใหม่', 'หน่วย', 'ราคา/หน่วย', 'ยอด', 'วันออกบิล', 'วันครบกำหนด'] },
      { range: 'น้ำ_รับเงิน!A1',    values: ['วันที่', 'ผู้เช่า', 'เดือน', 'ยอด', 'หมายเหตุ'] },
      { range: 'น้ำ_บิลหลัก!A1',    values: ['วันที่', 'เดือน', 'หน่วยรวม', 'ยอดรวม', 'สถานะ', 'วันจ่ายหมี่'] },
    ];
    // ค่าใช้จ่าย_ยาง อยู่ใน Rubber Spreadsheet แยก
    const rubberTabs = [
      { range: 'ค่าใช้จ่าย_ยาง!A1', values: ['วันที่', 'ประเภท', 'ยอดรวม', 'เจ้าของออก', 'ไทออก', 'หมายเหตุ'] },
    ];

    // ใช้ Sheets API เขียนตรงไปที่ A1 (ไม่ใช้ append)
    const crypto = require('crypto');
    const SA = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    const SHEET_ID = '1IWF5gZ_w0EqbMu5uAHMF4w3I6PAgxbKb_aMeRQNDXgE';

    const now = Math.floor(Date.now() / 1000);
    const b64 = s => Buffer.from(typeof s === 'string' ? s : JSON.stringify(s)).toString('base64url');
    const header = b64({ alg: 'RS256', typ: 'JWT' });
    const claim  = b64({ iss: SA.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: 'https://oauth2.googleapis.com/token', exp: now + 3600, iat: now });
    const sign = crypto.createSign('RSA-SHA256'); sign.update(`${header}.${claim}`);
    const jwt = `${header}.${claim}.${sign.sign(SA.private_key).toString('base64url')}`;
    const tokRes = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}` });
    const { access_token } = await tokRes.json();

    for (const tab of tabs) {
      const r = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${encodeURIComponent(tab.range)}?valueInputOption=RAW`,
        { method: 'PUT', headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ values: [tab.values], majorDimension: 'ROWS' }) }
      );
      const d = await r.json();
      results.push({ tab: tab.range, ok: r.ok, updatedCells: d.updatedCells });
    }

    // ค่าใช้จ่าย_ยาง — Rubber Spreadsheet
    const RUBBER_ID = '12N5-WXFkoKg06K7F5rGA0bfjHJJZ06cIJ8oKy1WsmJ8';
    for (const tab of rubberTabs) {
      const r = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${RUBBER_ID}/values/${encodeURIComponent(tab.range)}?valueInputOption=RAW`,
        { method: 'PUT', headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ values: [tab.values], majorDimension: 'ROWS' }) }
      );
      const d = await r.json();
      results.push({ tab: tab.range, ok: r.ok, updatedCells: d.updatedCells });
    }

    res.json({ success: true, results });
  } catch (e) { res.status(500).send('❌ ' + e.message); }
});

// ── Debug: ดูข้อมูลค่าเช่าทั้งหมดในชีต ─────────────────────────────────────────
app.get('/debug-rent', async (req, res) => {
  try {
    const { getValues } = require('./sheets');
    const rows = await getValues('รายรับ!A:F');
    const rentRows = rows.slice(1).map((r, i) => ({
      row: i + 2, date: r[0], room: r[1], type: r[2], amount: r[3], status: r[4]
    })).filter(r => r.type === 'ค่าเช่า');
    res.json(rentRows);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Fix: แก้ค่าเช่าทุกห้องที่บันทึกผิด (ใช้ครั้งเดียว) ──────────────────────
app.get('/fix-rent-all', async (req, res) => {
  try {
    const { getValues, getToken } = require('./sheets');
    const token = await getToken();
    const SHEET_ID = '1IWF5gZ_w0EqbMu5uAHMF4w3I6PAgxbKb_aMeRQNDXgE';
    const CORRECT = Object.fromEntries(Object.entries(ROOMS).map(([r, info]) => [r, info.rent]));
    const rows = await getValues('รายรับ!A:F');
    const fixed = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const correct = CORRECT[r[1]];
      if (!correct || r[2] !== 'ค่าเช่า') continue;
      if (parseInt(r[3]) < 100) {
        const rowNum = i + 1;
        await fetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${encodeURIComponent(`รายรับ!D${rowNum}`)}?valueInputOption=USER_ENTERED`,
          {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ values: [[String(correct)]], majorDimension: 'ROWS' })
          }
        );
        fixed.push({ row: rowNum, room: r[1], date: r[0], old: r[3], new: correct });
      }
    }
    res.json({ fixed, count: fixed.length });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── สร้างชีต ค่าใช้จ่าย_ยาง ใน rubber spreadsheet (เรียกครั้งเดียว) ────────────
// ── Debug: ดูข้อมูลทุกส่วน ────────────────────────────────────────────────────
app.get('/debug-all', async (req, res) => {
  try {
    const [payRows, sentRows, rentRows, wBillRows, wPayRows, wMainRows, weBillRows] = await Promise.all([
      require('./sheets').getValues('หนี้_รับเงิน!A:E'),
      require('./sheets').getValues('หนี้_ส่งธนาคาร!A:D'),
      require('./sheets').getValues('รายรับ!A:F'),
      require('./sheets').getValues('น้ำ_พ่วง!A:I'),
      require('./sheets').getValues('น้ำ_รับเงิน!A:E'),
      require('./sheets').getValues('น้ำ_บิลหลัก!A:F'),
      require('./sheets').getValues('น้ำไฟ_ห้อง3!A:J'),
    ]);
    const currentMonth = new Date().toISOString().slice(0,7);
    const elapsed = (function(){
      const [sy,sm] = '2026-04'.split('-').map(Number);
      const [ey,em] = currentMonth.split('-').map(Number);
      return Math.max(0,(ey-sy)*12+(em-sm)+1);
    })();
    // Bank summary
    const payments = payRows.filter(r=>r[0]&&r[0]!=='วันที่');
    const bankSummary = BANK_MEMBERS.map(name => {
      const allPaid  = payments.filter(r=>r[2]===name).reduce((s,r)=>s+(parseFloat(r[3])||0),0);
      const thisPaid = payments.filter(r=>r[2]===name&&r[1]===currentMonth).reduce((s,r)=>s+(parseFloat(r[3])||0),0);
      return { name, allPaid, thisPaid, totalOwed: elapsed*BANK_MONTHLY, balance: elapsed*BANK_MONTHLY - allPaid };
    });
    res.json({
      currentMonth, elapsed, BANK_START: '2026-04', BANK_MONTHLY,
      bankPaymentRows: payments.map(r=>({date:r[0],month:r[1],name:r[2],amount:r[3]})),
      bankSentRows: sentRows.filter(r=>r[0]&&r[0]!=='วันที่').map(r=>({date:r[0],month:r[1],amount:r[2]})),
      bankSummary,
      bankStatus: await getBankStatus(),
      rentStatus: await rentCycleStatus((await getMonthlySummary()).byRoom, ''),
      waterCheck: {
        อารี: await getWaterHistory('อารี', 3),
        ไข่ดำ: await getWaterHistory('ไข่ดำ', 3),
        lastMain: (await getWaterStatus()).lastMain,
      },
      rentCheck: Object.fromEntries(await Promise.all(Object.entries(ROOMS).map(async ([r, info]) =>
        [r, { arrears: await getRentArrears(r, info.rent), history: await getRentHistory(r, info.rent, 4) }]))),
      rentRows: rentRows.filter(r=>r[0]&&r[0]!=='วันที่').slice(-10).map(r=>({date:r[0],room:r[1],type:r[2],amount:r[3]})),
      waterBills: wBillRows.filter(r=>r[0]&&r[0]!=='เดือน').map(r=>({month:r[0],tenant:r[1],old:r[2],new:r[3],units:r[4],rate:r[5],amount:r[6],due:r[8]})),
      waterPayments: wPayRows.filter(r=>r[0]&&r[0]!=='วันที่').map(r=>({date:r[0],tenant:r[1],month:r[2],amount:r[3]})),
      waterMainBills: wMainRows.filter(r=>r[0]&&r[0]!=='วันที่').map(r=>({date:r[0],month:r[1],units:r[2],amount:r[3],status:r[4]})),
      room3WaterElecBills: weBillRows.filter(r=>r[0]&&r[0]!=='เดือน/ปี'&&r[0]!=='ตัวอย่าง').map(r=>({month:r[0],wOld:r[1],wNew:r[2],wUnits:r[3],wCost:r[4],eOld:r[5],eNew:r[6],eUnits:r[7],eCost:r[8],total:r[9]})),
    });
  } catch(e) { res.status(500).json({error:e.message}); }
});

// ── Fix: เพิ่มบันทึกหนี้บ้านเม.ย.ของพี่หมา (ถ้าไม่มี) ──────────────────────────
app.get('/fix-hma-april', async (req, res) => {
  try {
    const { getValues, getToken } = require('./sheets');
    const SHEET_ID = '1IWF5gZ_w0EqbMu5uAHMF4w3I6PAgxbKb_aMeRQNDXgE';
    const rows = await getValues('หนี้_รับเงิน!A:E');
    const already = rows.some(r => r[2] === 'พี่หมา' && r[1] === '2026-04');
    if (already) return res.json({ ok: true, msg: 'พี่หมา เดือน 2026-04 มีข้อมูลอยู่แล้ว ไม่ต้องเพิ่ม' });
    const token = await getToken();
    const r = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${encodeURIComponent('หนี้_รับเงิน!A:E')}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      { method:'POST', headers:{'Authorization':`Bearer ${token}`,'Content-Type':'application/json'},
        body: JSON.stringify({ values: [['2026-04-28','2026-04','พี่หมา',3575,'บันทึกย้อนหลัง เม.ย. 2569']], majorDimension:'ROWS' }) }
    );
    const d = await r.json();
    res.json({ ok: r.ok, result: d });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// แก้บิลค่าน้ำพ่วง มิ.ย. 2026 — ปรับอัตราจาก 25 → 23 บาท/หน่วย (ตามหลัก: ค่าน้ำหมี่ = อัตราพี่นวล, ส่วนต่างปรับที่อารี/ไข่ดำ)
app.get('/fix-water-june-rate', async (req, res) => {
  try {
    const { getValues, updateRange } = require('./sheets');
    const rows = await getValues('น้ำ_พ่วง!A:I');
    const results = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r[0] !== '2026-06') continue;
      const units = parseInt(r[4]) || 0;
      const rowNum = i + 1; // 1-indexed sheet row
      const newAmount = +(units * 23).toFixed(2);
      await updateRange(`น้ำ_พ่วง!F${rowNum}:G${rowNum}`, [23, newAmount]);
      results.push({ row: rowNum, tenant: r[1], units, rate: 23, amount: newAmount });
    }
    // sync บิลหลัก มิ.ย. ให้ตรงกับยอดใหม่
    const mainRows = await getValues('น้ำ_บิลหลัก!A:F');
    let mainResult = null;
    for (let i = 0; i < mainRows.length; i++) {
      const r = mainRows[i];
      if (r[1] !== '2026-06') continue;
      const newTotal = results.reduce((s, x) => s + x.amount, 0);
      const rowNum = i + 1;
      await updateRange(`น้ำ_บิลหลัก!D${rowNum}`, [newTotal]);
      mainResult = { row: rowNum, newTotal };
    }
    res.json({ ok: true, results, mainResult });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/create-expense-sheet', async (req, res) => {
  try {
    const { getToken } = require('./sheets');
    const token = await getToken();
    const RUBBER_ID = '12N5-WXFkoKg06K7F5rGA0bfjHJJZ06cIJ8oKy1WsmJ8';

    // สร้างชีตใหม่
    const addRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${RUBBER_ID}:batchUpdate`,
      {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests: [{ addSheet: { properties: { title: 'ค่าใช้จ่าย_ยาง' } } }] })
      }
    );
    const addData = await addRes.json();
    if (!addRes.ok && !addData.error?.message?.includes('already exists')) {
      return res.status(500).json({ error: 'addSheet failed', addData });
    }

    // เขียน header
    const hRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${RUBBER_ID}/values/${encodeURIComponent('ค่าใช้จ่าย_ยาง!A1')}?valueInputOption=RAW`,
      {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: [['วันที่', 'ประเภท', 'ยอดรวม', 'เจ้าของออก', 'ไทออก', 'หมายเหตุ']], majorDimension: 'ROWS' })
      }
    );
    const hData = await hRes.json();
    res.json({ ok: true, addSheet: addData.replies?.[0]?.addSheet || 'already_exists', header: hData });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/create-water-reference-sheets', async (req, res) => {
  try {
    const { getToken, appendToSheet } = require('./sheets');
    const token = await getToken();
    const SHEET_ID = '1IWF5gZ_w0EqbMu5uAHMF4w3I6PAgxbKb_aMeRQNDXgE';
    const sheets = ['น้ำ_พี่นวล', 'น้ำ_รวมบ้าน'];

    const addRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}:batchUpdate`,
      {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests: sheets.map(title => ({ addSheet: { properties: { title } } })) })
      }
    );
    const addData = await addRes.json();
    if (!addRes.ok && !addData.error?.message?.includes('already exists')) {
      return res.status(500).json({ error: 'addSheet failed', addData });
    }

    // น้ำ_พี่นวล: วันที่ | หน่วย | บาท | บาท/หน่วย
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${encodeURIComponent('น้ำ_พี่นวล!A1')}?valueInputOption=RAW`,
      { method:'PUT', headers:{'Authorization':`Bearer ${token}`,'Content-Type':'application/json'},
        body: JSON.stringify({ values: [['วันที่','หน่วย','บาท','บาท/หน่วย']], majorDimension:'ROWS' }) }
    );
    await appendToSheet('น้ำ_พี่นวล!A:D', ['2026-03-07', 18, 365.9, 20.33]);
    await appendToSheet('น้ำ_พี่นวล!A:D', ['2026-04-06', 24, 492.2, 20.51]);

    // น้ำ_รวมบ้าน: วันที่ | หน่วยรวม | บาทรวม | บาท/หน่วย
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${encodeURIComponent('น้ำ_รวมบ้าน!A1')}?valueInputOption=RAW`,
      { method:'PUT', headers:{'Authorization':`Bearer ${token}`,'Content-Type':'application/json'},
        body: JSON.stringify({ values: [['วันที่','หน่วยรวม','บาทรวม','บาท/หน่วย']], majorDimension:'ROWS' }) }
    );
    await appendToSheet('น้ำ_รวมบ้าน!A:D', ['2026-02-07', 49, 1057.0, 21.57]);
    await appendToSheet('น้ำ_รวมบ้าน!A:D', ['2026-03-07', 46, 988.7, 21.49]);
    await appendToSheet('น้ำ_รวมบ้าน!A:D', ['2026-04-06', 95, 2243.5, 23.62]);
    await appendToSheet('น้ำ_รวมบ้าน!A:D', ['2026-05-07', 88, 2024, 23]);
    await appendToSheet('น้ำ_รวมบ้าน!A:D', ['2026-06-08', 54, 1173.15, 21.725]);

    res.json({ ok: true, addSheet: addData.replies || 'already_exists' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/create-audit-log-sheet', async (req, res) => {
  try {
    const { getToken } = require('./sheets');
    const token = await getToken();
    const SHEET_ID = '1IWF5gZ_w0EqbMu5uAHMF4w3I6PAgxbKb_aMeRQNDXgE';

    const addRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}:batchUpdate`,
      {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests: [{ addSheet: { properties: { title: 'AuditLog' } } }] })
      }
    );
    const addData = await addRes.json();
    if (!addRes.ok && !addData.error?.message?.includes('already exists')) {
      return res.status(500).json({ error: 'addSheet failed', addData });
    }

    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}/values/${encodeURIComponent('AuditLog!A1')}?valueInputOption=RAW`,
      { method: 'PUT', headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: [['เวลา', 'Method', 'Path']], majorDimension: 'ROWS' }) }
    );

    res.json({ ok: true, addSheet: addData.replies || 'already_exists' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/', (req, res) => res.send('Rental LINE Bot ✅'));
app.get('/sa-email', (req, res) => {
  try {
    const SA = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    res.send('Service Account: ' + SA.client_email);
  } catch(e) { res.status(500).send('❌ ' + e.message); }
});
app.get('/env-check', (req, res) => res.json({
  allowed_users: allowedUserIds().length,
  owner_set: !!process.env.LINE_OWNER_ID,
  commit: (process.env.RENDER_GIT_COMMIT || '').slice(0, 7),
  SECRET_set: !!SECRET,
  SECRET_len: SECRET ? SECRET.length : 0,
  TOKEN_set: !!TOKEN,
  TOKEN_len: TOKEN ? TOKEN.length : 0,
}));
// ── Cron: แจ้งเตือนค้างชำระ ────────────────────────────────────────────────────
// Render.com ใช้ UTC — ไทย = UTC+7 → 09:00 ไทย = 02:00 UTC
const cron = require('node-cron');

// วันที่ 6 เวลา 09:00 ไทย — แจ้งเตือนหนี้บ้าน ธอส.
cron.schedule('0 2 6 * *', async () => {
  if (!OWNER_ID) return;
  try {
    const status = await getBankStatus();
    const THAI_MONTHS = ['','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
    const monthName = THAI_MONTHS[new Date().getMonth() + 1];
    const unpaid = BANK_MEMBERS.filter(n => status.members[n].balance > 0);
    if (unpaid.length === 0 && status.bankRemaining <= 0) return; // ทุกคนจ่ายครบ + ส่งธนาคารครบแล้ว
    const lines = BANK_MEMBERS.map(n => {
      const b = status.members[n].balance;
      return b <= 0 ? `✅ ${n} — ชำระครบแล้ว` : `❌ ${n} — ค้าง ฿${fmt(b)}`;
    });
    if (status.bankRemaining > 0) lines.push(bankSendSummary(status));
    const payQR = { items: [
      ...unpaid.map(n => ({ type:'action', action:{ type:'message', label:`✅ ${n}`, text:`เลือกรับเงิน ${n}` } })),
      ...(status.bankRemaining > 0 ? [{ type:'action', action:{ type:'message', label:'✅ ส่งธนาคารแล้ว', text:'ส่งธนาคารแล้ว' } }] : []),
    ]};
    await push(OWNER_ID,
      `⚠️ แจ้งเตือนหนี้บ้าน ธอส. — ${monthName}\n\n${lines.join('\n')}\n\nกรุณาติดตามการชำระเงินครับ`,
      payQR
    );
    console.log('🔔 Cron: ส่งแจ้งเตือนหนี้บ้านแล้ว');
  } catch (e) { console.error('Cron bank error:', e.message); }
});

// ทุกวัน เวลา 09:00 ไทย — แจ้งเตือนค่าเช่าค้าง เฉพาะห้องที่ครบกำหนดวันนั้น (dueDay ต่างกันตามห้อง)
cron.schedule('0 2 * * *', async () => {
  if (!OWNER_ID) return;
  try {
    const todayDay = new Date().getDate();
    const dueToday = Object.entries(ROOMS).filter(([, info]) => info.dueDay === todayDay);
    if (dueToday.length === 0) return; // วันนี้ไม่มีห้องไหนครบกำหนด
    const summary = await getMonthlySummary();
    const expected = Object.fromEntries(dueToday.map(([r, info]) => [r, info.rent]));
    const covered = await Promise.all(Object.entries(expected).map(([r, a]) => isRentCoveredThisMonth(r, a)));
    const unpaid = Object.entries(expected).filter(([r, a], i) => (summary.byRoom[r] || 0) < a && !covered[i]);
    if (unpaid.length === 0) return; // ไม่มีค้าง ไม่ต้องแจ้ง
    const THAI_MONTHS = ['','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
    const monthName = THAI_MONTHS[new Date().getMonth() + 1];
    const lines = unpaid.map(([r, a]) => {
      const paid = summary.byRoom[r] || 0;
      return `❌ ${r} — ค้าง ฿${fmt(a - paid)}`;
    }).join('\n');
    const payQR = { items: unpaid.map(([r, a]) => {
      const owed = a - (summary.byRoom[r] || 0);
      return { type:'action', action:{ type:'message', label:`✅ ${r}`, text:`รับค่าเช่า${r.replace(/\s+/g, '')} ${owed}` } };
    })};
    await push(OWNER_ID,
      `⚠️ แจ้งเตือนค่าเช่า — ${monthName}\n\n${lines}\n\nกรุณาติดตามการชำระเงินครับ`,
      payQR
    );
    console.log('🔔 Cron: ส่งแจ้งเตือนค่าเช่าแล้ว');
  } catch (e) { console.error('Cron rent error:', e.message); }
});

// วันที่ 14 เวลา 09:00 ไทย — แจ้งเตือนค่าน้ำพ่วงค้าง
cron.schedule('0 2 14 * *', async () => {
  if (!OWNER_ID) return;
  try {
    const wStatus = await getWaterStatus();
    const hasUnpaidMain = wStatus.lastMain && !wStatus.lastMain.paid;
    const unpaidTenants = WATER_TENANTS.filter(t => (wStatus.tenants[t]?.balance || 0) > 0);
    if (unpaidTenants.length === 0 && !hasUnpaidMain) return; // ไม่มีค้าง
    const THAI_MONTHS = ['','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
    const monthName = THAI_MONTHS[new Date().getMonth() + 1];
    const lines = WATER_TENANTS.map(t => {
      const b = wStatus.tenants[t]?.balance || 0;
      return b <= 0 ? `✅ ${t} — ชำระครบแล้ว` : `❌ ${t} — ค้าง ฿${fmt(b)}`;
    });
    if (hasUnpaidMain) lines.push(`⏳ ยังไม่จ่ายหมี่ ฿${fmt(wStatus.lastMain.owed)}`);
    const payQR = { items: [
      ...unpaidTenants.map(t => ({ type:'action', action:{ type:'message', label:`✅ ${t}`, text:`รับเงินน้ำ${t}` } })),
      ...(hasUnpaidMain ? [{ type:'action', action:{ type:'message', label:'✅ จ่ายหมี่แล้ว', text:'จ่ายหมี่แล้ว' } }] : []),
    ]};
    await push(OWNER_ID,
      `⚠️ แจ้งเตือนค่าน้ำพ่วง — ${monthName}\n\n${lines.join('\n')}\n\nกรุณาติดตามการชำระเงินครับ`,
      payQR
    );
    console.log('🔔 Cron: ส่งแจ้งเตือนค่าน้ำแล้ว');
  } catch (e) { console.error('Cron water error:', e.message); }
});

// วันที่ 20 เวลา 09:00 ไทย — แจ้งเตือนยอดเบิกไทค้าง (สวนยาง)
cron.schedule('0 2 20 * *', async () => {
  if (!OWNER_ID) return;
  try {
    const bal = await getWorkerBalance();
    if (bal <= 0) return; // ไม่มีค้าง
    const THAI_MONTHS = ['','มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
    const monthName = THAI_MONTHS[new Date().getMonth() + 1];
    await push(OWNER_ID,
      `⚠️ แจ้งเตือนสวนยาง — ${monthName}\n\n💳 ยอดเบิกไทค้าง: ฿${fmt(bal)}\n\nจะหักคืนตอนขายยางรอบหน้า หรือบันทึกคืนเงินได้เลยครับ`,
      { items: [{ type:'action', action:{ type:'message', label:'✅ บันทึกคืนเงิน', text:'คืนเงิน' } }] }
    );
    console.log('🔔 Cron: ส่งแจ้งเตือนสวนยางแล้ว');
  } catch (e) { console.error('Cron rubber error:', e.message); }
});

app.listen(PORT, () => console.log(`Port ${PORT}`));
