import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema";

type D1HttpQueryEnvelope<T> = {
  success: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result?: Array<{
    results: T;
    success: boolean;
    meta: D1Meta & Record<string, unknown>;
  }>;
};

function normalizeParam(value: unknown): unknown {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  if (value === undefined) return null;
  return value;
}

function createRemoteHttpD1(config: {
  accountId: string;
  databaseId: string;
  apiToken: string;
}): D1Database {
  const baseUrl = `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/d1/database/${config.databaseId}`;

  async function execute<T>(
    endpoint: "/query" | "/raw",
    sql: string,
    params: unknown[],
  ) {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sql,
        params: params.map(normalizeParam),
      }),
    });

    const payload = (await res.json()) as D1HttpQueryEnvelope<T>;
    if (!res.ok || !payload.success || !payload.result?.[0]) {
      const reason =
        payload.errors?.map((e) => e.message).join("; ") ||
        `HTTP ${res.status}`;
      throw new Error(`Cloudflare D1 HTTP error: ${reason}`);
    }
    return payload.result[0];
  }

  function makeStatement(sql: string, boundParams: unknown[] = []): D1PreparedStatement {
    const stmt: D1PreparedStatement = {
      bind(...values: unknown[]) {
        return makeStatement(sql, values);
      },
      async first<T = Record<string, unknown>>(colName?: string) {
        const res = await execute<Record<string, unknown>[]>(
          "/query",
          sql,
          boundParams,
        );
        const row = res.results[0];
        if (!row) return null;
        if (colName !== undefined) {
          return ((row[colName] ?? null) as T) ?? null;
        }
        return row as T;
      },
      async run<T = Record<string, unknown>>() {
        return (await execute<T[]>("/query", sql, boundParams)) as D1Result<T>;
      },
      async all<T = Record<string, unknown>>() {
        return (await execute<T[]>("/query", sql, boundParams)) as D1Result<T>;
      },
      async raw<T = unknown[]>(options?: { columnNames?: boolean }) {
        const res = await execute<{ columns: string[]; rows: unknown[][] }>(
          "/raw",
          sql,
          boundParams,
        );
        if (options?.columnNames) {
          return [res.results.columns, ...res.results.rows] as T[];
        }
        return res.results.rows as T[];
      },
    } as D1PreparedStatement;
    return stmt;
  }

  return {
    prepare(query: string) {
      return makeStatement(query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      const results: D1Result<T>[] = [];
      for (const stmt of statements) {
        results.push(await stmt.all<T>());
      }
      return results;
    },
    async exec(query: string) {
      const start = Date.now();
      await execute("/query", query, []);
      return { count: 1, duration: Date.now() - start };
    },
    withSession() {
      return this as unknown as D1DatabaseSession;
    },
    async dump() {
      throw new Error("D1 dump is not supported over remote HTTP driver");
    },
  };
}

function resolveDefaultD1(): D1Database {
  if (
    import.meta.env?.DEV &&
    env.CF_D1_API_TOKEN &&
    env.CF_ACCOUNT_ID &&
    env.CF_D1_DATABASE_ID
  ) {
    return createRemoteHttpD1({
      accountId: env.CF_ACCOUNT_ID,
      databaseId: env.CF_D1_DATABASE_ID,
      apiToken: env.CF_D1_API_TOKEN,
    });
  }
  return env.DB;
}

export function getDb(d1?: D1Database) {
  return drizzle(d1 ?? resolveDefaultD1(), { schema });
}

export type AppDb = ReturnType<typeof getDb>;
export { schema };
