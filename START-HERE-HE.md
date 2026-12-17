# מי הכי? | גרסת Cloudflare

הגרסה הזאת רצה על Cloudflare Workers, בחשבון NIHI. היא לא צריכה Netlify, Firebase או מפתחות סודיים.

## מה נמצא כאן

- `public/` מכיל את מסכי המשחק (`index.html`), את מסך הניהול (`admin.html`), את האייקונים, את תמונות השיתוף ואת הגופן.
- `src/worker.mjs` הוא השרת. הוא מטפל בחדרים, בהצבעות, בתוצאות, בדירוגים, במשובים ובניהול.
  - כל חדר נשמר ב־Durable Object משלו (Room). השרת דוחף כל שינוי לטלפונים דרך חיבור פתוח (WebSocket). כשנגמר זמן ההצבעה, שעון של החדר חושף את התוצאות גם אם אף אחד לא לוחץ.
  - הסטטיסטיקות, השאלות שנוספו בניהול, ההמלצות, המשובים וחיבורי מסך הניהול נשמרים ב־Durable Object אחד (Stats).
- `questions.json` מכיל 660 שאלות מובנות. `deck.cjs` בוחר את השאלות. `english.json` ו־`interface.json` הם התרגומים.
- `build-cf.cjs` בונה את התיקייה `dist/` מתוך `public/`, ומייצר גם את `en.html`. הוא לא משנה את קובצי המקור, כך שאפשר להריץ אותו שוב ושוב.
- `wrangler.jsonc` מכיל את הגדרות Cloudflare.

## הרצה מקומית

דרוש Node.js בגרסה 22.12 ומעלה.

```sh
npm install
npx wrangler dev
```

המשחק ייפתח בכתובת `http://localhost:8787`. אפשר לשחק בו בכמה חלונות.

## העלאה ל־Cloudflare

```sh
npx wrangler login
npx wrangler deploy
```

את `wrangler login` מאשרים בדפדפן, עם משתמש שיש לו גישה לחשבון NIHI. בהעלאה הראשונה נוצרים ה־Durable Objects. הכתובת תהיה `https://mi-hachi.nihi-2b9.workers.dev`.

כדי שתמונת השיתוף בוואטסאפ תצביע לדומיין אחר, מריצים את הבנייה עם `SITE_URL`. למשל:

```sh
SITE_URL=https://example.com npx wrangler deploy
```

## מסך הניהול

הכתובת היא `/admin.html`, והכניסה היא עם אותו קובץ גישה פרטי של האתר הקודם. בקוד מופיע רק ערך האימות שלו. אין לשים את קובץ הגישה במאגר, בגיבוי או בתיקיית `public`.

לעותק עצמאי עם קובץ גישה אחר: מגדירים ב־Cloudflare משתנה בשם `ADMIN_DIGEST` עם ערך SHA-256 של קובץ הגישה החדש. הקובץ עצמו הוא 64 תווי הקסדצימל קטנים אקראיים, בלי רווחים ובלי שורת סיום.

## ייבוא הנתונים מ־Netlify

השאלות שנערכו בניהול, הדירוגים, המשובים וההמלצות נמצאים ב־Netlify Blobs, במאגר `mi-hachi-feedback-live-v1` תחת המפתח `stats-v1`. מורידים את המסמך הזה כקובץ JSON ושולחים אותו פעם אחת, עם קובץ הגישה:

```sh
curl -X POST https://mi-hachi.nihi-2b9.workers.dev/api \
  -H "Authorization: Bearer $(cat access-file)" \
  -H "Content-Type: application/json" \
  --data "{\"action\":\"import\",\"data\":$(cat stats-v1.json)}"
```

## הכתובת הישנה

את האתר `mi-achi-1.netlify.app` משאירים ב־Netlify רק כהעברה לכתובת החדשה, כך שקישורים שכבר הופצו ימשיכו לעבוד.
