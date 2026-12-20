// "מי הכי?" on Cloudflare: one Worker serves the API, Durable Objects keep the data.
// Room  - one object per room code: room state, live WebSocket push, vote-timeout alarm.
// Stats - one object for the whole game: question bank changes, ratings, feedback, admin sessions.
import { DurableObject } from 'cloudflare:workers';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import english from '../english.json';
import banks from '../questions.json';
import draw from '../deck.cjs';
import spanish from '../languages/es.json';
import arabic from '../languages/ar.json';

// Question and category text for each extra language. Hebrew is the source; English keeps its original files.
const LANGS = ['en', 'es', 'ar'];
const TR = { en: { questions: english, categories: english, personal: '✍️ Personal question' }, es: spanish, ar: arabic };
// Categories that are not shown in a language, and are taken out of any room with a player in that language.
const HIDDEN_IN = { ar: ['army'] };
const hiddenTitles = l => (HIDDEN_IN[l] || []).map(k => banks[k]?.title).filter(Boolean);
const langOf = l => LANGS.includes(l) ? l : 'he';

const token = () => randomBytes(24).toString('hex');
const hash = k => createHash('sha256').update(k).digest('hex');
const own = (o, k) => Object.hasOwn(o, k);
const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
function randomInt(limit) {
  const max = Math.floor(0x100000000 / limit) * limit, buf = new Uint32Array(1);
  let x; do { crypto.getRandomValues(buf); x = buf[0] } while (x >= max);
  return x % limit;
}
// SHA-256 of the private admin access file. ADMIN_DIGEST (a Cloudflare variable) can replace it for a separate copy.
const DEFAULT_DIGEST = '2166fdbb43229b370002e0c933213f9e9402098bd34a880602e7cf27f73a1087';
let digest = DEFAULT_DIGEST;
const day = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const ROOM_ACTIONS = new Set(['state', 'start', 'vote', 'experience', 'suggest', 'rate', 'next', 'submit', 'review']);
const AGE_ERROR = 'יש לאשר גיל 18 ומעלה';

/* ---------- question bank and statistics ---------- */
const fixed = Object.entries(banks).flatMap(([mode, b]) => b.questions.map(q => ({ mode, q, key: hash(mode + '|' + q) })));
const empty = () => ({ rev: 0, added: [], stats: {}, days: {}, seen: {}, personal: { up: 0, down: 0 } });
// Deleted questions (built-in ones by key) never show anywhere. Fixed translations for built-in questions live in d.fixes.
function rows(d) {
  const gone = new Set(d.deleted || []);
  return [...fixed.map(c => d.fixes?.[c.key] ? { ...c, ...d.fixes[c.key] } : c), ...d.added].filter(c => !gone.has(c.key)).map(c => {
    const s = d.stats[c.key] || {}, up = s.up || 0, down = s.down || 0, mid = s.mid || 0, total = up + mid + down, points = up + mid / 2;
    const status = s.hidden ? 'hidden' : total >= 30 && points * 5 < total * 2 && !s.keep ? 'auto' : total < 30 ? 'new' : points * 5 < total * 3 ? 'weak' : 'active';
    return { ...c, status, up, mid, down, total, points };
  });
}
// Built-in categories plus the ones added from the admin screen.
const MIN_CUSTOM = 10;
function allBanks(d) {
  const out = {};
  for (const [k, b] of Object.entries(banks)) out[k] = { title: b.title, adult: b.adult, questions: [] };
  for (const [k, c] of Object.entries(d.categories || {})) out[k] = { title: c.title, adult: !!c.adult, questions: [], custom: true, en: c.en || '', es: c.es || '', ar: c.ar || '', hidden: !!c.hidden };
  return out;
}
// Players see a new category only while it is shown and has at least MIN_CUSTOM active questions.
function active(d, players = false) {
  const result = allBanks(d);
  for (const c of rows(d)) if (!['hidden', 'auto'].includes(c.status) && result[c.mode]) result[c.mode].questions.push(c.q);
  if (players) for (const [k, b] of Object.entries(result)) if (b.custom && (b.hidden || b.questions.length < MIN_CUSTOM)) delete result[k];
  return result;
}
const categoryIn = (b, l) => b.custom ? (b[l] || b.en || b.title) : TR[l].categories[b.title] || english[b.title] || b.title;
const categoryEn = b => categoryIn(b, 'en');
const questionIn = (row, q, l) => row?.[l] || TR[l].questions[q] || row?.en || english[q] || q;
const masculine = text => String(text).replace(/([א-ת]+)\/([א-ת]+)/g, '$1');
function cutoff(today, n) {
  const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n + 1); return d.toISOString().slice(0, 10);
}
// Only aggregate counts are sent to the dashboard.
function audience(d) {
  const today = day(), windows = {};
  for (const n of [1, 7, 30]) {
    const start = cutoff(today, n), counts = new Map();
    for (const [date, ids] of Object.entries(d.visits || {})) if (date >= start && date <= today)
      for (const [key, count] of Object.entries(ids)) counts.set(key, (counts.get(key) || 0) + count);
    windows[n] = { start, unique: counts.size, returning: [...counts.values()].filter(v => v > 1).length };
  }
  return { today, windows, since: d.since || null };
}
const coreOf = ({ inbox, ...rest }) => rest;

export class Stats extends DurableObject {
  // Storage: 'core' holds counters and question changes, 'idea:<id>' and 'review:<id>' hold player texts,
  // so the growing texts never push one stored value past its size limit.
  async load() {
    if (this.d) return this.d;
    const [core, ideas] = await Promise.all([this.ctx.storage.get('core'), this.ctx.storage.list({ prefix: 'idea:' })]);
    const d = core || empty();
    d.inbox = {};
    for (const [k, v] of ideas) d.inbox[k.slice(5)] = v;
    this.d = d;
    return d;
  }
  async catalog(lang) {
    const d = await this.load(), list = active(d, true);
    for (const b of Object.values(list)) { delete b.en; delete b.es; delete b.ar; delete b.hidden }
    const l = langOf(lang);
    for (const k of HIDDEN_IN[l] || []) delete list[k];
    if (l !== 'he') {
      const added = new Map(rows(d).map(c => [c.q, c])), all = allBanks(d);
      for (const [k, b] of Object.entries(list)) { b.title = categoryIn(all[k], l); b.questions = b.questions.map(q => questionIn(added.get(q), q, l)) }
    }
    return list;
  }
  // Checks the chosen categories and draws the questions for a new room.
  async prepare(modes, total) {
    const d = await this.load(), cats = active(d, true), all = allBanks(d);
    if (!Array.isArray(modes) || !modes.length || modes.length > Object.keys(cats).length ||
      modes.some(key => typeof key !== 'string' || !own(cats, key)) || new Set(modes).size !== modes.length)
      return { error: 'בחרו קטגוריות תקינות' };
    const ids = new Map(rows(d).map(c => [c.q, c]));
    const questions = draw(cats, modes, total, randomInt).map(c => {
      const row = ids.get(c.q);
      const cat = all[row.mode];
      return { ...c, key: row.key, en: questionIn(row, c.q, 'en'), es: questionIn(row, c.q, 'es'), ar: questionIn(row, c.q, 'ar'), categoryEn: categoryIn(cat, 'en'), categoryTr: { es: categoryIn(cat, 'es'), ar: categoryIn(cat, 'ar') } };
    });
    return { adult: modes.some(key => cats[key].adult), questions };
  }
  async flush(events) {
    const d = await this.load();
    const pending = events.filter(e => !own(d.seen, e.id));
    if (!pending.length) return true;
    for (const k in d.seen) if (d.seen[k] < Date.now() - 86400000) delete d.seen[k];
    const puts = {};
    for (const e of pending) {
      d.seen[e.id] = e.until;
      if (e.review) { puts['review:' + e.id] = { ...e.review, day: e.day, lang: e.lang }; continue }
      if (e.idea) { const v = { q: e.idea, day: e.day, lang: e.lang }; d.inbox[e.id] = v; puts['idea:' + e.id] = v; continue }
      d.since ??= e.day;
      if (e.duration !== undefined) {
        const cohort = d.days[e.startDay] ??= { games: 0, players: 0, up: 0, down: 0, personal: 0 };
        cohort.finished = (cohort.finished || 0) + 1;
        cohort.elapsed = (cohort.elapsed || 0) + e.duration; continue
      }
      const t = d.days[e.day] ??= { games: 0, players: 0, up: 0, down: 0, personal: 0 };
      if (e.players) {
        t.games++; t.players += e.players;
        const groups = t.groups ??= {};
        for (const mode of e.modes || []) groups[mode] = (groups[mode] || 0) + 1;
        t.measured = (t.measured || 0) + 1;
        const visits = d.visits ??= {}, ids = visits[e.day] ??= {};
        for (const key of e.visitors || []) ids[key] = (ids[key] || 0) + 1;
        for (const date of Object.keys(visits)) if (date < cutoff(day(), 30)) delete visits[date];
        continue
      }
      const s = e.key ? (d.stats[e.key] ??= {}) : d.personal;
      if (!e.key) t.personal++;
      s[e.dir] = (s[e.dir] || 0) + 1; t[e.dir] = (t[e.dir] || 0) + 1;
    }
    puts.core = coreOf(d);
    await this.ctx.storage.put(puts);
    return true;
  }
  async shareClick(channel) {
    const d = await this.load(), date = day();
    d.since ??= date;
    const t = d.days[date] ??= { games: 0, players: 0, up: 0, down: 0, personal: 0 };
    t[channel] = (t[channel] || 0) + 1;
    await this.ctx.storage.put('core', coreOf(d));
  }
  async dashboard() {
    const d = await this.load(), reviews = {};
    for (const [k, v] of await this.ctx.storage.list({ prefix: 'review:' })) reviews[k.slice(7)] = v;
    const counts = active(d), all = allBanks(d);
    const custom = Object.entries(d.categories || {}).map(([key, c]) => ({ key, title: c.title, en: c.en || '', es: c.es || '', ar: c.ar || '', adult: !!c.adult, hidden: !!c.hidden, active: counts[key].questions.length, min: MIN_CUSTOM }));
    return { rev: d.rev, audience: audience(d), reviews, inbox: d.inbox || {}, rows: rows(d).map(c => ({ ...c, en: c.en || english[c.q] || '', es: c.es || spanish.questions[c.q] || '', ar: c.ar || arabic.questions[c.q] || '' })), days: d.days, personal: d.personal, categories: Object.fromEntries(Object.entries(all).map(([k, b]) => [k, b.title])), custom };
  }
  // Same rules as the Netlify version; work on a copy so a refused change leaves nothing behind.
  async admin(a) {
    if (a.action === 'dashboard') return { status: 200, body: await this.dashboard() };
    const before = await this.load(), d = structuredClone(before);
    const error = (() => {
      if (a.rev !== d.rev) return 'המאגר השתנה. נא לרענן.';
      const inbox = d.inbox ??= {};
      if (a.op === 'dismiss' || a.idea) {
        if (!own(inbox, a.idea)) return 'ההמלצה כבר טופלה';
        delete inbox[a.idea];
        if (a.op === 'dismiss') { d.rev++; return }
      }
      if (['category-add', 'category-edit'].includes(a.op)) {
        const clean = (v, n) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '';
        const name = clean(a.title, 40), emoji = clean(a.emoji, 8), en = clean(a.en, 40), es = clean(a.es, 40), ar = clean(a.ar, 40);
        const withEmoji = t => t ? (emoji ? emoji + ' ' : '') + t : '';
        if (name.length < 2 || !/[א-ת]/.test(name)) return 'כתבו שם קטגוריה בעברית, לפחות 2 תווים';
        const title = (emoji ? emoji + ' ' : '') + name;
        const cats = d.categories ??= {};
        if (a.op === 'category-edit' && !own(cats, a.cat)) return 'הקטגוריה לא נמצאה';
        if (Object.entries(allBanks(d)).some(([k, b]) => k !== a.cat && b.title === title)) return 'כבר קיימת קטגוריה בשם הזה';
        const value = { title, en: withEmoji(en), es: withEmoji(es), ar: withEmoji(ar), adult: a.adult === true };
        if (a.op === 'category-add') cats['c' + randomBytes(5).toString('hex')] = { ...value, hidden: false };
        else cats[a.cat] = { ...cats[a.cat], ...value };
        d.rev++; return;
      }
      if (['category-hide', 'category-show'].includes(a.op)) {
        if (!own(d.categories || {}, a.cat)) return 'הקטגוריה לא נמצאה';
        d.categories[a.cat].hidden = a.op === 'category-hide';
        d.rev++; return;
      }
      const all = rows(d), card = all.find(x => x.key === a.key);
      if (!card && a.op !== 'add') return 'שאלה לא נמצאה';
      // Removes a question for good: from the game, the admin list and the archive.
      const erase = c => {
        const i = d.added.findIndex(x => x.key === c.key);
        if (i >= 0) d.added.splice(i, 1); else (d.deleted ??= []).push(c.key);
        delete d.stats[c.key]; if (d.fixes) delete d.fixes[c.key];
      };
      if (a.op === 'delete') { erase(card); d.rev++; return }
      if (['add', 'edit'].includes(a.op)) {
        const mode = card?.mode || a.mode, q = typeof a.q === 'string' ? a.q.replace(/\s+/g, ' ').trim().replace(/[?？]+$/, '').trim() + '?' : '';
        const text = v => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
        const en = text(a.en), es = text(a.es), ar = text(a.ar);
        if (a.op === 'edit' && q === card.q) {
          // Same Hebrew: only the translations change, and the ratings stay.
          const own_ = d.added.find(x => x.key === card.key), t = { en, es, ar };
          if (own_) Object.assign(own_, t); else (d.fixes ??= {})[card.key] = t;
          d.rev++; return;
        }
        if (!own(allBanks(d), mode) || q.length < 4 || q.length > 161 || all.some(x => x.q === q && x.key !== card?.key)) return 'בחרו קטגוריה ונוסח באורך 3–160 תווים שעוד לא קיים במאגר.';
        if (a.idea && !en) return 'הוסיפו גם נוסח באנגלית לפני האישור';
        d.added.push({ mode, q, en, ...(es && { es }), ...(ar && { ar }), key: token() });
        if (card) erase(card);
      } else if (['hide', 'restore'].includes(a.op)) {
        const s = d.stats[card.key] ??= {}; s.hidden = a.op === 'hide'; s.keep = !s.hidden;
      } else return 'פעולה לא מוכרת';
      d.rev++;
    })();
    if (error) return { status: 400, body: { error } };
    const removed = Object.keys(before.inbox).filter(k => !own(d.inbox, k));
    this.d = d;
    await this.ctx.storage.put('core', coreOf(d));
    if (removed.length) await this.ctx.storage.delete(removed.map(k => 'idea:' + k));
    return { status: 200, body: await this.dashboard() };
  }
  // One-time import of the data exported from Netlify (stats-v1 document).
  async importNetlify(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.added) || typeof data.stats !== 'object') return { status: 400, body: { error: 'קובץ הייבוא אינו תקין' } };
    const d = { ...empty(), ...data };
    const ideas = d.inbox || {}, reviews = d.reviews || {};
    delete d.reviews;
    d.inbox = ideas;
    const puts = { core: coreOf(d) };
    for (const [k, v] of Object.entries(ideas)) puts['idea:' + k] = v;
    for (const [k, v] of Object.entries(reviews)) puts['review:' + k] = v;
    const entries = Object.entries(puts);
    for (let i = 0; i < entries.length; i += 100) await this.ctx.storage.put(Object.fromEntries(entries.slice(i, i + 100)));
    this.d = d;
    return { status: 200, body: { ok: true, questions: d.added.length, reviews: Object.keys(reviews).length, ideas: Object.keys(ideas).length } };
  }
  async devices(fn) {
    const devices = (await this.ctx.storage.get('admin-devices')) || {}, now = Date.now();
    for (const [k, d] of Object.entries(devices)) if (d.until <= now) delete devices[k];
    const outcome = fn(devices, now);
    if (outcome.write) await this.ctx.storage.put('admin-devices', devices);
    return outcome;
  }
  async sessionLogin(key, oldKey, remember) {
    return this.devices((devices, now) => {
      if (oldKey) delete devices[oldKey];
      devices[key] = { remember, until: now + (remember ? life : 86400) * 1000 };
      return { write: true };
    });
  }
  async sessionCheck(key, action) {
    const logout = action === 'logout' || action === 'logoutAll';
    return this.devices((devices, now) => {
      const d = devices[key]; if (!d) return { valid: false };
      if (logout) {
        if (action === 'logoutAll') { for (const id of Object.keys(devices)) delete devices[id] } else delete devices[key];
        return { valid: true, write: true };
      }
      const renew = d.remember && d.until - now < (life - 3600) * 1000;
      if (renew) d.until = now + life * 1000;
      return { valid: true, write: renew, renew };
    });
  }
}

/* ---------- rooms ---------- */
function reveal(r, timedOut = false) {
  r.timedOut = timedOut; r.phase = 'result'; r.counts = {};
  for (const v of Object.values(r.votes)) { r.counts[v] = (r.counts[v] || 0) + 1; r.scores[v] = (r.scores[v] || 0) + 1 }
  const winners = Object.keys(r.counts).filter(k => r.counts[k] === Math.max(...Object.values(r.counts)));
  const leader = winners.length === 1 ? winners[0] : null;
  if (r.startedAt && r.index === r.q.length - 1 && !r.completed) {
    r.completed = true;
    queue(r, { duration: Math.max(0, (timedOut ? r.deadline : Date.now()) - r.startedAt), startDay: r.startDay });
  }
  r.streak = leader ? (r.leader === leader ? r.streak + 1 : 1) : 0; r.leader = leader;
}
function round(r, now) { r.phase = 'vote'; r.votes = {}; r.counts = {}; r.timedOut = false; r.opens = now + (r.index === 0 ? 3000 : 0); r.deadline = r.opens + 30000 }
// Swaps out questions from categories hidden in the language of any player in the room.
function dropHidden(r) {
  const titles = new Set(Object.values(r.langs || {}).flatMap(hiddenTitles));
  if (!titles.size) return;
  const ok = c => !titles.has(c.category), spare = (r.reserve || []).filter(c => ok(c) && !r.q.some(x => x.q === c.q));
  r.q = r.q.map(c => ok(c) ? c : spare.shift()).filter(Boolean);
}
function normalize(r) { for (const k of ['votes', 'counts', 'scores']) r[k] = r[k] || {}; return r }
function queue(r, x) { (r.outbox ??= []).push({ ...x, id: token(), day: day(), until: r.expiresAt }) }
// Drafts are private to the player. Only committed ratings enter the outbox.
function commitRating(r, player) {
  const card = r.q[r.index], dir = card.drafts?.[player];
  if (!dir) return;
  delete card.drafts[player];
  (card.ratings ??= {})[player] = dir;
  queue(r, { dir, key: card.key || null });
}
const ready = r => r.cards.filter(c => c.status === 'ok');
function shuffle(list) { for (let i = list.length - 1; i > 0; i--) { const j = randomInt(i + 1);[list[i], list[j]] = [list[j], list[i]] } return list }

// The room rules, unchanged from the Netlify version. Returns [room, error].
function update(current, a, now) {
  const { action, id, name, visitor } = a;
  let error = null;
  const r0 = (() => {
    if (action === 'create') {
      if (current && current.expiresAt > now) { error = 'נסו ליצור חדר שוב'; return current }
      const p = a.prepared;
      return { code: a.code, modes: a.modes ?? [a.mode], visitors: visitor ? [visitor] : [], invite: randomBytes(16).toString('hex'), adult: p.adult, only: p.only, custom: p.only || a.mixCustom !== false, auto: a.auto !== false, cards: p.seeds, host: id, players: { [id]: name }, langs: { [id]: a.lang || 'he' }, reserve: p.reserve || [], q: p.questions, index: 0, phase: 'lobby', expiresAt: now + 30 * 60 * 1000 };
    }
    if (action === 'join' && a.invite !== undefined && (!current || current.invite !== a.invite || current.expiresAt <= now || current.phase !== 'lobby')) {
      error = 'expiredInvite'; return current
    }
    if (!current || current.expiresAt <= now) { error = action === 'join' ? 'החדר אינו פתוח' : 'יש להצטרף למשחק'; return current }
    let r = normalize(current);
    if (action === 'join') {
      if (r.adult && a.adult !== true) { error = AGE_ERROR; return current }
      if (r.phase !== 'lobby') { error = 'החדר אינו פתוח'; return current }
      if (Object.keys(r.players).length >= 30) { error = 'החדר מלא'; return current }
      if (Object.values(r.players).includes(name)) { error = 'השם כבר תפוס'; return current }
      r.players[id] = name; (r.langs ??= {})[id] = a.lang || 'he'; if (visitor) (r.visitors ??= []).push(visitor);
    }
    if (!own(r.players, id)) { error = 'יש להצטרף למשחק'; return current }
    if (action === 'submit' || action === 'review') {
      if (!r.custom || r.phase !== 'lobby') { error = 'הגשת השאלות סגורה'; return r }
      if (action === 'submit') {
        const q = typeof a.q === 'string' ? a.q.trim().replace(/\s+/g, ' ').replace(/[?？]+$/, '').trim() : '';
        if (q.length < 5 || q.length > 140 || (!r.adult && a.explicit)) { error = 'כתבו שאלה של 5–140 תווים ובדקו את הגבלת הגיל'; return r }
        if (r.cards.filter(c => c.owner === id).length >= 5 || r.cards.some(c => c.q === q + '?') || r.q.some(c => c.q === q + '?')) { error = 'השאלה כבר נשלחה או שהגעת למכסה'; return r }
        r.cards.push({ owner: id, key: token(), q: q + '?', explicit: !!a.explicit, status: r.auto ? 'ok' : 'pending' });
      } else {
        const c = r.cards.find(c => c.key === a.key && c.status === 'pending');
        if (id !== r.host || !c) { error = 'אין הרשאה או שהשאלה כבר נבדקה'; return r }
        c.status = a.accept === true ? 'ok' : 'no';
      }
    }
    if (r.phase === 'vote' && now >= r.deadline) reveal(r, true);
    if (action === 'start' && id === r.host && r.phase === 'lobby' && Object.keys(r.players).length >= 2) {
      dropHidden(r);
      const extra = ready(r).map(({ q, explicit, owner }) => ({ q, owner, category: '✍️ שאלה אישית' + (explicit ? ' 18+' : '') }));
      if (r.only && !extra.length) { error = 'חסרה שאלה מאושרת שמתאימה לשחקנים'; return r }
      const n = r.q.length;
      r.q = shuffle([...extra, ...r.q.filter(card => !extra.some(x => x.q === card.q)).slice(0, Math.max(0, n - extra.length))]);
      r.expiresAt = now + 24 * 60 * 60 * 1000;
      r.cards = []; round(r, now); r.startedAt = now; r.startDay = day();
      queue(r, { players: Object.keys(r.players).length, modes: [...new Set(r.modes || [])], visitors: [...new Set(r.visitors || [])] });
      delete r.visitors; delete r.reserve;
    }
    if (action === 'experience') {
      const clean = v => typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
      const good = clean(a.good), improve = clean(a.improve);
      if ((!r.finished?.[id] && r.phase !== 'end') || (!good && !improve) || good.length > 500 || improve.length > 500) {
        error = 'אפשר לשלוח משוב בסיום המשחק בלבד. מלאו לפחות שדה אחד עד 500 תווים'; return r
      }
      r.reviewed ??= {};
      if (!r.reviewed[id]) { queue(r, { review: { good, improve }, lang: langOf(a.lang) }); r.reviewed[id] = true }
    }
    if (action === 'suggest') {
      const q = typeof a.q === 'string' ? a.q.trim().replace(/\s+/g, ' ') : '';
      if ((!r.finished?.[id] && r.phase !== 'end') || a.consent !== true || q.length < 5 || q.length > 150) { error = 'בדקו את ההמלצה ואשרו את שליחתה'; return r }
      r.sent ??= {};
      if (!r.sent[id]) { queue(r, { idea: q, lang: langOf(a.lang) }); r.sent[id] = true }
    }
    if (action === 'rate') {
      if (r.finished?.[id] || !['vote', 'result'].includes(r.phase) || a.index !== r.index || !['up', 'mid', 'down', null].includes(a.dir)) { error = 'הסיבוב הסתיים'; return r }
      const drafts = r.q[r.index].drafts ??= {};
      if (a.dir === null) delete drafts[id]; else drafts[id] = a.dir;
    }
    if (action === 'vote' && r.phase === 'vote' && a.index === r.index && !own(r.votes, id)) {
      if (now < r.opens) { error = 'ההצבעה עדיין לא נפתחה'; return r }
      const target = Object.keys(r.players).find(k => hash(k) === a.target);
      if (target === id && Object.keys(r.players).length >= 5) { error = 'אי אפשר להצביע לעצמך'; return r }
      if (target) { r.votes[id] = target; if (Object.keys(r.votes).length === Object.keys(r.players).length) reveal(r) }
    }
    if (action === 'next' && r.phase === 'result' && a.index === r.index) {
      // Keep the final question available until each participant is ready.
      if (r.index === r.q.length - 1) {
        commitRating(r, id);
        (r.finished ??= {})[id] = true;
      } else if (id === r.host) {
        for (const player of Object.keys(r.players)) commitRating(r, player);
        r.index++; round(r, now)
      }
    }
    return r;
  })();
  return [r0, error];
}

function questionView(card, l) {
  if (l === 'he') return { personal: !!card.owner, q: card.q, category: card.category };
  if (card.owner) return { personal: true, q: card.q, category: TR[l].personal + (card.category.includes('18+') ? ' 18+' : '') };
  const category = l === 'en' ? card.categoryEn || english[card.category] : card.categoryTr?.[l] || TR[l].categories[card.category] || card.categoryEn || english[card.category];
  return { personal: false, q: card[l] || TR[l].questions[card.q] || card.en || card.q, category: category || card.category };
}
// What one player sees. Same shape as the Netlify response.
function view(room, id, lang) {
  let r = room;
  if (r.finished?.[id]) r = { ...r, phase: 'end', index: r.q.length };
  const card = r.q[r.index];
  const mine = r.phase === 'end' ? r.q.filter(x => x.owner === id).map(c => {
    const ratings = Object.values(c.ratings || {}); return { q: c.q, up: ratings.filter(v => v === 'up').length, mid: ratings.filter(v => v === 'mid').length, down: ratings.filter(v => v === 'down').length }
  }) : [];
  const players = Object.entries(r.players).map(([key, name]) => ({ key: hash(key), name, score: ['end', 'result'].includes(r.phase) ? r.scores[key] || 0 : 0, count: r.phase === 'result' ? r.counts[key] || 0 : 0 }));
  return { id, self: hash(id), code: r.code, invite: r.phase === 'lobby' ? r.invite : undefined, adult: !!r.adult, host: id === r.host, players, phase: r.phase, index: r.index, total: r.q.length, mine, reviewed: !!r.reviewed?.[id], sent: !!r.sent?.[id], rating: card?.drafts?.[id], question: r.phase === 'lobby' || !card ? null : questionView(card, langOf(lang)), only: r.only, custom: r.custom, auto: r.auto, approved: ready(r).length, submitted: r.cards.filter(c => c.owner === id).length, pending: id === r.host ? r.cards.filter(c => c.status === 'pending').map(({ q, key, explicit }) => ({ q, key, explicit })) : [], deadline: r.deadline, now: Date.now(), streak: r.streak || 0, timedOut: !!r.timedOut, voted: own(r.votes, id), received: Object.keys(r.votes).length };
}

export class Room extends DurableObject {
  async load() {
    if (this.r === undefined) { this.r = (await this.ctx.storage.get('room')) ?? null; if (this.r) normalize(this.r) }
    return this.r;
  }
  async save() {
    await this.ctx.storage.put('room', this.r);
    await this.schedule();
  }
  // One alarm: the vote deadline while a round is open, otherwise the room's expiry.
  async schedule() {
    const r = this.r; if (!r) return;
    const t = r.phase === 'vote' && r.deadline ? Math.min(r.expiresAt, r.deadline + 100) : r.expiresAt;
    await this.ctx.storage.setAlarm(t);
  }
  async invitation(invite) {
    const room = await this.load(), now = Date.now();
    const open = !!(room && room.invite === invite && room.phase === 'lobby' && room.expiresAt > now);
    return open ? { open, remaining: room.expiresAt - now } : { open: false };
  }
  // Sends ratings, feedback and game counts to Stats. Keeps anything that did not go through.
  async flushOutbox() {
    const events = this.r?.outbox;
    if (!events?.length) return true;
    try { await this.env.STATS.get(this.env.STATS.idFromName('global')).flush(events) }
    catch (e) { console.error('Analytics sync pending', e?.message); return false }
    if (!this.r) return true;
    const sent = new Set(events.map(e => e.id));
    this.r.outbox = (this.r.outbox || []).filter(e => !sent.has(e.id));
    if (!this.r.outbox.length) delete this.r.outbox;
    await this.ctx.storage.put('room', this.r);
    return true;
  }
  broadcast(skip) {
    if (!this.r) return;
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === skip) continue;
      const att = ws.deserializeAttachment() || {};
      if (!own(this.r.players, att.id)) continue;
      try { ws.send(JSON.stringify({ type: 'state', body: view(this.r, att.id, att.lang) })) } catch { }
    }
  }
  async act(a, socket) {
    await this.load();
    const now = Date.now(), before = JSON.stringify(this.r);
    const [next, error] = update(this.r ? structuredClone(this.r) : null, a, now);
    if (next) normalize(next);
    if (error) return { status: 400, body: { error, ageRequired: error === AGE_ERROR } };
    const changed = JSON.stringify(next) !== before;
    if (changed) { this.r = next; await this.save() }
    if (!own(this.r.players, a.id)) return { status: 400, body: { error: 'יש להצטרף למשחק' } };
    if (this.r.outbox?.length) {
      const needed = a.action === 'suggest' || a.action === 'experience' || this.r.outbox.some(x => x.review || x.idea);
      if (!(await this.flushOutbox()) && needed) return { status: 503, body: { error: 'השליחה נכשלה, נסו שוב' } };
    }
    if (changed) this.broadcast(socket);
    return { status: 200, body: view(this.r, a.id, a.lang) };
  }
  async fetch(request) {
    const url = new URL(request.url), id = url.searchParams.get('id') || '';
    const room = await this.load();
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
    if (!room || room.expiresAt <= Date.now() || !own(room.players, id)) return new Response('Not in room', { status: 403 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id, lang: langOf(url.searchParams.get('lang')) });
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(ws, message) {
    let a; try { a = JSON.parse(message) } catch { return }
    if (!a || typeof a !== 'object' || Array.isArray(a)) return;
    const att = ws.deserializeAttachment() || {};
    let res;
    if (!ROOM_ACTIONS.has(a.action)) res = { status: 400, body: { error: 'פעולה לא תקינה' } };
    else {
      try { res = await this.act({ ...a, id: att.id, lang: LANGS.includes(a.lang) ? a.lang : att.lang }, ws) }
      catch (e) { console.error('Room action failed', e?.message); res = { status: 503, body: { error: 'לא ניתן להתחבר למשחק כרגע. נסו שוב.' } } }
    }
    try { ws.send(JSON.stringify({ type: 'reply', rid: a.rid, status: res.status, body: res.body })) } catch { }
  }
  async webSocketClose(ws, code) { try { ws.close(code === 1005 ? 1000 : code) } catch { } }
  async webSocketError(ws) { try { ws.close(1011) } catch { } }
  async alarm() {
    await this.load();
    const r = this.r, now = Date.now();
    if (!r) return;
    if (now >= r.expiresAt) {
      await this.flushOutbox();
      for (const ws of this.ctx.getWebSockets()) try { ws.close(1000, 'expired') } catch { }
      this.r = null;
      await this.ctx.storage.deleteAll();
      return;
    }
    if (r.phase === 'vote' && now >= r.deadline) {
      normalize(r); reveal(r, true);
      await this.save();
      await this.flushOutbox();
      this.broadcast();
      return;
    }
    await this.schedule();
  }
}

/* ---------- translation and male/female wording for the admin screen (Workers AI) ---------- */
const LLMS = ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/google/gemma-3-12b-it', '@cf/meta/llama-3.1-8b-instruct-fast'];
async function llm(env, messages, tokens = 200) {
  for (const model of LLMS) {
    try {
      const r = await env.AI.run(model, { messages, max_tokens: tokens, temperature: 0.2 });
      const t = String(r?.response ?? r?.result?.response ?? '').trim();
      if (t) return t;
    } catch (e) { console.error('AI model failed', model, e?.message) }
  }
  return null;
}
const tidy = t => String(t || '').split('\n')[0].replace(/^["'“”״«»]+|["'“”״«»]+$/g, '').trim();
// Translates one Hebrew question into English, Spanish and Arabic in one call, in the game's own style.
// Uses the best free Workers AI model, with real questions from the same category as examples.
const ARABIC_PAIR = /([\u0621-\u0652]+)\/([\u0621-\u0652]+)/;
function examplesFor(mode) {
  const pool = (banks[mode] || banks.friends).questions.filter(q => english[q] && TR.es.questions[q] && TR.ar.questions[q] && ARABIC_PAIR.test(TR.ar.questions[q]));
  const picked = [];
  while (pool.length && picked.length < 6) picked.push(pool.splice(randomInt(pool.length), 1)[0]);
  return picked.map(q => ({ he: q, out: { en: english[q], es: TR.es.questions[q], ar: TR.ar.questions[q] } }));
}
async function translateAll(env, text, mode) {
  const system = `You translate questions for "Who's Most Likely?", a party game played by friends. You get one Hebrew question and reply with JSON only: {"en": "...", "es": "...", "ar": "..."}.
Rules:
- Translate the meaning, jokes and slang, never word by word. Sound like a native speaker writing a fun party game.
- English starts with "Who" and is short and punchy. Spanish starts with "¿Quién" and uses Spain Spanish, neutral for any gender. Arabic starts with "مَن" in clear, friendly Arabic.
- Hebrew writes male/female forms as "masculine/feminine" with a slash. In Arabic do the same for every word that describes the person being asked about: one whole word on each side of the slash, masculine first, like سينسى/ستنسى. Words about a partner of the opposite gender are reversed. English and Spanish have no slashes.
- Replace things only Israelis know (shekels, army slang, Israeli foods or places) with something any player understands.
- Keep each translation under 120 characters and end with a question mark.`;
  const messages = [{ role: 'system', content: system }];
  for (const x of examplesFor(mode)) messages.push({ role: 'user', content: x.he }, { role: 'assistant', content: JSON.stringify(x.out) });
  messages.push({ role: 'user', content: text });
  const raw = await llm(env, messages, 400);
  let out = {};
  try { out = JSON.parse(String(raw).slice(String(raw).indexOf('{'), String(raw).lastIndexOf('}') + 1)) } catch { }
  const ok = { en: /^[^\u0590-\u05ff\u0600-\u06ff]*[a-z]/i, es: /^[^\u0590-\u05ff\u0600-\u06ff]*[a-záéíóúñ]/i, ar: /[\u0621-\u064a]/ };
  const result = {};
  for (const l of ['en', 'es', 'ar']) {
    let t = tidy(out[l]);
    if (l === 'ar' && t) t = t.replace(/\s*\/\s*/g, '/');
    if (t && ok[l].test(t) && !/[\u0590-\u05ff]/.test(t)) result[l] = t.slice(0, 160);
  }
  return result;
}
async function aiAction(env, a) {
  const text = typeof a.text === 'string' ? a.text.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  if (!text) return json(400, { error: 'כתבו קודם את השאלה' });
  if (!env.AI) return json(503, { error: 'התרגום האוטומטי לא זמין כרגע' });
  if (a.action === 'translateAll') {
    if (!/[א-ת]/.test(text)) return json(400, { error: 'כתבו את השאלה בעברית' });
    const result = await translateAll(env, text, typeof a.mode === 'string' ? a.mode : 'friends');
    for (const l of ['en', 'es', 'ar']) if (!result[l]) {
      try { const r = await aiAction(env, { action: 'translate', source: 'he', target: l, text }); if (r.status === 200) result[l] = (await r.json()).text } catch { }
    }
    if (!result.en && !result.es && !result.ar) return json(503, { error: 'התרגום לא הצליח. נסו שוב או מלאו ידנית.' });
    return json(200, { ...result, text: result.en || result.es || result.ar });
  }
  if (a.action === 'translate') {
    const NAMES = { he: 'Hebrew', en: 'English', es: 'Spanish', ar: 'Arabic' };
    const source = NAMES[a.source] ? a.source : 'he', target = NAMES[a.target] && a.target !== source ? a.target : source === 'he' ? 'en' : 'he';
    const script = { he: /[א-ת]/, en: /[a-z]/i, es: /[a-záéíóúñ]/i, ar: /[\u0621-\u064a]/ }[target];
    const input = source === 'he' ? masculine(text) : text;
    // The large model understands slang and the game's style; the plain translation model is the backup.
    let out = tidy(await llm(env, [
      { role: 'system', content: `Translate a question from the party game "Who's Most Likely?" from ${NAMES[source]} to ${NAMES[target]}. Translate the meaning and the joke, not word by word, so it sounds like a native speaker wrote it. Keep it short and playful and keep the question mark. Reply with the translation only.` },
      { role: 'user', content: input }]));
    if (!out || !script.test(out)) try { const r = await env.AI.run('@cf/meta/m2m100-1.2b', { text: input, source_lang: source, target_lang: target }); out = tidy(r?.translated_text) } catch (e) { console.error('m2m100 failed', e?.message) }
    if (!out || !script.test(out)) return json(503, { error: 'התרגום לא הצליח. נסו שוב או מלאו ידנית.' });
    return json(200, { text: out.slice(0, 160) });
  }
  if (a.action === 'gender') {
    if (!/[א-ת]/.test(text)) return json(400, { error: 'ההמרה לזכר ונקבה עובדת על נוסח בעברית' });
    const out = tidy(await llm(env, [
      { role: 'system', content: 'You edit Hebrew party-game questions so they work for both men and women. Every verb, adjective or noun that describes the person being asked about is written as masculine/feminine with a slash and no spaces, for example: "מי ישכח/תשכח את המפתחות?", "מי הכי עצלן/עצלנית?", "מי יהיה הראשון/הראשונה להתחתן?". Do not change any other word, do not add words, and keep the question mark. Reply with the edited question only.' },
      { role: 'user', content: 'מי יירדם ראשון במסיבה?' }, { role: 'assistant', content: 'מי יירדם/תירדם ראשון/ראשונה במסיבה?' },
      { role: 'user', content: 'מי מקבל כסף מסבתא גם אחרי שאמר "לא צריך"?' }, { role: 'assistant', content: 'מי מקבל/מקבלת כסף מסבתא גם אחרי שאמר/אמרה "לא צריך"?' },
      { role: 'user', content: masculine(text) }]));
    if (!out || !/[א-ת]/.test(out)) return json(503, { error: 'ההמרה לא הצליחה. נסו שוב או כתבו ידנית עם קו נטוי.' });
    return json(200, { text: out.slice(0, 160) });
  }
}

/* ---------- admin sign-in (same rules as the Netlify version) ---------- */
const adminCookie = '__Host-mh-admin';
const life = 400 * 86400;
const deviceHash = value => hash('mh-device|' + digest + '|' + value);
function sessionCookie(request) {
  const cookie = (request.headers.get('cookie') || '').split(';').map(v => v.trim()).find(v => v.startsWith(adminCookie + '='));
  const value = cookie?.slice(adminCookie.length + 1) || '';
  return /^[a-f0-9]{64}$/.test(value) ? value : '';
}
function attachCookie(res, value, remember) {
  res.headers.set('Set-Cookie', adminCookie + '=' + value + '; Secure; HttpOnly; Path=/; SameSite=Strict' + (!value ? '; Max-Age=0' : remember ? '; Max-Age=' + life : ''));
  return res;
}
function validKey(request) {
  const key = request.headers.get('authorization') || '';
  return key.startsWith('Bearer ') && timingSafeEqual(Buffer.from(hash(key.slice(7))), Buffer.from(digest));
}
async function adminRequest(stats, a, request, env) {
  const ai = ['translate', 'translateAll', 'gender'].includes(a.action);
  const file = request.headers.has('authorization');
  const trusted = request.headers.get('X-MH-Admin') === '1' && ['same-origin', null].includes(request.headers.get('sec-fetch-site'));
  const logout = a.action === 'logout' || a.action === 'logoutAll';
  if (file && !logout) {
    if (!validKey(request)) return json(401, { error: 'קובץ הגישה אינו תקין' });
    if (a.action === 'import') { const res = await stats.importNetlify(a.data); return json(res.status, res.body) }
    if (ai) return aiAction(env, a);
    const result = await stats.admin(a), res = json(result.status, result.body);
    if (result.status !== 200 || a.action !== 'dashboard' || typeof a.remember !== 'boolean' || !trusted) return res;
    const raw = randomBytes(32).toString('hex'), old = sessionCookie(request);
    await stats.sessionLogin(deviceHash(raw), old ? deviceHash(old) : null, a.remember);
    return attachCookie(res, raw, a.remember);
  }
  const raw = sessionCookie(request);
  if (!trusted || !raw) return json(401, { error: 'נדרשת כניסה מחדש' });
  const session = await stats.sessionCheck(deviceHash(raw), a.action);
  if (!session.valid) return attachCookie(json(401, { error: 'נדרשת כניסה מחדש' }), '', false);
  if (logout) return attachCookie(json(200, { ok: true }), '', false);
  if (a.action === 'import') return json(401, { error: 'הייבוא דורש את קובץ הגישה' });
  if (ai) return session.renew ? attachCookie(await aiAction(env, a), raw, true) : aiAction(env, a);
  const result = await stats.admin(a), res = json(result.status, result.body);
  return session.renew ? attachCookie(res, raw, true) : res;
}

/* ---------- API ---------- */
async function api(request, env) {
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed' });
  let a; try { a = await request.json(); if (!a || typeof a !== 'object' || Array.isArray(a)) throw Error() } catch { return json(400, { error: 'בקשה לא תקינה' }) }
  const action = a.action;
  const roomStub = code => env.ROOM.get(env.ROOM.idFromName(code));
  if (action === 'invitation') {
    if (typeof a.code !== 'string' || !/^\d{6}$/.test(a.code) || typeof a.invite !== 'string' || !/^[a-f0-9]{32}$/.test(a.invite)) return json(200, { open: false });
    try { return json(200, await roomStub(a.code).invitation(a.invite)) } catch { return json(503, { error: 'Invitation unavailable' }) }
  }
  if (action === 'ping') return json(200, { online: true });
  const stats = env.STATS.get(env.STATS.idFromName('global'));
  try {
    if (['dashboard', 'manage', 'logout', 'logoutAll', 'import', 'translate', 'translateAll', 'gender'].includes(action)) return await adminRequest(stats, a, request, env);
    if (action === 'shareClick') {
      if (!['roomWA', 'gameWA', 'nativeShare'].includes(a.channel)) return json(400, { error: 'invalid channel' });
      await stats.shareClick(a.channel);
      return json(200, { ok: true });
    }
    if (action === 'catalog') return json(200, await stats.catalog(a.lang));
  } catch (e) { console.error('Stats failed', e?.message); return json(503, { error: 'נתוני השאלות אינם זמינים כרגע' }) }
  if (!['create', 'join', ...ROOM_ACTIONS].includes(action)) return json(400, { error: 'פעולה לא תקינה' });
  let code = action === 'create' ? String(100000 + randomInt(900000)) : a.code;
  const id = ['create', 'join'].includes(action) ? token() : a.id;
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return json(400, { error: 'קוד לא תקין' });
  if (typeof id !== 'string' || !/^\w{48}$/.test(id)) return json(400, { error: 'יש להצטרף למשחק' });
  const name = String(a.name || '').trim().slice(0, 30);
  if (['create', 'join'].includes(action) && !name) return json(400, { error: 'יש להזין שם' });
  const visitor = typeof a.visitor === 'string' && /^[0-9a-f]{32}$/.test(a.visitor) ? hash('visitor|' + a.visitor).slice(0, 24) : null;
  let prepared;
  if (action === 'create') {
    const modes = a.modes ?? [a.mode];
    const only = Array.isArray(modes) && modes.length === 1 && modes[0] === 'personal';
    const total = [15, 30, 60, 100].includes(a.total) ? a.total : 15;
    let adult = false, questions = [], reserve = [];
    if (!only) {
      let drawn;
      try { drawn = await stats.prepare(modes, total) } catch { return json(503, { error: 'טעינת המאגר נכשלה, נסו שוב' }) }
      if (drawn.error) return json(400, { error: drawn.error });
      adult = drawn.adult; questions = drawn.questions;
      const hidden = Object.values(HIDDEN_IN).flat().filter(k => modes.includes(k));
      if (hidden.length) {
        const rest = modes.filter(k => !hidden.includes(k)), from = rest.length ? rest : ['friends', 'fun', 'family'];
        try { const more = await stats.prepare(from, total); if (!more.error) reserve = more.questions.filter(c => !questions.some(x => x.q === c.q)) } catch { }
      }
    }
    adult ||= (only || a.mixCustom !== false) && a.allow18 === true;
    if (adult && a.adult !== true) return json(403, { ageRequired: true, error: AGE_ERROR });
    if (!only && !questions.length) return json(400, { error: 'אין שאלות פעילות בבחירה הזו. בחרו קטגוריה אחרת' });
    const seeds = [];
    if (only || a.mixCustom !== false) {
      const lines = a.initial ?? [];
      if (!Array.isArray(lines) || lines.length > 5) return json(400, { error: 'עד חמש שאלות אישיות' });
      for (const line of lines) {
        const q = typeof line === 'string' ? line.trim().replace(/\s+/g, ' ').replace(/[?？]+$/, '').trim() : '';
        if (q.length < 5 || q.length > 140) return json(400, { error: 'כתבו 5–140 תווים בכל שאלה' });
        if (seeds.some(c => c.q === q + '?')) return json(400, { error: 'אותה שאלה מופיעה פעמיים' });
        seeds.push({ owner: id, key: token(), q: q + '?', explicit: false, status: 'ok' });
      }
    }
    prepared = { questions, seeds, adult, only, reserve };
  }
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await roomStub(code).act({ ...a, action, code, id, name, visitor, prepared, lang: langOf(a.lang) });
      if (action === 'create' && res.body?.error === 'נסו ליצור חדר שוב' && attempt < 3) { code = String(100000 + randomInt(900000)); continue }
      return json(res.status, res.body);
    }
  } catch (e) { console.error('Room storage failed', e?.message); return json(503, { error: 'לא ניתן להתחבר למשחק כרגע. נסו שוב.' }) }
}

export default {
  async fetch(request, env) {
    digest = /^[a-f0-9]{64}$/.test(env.ADMIN_DIGEST || '') ? env.ADMIN_DIGEST : DEFAULT_DIGEST;
    const url = new URL(request.url);
    if (url.pathname === '/ws') {
      const code = url.searchParams.get('code') || '', id = url.searchParams.get('id') || '';
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      if (!/^\d{6}$/.test(code) || !/^\w{48}$/.test(id)) return new Response('Bad request', { status: 400 });
      return env.ROOM.get(env.ROOM.idFromName(code)).fetch(request);
    }
    if (url.pathname === '/api' || url.pathname === '/.netlify/functions/api') return api(request, env);
    return env.ASSETS.fetch(request);
  }
};
