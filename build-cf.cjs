// Builds the site into dist/ for Cloudflare. Source files are never changed, so the build can run any number of times.
// SITE_URL sets the address used in the WhatsApp/Facebook preview image.
const fs = require('node:fs');
const path = require('node:path');
const origin = process.env.SITE_URL || 'https://mi-hachi.nihi-2b9.workers.dev';

fs.rmSync('dist', { recursive: true, force: true });
fs.cpSync('public', 'dist', { recursive: true });

const banks = require('./questions.json');
const draw = require('./deck.cjs');
const english = require('./english.json');
const { ui, errors } = require('./interface.json');

let html = fs.readFileSync('public/index.html', 'utf8');
html = html.replace(/(<meta property="og:image" content=")[^"]+/, (_, prefix) => prefix + new URL('/share-v7-he.jpg', origin).href);
const game = html.replace('/* SOUND_ENGINE */', () => fs.readFileSync('sounds.js', 'utf8'));
const payload = 'const banks=' + JSON.stringify(banks).replaceAll('<', '\\u003c') + ';\n' + draw.toString();
fs.writeFileSync('dist/index.html', game.replace('/* GAME_DATA */', () => payload));

let translated = game.replace('share-v7-he.jpg', 'share-v7-en.jpg').replace('he_IL', 'en_US').replace('lang="he"', 'lang="en"').replaceAll('dir="rtl"', 'dir="ltr"').replace('◎ English', '◎ עברית')
  .replace(/<ol>[\s\S]*?<\/ol>/, '<ol><li>Enter your name. Create a game and select categories and rounds.</li><li>Share the link or six-digit room code. Guests can join from their phones. Adult rooms require age confirmation.</li><li>With at least two players, the host can start. No new players can join after that.</li><li>Vote for one player within 30 seconds. You can vote for yourself. Rating the question is optional.</li><li>After all votes or when time runs out, the host advances. Votes add up across rounds.</li><li>After the last question, each player can open the results independently, send feedback and suggest a question.</li></ol>')
  .replace("e.message==='יש להצטרף למשחק'", "translatedError(e.message)==='Please join the game'");
for (const key of Object.keys(ui).sort((a, b) => b.length - a.length)) translated = translated.replaceAll(key, ui[key]);
const englishBanks = JSON.parse(JSON.stringify(banks));
for (const bank of Object.values(englishBanks)) {
  bank.title = english[bank.title]; bank.questions = bank.questions.map(q => english[q]);
  if (!bank.title || bank.questions.some(q => !q)) throw Error('Translation missing');
}
fs.writeFileSync('dist/en.html', translated.replace('/* ERRORS */{}', () => JSON.stringify(errors)).replace('/* GAME_DATA */', () => 'const banks=' + JSON.stringify(englishBanks).replaceAll('<', '\\u003c') + ';\n' + draw.toString()));

for (const f of ['index.html', 'en.html']) {
  const s = fs.readFileSync(path.join('dist', f), 'utf8');
  if (s.includes('/* GAME_DATA */') || s.includes('/* SOUND_ENGINE */')) throw Error('Build placeholder left in ' + f);
}
console.log('Built dist/ for', origin);
