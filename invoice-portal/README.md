# אב בנייה – invoice-portal

קוד הפרויקט: סוכן החילוץ, הוולידציות, ובהמשך דף הספק ודפי האישור ב-Vercel.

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
tests/                            37 בדיקות יחידה (ולידציה, נרמול, סכמה)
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
