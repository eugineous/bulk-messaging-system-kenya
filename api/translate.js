// Urban Bulk SMS — Swahili → English translation (Vercel serverless function)
// =============================================================================
// The app POSTs { texts: [...] } here; we return { translations: [...] }.
//
// SECURITY: the NVIDIA key is read ONLY from the NVIDIA_API_KEY environment
// variable. It is NEVER written in this file or shipped to the browser.
// Set it in Vercel -> Project -> Settings -> Environment Variables.
// =============================================================================

const ALLOWED_ORIGINS = new Set([
  'https://bulk-messaging-system-kenya.vercel.app',
]);

// Best-effort per-instance rate limit — bounds paid-API abuse from a single
// warm serverless instance/IP. Not a substitute for real auth, but this
// endpoint has no login system to gate behind.
const hits = new Map();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 20;

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  return (Array.isArray(fwd) ? fwd[0] : fwd || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Use POST' });
    return;
  }

  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    res.status(403).json({ error: 'Origin not allowed' });
    return;
  }

  const ip = clientIp(req);
  const now = Date.now();
  const record = hits.get(ip);
  if (!record || now - record.start > WINDOW_MS) {
    hits.set(ip, { start: now, count: 1 });
  } else {
    record.count += 1;
    if (record.count > MAX_PER_WINDOW) {
      res.status(429).json({ error: 'Too many requests, slow down' });
      return;
    }
  }

  const key = process.env.NVIDIA_API_KEY;
  if (!key) {
    res.status(500).json({ error: 'NVIDIA_API_KEY is not set in environment variables' });
    return;
  }

  let texts = [];
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    texts = Array.isArray(body.texts) ? body.texts : [];
  } catch (e) {
    res.status(400).json({ error: 'Invalid JSON body' });
    return;
  }

  // Cap payload so a single request can't run up an unbounded NVIDIA bill.
  texts = texts.slice(0, 50).map((t) => String(t).slice(0, 500));

  if (texts.length === 0) {
    res.status(200).json({ translations: [] });
    return;
  }

  const prompt =
    'Translate each numbered line from Kenyan Swahili / Sheng into natural English. ' +
    'Reply with ONLY the numbered lines, English text after each number, nothing else.\n\n' +
    texts.map((t, i) => `${i + 1}. ${t}`).join('\n');

  try {
    const r = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'meta/llama-3.1-8b-instruct',
        messages: [
          { role: 'system', content: 'You are a precise Swahili-to-English translator for SMS replies.' },
          { role: 'user', content: prompt },
        ],
        temperature: 0.2,
        max_tokens: 1024,
      }),
    });

    if (!r.ok) {
      const detail = await r.text();
      res.status(502).json({ error: 'NVIDIA API error', detail });
      return;
    }

    const j = await r.json();
    const content =
      (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';

    const translations = content
      .split('\n')
      .map((l) => l.replace(/^\s*\d+[.)]\s*/, '').trim())
      .filter((l) => l.length > 0);

    res.status(200).json({ translations });
  } catch (e) {
    res.status(500).json({ error: 'Translation request failed', detail: String(e) });
  }
};
