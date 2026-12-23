/**
 * Punkt startowy serwera Next.js: w środowisku Node.js uruchamia cykliczne odpytywanie kanału zdarzeń Core,
 * zadania przypomnień o czasie pracy i e-maili z raportem obecności i czasu na zadaniach oraz ponawianie wysyłki
 * zdarzeń TimoTime do Core (K-11), potwierdzanie usunięcia danych osób, eksport danych firmy i ich usunięcie po końcu umowy (K-26).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startCoreEventPolling } = await import("./server/event-feed");
    startCoreEventPolling();
    const { startRemindersPolling } = await import("./server/reminders");
    startRemindersPolling();
    const { startReportEmailsPolling } = await import("./server/report-email");
    startReportEmailsPolling();
    const { startOutboxPolling } = await import("./server/outbox");
    startOutboxPolling();
    const { startPersonRemovals } = await import("./server/person-removals");
    startPersonRemovals();
    const { startDataExports } = await import("./server/data-exports");
    startDataExports();
    const { startDataDeletions } = await import("./server/data-deletions");
    startDataDeletions();
  }
}
