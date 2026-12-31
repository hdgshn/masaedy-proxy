/* مساعدي proxy — voice in. The page sends a 16k mono WAV, the server turns it into text.
   POST {wav: base64, mime?: "audio/wav"} -> {text} */

const CHAIN = ['gemini-3.1-flash-lite', 'gemini-3.5-flash'];
const ALLOW_ORIGIN = 'https://hdgshn.github.io';
const PROMPT = 'فرّغلي التسجيل ده بالحرف وباللغة اللي اتكلم بيها. رجّع النص بس، من غير أي تعليق ولا شرح.';

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', ALLOW_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'method not allowed' }); return; }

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
