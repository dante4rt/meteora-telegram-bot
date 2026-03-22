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

class LPAgentClient {
  private http: AxiosInstance;
  private requestTimestamps: number[] = [];
  private queue: Array<{
    resolve: (value: void) => void;
    reject: (reason: unknown) => void;
  }> = [];
  private draining = false;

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

  // --- API methods ---

  async getOpenPositions(owner: string): Promise<Position[]> {
    await this.waitForSlot();
    const { data } = await this.http.get<ApiResponse<Position[]>>(
      "/lp-positions/opening",
      { params: { owner } },
    );
    return data.data ?? [];
  }

  async getHistoricalPositions(
    owner: string,
    page = 1,
    limit = 10,
  ): Promise<{ data: Position[]; pagination: Pagination }> {
    await this.waitForSlot();
    const { data } = await this.http.get<PaginatedResponse<Position>>(
      "/lp-positions/historical",
      { params: { owner, page, limit } },
    );
    const inner = data.data;
    return {
      data: inner?.data ?? [],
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
    const { data } = await this.http.get<ApiResponse<Overview[]>>(
      "/lp-positions/overview",
      { params: { owner, protocol } },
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
    const { data } = await this.http.get<ApiResponse<RevenueEntry[]>>(
      `/lp-positions/revenue/${owner}`,
      { params: { period, range } },
    );
    return data.data ?? [];
  }

  async getLogs(position?: string, owner?: string): Promise<PositionLog[]> {
    await this.waitForSlot();
    const { data } = await this.http.get<ApiResponse<PositionLog[]>>(
      "/lp-positions/logs",
      { params: { position, owner } },
    );
    return data.data ?? [];
  }

  async getTokenBalances(owner: string): Promise<TokenBalance[]> {
    await this.waitForSlot();
    const { data } = await this.http.get<ApiResponse<TokenBalance[]>>(
      "/token/balance",
      { params: { owner } },
    );
    return data.data ?? [];
  }

  async getPoolInfo(poolId: string): Promise<PoolInfo | null> {
    await this.waitForSlot();
    const { data } = await this.http.get<ApiResponse<PoolInfo>>(
      `/pools/${poolId}/info`,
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
    const { data } = await this.http.get<FlatPaginatedResponse<DiscoverPool>>(
      "/pools/discover",
      { params },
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
    const { data } = await this.http.post<ApiResponse<ZapOutQuote>>(
      "/position/decrease-quotes",
      { id: positionId, bps },
    );
    return data.data ?? {};
  }

  async generateZapOutTx(params: ZapOutTxRequest): Promise<ZapOutTxResponse> {
    await this.waitForSlot();
    const { data } = await this.http.post<ApiResponse<ZapOutTxResponse>>(
      "/position/decrease-tx",
      params,
    );
    log("info", "decrease-tx raw response keys:", {
      dataKeys: data.data ? Object.keys(data.data) : "null",
    });
    return data.data;
  }

  async submitZapOut(params: ZapOutLandRequest): Promise<ZapOutLandResponse> {
    await this.waitForSlot();
    log("info", "landing-decrease-tx request body:", {
      keys: Object.keys(params),
      closeTxsCount: params.closeTxsWithJito?.length ?? 0,
      swapTxsCount: params.swapTxsWithJito?.length ?? 0,
      lastValidBlockHeight: params.lastValidBlockHeight,
    });
    const { data } = await this.http.post<ApiResponse<ZapOutLandResponse>>(
      "/position/landing-decrease-tx",
      params,
    );
    return data.data;
  }
}

export const lpAgentClient = new LPAgentClient();
