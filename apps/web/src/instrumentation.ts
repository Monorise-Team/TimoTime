/**
 * Punkt startowy serwera Next.js: w środowisku Node.js uruchamia cykliczne odpytywanie kanału zdarzeń Core
 * oraz zadania przypomnień o czasie pracy i e-maili z raportem obecności i czasu na zadaniach.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startCoreEventPolling } = await import("./server/event-feed");
    startCoreEventPolling();
    const { startRemindersPolling } = await import("./server/reminders");
    startRemindersPolling();
    const { startReportEmailsPolling } = await import("./server/report-email");
    startReportEmailsPolling();
  }
}
