const T = process.env.BOT_TOKEN || '';
const GROQ = process.env.GROQ_API_KEY || '';
const API = 'https://api.telegram.org/bot' + T;
const GQ = 'https://api.groq.com/openai/v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

if (!T) { log('ERROR: BOT_TOKEN missing'); process.exit(1); }
if (!GROQ) { log('ERROR: GROQ_API_KEY missing'); process.exit(1); }

async function tg(method, body) {
  const r = await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return r.json();
}

async function send(chat_id, text, extra = {}) {
  let s = String(text == null ? '' : text).trim() || '...';
  while (s.length) {
    let cut = s.length > 3800 ? s.lastIndexOf('\n', 3800) : -1;
    if (cut < 400) cut = Math.min(3800, s.length);
    const part = s.slice(0, cut);
    s = s.slice(cut);
    await tg('sendMessage', { chat_id, text: part, ...extra }).catch(() => {});
  }
}

async function getFileUrl(id) {
  const r = await tg('getFile', { file_id: id });
  if (!r.ok) return null;
  return `https://api.telegram.org/file/bot${T}/${r.result.file_path}`;
}

async function dl(url) {
  const r = await fetch(url);
  return Buffer.from(await r.arrayBuffer());
}

async function chat(messages, model = 'llama-3.3-70b-versatile') {
  const r = await fetch(`${GQ}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${GROQ}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, temperature: 0.6, max_tokens: 1500 })
  });
  const j = await r.json();
  if (!j.choices) throw new Error(JSON.stringify(j).slice(0, 250));
  return j.choices[0].message.content.trim();
}

async function stt(buf) {
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: 'audio/ogg' }), 'a.ogg');
  fd.append('model', 'whisper-large-v3');
  const r = await fetch(`${GQ}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${GROQ}` },
    body: fd
  });
  const j = await r.json();
  return (j.text || '').trim();
}

const clean = (x) => x.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

async function search(q) {
  const r = await fetch('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), {
    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' }
  });
  const h = await r.text();
  const links = [...h.matchAll(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)];
  const snips = [...h.matchAll(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g)];
  const out = [];
  for (let i = 0; i < links.length && out.length < 5; i++) {
    let u = links[i][1];
    const m = u.match(/uddg=([^&]+)/);
    if (m) { try { u = decodeURIComponent(m[1]); } catch (e) {} }
    out.push({ t: clean(links[i][2]), s: clean(snips[i] ? snips[i][1] : ''), u });
  }
  return out;
}

const H = new Map();
const SYS = 'انت بودي، مساعد ذكي بتكلم المصري. ردودك مختصرة و عملية. متخترعش معلومات، لو مش متأكد قول كده.';

async function answer(chat_id, userText) {
  const h = H.get(chat_id) || [];
  const out = await chat([{ role: 'system', content: SYS }, ...h, { role: 'user', content: userText }]);
  h.push({ role: 'user', content: userText }, { role: 'assistant', content: out });
  H.set(chat_id, h.slice(-14));
  await send(chat_id, out);
}

async function handle(u) {
  const m = u.message || u.edited_message;
  if (!m) return;
  const chat_id = m.chat.id;
  const text = (m.text || m.caption || '').trim();
  const low = text.toLowerCase();

  if (low === '/start') {
    return send(chat_id, 'أهلا 👋 أنا بودي.\n\nابعتلي كلام، سؤال، رسالة صوتية أو صورة.\n\n/img وصف — أعملك صورة\n/search سؤال — أدورلك في النت\n/reset — نبدأ من الأول');
  }
  if (low === '/reset') { H.delete(chat_id); return send(chat_id, 'تم، نبدأ من الأول.'); }

  await tg('sendChatAction', { chat_id, action: 'typing' });

  if (m.voice || m.audio) {
    const f = m.voice || m.audio;
    const url = await getFileUrl(f.file_id);
    if (!url) return send(chat_id, 'مش قادر أنزل الصوت.');
    const t = await stt(await dl(url));
    if (!t) return send(chat_id, 'الصوت مش واضح، ابعته تاني أو اكتبه.');
    await send(chat_id, '📝 ' + t);
    return answer(chat_id, t);
  }

  if (m.photo || m.document) {
    const fid = m.photo ? m.photo[m.photo.length - 1].file_id : m.document.file_id;
    const url = await getFileUrl(fid);
    if (!url) return send(chat_id, 'مش قادر أنزل الصورة.');
    const b64 = (await dl(url)).toString('base64');
    const q = text || 'اشرح الصورة دي بالتفصيل.';
    const out = await chat([{
      role: 'user',
      content: [
        { type: 'text', text: q },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + b64 } }
      ]
    }], 'meta-llama/llama-4-scout-17b-16e-instruct');
    return send(chat_id, out);
  }

  if (!text) return;

  if (low.startsWith('/img') || low.startsWith('/image') || text.startsWith('ارسم')) {
    const p = text.replace(/^\/img\s*/i, '').replace(/^\/image\s*/i, '').replace(/^ارسم(لي|لى)?\s*/, '').trim() || text;
    const img = 'https://image.pollinations.ai/prompt/' + encodeURIComponent(p) + '?width=1024&height=1024&nologo=true&seed=' + Math.floor(Math.random() * 999999);
    await tg('sendChatAction', { chat_id, action: 'upload_photo' });
    const r = await tg('sendPhoto', { chat_id, photo: img, caption: p.slice(0, 200) });
    if (!r.ok) await send(chat_id, 'توليد الصور مش شغال دلوقتي، جرب تاني.');
    return;
  }

  if (low.startsWith('/search') || text.startsWith('ابحث')) {
    const q = text.replace(/^\/search\s*/i, '').replace(/^ابحث(لي|لى)?\s*(عن)?\s*/, '').trim();
    if (!q) return send(chat_id, 'اكتب بعدها اللي عايز تبحث عنه.');
    const res = await search(q);
    if (!res.length) return send(chat_id, 'مفيش نتايج.');
    const ctx = res.map((r, i) => `[${i + 1}] ${r.t}\n${r.s}`).join('\n\n');
    const out = await chat([
      { role: 'system', content: 'لخص النتايج دي و جاوب على السؤال بالمصري، مختصر. استشهد بأرقام المصادر زي [1] [2].' },
      { role: 'user', content: `السؤال: ${q}\n\nالنتايج:\n${ctx}` }
    ]);
    await send(chat_id, out);
    return send(chat_id, res.map((r, i) => `[${i + 1}] ${r.u}`).join('\n'), { disable_web_page_preview: true });
  }

  return answer(chat_id, text);
}

let off = 0;
(async () => {
  log('BOT UP');
  while (true) {
    try {
      const r = await fetch(`${API}/getUpdates?timeout=30&offset=${off}`).then((x) => x.json());
      if (!r.ok) { log('getUpdates', JSON.stringify(r).slice(0, 200)); await sleep(3000); continue; }
      for (const u of r.result) {
        off = u.update_id + 1;
        handle(u).catch((e) => log('ERR', e.message));
      }
    } catch (e) {
      log('LOOP', e.message);
      await sleep(3000);
    }
  }
})();
