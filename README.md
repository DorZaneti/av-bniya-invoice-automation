# אב בנייה – אוטומציית חשבוניות ספקים

תהליך אחד אוטומטי, מהרגע שחשבונית ספק נכנסת למייל ועד שחשבונית המס קבלה מתויקת.

**כלים:** Make (תזמור), monday.com (מקור האמת והדשבורד), Claude API (סוכן חילוץ), Vercel / Next.js (ולידציה, דפי אישור ודף העלאה לספק).

## מבנה הריפו
| תיקייה | תוכן |
|---|---|
| `invoice-portal/` | קוד: סוכן ה-AI, ולידציות, הערכה. בהמשך: אפליקציית Vercel |
| `sample-invoices/` | 10 חשבוניות דמו (ספקים בדויים) + חשבונית מס קבלה, כולל מקרי קצה |
| `docs/TEST_PLAN.md` | תוכנית בדיקות: מייל → קבצים → תוצאה צפויה |
| `config/monday_ids.json` | מזהי לוחות ועמודות ב-monday |
| `scripts/make_invoices.py` | מחולל חשבוניות הדמו |

## התחלה מהירה
```bash
cd invoice-portal
npm install
cp .env.example .env    # ANTHROPIC_API_KEY
npm test
npm run eval
```
פרטים נוספים ב-`invoice-portal/README.md`.
