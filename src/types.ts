export interface Env {
  RAPIDAPI_PROXY_SECRET?: string;
  ALLOW_UNAUTHENTICATED_DEV?: string;
}

export type FetcherFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface AppOptions {
  /** Injectable fetch implementation for deterministic unit/integration tests. */
  fetcher?: FetcherFn;
  /** Override max request body size in bytes (defaults to 2 MiB). */
  maxRequestBodyBytes?: number;
  /** Override max fetched response body size in bytes (defaults to 2 MiB). */
  maxResponseBodyBytes?: number;
}

export interface AppVariables {
  requestId: string;
  startTimeMs: number;
  rawBodyText?: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: AppVariables;
};

export interface ApiSuccessMeta {
  requestId: string;
  durationMs: number;
}

export interface ApiSuccessResponse<T> {
  ok: true;
  data: T;
  meta: ApiSuccessMeta;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

export interface ApiErrorResponse {
  ok: false;
  error: ApiErrorBody;
  requestId: string;
}

export const SERVICE_NAME = "url-markdown-rag-api";
export const SERVICE_VERSION = "1.0.0";
export const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
export const DEFAULT_FETCH_TIMEOUT_MS = 8000;
export const MAX_FETCH_TIMEOUT_MS = 15000;
export const MAX_REDIRECT_HOPS = 5;
