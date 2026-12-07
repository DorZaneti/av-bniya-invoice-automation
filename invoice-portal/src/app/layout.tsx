import type { ReactNode } from "react";

export const metadata = { title: "אב בנייה – פורטל חשבוניות" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="he" dir="rtl">
      <body style={{ fontFamily: "system-ui, Arial, sans-serif", margin: 0, background: "#f6f7f9", color: "#1d2433" }}>
        {children}
      </body>
    </html>
  );
}
