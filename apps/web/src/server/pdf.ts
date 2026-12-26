/**
 * Generowanie raportów PDF (A4 poziomo) z użyciem `pdfkit` i czcionki Inter (polskie litery).
 *
 * Moduł nie importuje `server-only`, żeby testy jednostkowe działały bez środowiska Next.js.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import PDFDocument from "pdfkit";
import { getZonedDateTimeParts } from "./reminders-rules";
import { formatMinutesClock, type ReportCell, type ReportColumn, type ReportTable } from "./report-table";

const FONT_REGULAR = "Inter-Regular";
const FONT_SEMIBOLD = "Inter-SemiBold";

const MARGIN = 36;
const FOOTER_RESERVED = 26;
const FOOTER_LINE_OFFSET = 16;
const FOOTER_TEXT_OFFSET = 10;
const PAD_X = 5;
const HEADER_PAD_Y = 6;
const ROW_PAD_Y = 4;

const ORG_FONT_SIZE = 9;
const TITLE_FONT_SIZE = 14;
const SUBTITLE_FONT_SIZE = 10;
const HEADER_FONT_SIZE = 8;
const BODY_FONT_SIZE = 8;
const FOOTER_FONT_SIZE = 8;

const COLOR_TEXT = "#111827";
const COLOR_MUTED = "#4B5563";
const COLOR_FOOTER = "#6B7280";
const COLOR_HEADER_FILL = "#F3F4F6";
const COLOR_HEADER_BORDER = "#D1D5DB";
const COLOR_ROW_BORDER = "#E5E7EB";

const BASE_COLUMN_WIDTHS: Readonly<Record<ReportColumn["type"], number>> = {
  text: 120,
  value: 96,
  date: 66,
  minutes: 60,
  count: 54,
  flag: 60,
};

let cachedFonts: { readonly regular: Buffer; readonly semiBold: Buffer } | null = null;

/** Leniwe wczytanie czcionek Inter; do obrazu serwera dołącza je `outputFileTracingIncludes` w `next.config.ts`. */
function loadFonts(): { readonly regular: Buffer; readonly semiBold: Buffer } {
  if (!cachedFonts) {
    cachedFonts = {
      regular: readFileSync(
        join(process.cwd(), "node_modules", "@expo-google-fonts", "inter", "400Regular", "Inter_400Regular.ttf"),
      ),
      semiBold: readFileSync(
        join(process.cwd(), "node_modules", "@expo-google-fonts", "inter", "600SemiBold", "Inter_600SemiBold.ttf"),
      ),
    };
  }
  return cachedFonts;
}

export interface ReportPdfOptions {
  readonly organizationName?: string | null;
  readonly timeZone: string;
  readonly generatedAt: Date;
}

/** Formatuje datę utworzenia pliku w strefie firmy (np. `5.12.2026, 14:05`). */
export function formatPdfTimestamp(date: Date, timeZone: string): string {
  const parts = getZonedDateTimeParts(date, timeZone);
  return `${parts.day}.${parts.month}.${parts.year}, ${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

function isRightAligned(column: ReportColumn): boolean {
  return column.type === "minutes" || column.type === "count";
}

function formatPdfCell(column: ReportColumn, cell: ReportCell): string {
  if (cell === null) return "";
  switch (column.type) {
    case "minutes":
      return typeof cell === "number" && Number.isFinite(cell) ? formatMinutesClock(cell) : String(cell);
    case "count":
      return typeof cell === "number" && Number.isFinite(cell) ? String(Math.trunc(cell)) : String(cell);
    case "flag":
      return cell ? "tak" : "";
    case "date":
    case "text":
    case "value":
      return String(cell);
  }
}

function computeColumnWidths(doc: PDFKit.PDFDocument, columns: readonly ReportColumn[], usableWidth: number): number[] {
  if (columns.length === 0) return [];
  doc.font(FONT_SEMIBOLD).fontSize(HEADER_FONT_SIZE);

  const widths = columns.map((column) => {
    const words = column.label.split(/\s+/).filter(Boolean);
    let longestWordWidth = 0;
    for (const word of words) {
      const wordWidth = doc.widthOfString(word);
      if (wordWidth > longestWordWidth) longestWordWidth = wordWidth;
    }
    const minForHeader = Math.ceil(longestWordWidth + 2 * PAD_X + 2);
    return Math.max(BASE_COLUMN_WIDTHS[column.type], minForHeader);
  });

  const total = widths.reduce((sum, width) => sum + width, 0);
  if (total < usableWidth) {
    const extra = usableWidth - total;
    let flexIndexes = columns.map((column, index) => (column.type === "text" ? index : -1)).filter((i) => i >= 0);
    if (flexIndexes.length === 0) {
      flexIndexes = columns.map((column, index) => (column.type === "value" ? index : -1)).filter((i) => i >= 0);
    }
    if (flexIndexes.length === 0) {
      flexIndexes = columns.map((_, index) => index);
    }
    const share = extra / flexIndexes.length;
    for (const index of flexIndexes) widths[index] = widths[index]! + share;
  } else if (total > usableWidth) {
    const scale = usableWidth / total;
    for (let index = 0; index < widths.length; index += 1) widths[index] = widths[index]! * scale;
  }
  return widths;
}

function collectPdfBytes(doc: PDFKit.PDFDocument): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on("error", reject);
  });
}

/** Renderuje tabelę raportu do pliku PDF w formacie A4 poziomo z powtarzanym nagłówkiem i stopką. */
export async function renderReportPdf(table: ReportTable, options: ReportPdfOptions): Promise<Uint8Array> {
  const fonts = loadFonts();
  const doc = new PDFDocument({
    size: "A4",
    layout: "landscape",
    margin: MARGIN,
    bufferPages: true,
    info: {
      Title: table.title,
      Producer: "TimoTime",
      Creator: "TimoTime",
      CreationDate: options.generatedAt,
    },
  });
  const done = collectPdfBytes(doc);

  doc.registerFont(FONT_REGULAR, fonts.regular);
  doc.registerFont(FONT_SEMIBOLD, fonts.semiBold);

  const pageWidth = doc.page.width;
  const pageHeight = doc.page.height;
  const usableWidth = pageWidth - 2 * MARGIN;
  const tableBottom = pageHeight - MARGIN - FOOTER_RESERVED;

  // Nagłówek dokumentu na pierwszej stronie
  let y = MARGIN;
  const orgName = options.organizationName?.trim();
  if (orgName) {
    doc.font(FONT_REGULAR).fontSize(ORG_FONT_SIZE).fillColor(COLOR_MUTED);
    doc.text(orgName, MARGIN, y, { width: usableWidth });
    y += doc.heightOfString(orgName, { width: usableWidth }) + 2;
  }

  doc.font(FONT_SEMIBOLD).fontSize(TITLE_FONT_SIZE).fillColor(COLOR_TEXT);
  doc.text(table.title, MARGIN, y, { width: usableWidth });
  y += doc.heightOfString(table.title, { width: usableWidth }) + 2;

  if (table.subtitle) {
    doc.font(FONT_REGULAR).fontSize(SUBTITLE_FONT_SIZE).fillColor(COLOR_MUTED);
    doc.text(table.subtitle, MARGIN, y, { width: usableWidth });
    y += doc.heightOfString(table.subtitle, { width: usableWidth }) + 12;
  } else {
    y += 10;
  }

  if (table.rows.length === 0) {
    doc.font(FONT_REGULAR).fontSize(SUBTITLE_FONT_SIZE).fillColor(COLOR_MUTED);
    doc.text("Brak osób w tym okresie.", MARGIN, y, { width: usableWidth });
  } else if (table.columns.length > 0) {
    const colWidths = computeColumnWidths(doc, table.columns, usableWidth);
    const colX: number[] = [];
    const innerWidths: number[] = [];
    const rightAligned = table.columns.map(isRightAligned);
    let cursorX = MARGIN;
    for (const width of colWidths) {
      colX.push(cursorX);
      innerWidths.push(Math.max(1, width - 2 * PAD_X));
      cursorX += width;
    }

    doc.font(FONT_SEMIBOLD).fontSize(HEADER_FONT_SIZE);
    const headerHeights = table.columns.map((column, col) =>
      doc.heightOfString(column.label, { width: innerWidths[col]! }),
    );
    const headerRowHeight = Math.max(...headerHeights) + 2 * HEADER_PAD_Y;

    doc.font(FONT_REGULAR).fontSize(BODY_FONT_SIZE);
    const singleLineHeight = doc.currentLineHeight(false);
    const baseRowHeight = singleLineHeight + 2 * ROW_PAD_Y;

    const drawTableHeader = (topY: number): number => {
      doc.rect(MARGIN, topY, usableWidth, headerRowHeight).fill(COLOR_HEADER_FILL);
      doc.font(FONT_SEMIBOLD).fontSize(HEADER_FONT_SIZE).fillColor(COLOR_TEXT);
      for (let col = 0; col < table.columns.length; col += 1) {
        const column = table.columns[col]!;
        const textHeight = headerHeights[col]!;
        const textY = topY + (headerRowHeight - textHeight) / 2;
        doc.text(column.label, colX[col]! + PAD_X, textY, {
          width: innerWidths[col]!,
          align: rightAligned[col] ? "right" : "left",
        });
      }
      doc
        .lineWidth(0.75)
        .strokeColor(COLOR_HEADER_BORDER)
        .moveTo(MARGIN, topY + headerRowHeight)
        .lineTo(MARGIN + usableWidth, topY + headerRowHeight)
        .stroke();
      // Przywróć czcionkę wierszy, żeby kolejne pomiary i rysowanie używały jednej konfiguracji.
      doc.font(FONT_REGULAR).fontSize(BODY_FONT_SIZE).fillColor(COLOR_TEXT);
      return topY + headerRowHeight;
    };

    const widthCache = new Map<string, number>();
    const wrappedHeightCache = new Map<string, number>();

    const measureWidth = (text: string): number => {
      const cached = widthCache.get(text);
      if (cached !== undefined) return cached;
      const measured = doc.widthOfString(text);
      widthCache.set(text, measured);
      return measured;
    };

    const measureWrappedHeight = (text: string, width: number): number => {
      const key = `${width}\0${text}`;
      const cached = wrappedHeightCache.get(key);
      if (cached !== undefined) return cached;
      const measured = doc.heightOfString(text, { width });
      wrappedHeightCache.set(key, measured);
      return measured;
    };

    if (y + headerRowHeight > tableBottom) {
      doc.addPage();
      y = MARGIN;
    }
    y = drawTableHeader(y);

    const colCount = table.columns.length;
    const cellTexts = new Array<string>(colCount);
    const cellWidths = new Array<number>(colCount);
    const cellWrapped = new Array<boolean>(colCount);

    doc.lineWidth(0.5).strokeColor(COLOR_ROW_BORDER);

    for (const row of table.rows) {
      let rowHeight = baseRowHeight;
      for (let col = 0; col < colCount; col += 1) {
        const text = formatPdfCell(table.columns[col]!, row[col] ?? null);
        cellTexts[col] = text;
        if (!text) {
          cellWidths[col] = 0;
          cellWrapped[col] = false;
          continue;
        }
        const width = measureWidth(text);
        cellWidths[col] = width;
        const innerWidth = innerWidths[col]!;
        if (width > innerWidth) {
          cellWrapped[col] = true;
          const height = measureWrappedHeight(text, innerWidth) + 2 * ROW_PAD_Y;
          if (height > rowHeight) rowHeight = height;
        } else {
          cellWrapped[col] = false;
        }
      }

      if (y + rowHeight > tableBottom) {
        doc.addPage();
        y = drawTableHeader(MARGIN);
        doc.lineWidth(0.5).strokeColor(COLOR_ROW_BORDER);
      }

      const textY = y + ROW_PAD_Y;
      for (let col = 0; col < colCount; col += 1) {
        const text = cellTexts[col]!;
        if (!text) continue;
        if (cellWrapped[col]) {
          doc.text(text, colX[col]! + PAD_X, textY, {
            width: innerWidths[col]!,
            align: rightAligned[col] ? "right" : "left",
          });
        } else {
          const x = rightAligned[col] ? colX[col]! + colWidths[col]! - PAD_X - cellWidths[col]! : colX[col]! + PAD_X;
          doc.text(text, x, textY, { lineBreak: false });
        }
      }

      y += rowHeight;
      doc
        .moveTo(MARGIN, y)
        .lineTo(MARGIN + usableWidth, y)
        .stroke();
    }
  }

  // Stopka na każdej stronie: data utworzenia w strefie firmy i numer strony.
  const createdLabel = `Utworzono ${formatPdfTimestamp(options.generatedAt, options.timeZone)}`;
  const footerLineY = pageHeight - MARGIN - FOOTER_LINE_OFFSET;
  const footerTextY = pageHeight - MARGIN - FOOTER_TEXT_OFFSET;
  const { start, count } = doc.bufferedPageRange();
  for (let i = start; i < start + count; i += 1) {
    doc.switchToPage(i);
    doc
      .lineWidth(0.5)
      .strokeColor(COLOR_ROW_BORDER)
      .moveTo(MARGIN, footerLineY)
      .lineTo(MARGIN + usableWidth, footerLineY)
      .stroke();
    doc.font(FONT_REGULAR).fontSize(FOOTER_FONT_SIZE).fillColor(COLOR_FOOTER);
    doc.text(createdLabel, MARGIN, footerTextY, { lineBreak: false });
    const pageLabel = `Strona ${i - start + 1} z ${count}`;
    const pageLabelWidth = doc.widthOfString(pageLabel);
    doc.text(pageLabel, pageWidth - MARGIN - pageLabelWidth, footerTextY, { lineBreak: false });
  }

  doc.end();
  return done;
}
