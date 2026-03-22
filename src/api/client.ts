import axios, { AxiosInstance } from "axios";
import { config } from "../config";
import type {
  ApiResponse,
  PaginatedResponse,
  Position,
  Overview,
  RevenueEntry,
  PositionLog,
  TokenBalance,
  PoolInfo,
  DiscoverPool,
  Pagination,
} from "./types";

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
  }

  // --- Rate limiter ---

  private async waitForSlot(): Promise<void> {
    const limit = config.lpAgent.rateLimit;
    const window = 60_000; // 1 minute in ms
    const now = Date.now();

    // Drop timestamps older than the window
    this.requestTimestamps = this.requestTimestamps.filter(
      (t) => now - t < window,
    );

    if (this.requestTimestamps.length < limit) {
      this.requestTimestamps.push(Date.now());
      return;
    }

    // Wait until the oldest request in the window expires
    const oldest = this.requestTimestamps[0];
    const waitMs = window - (now - oldest) + 50; // +50ms buffer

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
        // Clean up old timestamps and record new one
        const now = Date.now();
        this.requestTimestamps = this.requestTimestamps.filter(
          (t) => now - t < 60_000,
        );
        this.requestTimestamps.push(now);
        next.resolve();
      }

      if (this.queue.length > 0) {
        // Schedule next drain — recalculate wait from oldest timestamp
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
    return data.data;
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
    return data.data;
  }

  async getOverview(owner: string, protocol?: string): Promise<Overview> {
    await this.waitForSlot();
    const { data } = await this.http.get<ApiResponse<Overview>>(
      "/lp-positions/overview",
      { params: { owner, protocol } },
    );
    return data.data;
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
    return data.data;
  }

  async getLogs(position?: string, owner?: string): Promise<PositionLog[]> {
    await this.waitForSlot();
    const { data } = await this.http.get<ApiResponse<PositionLog[]>>(
      "/lp-positions/logs",
      { params: { position, owner } },
    );
    return data.data;
  }

  async getTokenBalances(owner: string): Promise<TokenBalance[]> {
    await this.waitForSlot();
    const { data } = await this.http.get<ApiResponse<TokenBalance[]>>(
      "/token/balance",
      { params: { owner } },
    );
    return data.data;
  }

  async getPoolInfo(poolId: string): Promise<PoolInfo> {
    await this.waitForSlot();
    const { data } = await this.http.get<ApiResponse<PoolInfo>>(
      `/pools/${poolId}/info`,
    );
    return data.data;
  }

  async discoverPools(params?: {
    sortBy?: string;
    pageSize?: number;
    search?: string;
    min_24h_vol?: number;
  }): Promise<{ data: DiscoverPool[]; pagination: Pagination }> {
    await this.waitForSlot();
    const { data } = await this.http.get<PaginatedResponse<DiscoverPool>>(
      "/pools/discover",
      { params },
    );
    return data.data;
  }
}

export const lpAgentClient = new LPAgentClient();
