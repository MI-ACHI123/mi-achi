// Builds the site into dist/ for Cloudflare. Source files are never changed, so the build can run any number of times.
// SITE_URL sets the address used in the WhatsApp/Facebook preview image.
// Pages: index.html (Hebrew, the source), en.html, es.html and ar.html.
const fs = require('node:fs');
const path = require('node:path');
const origin = process.env.SITE_URL || 'https://mi-hachi.nihi-2b9.workers.dev';

fs.rmSync('dist', { recursive: true, force: true });
fs.cpSync('public', 'dist', { recursive: true });

const banks = require('./questions.json');
const draw = require('./deck.cjs');
const english = require('./english.json');
const { ui: uiEn, errors: errorsEn } = require('./interface.json');

let html = fs.readFileSync('public/index.html', 'utf8');
html = html.replace(/(<meta property="og:image" content=")[^"]+/, (_, prefix) => prefix + new URL('/share-v7-he.jpg', origin).href);
const game = html.replace('/* SOUND_ENGINE */', () => fs.readFileSync('sounds.js', 'utf8'));
const background = require('./background.json');
const bgData = (tr, l) => JSON.stringify({ questions: background.questions.map(q => tr ? tr[q] : q).filter(Boolean), names: background.names[l] }).replaceAll('<', '\\u003c');
const data = b => 'const banks=' + JSON.stringify(b).replaceAll('<', '\\u003c') + ';\n' + draw.toString();
fs.writeFileSync('dist/index.html', game.replace('/* GAME_DATA */', () => data(banks)).replace('/* BG_DATA */{questions:[],names:{m:[],f:[]}}', () => bgData(null, 'he')));

const languages = {
  en: {
    ui: uiEn, errors: errorsEn, questions: english, categories: english, locale: 'en_US', dir: 'ltr',
    howto: '<ol><li>Enter your name. Create a game and select categories and rounds.</li><li>Share the link or six-digit room code. Guests can join from their phones. Adult rooms require age confirmation.</li><li>With at least two players, the host can start. No new players can join after that.</li><li>Vote for one player within 30 seconds. You can vote for yourself. Rating the question is optional.</li><li>After all votes or when time runs out, the host advances. Votes add up across rounds.</li><li>After the last question, each player can open the results independently, send feedback and suggest a question.</li><li>With 5 or more players, you can\'t vote for yourself.</li></ol>'
  },
  es: { ...require('./languages/es.json'), dir: 'ltr' },
  ar: { ...require('./languages/ar.json'), dir: 'rtl' }
};

for (const [lang, t] of Object.entries(languages)) {
  let page = game.replace('share-v7-he.jpg', 'share-v7-' + lang + '.jpg').replace('he_IL', t.locale).replace('lang="he"', 'lang="' + lang + '"');
  if (t.dir === 'ltr') page = page.replaceAll('dir="rtl"', 'dir="ltr"');
  page = page.replace(/<ol>[\s\S]*?<\/ol>/, () => t.howto)
    .replace("e.message==='יש להצטרף למשחק'", () => 'translatedError(e.message)===' + JSON.stringify(t.errors['יש להצטרף למשחק']));
  for (const key of Object.keys(t.ui).sort((a, b) => b.length - a.length)) page = page.replaceAll(key, t.ui[key]);
  const translated = JSON.parse(JSON.stringify(banks));
  if (lang === 'ar') delete translated.army; // Not shown in Arabic (matches HIDDEN_IN in src/worker.mjs).
  for (const bank of Object.values(translated)) {
    bank.title = t.categories[bank.title]; bank.questions = bank.questions.map(q => t.questions[q]);
    if (!bank.title || bank.questions.some(q => !q)) throw Error('Translation missing in ' + lang + ': ' + JSON.stringify(Object.values(banks).find(b => b === bank)?.title || bank.title));
  }
  fs.writeFileSync('dist/' + lang + '.html', page.replace('/* ERRORS */{}', () => JSON.stringify(t.errors)).replace('/* GAME_DATA */', () => data(translated)).replace('/* BG_DATA */{questions:[],names:{m:[],f:[]}}', () => bgData(t.questions, lang)));
}

for (const f of ['index.html', 'en.html', 'es.html', 'ar.html']) {
  const s = fs.readFileSync(path.join('dist', f), 'utf8');
  if (s.includes('/* BG_DATA */') || s.includes('/* GAME_DATA */') || s.includes('/* SOUND_ENGINE */')) throw Error('Build placeholder left in ' + f);
}
console.log('Built dist/ for', origin);
