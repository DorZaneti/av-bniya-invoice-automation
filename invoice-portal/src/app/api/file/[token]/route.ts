import { NextResponse } from "next/server";
import { invoiceByToken, workflowDeps } from "@/lib/workflow/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/file/<approval token> → short-lived signed link to the invoice file.
 * Approvers do not need a monday account, and the monday file URL is never exposed in the page.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const deps = workflowDeps();
  const invoice = await invoiceByToken(deps, "approval", token);
  const headers = { "Content-Type": "text/plain; charset=utf-8" };
  if (!invoice) return new NextResponse("הקישור כבר אינו פעיל: ההחלטה על החשבונית התקבלה או שנשלח קישור חדש. הקובץ זמין ב-monday.", { status: 404, headers });
  if (!invoice.invoiceAssetId) return new NextResponse("אין קובץ מצורף לחשבונית זו.", { status: 404, headers });
  const url = await deps.store.assetUrl(invoice.invoiceAssetId);
  if (!url) return new NextResponse("הקובץ אינו זמין כרגע. נסו שוב בעוד דקה.", { status: 404, headers });
  return NextResponse.redirect(url, { status: 302, headers: { "Cache-Control": "no-store" } });
}
