import {
    defaultMaxExportMb,
    MetabaseConfig,
    MetabaseMCPError,
} from "./types.js";

const bytesPerMb = 1024 * 1024;
const maxErrorChars = 2_000;

function errorDetail(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    const error = parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>).error : undefined;
    if (typeof error === "string" && error) return error.slice(0, maxErrorChars);
  } catch {
    return text.slice(0, maxErrorChars);
  }
  return text.slice(0, maxErrorChars);
}

async function readCapped(response: Response, maxBytes: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new MetabaseMCPError(
        `The result is larger than ${maxBytes / bytesPerMb} MB. Select fewer columns, filter, or aggregate in the SQL.`,
        "EXPORT_TOO_LARGE"
      );
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export class MetabaseClient {
  private baseUrl: string;
  private apiKey: string;
  private maxExportBytes: number;

  constructor(config: MetabaseConfig) {
    this.baseUrl = config.url.replace(/\/$/, "");
    this.apiKey = config.apiKey;
    this.maxExportBytes = Number(config.maxExportMb ?? defaultMaxExportMb) * bytesPerMb;
  }

  private async send<T>(
    method: string,
    path: string,
    body: unknown,
    read: (response: Response) => Promise<T>
  ): Promise<T> {
    const url = `${this.baseUrl}/api${path}`;
    const headers: Record<string, string> = {
      "x-api-key": this.apiKey,
      "Content-Type": "application/json",
    };

    try {
      const response = await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new MetabaseMCPError(
          `Metabase API error (${response.status}): ${errorDetail(errorText)}`,
          `HTTP_${response.status}`
        );
      }

      return await read(response);
    } catch (error) {
      if (error instanceof MetabaseMCPError) throw error;
      throw new MetabaseMCPError(
        `Request failed: ${error instanceof Error ? error.message : String(error)}`,
        "REQUEST_FAILED",
        error instanceof Error ? error : undefined
      );
    }
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown
  ): Promise<T> {
    return this.send(method, path, body, async (response) =>
      response.status === 204 ? ({} as T) : ((await response.json()) as T)
    );
  }

  private async exportCsv(path: string, body: Record<string, unknown>): Promise<Buffer> {
    return this.send("POST", path, { ...body, format_rows: false }, async (response) => {
      if (!response.headers.get("content-type")?.startsWith("text/csv")) {
        throw new MetabaseMCPError(`Metabase did not export the result: ${errorDetail(await response.text())}`, "EXPORT_FAILED");
      }
      return readCapped(response, this.maxExportBytes);
    });
  }

  async testConnection(): Promise<boolean> {
    try {
      await this.request("GET", "/user/current");
      return true;
    } catch {
      return false;
    }
  }

  async listCards(filter: string = "all"): Promise<unknown[]> {
    return this.request<unknown[]>("GET", `/card?f=${filter}`);
  }

  async getCard(id: number): Promise<unknown> {
    return this.request<unknown>("GET", `/card/${id}`);
  }

  async createCard(params: {
    name: string;
    dataset_query: unknown;
    display: string;
    description?: string;
    collection_id?: number;
    visualization_settings?: Record<string, unknown>;
  }): Promise<unknown> {
    return this.request<unknown>("POST", "/card", params);
  }

  async updateCard(
    id: number,
    params: Record<string, unknown>
  ): Promise<unknown> {
    return this.request<unknown>("PUT", `/card/${id}`, params);
  }

  async deleteCard(id: number): Promise<void> {
    await this.request<unknown>("DELETE", `/card/${id}`);
  }

  async runCardQuery(
    id: number,
    parameters?: Array<Record<string, unknown>>
  ): Promise<unknown> {
    const body = parameters ? { parameters } : undefined;
    return this.request<unknown>("POST", `/card/${id}/query`, body);
  }

  async exportCard(
    id: number,
    parameters?: Array<Record<string, unknown>>
  ): Promise<Buffer> {
    return this.exportCsv(`/card/${id}/query/csv`, parameters ? { parameters } : {});
  }

  async listDashboards(): Promise<unknown[]> {
    return this.request<unknown[]>("GET", "/dashboard");
  }

  async getDashboard(id: number): Promise<unknown> {
    return this.request<unknown>("GET", `/dashboard/${id}`);
  }

  async createDashboard(params: {
    name: string;
    description?: string;
    collection_id?: number;
    parameters?: Array<Record<string, unknown>>;
  }): Promise<unknown> {
    return this.request<unknown>("POST", "/dashboard", params);
  }

  async addCardToDashboard(
    dashboardId: number,
    params: {
      cardId: number;
      row: number;
      col: number;
      size_x: number;
      size_y: number;
    }
  ): Promise<unknown> {
    const dashboard = await this.getDashboard(dashboardId) as Record<string, unknown>;
    const existingCards = (dashboard.dashcards as Array<Record<string, unknown>>) || [];

    const newDashcard = {
      id: -Math.floor(Math.random() * 1000000),
      card_id: params.cardId,
      row: params.row,
      col: params.col,
      size_x: params.size_x,
      size_y: params.size_y,
    };

    const dashcards = [
      ...existingCards.map((dc) => ({
        id: dc.id,
        card_id: (dc.card as Record<string, unknown>)?.id ?? dc.card_id,
        row: dc.row,
        col: dc.col,
        size_x: dc.size_x,
        size_y: dc.size_y,
      })),
      newDashcard,
    ];

    return this.request<unknown>("PUT", `/dashboard/${dashboardId}`, { dashcards });
  }

  async deleteDashboard(id: number): Promise<void> {
    await this.request<unknown>("DELETE", `/dashboard/${id}`);
  }

  async listCollections(namespace?: string): Promise<unknown[]> {
    const query = namespace ? `?namespace=${namespace}` : "";
    return this.request<unknown[]>("GET", `/collection${query}`);
  }
  async getCollectionItems(collectionId: number): Promise<unknown[]> {
    return this.request<unknown[]>("GET", `/collection/${collectionId}/items`);
  }

  async createCollection(params: {
    name: string;
    description?: string;
    parent_id?: number;
    color?: string;
  }): Promise<unknown> {
    return this.request<unknown>("POST", "/collection", params);
  }

  async listDatabases(): Promise<unknown> {
    return this.request<unknown>("GET", "/database");
  }

  async runQuery(database: number, query: string): Promise<unknown> {
    return this.request<unknown>("POST", "/dataset", {
      database,
      type: "native",
      native: { query },
    });
  }

  async exportQuery(database: number, query: string): Promise<Buffer> {
    return this.exportCsv("/dataset/csv", {
      query: { database, type: "native", native: { query } },
    });
  }

  async listTables(databaseId: number): Promise<unknown[]> {
    return this.request<unknown[]>("GET", `/database/${databaseId}/metadata`);
  }
}
