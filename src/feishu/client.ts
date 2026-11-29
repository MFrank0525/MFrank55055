import type { FeishuBitableConfig, FeishuBitableField, FeishuBitableTable } from "./types.js";

interface FeishuApiResponse<T> {
  code: number;
  msg?: string;
  data?: T;
}

interface ListFieldsData {
  items?: Array<{
    field_id?: string;
    field_name?: string;
    type?: number;
    [key: string]: unknown;
  }>;
  has_more?: boolean;
  page_token?: string;
}

interface SearchRecordsData {
  items?: Array<{
    record_id?: string;
    fields?: Record<string, unknown>;
    [key: string]: unknown;
  }>;
  has_more?: boolean;
  page_token?: string;
}

interface ListRecordsData extends SearchRecordsData {}

interface ListTablesData {
  items?: Array<{
    table_id?: string;
    name?: string;
    [key: string]: unknown;
  }>;
  has_more?: boolean;
  page_token?: string;
}

export interface FeishuBitableRecord {
  recordId: string;
  fields: Record<string, unknown>;
  raw: unknown;
}

export interface FeishuWikiNode {
  nodeToken: string;
  objToken: string;
  objType: string;
  raw: unknown;
}

function encodePath(value: string): string {
  return encodeURIComponent(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function redactFeishuPath(path: string): string {
  return path
    .replace(/(\/bitable\/v1\/apps\/)[^/]+/i, "$1[redacted-app]")
    .replace(/(\/tables\/)[^/?]+/i, "$1[redacted-table]")
    .replace(/([?&](?:token|page_token)=)[^&]+/gi, "$1[redacted]")
    .replace(/(\/medias\/)[^/]+(\/download\b)/i, "$1[redacted]$2");
}

async function requestFeishu<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || "GET").toUpperCase();
  const maxAttempts = method === "GET" ? 5 : 1;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let shouldRetry = true;
    try {
      const response = await fetch(`https://open.feishu.cn/open-apis${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
          ...(init.headers || {})
        }
      });
      const payload = (await response.json()) as FeishuApiResponse<T>;
      if (response.ok && payload.code === 0 && payload.data !== undefined) return payload.data;
      const error = new Error(
        `Feishu API failed: ${redactFeishuPath(path)}; code=${payload.code}; msg=${payload.msg || response.statusText}`
      );
      shouldRetry = [408, 429, 500, 502, 503, 504].includes(response.status);
      if (!shouldRetry || attempt === maxAttempts) throw error;
      lastError = error;
    } catch (error) {
      lastError = error;
      if (!shouldRetry || attempt === maxAttempts) throw error;
    }
    await sleep(1000 * attempt);
  }
  throw lastError instanceof Error ? lastError : new Error(`Feishu API failed: ${redactFeishuPath(path)}`);
}

export async function downloadFeishuMedia(token: string, fileToken: string, downloadUrl = ""): Promise<Buffer> {
  const url =
    downloadUrl.trim() ||
    `https://open.feishu.cn/open-apis/drive/v1/medias/${encodePath(fileToken)}/download`;
  const targetUrl = url.startsWith("http") ? url : `https://open.feishu.cn/open-apis${url}`;
  if (!targetUrl.startsWith("https://open.feishu.cn/open-apis/")) {
    throw new Error("Feishu media download URL must use the Feishu open platform.");
  }
  let lastError = "";
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(targetUrl, {
        headers: {
          Authorization: `Bearer ${token}`
        }
      });
      if (response.ok) {
        return Buffer.from(await response.arrayBuffer());
      }
      lastError = `status=${response.status} ${response.statusText}`;
      if (![408, 429, 500, 502, 503, 504].includes(response.status)) {
        break;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(1000 * attempt);
  }
  throw new Error(`Feishu media download failed: [redacted file token]; ${lastError}`);
}

export async function listBitableFields(config: FeishuBitableConfig, token: string): Promise<FeishuBitableField[]> {
  const fields: FeishuBitableField[] = [];
  let pageToken = "";

  do {
    const query = new URLSearchParams({ page_size: "100" });
    if (pageToken) {
      query.set("page_token", pageToken);
    }
    const data = await requestFeishu<ListFieldsData>(
      token,
      `/bitable/v1/apps/${encodePath(config.appToken)}/tables/${encodePath(config.tableId)}/fields?${query.toString()}`
    );

    for (const item of data.items || []) {
      fields.push({
        fieldId: item.field_id || "",
        fieldName: item.field_name || "",
        type: item.type,
        raw: item
      });
    }
    pageToken = data.has_more ? data.page_token || "" : "";
  } while (pageToken);

  return fields;
}

export async function listBitableTables(appToken: string, token: string): Promise<FeishuBitableTable[]> {
  const tables: FeishuBitableTable[] = [];
  let pageToken = "";
  do {
    const query = new URLSearchParams({ page_size: "100" });
    if (pageToken) query.set("page_token", pageToken);
    const data = await requestFeishu<ListTablesData>(
      token,
      `/bitable/v1/apps/${encodePath(appToken)}/tables?${query.toString()}`
    );
    for (const item of data.items || []) {
      tables.push({ tableId: item.table_id || "", tableName: item.name || "", raw: item });
    }
    pageToken = data.has_more ? data.page_token || "" : "";
  } while (pageToken);
  return tables;
}

export async function deleteBitableField(
  appToken: string,
  tableId: string,
  fieldId: string,
  token: string
): Promise<void> {
  await requestFeishu<Record<string, never>>(
    token,
    `/bitable/v1/apps/${encodePath(appToken)}/tables/${encodePath(tableId)}/fields/${encodePath(fieldId)}`,
    { method: "DELETE" }
  );
}

export async function resolveWikiNode(token: string, tenantAccessToken: string): Promise<FeishuWikiNode> {
  const query = new URLSearchParams({ token });
  const data = await requestFeishu<{
    node?: {
      node_token?: string;
      obj_token?: string;
      obj_type?: string;
      [key: string]: unknown;
    };
  }>(tenantAccessToken, `/wiki/v2/spaces/get_node?${query.toString()}`);
  const node = data.node;
  if (!node?.obj_token) {
    throw new Error("Feishu wiki node did not return obj_token for the configured wiki node token.");
  }
  return {
    nodeToken: node.node_token || token,
    objToken: node.obj_token,
    objType: node.obj_type || "",
    raw: node
  };
}

export async function searchBitableRecords(
  config: FeishuBitableConfig,
  token: string,
  limit = 0
): Promise<FeishuBitableRecord[]> {
  const records: FeishuBitableRecord[] = [];
  let pageToken = "";
  const pageSize = Math.max(1, Math.min(config.pageSize || 100, 500));

  do {
    const query = new URLSearchParams({ page_size: String(pageSize) });
    if (pageToken) {
      query.set("page_token", pageToken);
    }

    const body: Record<string, unknown> = {
      field_names: [...new Set(Object.values(config.fieldMap).filter(Boolean))]
    };
    if (config.viewId) {
      body.view_id = config.viewId;
    }

    const data = await requestFeishu<SearchRecordsData>(
      token,
      `/bitable/v1/apps/${encodePath(config.appToken)}/tables/${encodePath(config.tableId)}/records/search?${query.toString()}`,
      {
        method: "POST",
        body: JSON.stringify(body)
      }
    );

    for (const item of data.items || []) {
      records.push({
        recordId: item.record_id || "",
        fields: item.fields || {},
        raw: item
      });
      if (limit > 0 && records.length >= limit) {
        return records;
      }
    }
    pageToken = data.has_more ? data.page_token || "" : "";
  } while (pageToken);

  return records;
}

export async function listBitableRecords(
  appToken: string,
  tableId: string,
  token: string
): Promise<FeishuBitableRecord[]> {
  const records: FeishuBitableRecord[] = [];
  let pageToken = "";
  do {
    const query = new URLSearchParams({ page_size: "500" });
    if (pageToken) query.set("page_token", pageToken);
    const data = await requestFeishu<ListRecordsData>(
      token,
      `/bitable/v1/apps/${encodePath(appToken)}/tables/${encodePath(tableId)}/records?${query.toString()}`
    );
    for (const item of data.items || []) {
      records.push({ recordId: item.record_id || "", fields: item.fields || {}, raw: item });
    }
    pageToken = data.has_more ? data.page_token || "" : "";
  } while (pageToken);
  return records;
}

export async function createBitableField(input: {
  appToken: string;
  tableId: string;
  token: string;
  fieldName: string;
  type: number;
}): Promise<FeishuBitableField> {
  const data = await requestFeishu<{ field?: { field_id?: string; field_name?: string; type?: number } }>(
    input.token,
    `/bitable/v1/apps/${encodePath(input.appToken)}/tables/${encodePath(input.tableId)}/fields`,
    { method: "POST", body: JSON.stringify({ field_name: input.fieldName, type: input.type }) }
  );
  const field = data.field;
  if (!field?.field_id || field.field_name !== input.fieldName) {
    throw new Error(`Feishu field creation did not return the expected field: ${input.fieldName}.`);
  }
  return { fieldId: field.field_id, fieldName: field.field_name, type: field.type, raw: field };
}

export async function createBitableRecord(input: {
  appToken: string;
  tableId: string;
  token: string;
  fields: Record<string, unknown>;
}): Promise<FeishuBitableRecord> {
  const data = await requestFeishu<{ record?: { record_id?: string; fields?: Record<string, unknown> } }>(
    input.token,
    `/bitable/v1/apps/${encodePath(input.appToken)}/tables/${encodePath(input.tableId)}/records`,
    { method: "POST", body: JSON.stringify({ fields: input.fields }) }
  );
  const record = data.record;
  if (!record?.record_id) throw new Error("Feishu record creation did not return record_id.");
  return { recordId: record.record_id, fields: record.fields || {}, raw: record };
}

export async function updateBitableRecord(input: {
  appToken: string;
  tableId: string;
  recordId: string;
  token: string;
  fields: Record<string, unknown>;
}): Promise<void> {
  await requestFeishu<{ record?: unknown }>(
    input.token,
    `/bitable/v1/apps/${encodePath(input.appToken)}/tables/${encodePath(input.tableId)}/records/${encodePath(input.recordId)}`,
    { method: "PUT", body: JSON.stringify({ fields: input.fields }) }
  );
}

export async function deleteBitableRecord(input: {
  appToken: string;
  tableId: string;
  recordId: string;
  token: string;
}): Promise<void> {
  await requestFeishu<Record<string, never>>(
    input.token,
    `/bitable/v1/apps/${encodePath(input.appToken)}/tables/${encodePath(input.tableId)}/records/${encodePath(input.recordId)}`,
    { method: "DELETE" }
  );
}
