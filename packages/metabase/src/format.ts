import { randomUUID } from "node:crypto";
import { maxResultRows, type McpToolResult } from "./types.js";

type Fields = Record<string, unknown>;

const maxRowChars = 50_000;

function fields(value: unknown): Fields {
  return value !== null && typeof value === "object" ? (value as Fields) : {};
}

function list(value: unknown): Fields[] | undefined {
  return Array.isArray(value) ? value.map(fields) : undefined;
}

function pick(source: Fields, keys: readonly string[]): Fields {
  return Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
}

function columnName(column: Fields): unknown {
  return column.display_name || column.name;
}

function compactParameters(value: unknown): Fields[] | undefined {
  return list(value)?.map((parameter) =>
    pick(parameter, ["id", "name", "slug", "type", "target", "default", "required", "isMultiSelect"])
  );
}

function compactQuery(value: unknown): Fields {
  const query = fields(value);
  const stages = list(query.stages);
  const single = stages?.length === 1 ? stages[0] : undefined;
  if (typeof single?.native === "string") {
    return { sql: single.native, template_tags: single["template-tags"] };
  }
  const native = fields(query.native);
  if (typeof native.query === "string") {
    return { sql: native.query, template_tags: native["template-tags"] };
  }
  return { dataset_query: value };
}

export function compactCard(value: unknown): Fields {
  const card = fields(value);
  return {
    ...pick(card, [
      "id",
      "name",
      "description",
      "display",
      "type",
      "query_type",
      "database_id",
      "collection_id",
      "dashboard_id",
      "archived",
      "created_at",
      "updated_at",
      "visualization_settings",
    ]),
    columns: list(card.result_metadata)?.map(columnName),
    parameters: compactParameters(card.parameters),
    ...compactQuery(card.dataset_query),
  };
}

export function compactDashboard(value: unknown): Fields {
  const dashboard = fields(value);
  return {
    ...pick(dashboard, ["id", "name", "description", "collection_id", "archived", "created_at", "updated_at"]),
    parameters: compactParameters(dashboard.parameters),
    tabs: list(dashboard.tabs)?.map((tab) => pick(tab, ["id", "name", "position"])),
    dashcards: list(dashboard.dashcards)?.map((dashcard) => {
      const text = fields(dashcard.visualization_settings).text;
      const series = list(dashcard.series);
      return {
        ...pick(dashcard, ["id", "card_id", "dashboard_tab_id", "row", "col", "size_x", "size_y"]),
        ...(dashcard.card
          ? { card: pick(fields(dashcard.card), ["id", "name", "description", "display", "database_id", "query_type"]) }
          : {}),
        ...(series?.length ? { series: series.map((card) => pick(card, ["id", "name", "display"])) } : {}),
        ...(typeof text === "string" ? { text } : {}),
      };
    }),
  };
}

export function formatRows(result: unknown, page: { limit?: number; offset?: number }): string {
  const answer = fields(result);
  const data = fields(answer.data);
  const all: unknown[] = Array.isArray(data.rows) ? data.rows : [];
  const offset = page.offset ?? 0;
  const wanted = all.slice(offset, offset + (page.limit ?? maxResultRows));

  const lines: string[] = [];
  let chars = 0;
  for (const row of wanted) {
    const line = JSON.stringify(row);
    if (lines.length > 0 && chars + line.length + 1 > maxRowChars) break;
    lines.push(line);
    chars += line.length + 1;
  }

  const next = offset + lines.length;
  const moreHere = next < all.length;
  const cappedByMetabase = data.rows_truncated !== undefined && data.rows_truncated !== null;
  const notes = [
    ...(chars > maxRowChars + 1
      ? [`This row alone has ${chars - 1} characters and may be cut by the client. Select fewer columns, or shorten the long ones in the SQL.`]
      : []),
    ...(cappedByMetabase
      ? [`Metabase stopped at ${all.length} rows. To get every row, call again with as_file set to true, or aggregate in the SQL.`]
      : []),
  ];
  const head = JSON.stringify({
    row_count: answer.row_count,
    status: answer.status,
    ...(answer.error === undefined ? {} : { error: answer.error }),
    returned_rows: lines.length,
    truncated: moreHere || cappedByMetabase,
    ...(moreHere ? { next_offset: next } : {}),
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
    columns: list(data.cols)?.map(columnName),
  });
  return `${head.slice(0, -1)},"rows":[\n${lines.join(",\n")}\n]}`;
}

function csvRows(csv: Buffer): number {
  let lines = 0;
  let quoted = false;
  let pending = false;
  for (const byte of csv) {
    if (byte === 0x22) quoted = !quoted;
    if (byte === 0x0a && !quoted) {
      lines += 1;
      pending = false;
    } else pending = true;
  }
  return Math.max(0, lines + (pending ? 1 : 0) - 1);
}

export function csvFile(label: string, csv: Buffer): McpToolResult {
  const stamp = new Date().toISOString().replace(/[-:.Z]/g, "");
  const name = `${label}-${stamp}-${randomUUID().slice(0, 4)}.csv`;
  return {
    content: [
      { type: "text", text: JSON.stringify({ file: name, rows: csvRows(csv), complete: true }) },
      {
        type: "resource",
        resource: { uri: `metabase://exports/${name}`, mimeType: "text/csv", blob: csv.toString("base64") },
      },
    ],
  };
}
