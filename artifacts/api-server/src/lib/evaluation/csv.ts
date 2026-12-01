import type { EvalLlmAnswer, EvalTrueLabel } from "@workspace/db";

// Reading an evaluation dataset from a CSV file.
//
// The whole file is rejected if a row is not usable: a dataset that silently
// loses rows would give a scorecard nobody can check by hand.

export const REQUIRED_COLUMNS = ["id", "dataset_name", "citing_sentence", "reference_title", "doi_or_arxiv", "true_label"] as const;
export const OPTIONAL_COLUMNS = ["source_text", "chatgpt_answer", "claude_answer"] as const;

export const MAX_ROWS = 20_000;
const MAX_PROBLEMS_SHOWN = 10;

export interface DatasetRow {
  rowKey: string;
  citingSentence: string;
  referenceTitle: string | null;
  doiOrArxiv: string | null;
  sourceText: string | null;
  trueLabel: EvalTrueLabel;
  chatgptAnswer: EvalLlmAnswer | null;
  claudeAnswer: EvalLlmAnswer | null;
}

export interface ParsedDataset {
  name: string;
  rows: DatasetRow[];
  // Rows left out on purpose ("NOT ENOUGH INFO").
  skipped: number;
}

export class CsvProblemsError extends Error {
  constructor(public problems: string[]) {
    super("The CSV file has problems");
  }
}

// Standard CSV: commas, double quotes around fields that contain commas,
// quotes or line breaks, and "" for a quote inside a quoted field.
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  // A byte-order mark at the start is not part of the first column's name.
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else field += ch;
  }
  if (quoted) throw new CsvProblemsError(["A quoted field is opened with \" but never closed."]);
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // Empty lines.
  return rows.filter((r) => r.some((value) => value.trim() !== ""));
}

// "wrong" / "correct", plus SciFact's own words so its file can be used as it is.
function trueLabel(value: string): EvalTrueLabel | "skip" | null {
  const v = value.trim().toLowerCase().replace(/[\s_]+/g, " ");
  if (v === "wrong" || v === "contradict" || v === "contradiction" || v === "refutes") return "wrong";
  if (v === "correct" || v === "support" || v === "supports") return "correct";
  if (v === "not enough info" || v === "nei" || v === "noinfo") return "skip";
  return null;
}

function llmAnswer(value: string): EvalLlmAnswer | null | undefined {
  const v = value.trim().toLowerCase();
  if (v === "") return null;
  if (v === "flag" || v === "fine") return v;
  return undefined;
}

// Turns the file into one dataset per dataset_name. Throws CsvProblemsError
// with messages for the admin; the messages name rows, never quote them.
export function readDatasets(text: string): ParsedDataset[] {
  const table = parseCsv(text);
  if (table.length === 0) throw new CsvProblemsError(["The file is empty."]);
  const header = table[0].map((name) => name.trim().toLowerCase());
  const missing = REQUIRED_COLUMNS.filter((name) => !header.includes(name));
  if (missing.length > 0) throw new CsvProblemsError([`Missing column${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}.`]);
  if (table.length === 1) throw new CsvProblemsError(["The file has a header line but no rows."]);
  if (table.length - 1 > MAX_ROWS) throw new CsvProblemsError([`The file has more than ${MAX_ROWS.toLocaleString("en-US")} rows.`]);

  const column = (name: string) => header.indexOf(name);
  const at = (row: string[], name: string) => (column(name) >= 0 ? (row[column(name)] ?? "").trim() : "");

  const problems: string[] = [];
  const datasets = new Map<string, ParsedDataset>();
  const seen = new Set<string>();
  table.slice(1).forEach((row, i) => {
    const line = `Row ${i + 2}`;
    const problem = (message: string) => problems.push(`${line}: ${message}`);
    const name = at(row, "dataset_name");
    const rowKey = at(row, "id");
    const citingSentence = at(row, "citing_sentence");
    const label = trueLabel(at(row, "true_label"));
    const chatgpt = llmAnswer(at(row, "chatgpt_answer"));
    const claude = llmAnswer(at(row, "claude_answer"));
    const sourceText = at(row, "source_text");
    const title = at(row, "reference_title");
    const identifier = at(row, "doi_or_arxiv");

    if (!name) problem("dataset_name is empty.");
    if (!rowKey) problem("id is empty.");
    if (!citingSentence) problem("citing_sentence is empty.");
    if (label === null) problem('true_label must be "wrong" or "correct".');
    if (chatgpt === undefined) problem('chatgpt_answer must be "flag", "fine" or empty.');
    if (claude === undefined) problem('claude_answer must be "flag", "fine" or empty.');
    if (!sourceText && !title && !identifier) problem("needs a source_text, a reference_title or a doi_or_arxiv.");
    if (name && rowKey) {
      const key = name + "\u0000" + rowKey;
      if (seen.has(key)) problem("the same id appears twice in this dataset.");
      seen.add(key);
    }
    if (!name || !rowKey || !citingSentence || label === null || chatgpt === undefined || claude === undefined) return;

    let dataset = datasets.get(name);
    if (!dataset) datasets.set(name, (dataset = { name, rows: [], skipped: 0 }));
    if (label === "skip") {
      dataset.skipped++;
      return;
    }
    dataset.rows.push({
      rowKey,
      citingSentence,
      referenceTitle: title || null,
      doiOrArxiv: identifier || null,
      sourceText: sourceText || null,
      trueLabel: label,
      chatgptAnswer: chatgpt,
      claudeAnswer: claude,
    });
  });

  if (problems.length > 0) {
    const shown = problems.slice(0, MAX_PROBLEMS_SHOWN);
    if (problems.length > shown.length) shown.push(`…and ${problems.length - shown.length} more.`);
    throw new CsvProblemsError(shown);
  }
  const usable = [...datasets.values()].filter((d) => d.rows.length > 0);
  if (usable.length === 0) throw new CsvProblemsError(["No usable rows: every row was skipped."]);
  return usable;
}

// One field of a CSV file that is written out.
export function csvField(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  // A spreadsheet must not run a cell as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}
