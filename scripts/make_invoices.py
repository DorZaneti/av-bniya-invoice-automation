"""Generate fictional Hebrew supplier invoices for the 'אב בנייה' demo."""
import json, os, subprocess, pathlib, random
from PIL import Image, ImageFilter, ImageEnhance

OUT = pathlib.Path("/home/claude/gen/out")
OUT.mkdir(exist_ok=True)
FONT = pathlib.Path("/home/claude/gen/node_modules/@fontsource/heebo/files")
VAT = 0.18

CUSTOMER = {
    "name": 'אב בנייה וניהול פרויקטים בע"מ',
    "tax_id": "515000123",
    "address": "רח' הברזל 30, תל אביב",
}

SUP = {
    "beton": dict(name='בטון השרון בע"מ', tax_id="514782366", address="אזור תעשייה ספיר, נתניה",
                  phone="09-8650123", email="billing@beton-hasharon.example", color="#1f4e79", terms="שוטף+60"),
    "barzel": dict(name='ברזל הצפון בע"מ', tax_id="513995027", address="מפרץ חיפה, קריית אתא",
                   phone="04-8412277", email="office@barzel-hatzafon.example", color="#7a2e2e", terms="שוטף+30"),
    "manofim": dict(name='מנופי הגליל השכרות בע"מ', tax_id="515640217", address="אזור תעשייה בר-לב, כרמיאל",
                    phone="04-9981450", email="rent@manofei-hagalil.example", color="#b35c00", terms="שוטף+45"),
    "ortek": dict(name='אור-תק חשמל ותאורה בע"מ', tax_id="516203981", address="רח' המלאכה 8, רעננה",
                  phone="09-7712030", email="ortek@ortek.example", color="#3b6e22", terms="שוטף+30"),
    "zerem": dict(name='זרם אינסטלציה ומים בע"מ', tax_id="512870437", address="רח' הנפח 14, עפולה",
                  phone="04-6420998", email="zerem@zerem-water.example", color="#0e6e6e", terms="שוטף+90"),
    "pigumim": dict(name='פיגומי ישיר בע"מ', tax_id="517331906", address="רח' התעשייה 22, אור יהודה",
                    phone="03-5339871", email="info@pigumei-yashir.example", color="#4b3a8c", terms="שוטף+30"),
}

INVOICES = [
    dict(file="01_beton-hasharon_10452.pdf", sup="beton", title="חשבונית מס", number="10452", date="03/11/2026",
         project="פרויקט: מגדלי הים – נתניה (P-101)", allocation="204581377",
         lines=[("בטון ב-30 שקיעה 5", "מ\"ק", 48, 420), ("משאבת בטון – יום עבודה", "יח'", 1, 1850)]),
    dict(file="02_barzel-hatzafon_7781.pdf", sup="barzel", title="חשבונית מס", number="7781", date="05/11/2026",
         project="אתר: פארק העסקים יקנעם", allocation="204611902",
         lines=[("ברזל זיון 12 מ\"מ", "טון", 3.2, 3900), ("חיתוך וכיפוף", "טון", 3.2, 450), ("הובלה לאתר", "יח'", 1, 600)]),
    dict(file="03_manofei-hagalil_3310.pdf", sup="manofim", title="חשבונית מס", number="3310", date="09/11/2026",
         project="פרויקט P-101 מגדלי הים", allocation="204655410",
         lines=[("השכרת עגורן נייד 50 טון", "יום", 3, 2800), ("מפעיל מוסמך", "יום", 3, 1200)]),
    dict(file="04_manofei-hagalil_3311.pdf", sup="manofim", title="חשבונית מס", number="3311", date="09/11/2026",
         project="פרויקט: שכונת הדרים – כפר סבא", allocation=None,  # below 5,000 ₪ – allocation not required
         lines=[("השכרת במת הרמה מספריים", "יום", 5, 650), ("הובלה דו-כיוונית", "יח'", 1, 450)]),
    dict(file="05_ortek_2026-118.jpg", sup="ortek", title="חשבונית מס", number="2026-118", date="12/11/2026",
         project="הדרים כפר סבא – בניין B", allocation="204702288", image=True,
         lines=[("התקנת נקודות חשמל", "נקודה", 24, 180), ("לוח חשמל דירתי 3 פאזות", "יח'", 1, 2950)]),
    # duplicate of #1 – same supplier & number, re-sent
    dict(file="06_beton-hasharon_10452_resend.pdf", sup="beton", title="חשבונית מס", number="10452", date="03/11/2026",
         project="פרויקט: מגדלי הים – נתניה (P-101)", allocation="204581377", stamp="העתק",
         lines=[("בטון ב-30 שקיעה 5", "מ\"ק", 48, 420), ("משאבת בטון – יום עבודה", "יח'", 1, 1850)]),
    # missing invoice number + no VAT breakdown
    dict(file="07_zerem_missing-data.pdf", sup="zerem", title="חשבונית", number=None, date="15/11/2026",
         project="פארק עסקים יקנעם", allocation=None, no_vat_breakdown=True,
         lines=[("הנחת צנרת ביוב 160 מ\"מ", "מטר", 85, 95), ("חיבור למערכת עירונית", "יח'", 1, 3200)]),
    # unknown supplier (not in suppliers board)
    dict(file="08_pigumei-yashir_556.pdf", sup="pigumim", title="חשבונית מס", number="556", date="17/11/2026",
         project="מגדלי הים נתניה", allocation="204760031",
         lines=[("השכרת פיגום חזיתי", "מ\"ר", 350, 22), ("הרכבה ופירוק", "יח'", 1, 2100)]),
    # no project mentioned
    dict(file="09_barzel-hatzafon_7802_no-project.pdf", sup="barzel", title="חשבונית מס", number="7802", date="20/11/2026",
         project=None, allocation="204799415",
         lines=[("רשתות ברזל 8 מ\"מ", "יח'", 60, 145), ("ברזל זיון 16 מ\"מ", "טון", 1.1, 3950)]),
    # above 5,000 ₪ without allocation number
    dict(file="10_ortek_2026-131_no-allocation.pdf", sup="ortek", title="חשבונית מס", number="2026-131", date="24/11/2026",
         project="פרויקט P-102 פארק העסקים יקנעם", allocation=None,
         lines=[("תאורת חירום", "יח'", 32, 150), ("תעלות כבלים", "מטר", 120, 13.5)]),
    # tax-invoice-receipt for invoice 7781 (for the supplier upload step)
    dict(file="11_barzel-hatzafon_tax-receipt_for_7781.pdf", sup="barzel", title="חשבונית מס קבלה", number="9120",
         date="06/12/2026", project="אתר: פארק העסקים יקנעם", allocation="204611902", ref="בגין חשבונית מס 7781",
         receipt=("העברה בנקאית", "06/12/2026"),
         lines=[("ברזל זיון 12 מ\"מ", "טון", 3.2, 3900), ("חיתוך וכיפוף", "טון", 3.2, 450), ("הובלה לאתר", "יח'", 1, 600)]),
]


def money(x):
    return f"{x:,.2f} ₪"


def render_html(inv):
    s = SUP[inv["sup"]]
    rows, subtotal = "", 0.0
    for i, (desc, unit, qty, price) in enumerate(inv["lines"], 1):
        tot = round(qty * price, 2)
        subtotal += tot
        rows += f"<tr><td>{i}</td><td class='d'>{desc}</td><td>{unit}</td><td>{qty:g}</td><td>{money(price)}</td><td>{money(tot)}</td></tr>"
    subtotal = round(subtotal, 2)
    vat = round(subtotal * VAT, 2)
    total = round(subtotal + vat, 2)
    if inv.get("no_vat_breakdown"):
        totals = f"<tr class='grand'><td>סה\"כ לתשלום</td><td>{money(total)}</td></tr>"
    else:
        totals = (f"<tr><td>סה\"כ לפני מע\"מ</td><td>{money(subtotal)}</td></tr>"
                  f"<tr><td>מע\"מ 18%</td><td>{money(vat)}</td></tr>"
                  f"<tr class='grand'><td>סה\"כ כולל מע\"מ</td><td>{money(total)}</td></tr>")
    num = f"מספר <bdi dir='ltr'>{inv['number']}</bdi>" if inv["number"] else ""
    alloc = f"<div><b>מספר הקצאה:</b> {inv['allocation']}</div>" if inv.get("allocation") else ""
    proj = f"<div class='proj'>{inv['project']}</div>" if inv.get("project") else ""
    ref = f"<div><b>אסמכתא:</b> {inv['ref']}</div>" if inv.get("ref") else ""
    receipt = ""
    if inv.get("receipt"):
        receipt = (f"<div class='receipt'><b>פרטי קבלה:</b> התקבל תשלום בסך {money(total)} באמצעות "
                   f"{inv['receipt'][0]} בתאריך {inv['receipt'][1]}. תודה!</div>")
    stamp = f"<div class='stamp'>{inv['stamp']}</div>" if inv.get("stamp") else ""
    c = s["color"]
    return f"""<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><style>
@font-face {{ font-family: Heebo; font-weight: 400; src: url('file://{FONT}/heebo-hebrew-400-normal.woff2'); }}
@font-face {{ font-family: Heebo; font-weight: 700; src: url('file://{FONT}/heebo-hebrew-700-normal.woff2'); }}
@font-face {{ font-family: HeeboL; font-weight: 400; src: url('file://{FONT}/heebo-latin-400-normal.woff2'); }}
@page {{ size: A4; margin: 16mm; }}
body {{ font-family: Heebo, HeeboL, sans-serif; color:#222; font-size: 13px; width: 178mm; margin: 0 auto; position: relative; }}
.head {{ display:flex; justify-content:space-between; border-bottom: 4px solid {c}; padding-bottom: 10px; }}
.logo {{ font-size: 26px; font-weight:700; color:{c}; }}
.small {{ font-size: 12px; color:#555; line-height:1.6 }}
h1 {{ font-size: 22px; margin: 18px 0 4px; color:{c}; }}
.meta {{ display:flex; justify-content:space-between; margin: 10px 0 14px; line-height:1.7 }}
.box {{ background:#f5f6f8; border-radius:6px; padding:10px 14px; }}
.proj {{ margin-top:6px; font-weight:700; }}
table.lines {{ width:100%; border-collapse:collapse; margin-top: 10px; }}
table.lines th {{ background:{c}; color:white; padding:7px; font-weight:700; }}
table.lines td {{ border-bottom:1px solid #ddd; padding:7px; text-align:center; }}
table.lines td.d {{ text-align:right; }}
table.tot {{ margin-top: 14px; margin-right:auto; border-collapse:collapse; min-width: 260px; }}
table.tot td {{ padding:6px 10px; border-bottom:1px solid #eee; }}
table.tot td:last-child {{ text-align:left; }}
table.tot tr.grand td {{ font-weight:700; font-size:15px; background:#f0f0f0; }}
.receipt {{ margin-top:16px; padding:10px; border:2px dashed #3b6e22; border-radius:6px; }}
.foot {{ margin-top: 40px; font-size: 11px; color:#777; border-top:1px solid #ddd; padding-top:8px; }}
.stamp {{ position:absolute; top: 120px; left: 30px; transform: rotate(-18deg); font-size: 46px; font-weight:700;
         color: rgba(200,0,0,.35); border: 5px solid rgba(200,0,0,.35); padding: 4px 18px; border-radius: 8px; }}
</style></head><body>
{stamp}
<div class="head">
  <div><div class="logo">{s['name']}</div>
  <div class="small">ח.פ. {s['tax_id']} · {s['address']}<br>טל' {s['phone']} · {s['email']}</div></div>
  <div class="small" style="text-align:left">מקור</div>
</div>
<h1>{inv['title']} {num}</h1>
<div class="meta">
  <div class="box"><b>לכבוד:</b> {CUSTOMER['name']}<br>ח.פ. {CUSTOMER['tax_id']} · {CUSTOMER['address']}{proj}</div>
  <div><div><b>תאריך:</b> {inv['date']}</div>{alloc}{ref}<div><b>תנאי תשלום:</b> <bdi>{s['terms']}</bdi></div></div>
</div>
<table class="lines"><tr><th>#</th><th>תיאור</th><th>יחידה</th><th>כמות</th><th>מחיר יחידה</th><th>סה"כ</th></tr>{rows}</table>
<table class="tot">{totals}</table>
{receipt}
<div class="foot">מסמך זה הופק באופן ממוחשב. ספק בדוי לצורך הדגמה בלבד.</div>
</body></html>""", dict(subtotal=subtotal, vat=vat, total=total)


def chrome(args):
    subprocess.run(["google-chrome", "--headless=new", "--no-sandbox", "--disable-gpu",
                    "--allow-file-access-from-files", *args], check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


manifest = []
for inv in INVOICES:
    html, sums = render_html(inv)
    hp = OUT / (pathlib.Path(inv["file"]).stem + ".html")
    hp.write_text(html, encoding="utf-8")
    target = OUT / inv["file"]
    if inv.get("image"):
        png = OUT / "tmp.png"
        chrome([f"--screenshot={png}", "--window-size=820,1160", "--hide-scrollbars", f"file://{hp}"])
        im = Image.open(png).convert("RGB")
        # simulate a phone photo: warm tint, slight rotation, blur, noise
        im = ImageEnhance.Color(im).enhance(0.85)
        im = Image.blend(im, Image.new("RGB", im.size, (255, 244, 225)), 0.12)
        im = im.rotate(-2.2, expand=True, fillcolor=(120, 110, 100)).filter(ImageFilter.GaussianBlur(0.7))
        random.seed(7)
        px = im.load()
        for _ in range(int(im.size[0] * im.size[1] * 0.01)):
            x, y = random.randrange(im.size[0]), random.randrange(im.size[1])
            v = random.randint(-40, 40)
            r, g, b = px[x, y]
            px[x, y] = (max(0, min(255, r + v)), max(0, min(255, g + v)), max(0, min(255, b + v)))
        im.save(target, quality=80)
        png.unlink()
    else:
        chrome(["--no-pdf-header-footer", f"--print-to-pdf={target}", f"file://{hp}"])
    hp.unlink()
    manifest.append(dict(file=inv["file"], supplier=SUP[inv["sup"]]["name"], tax_id=SUP[inv["sup"]]["tax_id"],
                         doc_type=inv["title"], number=inv["number"], date=inv["date"], project=inv.get("project"),
                         allocation=inv.get("allocation"), **sums))

(OUT / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps(manifest, ensure_ascii=False, indent=1))
