/** Runtime settings for the workflow (all from env, with demo defaults). */
export const WORKFLOW = {
  /** Public base URL used in email links. */
  appUrl: () =>
    process.env.APP_URL ??
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000"),
  managementEmail: () => process.env.MANAGEMENT_EMAIL ?? "dorzaneti+ceo@gmail.com",
  /** monday user id recorded in "אושר ע"י הנהלה". */
  managementUserId: () => Number(process.env.MANAGEMENT_USER_ID ?? 122849602),
  /** Accounts-payable inbox: gets rejections and "approved for payment" notices. */
  accountsEmail: () => process.env.ACCOUNTS_EMAIL ?? "avbniyainvoices@gmail.com",
  makeWebhookUrl: () => process.env.MAKE_EVENTS_WEBHOOK_URL ?? "",
  /** Business days before an approver is reminded (spec: 3). */
  approvalReminderBusinessDays: 3,
  /** Calendar days before a supplier is reminded to upload the tax receipt (spec: 7). */
  receiptReminderDays: 7,
  uploadLinkValidityDays: 30,
} as const;
