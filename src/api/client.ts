import axios, { AxiosInstance, AxiosError } from "axios";
import { config } from "../config";
import type {
  ApiResponse,
  PaginatedResponse,
  FlatPaginatedResponse,
  Position,
  Overview,
  RevenueEntry,
  PositionLog,
  TokenBalance,
  PoolInfo,
  DiscoverPool,
  Pagination,
  ZapOutQuote,
  ZapOutTxRequest,
  ZapOutTxResponse,
  ZapOutLandRequest,
  ZapOutLandResponse,
} from "./types";

function log(level: "info" | "warn" | "error", msg: string, meta?: Record<string, unknown>) {
  const ts = new Date().toISOString();
  const prefix = `[${ts}] [API]`;
  if (meta) {
    console[level](`${prefix} ${msg}`, meta);
  } else {
    console[level](`${prefix} ${msg}`);
  }
}

// API returns many numeric fields as strings. This normalizes them to actual numbers.
function normalizePosition(raw: Position): Position {
  const r = raw as unknown as Record<string, unknown>;
  // Cross-fill before defaulting to 0 -- a zeroed field would defeat the
  // `?? p.value` display fallback, since `??` doesn't fall through on 0.
  const resolvedValue = Number(r.currentValue ?? r.value) || 0;
  return {
    ...raw,
    currentValue: resolvedValue,
    value: resolvedValue,
    valueNative: Number(r.valueNative) || 0,
    ageHour: Number(r.ageHour) || 0,
    uncollectedFee: Number(r.uncollectedFee ?? r.unCollectedFee) || 0,
    unCollectedFee: Number(r.uncollectedFee ?? r.unCollectedFee) || 0,
    dpr: Number(r.dpr) || 0,
    dprNative: Number(r.dprNative) || 0,
    apr: Number(r.apr) || 0,
    inputValue: Number(r.inputValue) || 0,
    age: r.age ? String(r.age) : "",
  };
}

class LPAgentClient {
  private http: AxiosInstance;
  private requestTimestamps: number[] = [];
  private queue: Array<{
    resolve: (value: void) => void;
    reject: (reason: unknown) => void;
  }> = [];
  private draining = false;
  // Single-owner bot -- the alert-check cron and auto-update cron both poll
  // this on their own schedules and land on the same tick whenever their
  // intervals share a common multiple, firing two identical requests
  // milliseconds apart. Coalesce concurrent callers onto one in-flight call.
  private openPositionsInFlight: Promise<Position[]> | null = null;

  constructor() {
    this.http = axios.create({
      baseURL: config.lpAgent.baseUrl,
      headers: { "x-api-key": config.lpAgent.apiKey },
      timeout: 15_000,
    });

    // Request/response logging
    this.http.interceptors.request.use((req) => {
      log("info", `>> ${req.method?.toUpperCase()} ${req.url}`, {
        params: req.params,
      });
      return req;
    });

    this.http.interceptors.response.use(
      (res) => {
        log("info", `<< ${res.status} ${res.config.url}`);
        return res;
      },
      (err: AxiosError) => {
        const status = err.response?.status ?? "NETWORK";
        const body = err.response?.data;
        log("error", `<< ${status} ${err.config?.url}`, {
          message: err.message,
          body: JSON.stringify(body, null, 2)?.slice(0, 500),
        });
        throw err;
      },
    );
  }

  // --- Rate limiter ---

  private async waitForSlot(): Promise<void> {
    const limit = config.lpAgent.rateLimit;
    const window = 60_000;
    const now = Date.now();

    this.requestTimestamps = this.requestTimestamps.filter(
      (t) => now - t < window,
    );

    if (this.requestTimestamps.length < limit) {
      this.requestTimestamps.push(Date.now());
      return;
    }

    const oldest = this.requestTimestamps[0];
    const waitMs = window - (now - oldest) + 50;
    log("warn", `Rate limit hit, queuing request (wait ${waitMs}ms)`);

    await new Promise<void>((resolve, reject) => {
      this.queue.push({ resolve, reject });
      if (!this.draining) {
        this.drainQueue(waitMs);
      }
    });
  }

  private drainQueue(initialWaitMs: number): void {
    this.draining = true;

    setTimeout(() => {
      const next = this.queue.shift();
      if (next) {
        const now = Date.now();
        this.requestTimestamps = this.requestTimestamps.filter(
          (t) => now - t < 60_000,
        );
        this.requestTimestamps.push(now);
        next.resolve();
      }

      if (this.queue.length > 0) {
        const now = Date.now();
        this.requestTimestamps = this.requestTimestamps.filter(
          (t) => now - t < 60_000,
        );
        const oldest = this.requestTimestamps[0];
        const waitMs = oldest ? 60_000 - (now - oldest) + 50 : 0;
        this.drainQueue(Math.max(waitMs, 100));
      } else {
        this.draining = false;
      }
    }, initialWaitMs);
  }

  // --- Retry with exponential backoff ---

  private async withRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
    const maxRetries = 3;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        return await fn();
      } catch (err: unknown) {
        const axiosErr = err as AxiosError;
        const status = axiosErr?.response?.status;
        const isRetryable = status === 429 || (status !== undefined && status >= 500 && status < 600);
        if (!isRetryable || attempt === maxRetries) throw err;
        const delay = Math.pow(2, attempt) * 1000;
        log("warn", `${label} failed (${status}), retry ${attempt}/${maxRetries} in ${delay}ms`);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
    throw new Error("Unreachable");
  }

  // --- API methods ---

  async getOpenPositions(owner: string): Promise<Position[]> {
    if (this.openPositionsInFlight) return this.openPositionsInFlight;

    this.openPositionsInFlight = (async () => {
      await this.waitForSlot();
      const { data } = await this.withRetry(
        () => this.http.get<ApiResponse<Position[]>>("/lp-positions/opening", { params: { owner } }),
        "getOpenPositions",
      );
      return (data.data ?? []).map(normalizePosition);
    })();

    try {
      return await this.openPositionsInFlight;
    } finally {
      this.openPositionsInFlight = null;
    }
  }

  async getHistoricalPositions(
    owner: string,
    page = 1,
    limit = 10,
  ): Promise<{ data: Position[]; pagination: Pagination }> {
    await this.waitForSlot();
    const { data } = await this.withRetry(
      () => this.http.get<PaginatedResponse<Position>>("/lp-positions/historical", { params: { owner, page, limit } }),
      "getHistoricalPositions",
    );
    const inner = data.data;
    return {
      data: (inner?.data ?? []).map(normalizePosition),
      pagination: inner?.pagination ?? {
        currentPage: 1,
        totalPages: 0,
        totalCount: 0,
        pageSize: limit,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    };
  }

  async getOverview(owner: string, protocol?: string): Promise<Overview | null> {
    await this.waitForSlot();
    const { data } = await this.withRetry(
      () => this.http.get<ApiResponse<Overview[]>>("/lp-positions/overview", { params: { owner, protocol } }),
      "getOverview",
    );
    // API returns an array, take the first element
    const arr = data.data;
    if (Array.isArray(arr)) return arr[0] ?? null;
    return (arr as unknown as Overview) ?? null;
  }

  async getRevenue(
    owner: string,
    period?: "day" | "week" | "month",
    range?: "7D" | "1M",
  ): Promise<RevenueEntry[]> {
    await this.waitForSlot();
    const { data } = await this.withRetry(
      () => this.http.get<ApiResponse<RevenueEntry[]>>(`/lp-positions/revenue/${owner}`, { params: { period, range } }),
      "getRevenue",
    );
    return data.data ?? [];
  }

  async getLogs(position?: string, owner?: string): Promise<PositionLog[]> {
    await this.waitForSlot();
    const { data } = await this.withRetry(
      () => this.http.get<ApiResponse<PositionLog[]>>("/lp-positions/logs", { params: { position, owner } }),
      "getLogs",
    );
    return data.data ?? [];
  }

  async getTokenBalances(owner: string): Promise<TokenBalance[]> {
    await this.waitForSlot();
    const { data } = await this.withRetry(
      () => this.http.get<ApiResponse<TokenBalance[]>>("/token/balance", { params: { owner } }),
      "getTokenBalances",
    );
    return data.data ?? [];
  }

  async getPoolInfo(poolId: string): Promise<PoolInfo | null> {
    await this.waitForSlot();
    const { data } = await this.withRetry(
      () => this.http.get<ApiResponse<PoolInfo>>(`/pools/${poolId}/info`),
      "getPoolInfo",
    );
    return data.data ?? null;
  }

  async discoverPools(params?: {
    sortBy?: string;
    pageSize?: number;
    search?: string;
    min_24h_vol?: number;
  }): Promise<{ data: DiscoverPool[]; pagination: Pagination }> {
    await this.waitForSlot();
    const { data } = await this.withRetry(
      () => this.http.get<FlatPaginatedResponse<DiscoverPool>>("/pools/discover", { params }),
      "discoverPools",
    );
    return {
      data: data.data ?? [],
      pagination: data.pagination ?? {
        currentPage: 1,
        totalPages: 0,
        totalCount: 0,
        pageSize: params?.pageSize ?? 10,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    };
  }

  // --- Zap-Out methods ---

  async getZapOutQuote(positionId: string, bps: number): Promise<ZapOutQuote> {
    await this.waitForSlot();
    const { data } = await this.withRetry(
      () => this.http.post<ApiResponse<ZapOutQuote>>("/position/decrease-quotes", { id: positionId, bps }),
      "getZapOutQuote",
    );
    return data.data ?? {};
  }

  async generateZapOutTx(params: ZapOutTxRequest): Promise<ZapOutTxResponse> {
    await this.waitForSlot();
    const { data } = await this.withRetry(
      () => this.http.post<ApiResponse<ZapOutTxResponse>>("/position/decrease-tx", params),
      "generateZapOutTx",
    );
    return data.data;
  }

  async submitZapOut(params: ZapOutLandRequest): Promise<ZapOutLandResponse> {
    await this.waitForSlot();
    const { data } = await this.withRetry(
      () => this.http.post<ApiResponse<ZapOutLandResponse>>("/position/landing-decrease-tx", params),
      "submitZapOut",
    );
    return data.data;
  }
}

export const lpAgentClient = new LPAgentClient();
