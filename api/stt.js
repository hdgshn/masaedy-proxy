/* مساعدي proxy — voice in. The page sends a 16k mono WAV, the server turns it into text.
   POST {wav: base64, mime?: "audio/wav"} -> {text} */

const CHAIN = ['gemini-3.1-flash-lite', 'gemini-3.5-flash'];
const ALLOW_ORIGIN = 'https://hdgshn.github.io';
const PROMPT = 'فرّغلي التسجيل ده بالحرف وباللغة اللي اتكلم بيها. رجّع النص بس، من غير أي تعليق ولا شرح.';


/* ---------- حماية خفيفة: توكن العميل + حد أقصى للطلبات + سقف للحجم ---------- */
const CLIENT_TAG = 'msd-9deaa5a94eb14e25b03ded04';
const ORIGIN = 'https://hdgshn.github.io';
const LIMIT = 40;                 // طلب في الساعة لكل IP للعميل الشرعي
const LIMIT_STALE = 15;           // لو الصفحة نسخة قديمة (من غير الهيدر) نحسبها بحصة أضيق
const MAX_BODY = 3.5 * 1024 * 1024;
const hits = new Map();

function ipOf(req) {
  const f = req.headers['x-forwarded-for'] || '';
  return String(f).split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
}

function bucket(ip, key) {
  const now = Date.now();
  const k = ip + '|' + key;
  const cur = hits.get(k);
  if (!cur || now - cur.start > 3600 * 1000) { hits.set(k, { start: now, n: 1 }); return 1; }
  cur.n += 1;
  return cur.n;
}

/* بيرجع null لو الطلب مسموح، أو {status, msg} لو مرفوض */
function gate(req, key, extraLimit) {
  const tag = String(req.headers['x-masaedy-client'] || '');
  const origin = String(req.headers.origin || '');
  const ip = ipOf(req);
  if (tag !== CLIENT_TAG) {
    if (origin !== ORIGIN) return { status: 403, msg: 'الطلب ده مش من التطبيق.' };
    if (bucket(ip, key + ':stale') > LIMIT_STALE) return { status: 429, msg: 'طلبات كتير أوي من الجهاز ده. استنى شوية وجرب تاني.' };
    return null;
  }
  const cap = extraLimit || LIMIT;
  if (bucket(ip, key) > cap) return { status: 429, msg: 'وصلت لحد الطلبات المسموح في الساعة. استنى شوية وجرب تاني.' };
  return null;
}

function tooBig(req) {
  const len = Number(req.headers['content-length'] || 0);
  return len > MAX_BODY;
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', ALLOW_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, x-masaedy-client');
  res.setHeader('Access-Control-Max-Age', '86400');
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'method not allowed' }); return; }

  const deny = gate(req, 'stt', 20);
  if (deny) { res.status(deny.status).json({ error: deny.msg }); return; }
  if (tooBig(req)) { res.status(413).json({ error: 'الطلب كبير أوي.' }); return; }

  const key = process.env.GEMINI_API_KEY;
  if (!key) { res.status(500).json({ error: 'server is missing its key' }); return; }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  const wav = body && typeof body.wav === 'string' ? body.wav : '';
  if (!wav) { res.status(400).json({ error: 'no audio' }); return; }
  const mime = (body && body.mime) || 'audio/wav';

  const payload = {
    contents: [{ role: 'user', parts: [{ text: PROMPT }, { inline_data: { mime_type: mime, data: wav } }] }],
    generationConfig: { thinkingConfig: { thinkingBudget: 0 }, temperature: 0 }
  };

  let last = 0;
  for (const model of CHAIN) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(payload)
    });
    if (r.ok) {
      const json = await r.json();
      const parts = (json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts) || [];
      const text = parts.map((p) => p.text || '').join('').trim();
      if (text) { res.status(200).json({ text }); return; }
      last = 502; continue;
    }
    last = r.status;
    if (![429, 400, 404, 500, 502, 503, 504].includes(r.status)) break;
  }
  res.status(last || 502).json({ error: 'transcription failed' });
}
