/* مساعدي proxy — voice out. The key stays on the server; the page just gets audio back.
   POST {text, voice} -> {audio: "data:audio/wav;base64,..."} */

const CHAIN = ['gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview', 'gemini-3.8-flash-tts'];
const ALLOW_ORIGIN = 'https://hdgshn.github.io';

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', ALLOW_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function inlineOf(json) {
  const parts = (json && json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts) || [];
  for (const p of parts) {
    const inl = p.inlineData || p.inline_data;
    if (inl && inl.data) return { mime: inl.mimeType || inl.mime_type || 'audio/wav', data: inl.data };
  }
  return null;
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'method not allowed' }); return; }

  const key = process.env.GEMINI_API_KEY;
  if (!key) { res.status(500).json({ error: 'server is missing its key' }); return; }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  const text = body && typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) { res.status(400).json({ error: 'no text' }); return; }
  const voice = (body && body.voice) || 'Kore';

  const payload = {
    contents: [{ role: 'user', parts: [{ text }] }],
    generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } }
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
      const inl = inlineOf(json);
      if (inl) { res.status(200).json({ audio: `data:${inl.mime};base64,${inl.data}` }); return; }
      last = 502; continue;
    }
    last = r.status;
    if (![429, 400, 404, 500, 502, 503, 504].includes(r.status)) break;
  }
  res.status(last || 502).json({ error: 'voice failed' });
}
