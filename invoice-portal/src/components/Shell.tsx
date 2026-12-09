import type { ReactNode } from "react";

export function Shell({ children }: { children: ReactNode }) {
  return (
    <main className="wrap">
      <div className="brand">
        <span className="brand-mark">אב</span>
        <span>אב בנייה וניהול פרויקטים</span>
      </div>
      {children}
      <p className="foot">קישור אישי ומאובטח. אין להעבירו לאחרים.</p>
    </main>
  );
}

export function InvalidLink({ text }: { text?: string }) {
  return (
    <Shell>
      <div className="card">
        <h1>הקישור אינו תקף</h1>
        <p className="sub">{text ?? "ייתכן שכבר נעשה בו שימוש, שפג תוקפו, או שנשלח קישור חדש יותר. לבירור יש לפנות להנהלת החשבונות של אב בנייה."}</p>
      </div>
    </Shell>
  );
}
