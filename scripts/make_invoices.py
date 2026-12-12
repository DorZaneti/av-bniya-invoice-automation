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
    # ח.פ. with a wrong check digit (valid would end in 0)
    "gevess": dict(name='גבס ובידוד המרכז בע"מ', tax_id="514773105", address="רח' הסדנא 3, ראשון לציון",
                   phone="03-9518822", email="office@gevess-merkaz.example", color="#5a5a5a", terms="שוטף+30"),
}

SUP["hilti"] = dict(name="Hilti (Schweiz) AG", tax_id="CHE-116.239.789 MWST", tax_label="VAT No.", address="Soodstrasse 61, Adliswil, Switzerland",
                   phone="+41 44 712 2111", email="billing@hilti-ch.example", color="#c8102e", terms="Net 30")
# exempt dealer (עוסק פטור) – a valid 9-digit ID, not in the suppliers board
SUP["yossi"] = dict(name="יוסי דהן – שיפוצים ואחזקה", tax_id="039337761", tax_label="ע.פ.", address="רח' הגפן 4, חדרה",
                    phone="052-7718840", email="yossi.renov@example.com", color="#6b4e16", terms="מזומן")

OTHER_CUSTOMER = {"name": 'א.ב. יזמות ובנייה בע"מ', "tax_id": "515588127", "address": "רח' הנגר 7, הוד השרון"}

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
    # ---------- set 2: payment terms, dashboard buckets and edge cases ----------
    # שוטף+60 (supplier terms) → due 01/03/2027
    dict(file="12_beton-hasharon_10498_net60.pdf", sup="beton", title="חשבונית מס", number="10498", date="01/12/2026",
         project="פרויקט P-103 שכונת הדרים – כפר סבא", allocation="204913552",
         lines=[("בטון ב-40 לרצפות", "מ\"ק", 36, 455), ("תוסף איטום", "מ\"ק", 36, 38)]),
    # שוטף+90 → due 28/02/2027
    dict(file="13_zerem_4471_net90.pdf", sup="zerem", title="חשבונית מס", number="4471", date="26/11/2026",
         project="פרויקט P-101 מגדלי הים", allocation="204887106",
         lines=[("צנרת מים פקסגול 25 מ\"מ", "מטר", 220, 24), ("התקנת מחלקי מים", "יח'", 14, 310)]),
    # August invoice, שוטף+45 → due 15/10/2026: overdue the moment it arrives
    dict(file="14_manofei-hagalil_3205_overdue.pdf", sup="manofim", title="חשבונית מס", number="3205", date="20/08/2026",
         project="פרויקט P-102 פארק העסקים יקנעם", allocation="204102947",
         lines=[("השכרת עגורן צריח – חודש", "חודש", 1, 14500), ("ביטוח ציוד", "חודש", 1, 650)]),
    # line items add up to 9,800 but the printed subtotal is 10,300
    dict(file="15_barzel-hatzafon_7850_line-sum-mismatch.pdf", sup="barzel", title="חשבונית מס", number="7850", date="27/11/2026",
         project="אתר: פארק העסקים יקנעם", allocation="204899310", subtotal=10300,
         lines=[("ברזל זיון 10 מ\"מ", "טון", 2, 3800), ("הובלה ופריקה", "יח'", 1, 2200)]),
    # VAT at 17% instead of 18%
    dict(file="16_ortek_2026-140_wrong-vat.pdf", sup="ortek", title="חשבונית מס", number="2026-140", date="28/11/2026",
         project="הדרים כפר סבא – בניין C", allocation="204901277", vat_rate=0.17,
         lines=[("גופי תאורה לחדר מדרגות", "יח'", 40, 165), ("חיווט", "מטר", 300, 9)]),
    # printed total is 1,000 ₪ more than subtotal + VAT
    dict(file="17_beton-hasharon_10511_total-mismatch.pdf", sup="beton", title="חשבונית מס", number="10511", date="29/11/2026",
         project="פרויקט: מגדלי הים – נתניה (P-101)", allocation="204902588", total=19349.2,
         lines=[("בטון ב-30", "מ\"ק", 35, 420)]),
    # supplier ח.פ. with a wrong check digit (and unknown supplier) – must not open a supplier card
    dict(file="18_gevess-merkaz_1207_bad-tax-id.pdf", sup="gevess", title="חשבונית מס", number="1207", date="30/11/2026",
         project="פרויקט P-103 שכונת הדרים", allocation="204903114",
         lines=[("לוחות גבס ירוק", "מ\"ר", 180, 42), ("בידוד צמר סלעים", "מ\"ר", 180, 28)]),
    # addressed to a different company
    dict(file="19_barzel-hatzafon_7866_other-customer.pdf", sup="barzel", title="חשבונית מס", number="7866", date="01/12/2026",
         project="פרויקט: בית הנגר – הוד השרון", allocation="204904420", customer=OTHER_CUSTOMER,
         lines=[("ברזל זיון 14 מ\"מ", "טון", 1.5, 3900)]),
    # dated in the future
    dict(file="20_ortek_2027-002_future-date.pdf", sup="ortek", title="חשבונית מס", number="2027-002", date="15/01/2027",
         project="פרויקט P-102 פארק העסקים יקנעם", allocation="204905731",
         lines=[("התקנת מערכת גילוי אש", "קומפלט", 1, 8400)]),
    # older than 180 days
    dict(file="21_manofei-hagalil_2950_too-old.pdf", sup="manofim", title="חשבונית מס", number="2950", date="10/03/2026",
         project="פרויקט P-101 מגדלי הים", allocation="203551208",
         lines=[("השכרת במת הרמה", "יום", 8, 650)]),
    # credit note for invoice 10452 – needs manual offset, never an approval flow
    dict(file="22_beton-hasharon_credit-note_10533.pdf", sup="beton", title="חשבונית זיכוי", number="10533", date="02/12/2026",
         project="פרויקט: מגדלי הים – נתניה (P-101)", allocation=None, ref="זיכוי בגין חשבונית מס 10452 – החזרת 4 מ\"ק",
         lines=[("זיכוי בטון ב-30 שהוחזר", "מ\"ק", 4, 420)]),
    # a quote, not an invoice
    dict(file="23_ortek_quote_q-88.pdf", sup="ortek", title="הצעת מחיר", number="Q-88", date="02/12/2026",
         project="פרויקט P-103 שכונת הדרים", allocation=None,
         lines=[("תאורת חוץ – 12 עמודים", "יח'", 12, 1450), ("חפירה והנחת כבלים", "מטר", 160, 55)]),
    # two invoices in one PDF file → two items
    dict(file="24_barzel-hatzafon_7861-7862_two-in-one.pdf", sup="barzel", title="חשבונית מס", number="7861", date="02/12/2026",
         multi=[
             dict(sup="barzel", title="חשבונית מס", number="7861", date="02/12/2026", project="פרויקט P-101 מגדלי הים – נתניה",
                  allocation="204906012", lines=[("רשתות ברזל 6 מ\"מ", "יח'", 80, 120), ("הובלה", "יח'", 1, 450)]),
             dict(sup="barzel", title="חשבונית מס", number="7862", date="02/12/2026", project="פרויקט P-103 שכונת הדרים – כפר סבא",
                  allocation="204906013", lines=[("ברזל זיון 12 מ\"מ", "טון", 1.8, 3900)]),
         ]),
    # unusual line items: discount, lump sum without qty/price, free line, English description
    dict(file="25_ortek_2026-145_weird-lines.pdf", sup="ortek", title="חשבונית מס", number="2026-145", date="03/12/2026",
         project="פרויקט P-103 שכונת הדרים – כפר סבא", allocation="204907366",
         lines=[("LED Panel 60x60 – Philips CoreLine", "pcs", 12, 210),
                ("עבודות גמר חשמל – קומפלט", "", None, None, 1800),
                ("ביקור טכנאי לבדיקת לוח – ללא חיוב", "יח'", 1, 0),
                ("הנחת כמות 5%", "", None, None, -216)]),
    # no line items at all – a progress bill for a framework agreement
    dict(file="26_zerem_4480_no-lines.pdf", sup="zerem", title="חשבונית מס", number="4480", date="03/12/2026",
         project="פרויקט P-102 פארק העסקים יקנעם", allocation="204907801", lines=[], subtotal=18500,
         body_text="עבודות אינסטלציה לפי הסכם מסגרת – חשבון חלקי מס' 3 (40% מהיקף העבודה)."),
    # long invoice – 16 lines
    dict(file="27_beton-hasharon_10540_many-lines.pdf", sup="beton", title="חשבונית מס", number="10540", date="04/12/2026",
         project="פרויקט: מגדלי הים – נתניה (P-101)", allocation="204908254",
         lines=[(f"{d}", u, q, pr) for d, u, q, pr in [
             ("בטון ב-30 קומה 7", "מ\"ק", 22, 420), ("בטון ב-30 קומה 8", "מ\"ק", 22, 420), ("בטון ב-40 עמודים", "מ\"ק", 9, 455),
             ("בטון ב-40 תקרה", "מ\"ק", 31, 455), ("משאבת בטון – יום", "יום", 3, 1850), ("תוסף מאיץ", "מ\"ק", 12, 35),
             ("תוסף מעכב", "מ\"ק", 10, 35), ("בדיקת קוביות מעבדה", "יח'", 6, 180), ("רטט בטון", "יום", 3, 240),
             ("שעות המתנה משאית", "שעה", 4, 220), ("ניקוי משאבה", "יח'", 3, 300), ("טיט מוכן", "מ\"ק", 5, 390),
             ("שליכט צבעוני", "שק", 40, 48), ("רשת פיברגלס", "גליל", 6, 160), ("תוספת שבת", "יח'", 1, 1200),
             ("הובלה מיוחדת", "יח'", 1, 950)]]),
    # blurry, dark phone photo – fields should come back uncertain → manual review
    dict(file="28_ortek_2026-150_blurry-photo.jpg", sup="ortek", title="חשבונית מס", number="2026-150", date="04/12/2026",
         project="פרויקט P-101 מגדלי הים", allocation="204908670", image="blur",
         lines=[("תיקון תקלה בלוח ראשי", "יח'", 1, 2400), ("החלפת מפסקים", "יח'", 6, 185)]),
    # only a city is printed – project match is not certain → manual assignment
    dict(file="29_manofei-hagalil_3360_city-only.pdf", sup="manofim", title="חשבונית מס", number="3360", date="04/12/2026",
         project="אתר: נתניה", allocation="204909015",
         lines=[("השכרת מלגזה טלסקופית", "יום", 4, 1100)]),
    # no project on the invoice – the email body names it
    dict(file="30_barzel-hatzafon_7870_project-in-email.pdf", sup="barzel", title="חשבונית מס", number="7870", date="04/12/2026",
         project=None, allocation="204909388",
         lines=[("ברזל זיון 8 מ\"מ", "טון", 1.4, 3950), ("חיתוך", "טון", 1.4, 450)]),
    # VAT rounded 0.40 ₪ off (within tolerance) and below the 5,000 ₪ allocation threshold
    dict(file="31_barzel-hatzafon_7880_rounding-small.pdf", sup="barzel", title="חשבונית מס", number="7880", date="04/12/2026",
         project="פרויקט P-102 פארק העסקים יקנעם", allocation=None, vat=600.40,
         lines=[("מוטות ברזל מגולוון", "יח'", 7, 476.19)]),
    # tax-invoice-receipt for an invoice that does not exist in the system
    dict(file="32_barzel-hatzafon_tax-receipt_unknown-invoice.pdf", sup="barzel", title="חשבונית מס קבלה", number="9150",
         date="04/12/2026", project=None, allocation="204909901", ref="בגין חשבונית מס 7999",
         receipt=("העברה בנקאית", "04/12/2026"),
         lines=[("ברזל זיון 16 מ\"מ", "טון", 2, 3950)]),
    # ---------- set 3: more edge cases ----------
    # slightly out-of-focus phone photo – still readable, should go through normally
    dict(file="33_ortek_2026-160_slightly-blurry.jpg", sup="ortek", title="חשבונית מס", number="2026-160", date="05/12/2026",
         project="פרויקט P-102 פארק העסקים יקנעם", allocation="204910122", image="soft",
         lines=[("התקנת תאורת חירום", "יח'", 18, 260), ("בדיקת מערכת חשמל", "קומפלט", 1, 1650)]),
    # no date printed
    dict(file="34_beton-hasharon_10560_no-date.pdf", sup="beton", title="חשבונית מס", number="10560", date=None,
         project="פרויקט P-103 שכונת הדרים – כפר סבא", allocation="204910455",
         lines=[("בטון ב-30", "מ\"ק", 18, 420)]),
    # two pages – the totals are on page 2
    dict(file="35_manofei-hagalil_3400_two-pages.pdf", sup="manofim", title="חשבונית מס", number="3400", date="05/12/2026",
         project="פרויקט P-101 מגדלי הים – נתניה", allocation="204910788", page_break=True,
         lines=[(f"השכרת עגורן צריח – יום {d}", "יום", 1, 1450) for d in range(1, 23)]),
    # foreign supplier, US dollars, no Israeli ID, no VAT
    dict(file="36_hilti_usd_foreign-currency.pdf", sup="hilti", title="חשבונית / Invoice", number="90071234", date="28/11/2026",
         project="Site: Migdalei HaYam, Netanya (P-101)", allocation=None, currency="$", vat=0, vat_label="0% (export)",
         lines=[("Anchor drill TE 60-ATC", "pcs", 2, 1890), ("Diamond core bits set", "set", 1, 640)]),
    # scanned sideways (rotated 90°)
    dict(file="37_zerem_4490_rotated-scan.jpg", sup="zerem", title="חשבונית מס", number="4490", date="04/12/2026",
         project="פרויקט P-102 פארק העסקים יקנעם", allocation="204911020", image="rotated",
         lines=[("צנרת ניקוז 110", "מטר", 90, 58), ("התקנת מפרידי שומן", "יח'", 2, 1450)]),
    # the supplier's ח.פ. is missing – match by name, still blocked
    dict(file="38_barzel-hatzafon_7895_no-tax-id.pdf", sup="barzel", title="חשבונית מס", number="7895", date="05/12/2026",
         project="פרויקט P-101 מגדלי הים – נתניה", allocation="204911353", tax_id="",
         lines=[("ברזל זיון 10 מ\"מ", "טון", 1.6, 3800)]),
    # the same invoice as 13 (4471) with leading zeros in the number – still a duplicate
    dict(file="39_zerem_004471_duplicate-leading-zeros.pdf", sup="zerem", title="חשבונית מס", number="004471", date="26/11/2026",
         project="פרויקט P-101 מגדלי הים", allocation="204887106",
         lines=[("צנרת מים פקסגול 25 מ\"מ", "מטר", 220, 24), ("התקנת מחלקי מים", "יח'", 14, 310)]),
    # same number as Barzel's 7781 but a different supplier – NOT a duplicate
    dict(file="40_ortek_7781_same-number-other-supplier.pdf", sup="ortek", title="חשבונית מס", number="7781", date="05/12/2026",
         project="פרויקט P-103 שכונת הדרים – כפר סבא", allocation="204911686",
         lines=[("לוחות חשמל קומתיים", "יח'", 3, 2400)]),
    # one invoice for two projects – a person decides the split
    dict(file="41_beton-hasharon_10575_two-projects.pdf", sup="beton", title="חשבונית מס", number="10575", date="05/12/2026",
         project="פרויקטים: P-101 מגדלי הים (60%) ו-P-103 שכונת הדרים (40%)", allocation="204911919",
         lines=[("בטון ב-30 – מגדלי הים", "מ\"ק", 24, 420), ("בטון ב-30 – שכונת הדרים", "מ\"ק", 16, 420)]),
    # exempt dealer (עוסק פטור): transaction bill, no VAT
    dict(file="42_yossi-dahan_88_exempt-dealer.pdf", sup="yossi", title="חשבון עסקה", number="88", date="03/12/2026",
         project="פרויקט P-103 שכונת הדרים – כפר סבא", allocation=None, vat=0, vat_label="0% – עוסק פטור",
         note_html="<div style='margin-top:10px'><b>עוסק פטור – אין חיוב במע\"מ.</b></div>",
         lines=[("תיקוני טיח וצבע בחדר מדרגות", "קומפלט", 1, 2600), ("פינוי פסולת", "יח'", 1, 600)]),
    # date written in words
    dict(file="43_manofei-hagalil_3410_date-in-words.pdf", sup="manofim", title="חשבונית מס", number="3410", date="4 בדצמבר 2026",
         project="פרויקט P-102 פארק העסקים יקנעם", allocation="204912252",
         lines=[("השכרת במת הרמה 18 מ'", "יום", 5, 1150)]),
    # exactly 5,000 ₪ before VAT – no allocation number needed ("above 5,000")
    dict(file="44_ortek_2026-170_exactly-5000.pdf", sup="ortek", title="חשבונית מס", number="2026-170", date="05/12/2026",
         project="פרויקט P-101 מגדלי הים – נתניה", allocation=None,
         lines=[("עבודות חשמל בלובי", "קומפלט", 1, 5000)]),
    # set 4: smoke tests for the model cascade (clean PDF → Haiku; high amount → Sonnet)
    dict(file="49_barzel-hatzafon_7901_cascade-clean.pdf", sup="barzel", title="חשבונית מס", number="7901", date="08/12/2026",
         project="פרויקט P-102 פארק העסקים יקנעם", allocation="204913870",
         lines=[("ברזל זיון 12 מ\"מ", "טון", 1.2, 3900), ("הובלה", "יח'", 1, 450)]),
    dict(file="50_beton-hasharon_10590_cascade-high-amount.pdf", sup="beton", title="חשבונית מס", number="10590", date="08/12/2026",
         project="פרויקט P-101 מגדלי הים – נתניה", allocation="204914203",
         lines=[("בטון ב-40 – יציקת רצפה קומה 9", "מ\"ק", 120, 455), ("משאבת בטון – יום", "יום", 2, 1850)]),
    # ---------- set 4: a fresh invoice + its tax-invoice-receipt for the live end-to-end demo ----------
    dict(file="51_manofei-hagalil_3450_demo.pdf", sup="manofim", title="חשבונית מס", number="3450", date="10/12/2026",
         project="פרויקט P-101 מגדלי הים – נתניה", allocation="204915377",
         lines=[("השכרת מנוף 50 טון – יום עבודה", "יום", 3, 2600), ("מפעיל מנוף", "יום", 3, 950), ("הובלת מנוף לאתר", "יח'", 1, 1200)]),
    dict(file="52_manofei-hagalil_tax-receipt_for_3450.pdf", sup="manofim", title="חשבונית מס קבלה", number="3471",
         date="12/12/2026", project="פרויקט P-101 מגדלי הים – נתניה", allocation="204915377", ref="בגין חשבונית מס 3450",
         receipt=("העברה בנקאית", "12/12/2026"),
         lines=[("השכרת מנוף 50 טון – יום עבודה", "יום", 3, 2600), ("מפעיל מנוף", "יום", 3, 950), ("הובלת מנוף לאתר", "יח'", 1, 1200)]),
    # high-amount pair (≥ 50,000 ₪ → the cascade escalates to Sonnet)
    dict(file="53_beton-hasharon_10610_demo-high.pdf", sup="beton", title="חשבונית מס", number="10610", date="10/12/2026",
         project="פרויקט P-103 שכונת הדרים – כפר סבא", allocation="204916044",
         lines=[("בטון ב-30 – יציקת יסודות", "מ\"ק", 150, 460), ("משאבת בטון – יום", "יום", 2, 1850)]),
    dict(file="54_beton-hasharon_tax-receipt_for_10610.pdf", sup="beton", title="חשבונית מס קבלה", number="10625",
         date="12/12/2026", project="פרויקט P-103 שכונת הדרים – כפר סבא", allocation="204916044", ref="בגין חשבונית מס 10610",
         receipt=("העברה בנקאית", "12/12/2026"),
         lines=[("בטון ב-30 – יציקת יסודות", "מ\"ק", 150, 460), ("משאבת בטון – יום", "יום", 2, 1850)]),
]


CUR = {"sym": "₪"}


def money(x):
    return f"{x:,.2f} {CUR['sym']}"


def render_html(inv):
    s = SUP[inv["sup"]]
    CUR["sym"] = inv.get("currency", "₪")
    rows, subtotal = "", 0.0
    sign = -1 if inv.get("credit") else 1
    for i, line in enumerate(inv["lines"], 1):
        desc, unit, qty, price = line[:4]
        tot = round(line[4] if len(line) > 4 else qty * price, 2) * sign
        subtotal += tot
        q = "" if qty is None else f"{qty:g}"
        pr = "" if price is None else money(price * sign)
        rows += f"<tr><td>{i}</td><td class='d'>{desc}</td><td>{unit or ''}</td><td>{q}</td><td>{pr}</td><td>{money(tot)}</td></tr>"
    subtotal = round(inv.get("subtotal", subtotal), 2)
    vat = round(subtotal * inv.get("vat_rate", VAT), 2) if "vat" not in inv else inv["vat"]
    total = round(inv.get("total", subtotal + vat), 2)
    sub_printed = inv.get("subtotal_printed", subtotal)
    vat_label = inv.get("vat_label") or f"{round(inv.get('vat_rate', VAT) * 100):g}%"
    if inv.get("no_vat_breakdown"):
        totals = f"<tr class='grand'><td>סה\"כ לתשלום</td><td>{money(total)}</td></tr>"
    else:
        totals = (f"<tr><td>סה\"כ לפני מע\"מ</td><td>{money(sub_printed)}</td></tr>"
                  f"<tr><td>מע\"מ {vat_label}</td><td>{money(vat)}</td></tr>"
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
    cust = inv.get("customer", CUSTOMER)
    tax_id = inv.get("tax_id", s["tax_id"])
    tax_line = f"{s.get('tax_label', 'ח.פ.')} {tax_id} · " if tax_id else ""
    date_line = f"<div><b>תאריך:</b> {inv['date']}</div>" if inv.get("date") else ""
    brk = "<div style='page-break-before:always'></div>" if inv.get("page_break") else ""
    table = (f"<table class='lines'><tr><th>#</th><th>תיאור</th><th>יחידה</th><th>כמות</th><th>מחיר יחידה</th><th>סה\"כ</th></tr>{rows}</table>"
             if inv["lines"] else f"<div class='box' style='margin-top:10px'>{inv.get('body_text', '')}</div>")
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
  <div class="small">{tax_line}{s['address']}<br>טל' {s['phone']} · {s['email']}</div></div>
  <div class="small" style="text-align:left">מקור</div>
</div>
<h1>{inv['title']} {num}</h1>
<div class="meta">
  <div class="box"><b>לכבוד:</b> {cust['name']}<br>ח.פ. {cust['tax_id']} · {cust['address']}{proj}</div>
  <div>{date_line}{alloc}{ref}<div><b>תנאי תשלום:</b> <bdi>{s['terms']}</bdi></div></div>
</div>
{table}
{brk}
<table class="tot">{totals}</table>
{inv.get('note_html', '')}
{receipt}
<div class="foot">מסמך זה הופק באופן ממוחשב. ספק בדוי לצורך הדגמה בלבד.</div>
</body></html>""", dict(subtotal=subtotal, vat=vat, total=total)



def chrome(args):
    subprocess.run(["google-chrome", "--headless=new", "--no-sandbox", "--disable-gpu",
                    "--allow-file-access-from-files", *args], check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


import sys

ONLY_FROM = int(sys.argv[1]) if len(sys.argv) > 1 else 1  # e.g. `python make_invoices.py 12` → only files 12+


def photo(png, target, mode):
    blur = mode == "blur"
    im = Image.open(png).convert("RGB")
    if mode == "rotated":  # scanned sideways
        im = im.rotate(90, expand=True)
    if mode == "soft":  # slightly out of focus, still readable
        im = im.filter(ImageFilter.GaussianBlur(1.3))
    # simulate a phone photo: warm tint, slight rotation, blur, noise
    im = ImageEnhance.Color(im).enhance(0.85)
    im = Image.blend(im, Image.new("RGB", im.size, (255, 244, 225)), 0.12)
    im = im.rotate(-2.2 if not blur else 3.5, expand=True, fillcolor=(120, 110, 100)).filter(ImageFilter.GaussianBlur(0.7 if not blur else 2.3))
    if blur:  # low-resolution, dim, out-of-focus shot
        im = im.resize((im.size[0] // 2, im.size[1] // 2)).resize(im.size)
        im = ImageEnhance.Brightness(im).enhance(0.8)
        im = ImageEnhance.Contrast(im).enhance(0.7)
    random.seed(7)
    px = im.load()
    for _ in range(int(im.size[0] * im.size[1] * (0.01 if not blur else 0.03))):
        x, y = random.randrange(im.size[0]), random.randrange(im.size[1])
        v = random.randint(-40, 40)
        r, g, b = px[x, y]
        px[x, y] = (max(0, min(255, r + v)), max(0, min(255, g + v)), max(0, min(255, b + v)))
    im.save(target, quality=80 if not blur else 55)


def render_to(inv, target):
    html, sums = render_html(inv)
    hp = OUT / (target.stem + ".html")
    hp.write_text(html, encoding="utf-8")
    if inv.get("image"):
        png = OUT / "tmp.png"
        chrome([f"--screenshot={png}", "--window-size=820,1160", "--hide-scrollbars", f"file://{hp}"])
        photo(png, target, inv["image"])
        png.unlink()
    else:
        chrome(["--no-pdf-header-footer", f"--print-to-pdf={target}", f"file://{hp}"])
    hp.unlink()
    return sums


def entry(inv, sums):
    return dict(supplier=SUP[inv["sup"]]["name"], tax_id=inv.get("tax_id", SUP[inv["sup"]]["tax_id"]),
                doc_type=inv["title"], number=inv["number"], date=inv["date"], project=inv.get("project"),
                allocation=inv.get("allocation"), **sums)


manifest = []
for inv in INVOICES:
    if int(inv["file"].split("_")[0]) < ONLY_FROM:
        continue
    target = OUT / inv["file"]
    if inv.get("multi"):  # several invoices in one PDF file
        parts = []
        for k, sub in enumerate(inv["multi"]):
            part = OUT / f"part{k}.pdf"
            sums = render_to(sub, part)
            parts.append(part)
            manifest.append(dict(file=inv["file"], index=k, **entry(sub, sums)))
        subprocess.run(["pdfunite", *map(str, parts), str(target)], check=True)
        for part in parts:
            part.unlink()
    else:
        sums = render_to(inv, target)
        manifest.append(dict(file=inv["file"], **entry(inv, sums)))

name = "manifest.json" if ONLY_FROM == 1 else f"manifest_from_{ONLY_FROM}.json"
(OUT / name).write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps(manifest, ensure_ascii=False, indent=1))
