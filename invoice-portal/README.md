# אב בנייה – invoice-portal

קוד הפרויקט: סוכן החילוץ, הוולידציות, ‏`/api/intake` ש-Make קורא לו, ובהמשך דף הספק ודפי האישור.

## מבנה
```
src/lib/config.ts                 קבועים עסקיים: ח.פ. החברה, מע"מ, סף מספר הקצאה, סטטוסים
src/lib/agent/systemPrompt.ts     הפרומפט של הסוכן
src/lib/agent/schema.ts           סכמת הפלט (structured outputs) וטיפוסים
src/lib/agent/normalize.ts        המרת הפלט הגולמי (מחרוזות) לטיפוסים: מספרים ו-null
src/lib/agent/extract.ts          הקריאה ל-Claude (claude-sonnet-5-5, output_config.format = JSON schema)
src/lib/validation/validate.ts    כללים והחלטת סטטוס: "ה-AI קורא, הקוד מחליט"
src/lib/validation/taxId.ts       ספרת ביקורת ח.פ./ת.ז.
src/lib/validation/dates.ts       שוטף+N, ימי עבודה (א'–ה')
src/lib/monday/                   לקוח GraphQL, מזהי לוחות, וגישה לנתונים (ספקים, פרויקטים, חשבוניות)
src/lib/intake/process.ts         עיבוד קובץ אחד: חילוץ, איתור ספק, כפילות, ולידציה וכתיבה ל-monday
src/app/api/intake/route.ts       ה-endpoint ש-Make קורא לו (מאובטח ב-x-intake-secret)
src/app/api/health/route.ts       בדיקה אילו משתני סביבה מוגדרים (בלי להציג את הערכים)
tests/                            45 בדיקות יחידה (ולידציה, נרמול, סכמה, תהליך הקליטה)
scripts/eval.ts                   הערכת הסוכן על חשבוניות הדמו
eval/expected.json                התשובות הנכונות (ground truth)
eval/context.json                 צילום מצב של monday (ספקים ופרויקטים) עבור ההערכה
```

## הרצה (Windows / PyCharm Terminal)
```bash
cd invoice-portal
npm install
copy .env.example .env        # ולהדביק את ANTHROPIC_API_KEY
npm test                      # בדיקות יחידה
npm run eval:mock             # בודק רק את הוולידציה, בלי לקרוא ל-Claude
npm run eval                  # הערכה אמיתית מול Claude על כל 11 הקבצים
npm run eval -- --only 05,07  # רק חלק מהקבצים
```
התוצאות נשמרות בתיקייה `eval/results/`, כולל הפלט הגולמי של Claude לכל קובץ.

## מה ההערכה בודקת
- **דיוק שדות**: 11 שדות לכל מסמך (סוג מסמך, ח.פ., מספר, תאריך, 3 סכומים, מספר הקצאה, פרויקט, חשבונית מקורית, מספר שורות).
- **דיוק סטטוס**: האם הסטטוס הסופי זהה לתוצאה הצפויה ב-`docs/TEST_PLAN.md`.
- כפילויות והתאמה של חשבונית מס קבלה נבדקות מול "לוח" בזיכרון, לפי סדר הקבצים.

## פריסה ל-Vercel
1. ב-Vercel: Add New → Project, ולבחור את הריפו `av-bniya-invoice-automation`.
2. **Root Directory: `invoice-portal`** (חובה, כי האפליקציה לא יושבת בשורש הריפו).
3. Environment Variables:
   - `ANTHROPIC_API_KEY`
   - `MONDAY_API_TOKEN`
   - `INTAKE_SECRET`: מחרוזת אקראית ארוכה. יוצרים אותה עם `openssl rand -hex 32`
4. Deploy, ואז פותחים `https://<project>.vercel.app/api/health`. צריך לחזור `"ok": true`.

## חוזה ה-API ש-Make משתמש בו
`POST /api/intake`, עם הכותרת `x-intake-secret`. הבקשה נשלחת פעם אחת לכל קובץ מצורף:
```json
{ "messageId": "<...>", "from": "supplier@x.com", "subject": "...", "body": "...",
  "receivedAt": "2026-12-07T10:00:00Z", "attachmentIndex": 0, "fileName": "inv.pdf", "fileBase64": "..." }
```
תשובת 200: `documents[]`. לכל מסמך מוחזרים `action` (`created` / `receipt_attached` / `skipped_already_processed`), `itemId`,
`fileColumn` (העמודה שאליה הקובץ הועלה), `fileUploaded`, `status`, `needsPmApproval`, `blocking[]` ו-`warnings[]`.
שגיאות: 4xx מחזיר `retryable: false`, ו-Make רושם בלוג. ‏503 מחזיר `retryable: true`, ו-Make מנסה שוב.
עיבוד חוזר של אותו קובץ (אותו Message-ID ואותו מספר קובץ) לא קורא שוב ל-Claude ולא יוצר כפילות.
