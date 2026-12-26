import "server-only";
import type { ReportFileFormat } from "@timotime/contracts";
import type { Caller } from "./auth";
import { getOrganizationNameForReport } from "./core";
import { reportTableToCsv } from "./csv";
import { renderReportPdf } from "./pdf";
import type { ReportTable } from "./report-table";
import { renderReportXlsx } from "./xlsx";

export const REPORT_CONTENT_TYPES: Readonly<Record<ReportFileFormat, string>> = {
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
};

export interface ReportFileOptions {
  readonly caller: Caller;
  readonly timeZone: string;
  readonly generatedAt: Date;
}

/** Buduje odpowiedź HTTP z plikiem raportu (CSV, XLSX albo PDF) i nagłówkami bezpieczeństwa. */
export async function reportFileResponse(
  table: ReportTable,
  format: ReportFileFormat,
  options: ReportFileOptions,
): Promise<Response> {
  let body: BodyInit;
  if (format === "csv") {
    body = reportTableToCsv(table);
  } else if (format === "xlsx") {
    body = new Uint8Array(renderReportXlsx(table));
  } else {
    const organizationName = await getOrganizationNameForReport(options.caller);
    body = new Uint8Array(
      await renderReportPdf(table, {
        organizationName,
        timeZone: options.timeZone,
        generatedAt: options.generatedAt,
      }),
    );
  }

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": REPORT_CONTENT_TYPES[format],
      "Content-Disposition": `attachment; filename="${table.fileName}.${format}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
