import type { PrismaClient } from "@timotime/db";
import { getDb } from "@/server/db";

/**
 * Klient bazy z własną pozycją w kanale zdarzeń Core. Pliki testów działają równolegle na jednej bazie, więc wspólny
 * wiersz `core` przestawiałyby sobie nawzajem.
 */
export function dbWithOwnFeedCursor(cursorId: string): PrismaClient {
  return getDb().$extends({
    query: {
      eventFeedCursor: {
        findUnique: ({ args, query }) => query({ ...args, where: { id: cursorId } }),
        upsert: ({ args, query }) =>
          query({ ...args, where: { id: cursorId }, create: { ...args.create, id: cursorId } }),
      },
    },
  }) as unknown as PrismaClient;
}
