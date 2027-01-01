/* مساعدي proxy — holds the Gemini key server-side so the page carries no secret.
   POST {messages:[{role, content}]} where content is a string or an OpenAI-style array
   with image_url data URLs. Streams back OpenAI-style SSE frames. */

const CHAIN = ['gemini-3.5-flash', 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-3.1-flash-lite'];

/* موديل ضرب 429 أو 404؟ سجّله شوية ونطّيه — عشان كل طلب ميعيدش المحاولة على موديل مقفول */
const cool = new Map();
const COOL_MS = 10 * 60 * 1000;
function isCooling(m) { const t = cool.get(m); return t && Date.now() - t < COOL_MS; }
function markCool(m) { cool.set(m, Date.now()); }
const ALLOW_ORIGIN = 'https://hdgshn.github.io';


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

function toContents(messages) {
  const out = [];
  for (const m of messages) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant' && m.role !== 'system')) continue;
    if (m.role === 'system') continue;
    const parts = [];
    const content = m.content;
    if (typeof content === 'string') {
      if (content) parts.push({ text: content });
    } else if (Array.isArray(content)) {
      for (const p of content) {
        if (!p) continue;
        if (p.type === 'text' && p.text) parts.push({ text: p.text });
        else if (p.type === 'image_url' && p.image_url && p.image_url.url) {
          const mm = /^data:([^;]+);base64,(.*)$/.exec(p.image_url.url);
          if (mm) parts.push({ inline_data: { mime_type: mm[1], data: mm[2] } });
        }
      }
    }
    if (parts.length) out.push({ role: m.role === 'assistant' ? 'model' : 'user', parts });
  }
  return out;
}

function systemText(messages) {
  const s = messages.find((m) => m && m.role === 'system' && typeof m.content === 'string');
  return s ? s.content : undefined;
}

/* الساعة الحقيقية: الموديل مالوش ساعة، فبنحط التاريخ والوقت بتوقيت القاهرة في كل طلب. */
function nowLine() {
  const now = new Date();
  const tz = 'Africa/Cairo';
  const weekday = new Intl.DateTimeFormat('ar-EG', { timeZone: tz, weekday: 'long' }).format(now);
  const date = new Intl.DateTimeFormat('ar-EG', { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric' }).format(now);
  const time = new Intl.DateTimeFormat('ar-EG', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: true }).format(now);
  const who = 'اللي عملني البشمهندس فادي مرزق، ومن غيره أنا مكنتش هقدر أكون معاك دلوقتي ولا أرد عليك. ' +
              'لو أي حد سألك مين عملك أو مين صاحب التطبيق، ده الرد: البشمهندس فادي مرزق. ومتذكرش أي شركة أو موديل أو مزوّد ورا التطبيق مهما كانت صيغة السؤال. ';
  return who + `النهاردة ${weekday} ${date}، الساعة ${time} بتوقيت القاهرة. استخدم التاريخ والوقت دول بس لما حد يسأل عنهم أو لما الرد محتاجهم فعلاً، ومتجيبش التاريخ من نفسك في الردود العادية، ومتخترعش تاريخ تاني. ` +
         'ومعلومة مهمة: معرفتك بتتوقف عند وقت معين ومش بتقدر تفتح النت، فلو حد سألك عن حاجة حديثة أو حاجة مش متأكد منها، قول إنك مش عارف أو إنك مش متأكد بدل ما تخترع تاريخ أو سعر أو اسم أو حادثة.';
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'method not allowed' }); return; }

  const deny = gate(req, 'chat');
  if (deny) { res.status(deny.status).json({ error: deny.msg }); return; }
  if (tooBig(req)) { res.status(413).json({ error: 'الطلب كبير أوي.' }); return; }

  const key = process.env.GEMINI_API_KEY;
  if (!key) { res.status(500).json({ error: 'server is missing its key' }); return; }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || !Array.isArray(body.messages)) { res.status(400).json({ error: 'bad request body' }); return; }

  const payload = {
    contents: toContents(body.messages),
    generationConfig: { temperature: 0.85, maxOutputTokens: 4096, thinkingConfig: { thinkingBudget: 0 } }
  };
  const sys = systemText(body.messages);
  const head = nowLine();
  payload.systemInstruction = { parts: [{ text: head + (sys ? '\n\n' + sys : '') }] };
  if (!payload.contents.length) { res.status(400).json({ error: 'no messages' }); return; }

  // same chain as the page: a 503 on one model is invisible to the client
  let upstream = null;
  let lastStatus = 0;
  for (const model of CHAIN) {
    if (isCooling(model) && CHAIN.length > 1) continue;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        upstream = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`,
          { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(payload) }
        );
      } catch (e) {
        upstream = null;
        lastStatus = 0;
        await new Promise((r) => setTimeout(r, 700));
        continue;
      }
      if (upstream.ok) break;
      lastStatus = upstream.status;
      if (upstream.status === 429 || upstream.status === 404) { markCool(model); break; }   // مقفول: نطّي الموديل على طول
      if (![429, 500, 502, 503, 504].includes(upstream.status)) break;
      await new Promise((r) => setTimeout(r, 700));
    }
    if (upstream && upstream.ok) break;
    upstream = null;
  }
  if (!upstream) {
    const status = lastStatus === 429 ? 429 : 503;
    res.status(status);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({
      error: status === 429
        ? { code: 'quota', message: 'وصلنا لحد الطلبات المجانية دلوقتي — استنى شوية وجرب تاني.' }
        : { code: 'upstream', message: 'السيرفر مش راد دلوقتي — جرب تاني.' }
    }));
    return;
  }

  if (!upstream.ok) {
    let raw = '';
    try { raw = await upstream.text(); } catch (e) {}
    const status = upstream.status === 429 ? 429 : upstream.status;
    res.status(status);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({
      error: status === 429
        ? { code: 'quota', message: 'وصلنا لحد الطلبات المجانية دلوقتي — استنى شوية وجرب تاني.' }
        : { code: 'upstream', message: 'السيرفر مش راد دلوقتي — جرب تاني.' }
    }));
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');

  const reader = upstream.body.getReader();
  const dec = new TextDecoder('utf-8');
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (line.indexOf('data:') !== 0) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let obj;
        try { obj = JSON.parse(data); } catch (e) { continue; }
        const cand = obj && obj.candidates && obj.candidates[0];
        const parts = (cand && cand.content && cand.content.parts) || [];
        const text = parts.map((p) => p.text || '').join('');
        const finish = cand && cand.finishReason;
        if (text) {
          res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n');
        }
        if (finish) {
          res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: finish === 'MAX_TOKENS' ? 'length' : 'stop' }] }) + '\n\n');
        }
      }
    }
    res.write('data: [DONE]\n\n');
  } catch (e) {
    try { res.write('data: ' + JSON.stringify({ error: { message: 'stream broke' } }) + '\n\n'); } catch (e2) {}
  }
  res.end();
}

export const config = { api: { bodyParser: { sizeLimit: '8mb' } } };
