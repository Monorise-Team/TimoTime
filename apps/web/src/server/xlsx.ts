/**
 * Zapis wspólnej tabeli raportu do pliku Excel (XLSX, OOXML) z użyciem `fflate`.
 *
 * Moduł nie importuje `server-only`, żeby testy jednostkowe działały bez środowiska Next.js.
 */
import { strToU8, zipSync } from "fflate";
import { formatMinutesClock, type ReportCell, type ReportColumn, type ReportTable } from "./report-table";

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
/** Stała data w czasie lokalnym zapewnia te same bajty archiwum niezależnie od strefy czasowej. */
const FIXED_MTIME = new Date(2026, 0, 1, 0, 0, 0);
const EXCEL_EPOCH_UTC_MS = Date.UTC(1899, 11, 30);
const EXCEL_LOTUS_BUG_CUTOFF_UTC_MS = Date.UTC(1900, 2, 1);
const MS_PER_DAY = 86_400_000;
const MINUTES_PER_DAY = 1440;
const MIN_COLUMN_WIDTH = 8;
const MAX_COLUMN_WIDTH = 40;
const COLUMN_PADDING = 3;

const STYLE_HEADER = 1;
const STYLE_DATE = 2;
const STYLE_MINUTES = 3;
const STYLE_RIGHT_TEXT = 4;
const STYLE_COUNT = 5;

const CONTENT_TYPES_XML = `${XML_HEADER}
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

const ROOT_RELS_XML = `${XML_HEADER}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

const WORKBOOK_RELS_XML = `${XML_HEADER}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const STYLES_XML = `${XML_HEADER}
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
    <numFmt numFmtId="165" formatCode="[h]:mm"/>
  </numFmts>
  <fonts count="2">
    <font>
      <sz val="11"/>
      <name val="Calibri"/>
    </font>
    <font>
      <b/>
      <sz val="11"/>
      <name val="Calibri"/>
    </font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill>
      <patternFill patternType="solid">
        <fgColor rgb="FFF3F4F6"/>
        <bgColor indexed="64"/>
      </patternFill>
    </fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left/><right/><top/>
      <bottom style="thin"><color rgb="FFD1D5DB"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="right"/></xf>
    <xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
</styleSheet>`;

/** Usuwa znaki sterujące niedozwolone w XML 1.0 (także `U+FFFE` i `U+FFFF`). */
function stripInvalidXmlChars(value: string): string {
  // eslint-disable-next-line no-control-regex -- XML 1.0 zabrania znaków sterujących poza \t, \n i \r
  return value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "");
}

function escapeXml(value: string): string {
  return stripInvalidXmlChars(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Nazwa arkusza Excela: najwyżej 31 znaków, bez `[]:*?/\` i apostrofów na końcach. */
export function sanitizeSheetName(name: string): string {
  const cleaned = stripInvalidXmlChars(name)
    .replace(/[[\]:*?/\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^'+|'+$/g, "");
  const trimmed = cleaned
    .slice(0, 31)
    .trim()
    .replace(/^'+|'+$/g, "");
  return trimmed || "Raport";
}

/** Zamienia datę `RRRR-MM-DD` na numer seryjny Excela (system 1900 z korektą błędu roku przestępnego). */
export function dateToExcelSerial(isoDate: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) {
    return null;
  }
  const days = Math.round((utc.getTime() - EXCEL_EPOCH_UTC_MS) / MS_PER_DAY);
  return utc.getTime() < EXCEL_LOTUS_BUG_CUTOFF_UTC_MS ? days - 1 : days;
}

function columnRef(index: number): string {
  let n = index;
  let ref = "";
  do {
    ref = String.fromCharCode(65 + (n % 26)) + ref;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return ref;
}

function inlineStringCell(ref: string, value: string, style?: number): string {
  const styleAttr = style === undefined ? "" : ` s="${style}"`;
  return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

function renderDataCell(ref: string, column: ReportColumn, cell: ReportCell): string {
  if (cell === null) return "";
  switch (column.type) {
    case "date": {
      if (typeof cell === "string") {
        const serial = dateToExcelSerial(cell);
        if (serial !== null) return `<c r="${ref}" s="${STYLE_DATE}"><v>${serial}</v></c>`;
      }
      return inlineStringCell(ref, String(cell));
    }
    case "minutes": {
      if (typeof cell === "number" && Number.isFinite(cell)) {
        if (cell >= 0) {
          return `<c r="${ref}" s="${STYLE_MINUTES}"><v>${cell / MINUTES_PER_DAY}</v></c>`;
        }
        return inlineStringCell(ref, formatMinutesClock(cell), STYLE_RIGHT_TEXT);
      }
      return inlineStringCell(ref, String(cell));
    }
    case "count": {
      if (typeof cell === "number" && Number.isFinite(cell)) {
        return `<c r="${ref}" s="${STYLE_COUNT}"><v>${Math.trunc(cell)}</v></c>`;
      }
      return inlineStringCell(ref, String(cell));
    }
    case "flag": {
      return cell ? inlineStringCell(ref, "tak") : "";
    }
    case "text":
    case "value": {
      return inlineStringCell(ref, String(cell));
    }
  }
}

function displayLength(column: ReportColumn, cell: ReportCell): number {
  if (cell === null) return 0;
  switch (column.type) {
    case "flag":
      return cell ? 3 : 0;
    case "minutes":
      return typeof cell === "number" && Number.isFinite(cell) ? formatMinutesClock(cell).length : String(cell).length;
    case "count":
      return typeof cell === "number" && Number.isFinite(cell) ? String(Math.trunc(cell)).length : String(cell).length;
    case "date":
    case "text":
    case "value":
      return stripInvalidXmlChars(String(cell)).length;
  }
}

function computeColumnWidths(table: ReportTable): number[] {
  const widths = table.columns.map((column) => stripInvalidXmlChars(column.label).length);
  for (const row of table.rows) {
    for (let col = 0; col < table.columns.length; col += 1) {
      const length = displayLength(table.columns[col]!, row[col] ?? null);
      if (length > widths[col]!) widths[col] = length;
    }
  }
  return widths.map((length) => Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, length + COLUMN_PADDING)));
}

function buildWorkbookXml(sheetName: string): string {
  return `${XML_HEADER}
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;
}

function buildSheetXml(table: ReportTable): string {
  const colCount = table.columns.length;
  const colRefs = table.columns.map((_, index) => columnRef(index));
  const lastRow = table.rows.length + 1;
  const rangeRef = colCount > 0 ? `A1:${colRefs[colCount - 1]!}${lastRow}` : null;
  const widths = computeColumnWidths(table);

  const parts: string[] = [XML_HEADER, '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'];
  if (rangeRef) {
    parts.push(`<dimension ref="${rangeRef}"/>`);
  }
  parts.push(
    "<sheetViews>",
    '<sheetView tabSelected="1" workbookViewId="0">',
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>',
    '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>',
    "</sheetView>",
    "</sheetViews>",
    '<sheetFormatPr defaultRowHeight="15"/>',
  );
  if (colCount > 0) {
    parts.push("<cols>");
    for (let col = 0; col < colCount; col += 1) {
      parts.push(`<col min="${col + 1}" max="${col + 1}" width="${widths[col]!}" customWidth="1"/>`);
    }
    parts.push("</cols>");
  }

  parts.push("<sheetData>");
  parts.push('<row r="1">');
  for (let col = 0; col < colCount; col += 1) {
    parts.push(inlineStringCell(`${colRefs[col]!}1`, table.columns[col]!.label, STYLE_HEADER));
  }
  parts.push("</row>");

  for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex += 1) {
    const excelRow = rowIndex + 2;
    const row = table.rows[rowIndex]!;
    const cells: string[] = [];
    for (let col = 0; col < colCount; col += 1) {
      const rendered = renderDataCell(`${colRefs[col]!}${excelRow}`, table.columns[col]!, row[col] ?? null);
      if (rendered) cells.push(rendered);
    }
    parts.push(`<row r="${excelRow}">${cells.join("")}</row>`);
  }
  parts.push("</sheetData>");

  if (rangeRef) {
    parts.push(`<autoFilter ref="${rangeRef}"/>`);
  }
  parts.push("</worksheet>");
  return parts.join("");
}

/** Tworzy deterministyczny plik XLSX z jednego arkusza, zamrożonym nagłówkiem i autofiltrem. */
export function renderReportXlsx(table: ReportTable): Uint8Array {
  const sheetName = sanitizeSheetName(table.title);
  return zipSync(
    {
      "[Content_Types].xml": strToU8(CONTENT_TYPES_XML),
      "_rels/.rels": strToU8(ROOT_RELS_XML),
      "xl/workbook.xml": strToU8(buildWorkbookXml(sheetName)),
      "xl/_rels/workbook.xml.rels": strToU8(WORKBOOK_RELS_XML),
      "xl/worksheets/sheet1.xml": strToU8(buildSheetXml(table)),
      "xl/styles.xml": strToU8(STYLES_XML),
    },
    { mtime: FIXED_MTIME },
  );
}
