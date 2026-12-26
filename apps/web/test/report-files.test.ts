/**
 * Testy plików raportów (CSV, XLSX, PDF) bez bazy danych: zgodność CSV, komórki i bezpieczeństwo OOXML,
 * polskie litery i paginacja PDF oraz wydajność dla 300 osób × 31 dni.
 */
import { inflateSync } from "node:zlib";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { reportTableToCsv } from "@/server/csv";
import { formatPdfTimestamp, renderReportPdf } from "@/server/pdf";
import type { ReportTable } from "@/server/report-table";
import { reconciliationCsv, reconciliationReportTable } from "@/server/reconciliation";
import { dateToExcelSerial, renderReportXlsx, sanitizeSheetName } from "@/server/xlsx";

const GENERATED_AT = new Date("2026-12-05T13:05:00Z"); // 5.12.2026, 14:05 w Europe/Warsaw (CET)

/** Wyciąga z PDF zdekompresowane strumienie i tłumaczy pary z map ToUnicode (`<XXXX> <YYYY>`). */
function extractPdfUnicodeText(pdfBytes: Uint8Array): { streams: string[]; unicodeChars: Set<string>; pages: number } {
  const raw = Buffer.from(pdfBytes).toString("latin1");
  const pages = (raw.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length;
  const streams: string[] = [];
  const unicodeChars = new Set<string>();

  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  for (const match of raw.matchAll(streamRegex)) {
    const body = Buffer.from(match[1] ?? "", "latin1");
    let decoded: string;
    try {
      decoded = inflateSync(body).toString("latin1");
    } catch {
      decoded = body.toString("latin1");
    }
    streams.push(decoded);

    if (decoded.includes("begincmap")) {
      for (const block of decoded.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
        for (const pair of (block[1] ?? "").matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
          const hex = pair[2]!;
          for (let i = 0; i + 4 <= hex.length; i += 4) {
            unicodeChars.add(String.fromCharCode(Number.parseInt(hex.slice(i, i + 4), 16)));
          }
        }
      }
      for (const block of decoded.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
        const content = block[1] ?? "";
        for (const arrayMatch of content.matchAll(/<[0-9A-Fa-f]+>\s*<[0-9A-Fa-f]+>\s*\[([^\]]*)\]/g)) {
          for (const item of (arrayMatch[1] ?? "").matchAll(/<([0-9A-Fa-f]+)>/g)) {
            const hex = item[1]!;
            for (let i = 0; i + 4 <= hex.length; i += 4) {
              unicodeChars.add(String.fromCharCode(Number.parseInt(hex.slice(i, i + 4), 16)));
            }
          }
        }
        for (const rangeMatch of content.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
          const start = Number.parseInt(rangeMatch[1]!, 16);
          const end = Number.parseInt(rangeMatch[2]!, 16);
          let code = Number.parseInt(rangeMatch[3]!, 16);
          for (let cid = start; cid <= end; cid += 1, code += 1) {
            unicodeChars.add(String.fromCharCode(code));
          }
        }
      }
    }
  }

  return { streams, unicodeChars, pages };
}

function sampleTable(): ReportTable {
  return {
    title: "Raport [czasu]: pracy/2026*?",
    subtitle: "Listopad 2026",
    fileName: "czas-pracy-2026-11",
    columns: [
      { label: "Nazwisko", type: "text" },
      { label: "Imię", type: "text" },
      { label: "Data", type: "date" },
      { label: "Stan", type: "value" },
      { label: "Czas pracy", type: "minutes" },
      { label: "Różnica", type: "minutes" },
      { label: "Brak", type: "minutes" },
      { label: "Dni", type: "count" },
      { label: "Flaga tak", type: "flag" },
      { label: "Flaga nie", type: "flag" },
    ],
    rows: [
      ["=1+1", "Żółć & Syn <Test>\u0007", "2026-11-02", "zatwierdzony", 480, -90, null, 3, true, false],
      ["Nowak", "Anna", "2026-11-03", "do zatwierdzenia", 9600, -30, 0, 0, false, null],
    ],
  };
}

describe("CSV ze wspólnej tabeli raportu", () => {
  it("zachowuje BOM, średnik, CRLF, dopisek (min) i ochronę przed formułą", () => {
    const csv = reportTableToCsv(sampleTable());
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain(
      "Nazwisko;Imię;Data;Stan;Czas pracy (min);Różnica (min);Brak (min);Dni;Flaga tak;Flaga nie\r\n",
    );
    expect(csv).toContain("'=1+1;Żółć & Syn <Test>\u0007;2026-11-02;zatwierdzony;480;-90;;3;tak;\r\n");
    expect(csv).toContain("Nowak;Anna;2026-11-03;do zatwierdzenia;9600;-30;0;0;;\r\n");
  });

  it("buduje tabelę raportu obecności z identycznym wynikiem CSV", () => {
    const report = {
      period: {
        type: "WEEK" as const,
        key: "2026-W45",
        from: "2026-11-02",
        to: "2026-11-08",
        previousKey: "2026-W44",
        nextKey: "2026-W46",
      },
      timeZone: "Europe/Warsaw",
      persons: [
        {
          employee: { id: "emp-1", firstName: "Anna", lastName: "Nowak" },
          workMinutes: 480,
          taskMinutes: 510,
          differenceMinutes: -30,
          days: [
            {
              date: "2026-11-04",
              workMinutes: 0,
              taskMinutes: 30,
              differenceMinutes: -30,
              flags: ["TASKS_OVER_WORK" as const, "ABSENCE" as const],
            },
          ],
        },
      ],
      totals: { workMinutes: 480, taskMinutes: 510, differenceMinutes: -30 },
    };
    const table = reconciliationReportTable(report);
    expect(table.fileName).toBe("obecnosc-a-czas-na-zadaniach-2026-W45");
    expect(table.subtitle).toBe("Tydzień 2026-W45 (od 2 listopada do 8 listopada 2026)");
    expect(reconciliationCsv(report)).toBe(
      "\uFEFFNazwisko;Imię;Data;Czas pracy (min);Czas na zadaniach (min);Różnica (min);Praca bez czasu na zadaniach;Zadania ponad czas pracy;Nieobecność\r\n" +
        "Nowak;Anna;2026-11-04;0;30;-30;;tak;tak\r\n",
    );
  });
});

describe("XLSX", () => {
  it("czyści nazwę arkusza i liczy numer seryjny daty Excela", () => {
    expect(sanitizeSheetName("Raport [czasu]: pracy/2026*?\\bardzo długa nazwa")).toBe(
      "Raport czasu pracy 2026 bardzo",
    );
    expect(sanitizeSheetName("A".repeat(40))).toHaveLength(31);
    expect(sanitizeSheetName("Raport [czasu]: pracy/2026*?\\")).toBe("Raport czasu pracy 2026");
    expect(sanitizeSheetName("[]:*?/\\")).toBe("Raport");
    expect(dateToExcelSerial("2026-11-02")).toBe(46328);
    expect(dateToExcelSerial("2026-02-31")).toBeNull();
  });

  it("tworzy deterministyczny plik OOXML z poprawnymi typami komórek, escapowaniem i autofiltrem", () => {
    const table = sampleTable();
    const first = renderReportXlsx(table);
    const second = renderReportXlsx(table);
    expect(Buffer.compare(Buffer.from(first), Buffer.from(second))).toBe(0);

    const files = unzipSync(first);
    expect(Object.keys(files).sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
    ]);

    const workbookXml = strFromU8(files["xl/workbook.xml"]!);
    expect(workbookXml).toContain('name="Raport czasu pracy 2026"');

    const stylesXml = strFromU8(files["xl/styles.xml"]!);
    expect(stylesXml).toContain('numFmtId="164" formatCode="yyyy-mm-dd"');
    expect(stylesXml).toContain('numFmtId="165" formatCode="[h]:mm"');
    expect(stylesXml).toContain('<alignment horizontal="right"/>');

    const sheetXml = strFromU8(files["xl/worksheets/sheet1.xml"]!);
    // Nagłówek nie ma dopisku (min), jest pogrubiony (s="1"), zamrożony i objęty autofiltrem
    expect(sheetXml).toContain('<c r="E1" t="inlineStr" s="1"><is><t xml:space="preserve">Czas pracy</t></is></c>');
    expect(sheetXml).toContain('state="frozen"');
    expect(sheetXml).toContain('<autoFilter ref="A1:J3"/>');
    // Formuła i znaki specjalne XML jako zwykły tekst inlineStr bez apostrofu i bez znaków sterujących
    expect(sheetXml).toContain('<c r="A2" t="inlineStr"><is><t xml:space="preserve">=1+1</t></is></c>');
    expect(sheetXml).toContain(
      '<c r="B2" t="inlineStr"><is><t xml:space="preserve">Żółć &amp; Syn &lt;Test&gt;</t></is></c>',
    );
    expect(sheetXml).not.toContain("\u0007");
    // Data, minuty jako ułamek doby, ujemna różnica jako tekst wyrównany do prawej, liczba i flaga
    expect(sheetXml).toContain('<c r="C2" s="2"><v>46328</v></c>');
    expect(sheetXml).toContain(`<c r="E2" s="3"><v>${480 / 1440}</v></c>`);
    expect(sheetXml).toContain('<c r="F2" t="inlineStr" s="4"><is><t xml:space="preserve">-1:30</t></is></c>');
    expect(sheetXml).toContain('<c r="F3" t="inlineStr" s="4"><is><t xml:space="preserve">-0:30</t></is></c>');
    expect(sheetXml).not.toContain('r="G2"');
    expect(sheetXml).toContain('<c r="H2" s="5"><v>3</v></c>');
    expect(sheetXml).toContain('<c r="I2" t="inlineStr"><is><t xml:space="preserve">tak</t></is></c>');
    expect(sheetXml).not.toContain('r="J2"');

    // Szerokości kolumn w przedziale 8..40
    for (const widthMatch of sheetXml.matchAll(/width="(\d+(?:\.\d+)?)"/g)) {
      const width = Number(widthMatch[1]);
      expect(width).toBeGreaterThanOrEqual(8);
      expect(width).toBeLessThanOrEqual(40);
    }
  });
});

describe("PDF", () => {
  it("formatuje datę utworzenia w strefie firmy", () => {
    expect(formatPdfTimestamp(GENERATED_AT, "Europe/Warsaw")).toBe("5.12.2026, 14:05");
  });

  it("zwraca poprawny plik PDF z komunikatem przy pustym raporcie", async () => {
    const empty: ReportTable = {
      title: "Czas pracy zespołu",
      subtitle: "Listopad 2026",
      fileName: "czas-pracy-2026-11",
      columns: [{ label: "Nazwisko", type: "text" }],
      rows: [],
    };
    const bytes = await renderReportPdf(empty, {
      organizationName: "Acme",
      timeZone: "Europe/Warsaw",
      generatedAt: GENERATED_AT,
    });
    const raw = Buffer.from(bytes).toString("latin1");
    expect(raw.startsWith("%PDF-")).toBe(true);
    expect(raw).toContain("TimoTime");
    const { pages, unicodeChars } = extractPdfUnicodeText(bytes);
    expect(pages).toBe(1);
    for (const char of ["B", "r", "a", "k", "ó", "b", "w"]) {
      expect(unicodeChars.has(char)).toBe(true);
    }
  });

  it("dzieli długą listę na wiele stron, zawija długie nazwiska i zachowuje polskie znaki", async () => {
    const table: ReportTable = {
      title: "Czas pracy zespołu",
      subtitle: "Listopad 2026, dzień po dniu",
      fileName: "czas-pracy-2026-11-dni",
      columns: [
        { label: "Nazwisko", type: "text" },
        { label: "Imię", type: "text" },
        { label: "Data", type: "date" },
        { label: "Stan miesiąca", type: "value" },
        { label: "Czas pracy", type: "minutes" },
        { label: "Różnica", type: "minutes" },
        { label: "Nieobecność", type: "flag" },
      ],
      rows: Array.from({ length: 65 }, (_, index) => [
        index === 0 ? "Brzęczyszczykiewicz-Świętokrzyski-Łącki-Żółć" : `Kowalski-${index + 1}`,
        "Grzegorz Żółć",
        `2026-11-${String((index % 30) + 1).padStart(2, "0")}`,
        "zatwierdzony",
        450,
        index % 2 === 0 ? -90 : 30,
        index % 5 === 0,
      ]),
    };
    const bytes = await renderReportPdf(table, {
      organizationName: "Acme Sp. z o.o.",
      timeZone: "Europe/Warsaw",
      generatedAt: GENERATED_AT,
    });
    const raw = Buffer.from(bytes).toString("latin1");
    expect(raw.startsWith("%PDF-")).toBe(true);
    const { pages, unicodeChars } = extractPdfUnicodeText(bytes);
    expect(pages).toBeGreaterThan(1);
    for (const polishChar of ["Ż", "ó", "ł", "ć", "Ś", "ę", "ą", "ś"]) {
      expect(unicodeChars.has(polishChar), `Brak znaku ${polishChar} w mapie ToUnicode PDF`).toBe(true);
    }
  });

  it("generuje XLSX i PDF dla 300 osób × 31 dni w rozsądnym czasie", async () => {
    const rows = [];
    for (let person = 0; person < 300; person += 1) {
      const lastName = `Pracownik${person}`;
      const firstName = `Anna${person % 10}`;
      for (let day = 1; day <= 31; day += 1) {
        rows.push([
          lastName,
          firstName,
          `2026-10-${String(day).padStart(2, "0")}`,
          "zatwierdzony",
          day % 7 === 0 ? 0 : 480,
          day % 7 === 0 ? 0 : 480,
          0,
          0,
          day % 7 === 0,
          false,
        ]);
      }
    }
    const large: ReportTable = {
      title: "Czas pracy zespołu",
      subtitle: "Październik 2026, dzień po dniu",
      fileName: "czas-pracy-2026-10-dni",
      columns: [
        { label: "Nazwisko", type: "text" },
        { label: "Imię", type: "text" },
        { label: "Data", type: "date" },
        { label: "Stan miesiąca", type: "value" },
        { label: "Czas pracy", type: "minutes" },
        { label: "Norma", type: "minutes" },
        { label: "Nadgodziny", type: "minutes" },
        { label: "Godziny nocne", type: "minutes" },
        { label: "Dzień wolny", type: "flag" },
        { label: "Nieobecność", type: "flag" },
      ],
      rows,
    };

    const xlsxStart = performance.now();
    const xlsxBytes = renderReportXlsx(large);
    const xlsxMs = performance.now() - xlsxStart;
    expect(xlsxBytes.byteLength).toBeGreaterThan(1000);
    expect(xlsxMs).toBeLessThan(5000);

    const pdfStart = performance.now();
    const pdfBytes = await renderReportPdf(large, {
      organizationName: "Acme",
      timeZone: "Europe/Warsaw",
      generatedAt: GENERATED_AT,
    });
    const pdfMs = performance.now() - pdfStart;
    expect(Buffer.from(pdfBytes.slice(0, 5)).toString("ascii")).toBe("%PDF-");
    expect(pdfMs).toBeLessThan(5000);
  });
});
