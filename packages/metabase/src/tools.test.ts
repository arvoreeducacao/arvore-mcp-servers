import { describe, it, expect, vi, beforeEach } from "vitest";
import { MetabaseMCPTools } from "./tools.js";
import { MetabaseClient } from "./metabase-client.js";
import type { McpToolResult } from "./types.js";

vi.mock("./metabase-client.js", () => ({
  MetabaseClient: vi.fn(),
}));

function textOf(result: McpToolResult): string {
  const [first] = result.content;
  if (first?.type !== "text") throw new Error("expected text");
  return first.text;
}

describe("MetabaseMCPTools", () => {
  let tools: MetabaseMCPTools;
  let mockClient: {
    listCards: ReturnType<typeof vi.fn>;
    getCard: ReturnType<typeof vi.fn>;
    createCard: ReturnType<typeof vi.fn>;
    updateCard: ReturnType<typeof vi.fn>;
    deleteCard: ReturnType<typeof vi.fn>;
    runCardQuery: ReturnType<typeof vi.fn>;
    listDashboards: ReturnType<typeof vi.fn>;
    getDashboard: ReturnType<typeof vi.fn>;
    createDashboard: ReturnType<typeof vi.fn>;
    addCardToDashboard: ReturnType<typeof vi.fn>;
    deleteDashboard: ReturnType<typeof vi.fn>;
    listCollections: ReturnType<typeof vi.fn>;
    getCollectionItems: ReturnType<typeof vi.fn>;
    createCollection: ReturnType<typeof vi.fn>;
    listDatabases: ReturnType<typeof vi.fn>;
    runQuery: ReturnType<typeof vi.fn>;
    exportCard: ReturnType<typeof vi.fn>;
    exportQuery: ReturnType<typeof vi.fn>;
    listTables: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockClient = {
      listCards: vi.fn(),
      getCard: vi.fn(),
      createCard: vi.fn(),
      updateCard: vi.fn(),
      deleteCard: vi.fn(),
      runCardQuery: vi.fn(),
      listDashboards: vi.fn(),
      getDashboard: vi.fn(),
      createDashboard: vi.fn(),
      addCardToDashboard: vi.fn(),
      deleteDashboard: vi.fn(),
      listCollections: vi.fn(),
      getCollectionItems: vi.fn(),
      createCollection: vi.fn(),
      listDatabases: vi.fn(),
      runQuery: vi.fn(),
      exportCard: vi.fn(),
      exportQuery: vi.fn(),
      listTables: vi.fn(),
    };
    tools = new MetabaseMCPTools(mockClient as unknown as MetabaseClient);
  });

  describe("listCards", () => {
    it("should return summarized card list", async () => {
      mockClient.listCards.mockResolvedValue([
        { id: 1, name: "Card 1", display: "table", collection_id: 5, archived: false, extra: "ignored" },
        { id: 2, name: "Card 2", display: "bar", collection_id: null, archived: true, extra: "ignored" },
      ]);

      const result = await tools.listCards({ filter: "all" });
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toHaveLength(2);
      expect(parsed[0]).toEqual({ id: 1, name: "Card 1", display: "table", collection_id: 5, archived: false });
      expect(parsed[1].extra).toBeUndefined();
    });
  });

  describe("getCard", () => {
    it("should return card details", async () => {
      const card = { id: 42, name: "Test Card", display: "line" };
      mockClient.getCard.mockResolvedValue(card);

      const result = await tools.getCard({ id: 42 });
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toEqual(card);
      expect(mockClient.getCard).toHaveBeenCalledWith(42);
    });

    const heavyCard = {
      id: 7,
      name: "Active readers",
      database_id: 3,
      result_metadata: [{ name: "school", display_name: "School", fingerprint: { global: "x".repeat(60_000) } }],
      parameters: [
        {
          id: "p1",
          slug: "school",
          type: "string/=",
          target: ["variable", ["template-tag", "school"]],
          values_source_config: { values: Array.from({ length: 500 }, (_, i) => [`School ${i}`]) },
        },
      ],
      dataset_query: {
        database: 3,
        stages: [{ native: "SELECT school FROM readers", "template-tags": { school: { name: "school" } } }],
      },
    };

    it("should return the SQL of a card without its heavy metadata", async () => {
      mockClient.getCard.mockResolvedValue(heavyCard);

      const result = await tools.getCard({ id: 7 });
      const text = textOf(result);
      const parsed = JSON.parse(text);

      expect(text.length).toBeLessThan(2_000);
      expect(parsed.sql).toBe("SELECT school FROM readers");
      expect(parsed.template_tags).toEqual({ school: { name: "school" } });
      expect(parsed.columns).toEqual(["School"]);
      expect(parsed.parameters).toEqual([
        { id: "p1", slug: "school", type: "string/=", target: ["variable", ["template-tag", "school"]] },
      ]);
    });

    it("should read the SQL of the older query format", async () => {
      mockClient.getCard.mockResolvedValue({
        id: 8,
        dataset_query: { type: "native", database: 3, native: { query: "SELECT 1" } },
      });

      const result = await tools.getCard({ id: 8 });

      expect(JSON.parse(textOf(result))).toEqual({ id: 8, sql: "SELECT 1" });
    });

    it("should keep the query definition of a card built without SQL", async () => {
      const query = { type: "query", database: 3, query: { "source-table": 5 } };
      mockClient.getCard.mockResolvedValue({ id: 9, dataset_query: query });

      const result = await tools.getCard({ id: 9 });

      expect(JSON.parse(textOf(result))).toEqual({ id: 9, dataset_query: query });
    });

    it("should return the raw card when full is set", async () => {
      mockClient.getCard.mockResolvedValue(heavyCard);

      const result = await tools.getCard({ id: 7, full: true });

      expect(JSON.parse(textOf(result))).toEqual(heavyCard);
    });
  });

  describe("createCard", () => {
    it("should create a card and return result", async () => {
      const created = { id: 10, name: "New Card" };
      mockClient.createCard.mockResolvedValue(created);

      const result = await tools.createCard({
        name: "New Card",
        dataset_query: { type: "native", database: 1, native: { query: "SELECT 1" } },
        display: "table",
      });
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toEqual(created);
      expect(mockClient.createCard).toHaveBeenCalledWith(
        expect.objectContaining({ name: "New Card", display: "table" })
      );
    });
  });

  describe("updateCard", () => {
    it("should filter undefined values and update", async () => {
      mockClient.updateCard.mockResolvedValue({ id: 5, name: "Updated" });

      const result = await tools.updateCard({ id: 5, name: "Updated", description: undefined });
      const parsed = JSON.parse(textOf(result));

      expect(parsed.name).toBe("Updated");
      expect(mockClient.updateCard).toHaveBeenCalledWith(5, { name: "Updated" });
    });
  });

  describe("deleteCard", () => {
    it("should delete and return success message", async () => {
      mockClient.deleteCard.mockResolvedValue(undefined);

      const result = await tools.deleteCard({ id: 7 });

      expect(textOf(result)).toBe("Card 7 deleted successfully");
    });
  });

  describe("runCardQuery", () => {
    it("should return formatted query results with truncation info", async () => {
      const rows = Array.from({ length: 2000 }, (_, i) => [i]);
      mockClient.runCardQuery.mockResolvedValue({
        row_count: 2000,
        status: "completed",
        data: {
          rows,
          rows_truncated: 2000,
          cols: [{ display_name: "ID", name: "id" }],
        },
      });

      const result = await tools.runCardQuery({ id: 1 });
      const parsed = JSON.parse(textOf(result));

      expect(parsed.row_count).toBe(2000);
      expect(parsed.status).toBe("completed");
      expect(parsed.columns).toEqual(["ID"]);
      expect(parsed.rows).toEqual(rows);
      expect(parsed.truncated).toBe(true);
      expect(parsed.next_offset).toBeUndefined();
      expect(parsed.note).toContain("2000 rows");
    });

    it("should not truncate when every row fits", async () => {
      mockClient.runCardQuery.mockResolvedValue({
        row_count: 2,
        status: "completed",
        data: {
          rows: [[1], [2]],
          cols: [{ name: "id" }],
        },
      });

      const result = await tools.runCardQuery({ id: 1 });
      const parsed = JSON.parse(textOf(result));

      expect(parsed.rows).toHaveLength(2);
      expect(parsed.truncated).toBe(false);
    });
  });

  describe("listDashboards", () => {
    it("should return summarized dashboard list", async () => {
      mockClient.listDashboards.mockResolvedValue([
        { id: 1, name: "Dashboard 1", description: "Desc", collection_id: 3, extra: "ignored" },
      ]);

      const result = await tools.listDashboards();
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toHaveLength(1);
      expect(parsed[0]).toEqual({ id: 1, name: "Dashboard 1", description: "Desc", collection_id: 3 });
    });
  });

  describe("getDashboard", () => {
    it("should return dashboard details", async () => {
      const dashboard = { id: 1, name: "Dashboard", dashcards: [] };
      mockClient.getDashboard.mockResolvedValue(dashboard);

      const result = await tools.getDashboard({ id: 1 });
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toEqual(dashboard);
    });

    it("should list the cards of a dashboard without their queries", async () => {
      const dashboard = {
        id: 2,
        name: "Reading",
        tabs: [{ id: 1, name: "Overview", position: 0, entity_id: "x" }],
        dashcards: [
          {
            id: 10,
            card_id: 7,
            dashboard_tab_id: 1,
            row: 0,
            col: 0,
            size_x: 6,
            size_y: 4,
            visualization_settings: {},
            card: { id: 7, name: "Active readers", display: "bar", database_id: 3, dataset_query: { big: "x" } },
          },
          { id: 11, card_id: null, row: 4, col: 0, visualization_settings: { text: "Notes" }, card: null },
        ],
      };
      mockClient.getDashboard.mockResolvedValue(dashboard);

      const compact = JSON.parse(textOf(await tools.getDashboard({ id: 2 })));
      const full = JSON.parse(textOf(await tools.getDashboard({ id: 2, full: true })));

      expect(compact.tabs).toEqual([{ id: 1, name: "Overview", position: 0 }]);
      expect(compact.dashcards[0].card).toEqual({ id: 7, name: "Active readers", display: "bar", database_id: 3 });
      expect(compact.dashcards[1]).toEqual({ id: 11, card_id: null, row: 4, col: 0, text: "Notes" });
      expect(full).toEqual(dashboard);
    });
  });

  describe("createDashboard", () => {
    it("should create a dashboard", async () => {
      mockClient.createDashboard.mockResolvedValue({ id: 5, name: "New" });

      const result = await tools.createDashboard({ name: "New" });
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toEqual({ id: 5, name: "New" });
    });
  });

  describe("addCardToDashboard", () => {
    it("should add card to dashboard", async () => {
      mockClient.addCardToDashboard.mockResolvedValue({ id: 1, dashcards: [{ card_id: 10 }] });

      const result = await tools.addCardToDashboard({
        dashboard_id: 1,
        card_id: 10,
        row: 0,
        col: 0,
        size_x: 6,
        size_y: 4,
      });
      const parsed = JSON.parse(textOf(result));

      expect(parsed.dashcards).toHaveLength(1);
      expect(mockClient.addCardToDashboard).toHaveBeenCalledWith(1, {
        cardId: 10,
        row: 0,
        col: 0,
        size_x: 6,
        size_y: 4,
      });
    });
  });

  describe("deleteDashboard", () => {
    it("should delete and return success message", async () => {
      mockClient.deleteDashboard.mockResolvedValue(undefined);

      const result = await tools.deleteDashboard({ id: 3 });

      expect(textOf(result)).toBe("Dashboard 3 deleted successfully");
    });
  });

  describe("listCollections", () => {
    it("should return summarized collection list", async () => {
      mockClient.listCollections.mockResolvedValue([
        { id: 1, name: "Root", description: null, effective_location: "/", extra: "ignored" },
      ]);

      const result = await tools.listCollections({});
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toHaveLength(1);
      expect(parsed[0]).toEqual({ id: 1, name: "Root", description: null, parent_id: "/" });
    });
  });

  describe("getCollectionItems", () => {
    it("should handle items as array", async () => {
      mockClient.getCollectionItems.mockResolvedValue([
        { id: 1, name: "Card 1", model: "card", description: "A card", collection_id: 5 },
      ]);

      const result = await tools.getCollectionItems({ id: 5 });
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toHaveLength(1);
      expect(parsed[0].model).toBe("card");
    });

    it("should handle items with data wrapper", async () => {
      mockClient.getCollectionItems.mockResolvedValue({
        data: [{ id: 2, name: "Dashboard 1", model: "dashboard", description: null, collection_id: 5 }],
      });

      const result = await tools.getCollectionItems({ id: 5 });
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toHaveLength(1);
      expect(parsed[0].model).toBe("dashboard");
    });
  });

  describe("createCollection", () => {
    it("should create a collection", async () => {
      mockClient.createCollection.mockResolvedValue({ id: 10, name: "New" });

      const result = await tools.createCollection({ name: "New" });
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toEqual({ id: 10, name: "New" });
    });
  });

  describe("listDatabases", () => {
    it("should return formatted database list", async () => {
      mockClient.listDatabases.mockResolvedValue({
        data: [
          { id: 1, name: "H2", engine: "h2", extra: "ignored" },
          { id: 2, name: "Postgres", engine: "postgres", extra: "ignored" },
        ],
      });

      const result = await tools.listDatabases();
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toHaveLength(2);
      expect(parsed[0]).toEqual({ id: 1, name: "H2", engine: "h2" });
    });

    it("should return raw result when data is not an array", async () => {
      const raw = { message: "unexpected format" };
      mockClient.listDatabases.mockResolvedValue(raw);

      const result = await tools.listDatabases();
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toEqual(raw);
    });
  });

  describe("runQuery", () => {
    it("should return formatted query results with truncation", async () => {
      const rows = Array.from({ length: 250 }, (_, i) => [i]);
      mockClient.runQuery.mockResolvedValue({
        row_count: 250,
        status: "completed",
        data: {
          rows,
          cols: [{ display_name: "Count", name: "count" }],
        },
      });

      const result = await tools.runQuery({ database: 1, query: "SELECT count(*) FROM users" });
      const parsed = JSON.parse(textOf(result));

      expect(parsed.row_count).toBe(250);
      expect(parsed.columns).toEqual(["Count"]);
      expect(parsed.rows).toHaveLength(250);
      expect(parsed.truncated).toBe(false);
    });

    it("should page through an answer that is too large for one call", async () => {
      const rows = Array.from({ length: 1200 }, (_, i) => [i, "x".repeat(100)]);
      mockClient.runQuery.mockResolvedValue({
        row_count: 1200,
        status: "completed",
        data: { rows, cols: [{ name: "id" }, { name: "text" }] },
      });

      const read: unknown[] = [];
      let offset: number | undefined = 0;
      let calls = 0;
      while (offset !== undefined) {
        const result = await tools.runQuery({ database: 1, query: "SELECT 1", offset });
        const text = textOf(result);
        expect(text.length).toBeLessThan(60_000);
        const parsed = JSON.parse(text);
        expect(parsed.returned_rows).toBe(parsed.rows.length);
        read.push(...parsed.rows);
        offset = parsed.next_offset;
        calls += 1;
      }

      expect(calls).toBeGreaterThan(1);
      expect(read).toEqual(rows);
    });

    it("should warn when a single row is larger than one answer", async () => {
      mockClient.runQuery.mockResolvedValue({
        row_count: 2,
        status: "completed",
        data: { rows: [["x".repeat(70_000)], ["short"]], cols: [{ name: "text" }] },
      });

      const first = textOf(await tools.runQuery({ database: 1, query: "SELECT 1" }));
      const second = JSON.parse(textOf(await tools.runQuery({ database: 1, query: "SELECT 1", offset: 1 })));

      expect(first.indexOf("may be cut by the client")).toBeGreaterThan(0);
      expect(first.indexOf("may be cut by the client")).toBeLessThan(first.indexOf('"rows"'));
      expect(JSON.parse(first)).toMatchObject({ returned_rows: 1, next_offset: 1 });
      expect(second.rows).toEqual([["short"]]);
      expect(second.note).toBeUndefined();
    });

    it("should respect the limit and point to the next page", async () => {
      mockClient.runQuery.mockResolvedValue({
        row_count: 5,
        status: "completed",
        data: { rows: [[1], [2], [3], [4], [5]], cols: [{ name: "id" }] },
      });

      const result = await tools.runQuery({ database: 1, query: "SELECT 1", limit: 2, offset: 1 });
      const parsed = JSON.parse(textOf(result));

      expect(parsed.rows).toEqual([[2], [3]]);
      expect(parsed.truncated).toBe(true);
      expect(parsed.next_offset).toBe(3);
    });

    it("should show the error of a failed query", async () => {
      mockClient.runQuery.mockResolvedValue({
        row_count: 0,
        status: "failed",
        error: "Unknown column",
        data: { rows: [], cols: [] },
      });

      const result = await tools.runQuery({ database: 1, query: "SELECT nope" });
      const parsed = JSON.parse(textOf(result));

      expect(parsed.status).toBe("failed");
      expect(parsed.error).toBe("Unknown column");
      expect(parsed.rows).toEqual([]);
    });
  });

  describe("as_file", () => {
    const csv = Buffer.from('id,title\n1,"Two\nlines"\n2,"A ""quoted"" title"\n3,Plain\n');

    it("should return every row of a query as a CSV file", async () => {
      mockClient.exportQuery.mockResolvedValue(csv);

      const result = await tools.runQuery({ database: 1, query: "SELECT 1", as_file: true });

      expect(mockClient.runQuery).not.toHaveBeenCalled();
      expect(mockClient.exportQuery).toHaveBeenCalledWith(1, "SELECT 1");
      const { file, rows, complete } = JSON.parse(textOf(result));
      expect(file).toMatch(/^query-\d{8}T\d{9}-[0-9a-f]{4}\.csv$/);
      expect({ rows, complete }).toEqual({ rows: 3, complete: true });
      expect(result.content[1]).toEqual({
        type: "resource",
        resource: { uri: `metabase://exports/${file}`, mimeType: "text/csv", blob: csv.toString("base64") },
      });
    });

    it("should export a card with its filters", async () => {
      mockClient.exportCard.mockResolvedValue(Buffer.from("id\n"));
      const parameters = [{ id: "p1", value: ["x"] }];

      const result = await tools.runCardQuery({ id: 7, parameters, as_file: true });

      expect(mockClient.exportCard).toHaveBeenCalledWith(7, parameters);
      expect(JSON.parse(textOf(result))).toMatchObject({ file: expect.stringMatching(/^card-7-/), rows: 0 });
    });
  });

  describe("listTables", () => {
    it("should return formatted table list", async () => {
      mockClient.listTables.mockResolvedValue({
        tables: [
          { id: 1, name: "users", schema: "public", display_name: "Users", extra: "ignored" },
        ],
      });

      const result = await tools.listTables({ database_id: 1 });
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toHaveLength(1);
      expect(parsed[0]).toEqual({ id: 1, name: "users", schema: "public", display_name: "Users" });
    });

    it("should return raw metadata when tables is not present", async () => {
      const raw = [{ id: 1, name: "raw" }];
      mockClient.listTables.mockResolvedValue(raw);

      const result = await tools.listTables({ database_id: 1 });
      const parsed = JSON.parse(textOf(result));

      expect(parsed).toEqual(raw);
    });
  });
});
