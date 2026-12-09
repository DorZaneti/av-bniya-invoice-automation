import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "אב בנייה – פורטל חשבוניות",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="he" dir="rtl">
      <body>{children}</body>
    </html>
  );
}
