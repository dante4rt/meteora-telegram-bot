// -- Position types --

export interface TokenInfo {
  id: string;
  name: string;
  symbol: string;
  icon: string;
  decimals: number;
}

export interface PnlInfo {
  value: number;
  percent: number;
  valueNative: number;
  percentNative: number;
}

export interface Position {
  id: string;
  tokenId: string;
  position: string;
  pairName: string;
  strategyType: string;
  status: string;
  currentValue: number;
  inputValue: number;
  value: number;
  valueNative: number;
  pnl: PnlInfo;
  upnl: number;
  dpr: number;
  dprNative: number;
  apr: number;
  collectedFee: number;
  collectedFeeNative: number;
  uncollectedFee: number;
  unCollectedFee: number;
  unCollectedFeeNative: number;
  inRange: boolean;
  age: string;
  ageHour: number;
  pool: string;
  protocol: string;
  token0: string;
  token1: string;
  tokenName0: string;
  tokenName1: string;
  logo0: string;
  logo1: string;
  decimal0: number;
  decimal1: number;
  price0: number;
  price1: number;
  priceRange: number[];
  range: number[];
  tickLower: number;
  tickUpper: number;
  createdAt: string;
  updatedAt: string;
  current: {
    amount0: number;
    amount1: number;
    amount0Adjusted: number;
    amount1Adjusted: number;
  };
  owner: string;
}

// -- Overview types --

export interface KeyedMetric {
  ALL: number;
  "7D": number;
  "1M": number;
  "3M": number;
  "1Y": number;
  YTD: number;
}

export interface Overview {
  owner: string;
  chain: string;
  protocol: string;
  total_inflow: number;
  total_outflow: number;
  total_fee: KeyedMetric;
  total_pnl: KeyedMetric;
  total_fee_native: KeyedMetric;
  total_pnl_native: KeyedMetric;
  avg_age_hour: number;
  total_lp: number;
  win_lp: number;
  closed_lp: KeyedMetric;
  opening_lp: number;
  total_pool: number;
  win_rate: KeyedMetric;
  win_rate_native: KeyedMetric;
  fee_percent: number;
  fee_percent_native: number;
  apr: number;
  roi: number;
  first_activity: string;
  last_activity: string;
  avg_monthly_pnl: number;
  avg_monthly_pnl_native: number;
  updated_at: string;
}

// -- Revenue types --

export interface RevenueEntry {
  close_day: string;
  sum: number;
  sum_native: number;
  total_invested: number;
  total_invested_native: number;
  cumulative_pnl: number;
  cumulative_pnl_native: number;
  pnl_percent: number;
  pnl_percent_native: number;
}

// -- Token Balance types --

export interface TokenBalance {
  tokenAddress: string;
  balance: number;
  rawBalance: string;
  symbol: string;
  decimals: number;
  logo: string;
  balanceInUsd: number;
  price: number;
}

// -- Pool types --

export interface PoolInfo {
  type: string;
  tokenInfo: TokenInfo[];
  poolStats: Record<string, unknown>;
  feeInfo: {
    baseFeeRatePercentage: number;
    maxFeeRatePercentage: number;
    protocolFeePercentage: number;
    dynamicFee: boolean;
  };
  amountX: number;
  amountY: number;
}

export interface DiscoverPool {
  pool: string;
  tvl: number;
  fee: number;
  protocol: string;
  chain: string;
  token0: string;
  token1: string;
  vol_24h: number;
  vol_1h: number;
  base_price: number;
  quote_price: number;
  mcap: number;
  usd_price: number;
  bin_step: number;
  organic_score: number;
  token0_symbol: string;
  token0_name: string;
  token1_symbol: string;
  token1_name: string;
  created_at: string;
}

export interface Pagination {
  currentPage: number;
  totalPages: number;
  totalCount: number;
  pageSize: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

// -- Log types --

export interface PositionLog {
  owner: string;
  action: string;
  amount0: number;
  amount1: number;
  decimal0: number;
  decimal1: number;
  price0: number;
  price1: number;
  timestamp: string;
  nativePrice: number;
  strategyType: string;
}

// -- API response wrappers --

export interface ApiResponse<T> {
  status: string;
  data: T;
  count?: number;
}

export interface PaginatedResponse<T> {
  status: string;
  data: {
    data: T[];
    pagination: Pagination;
  };
}

// Discover endpoint returns flat { status, data[], pagination } instead of nested
export interface FlatPaginatedResponse<T> {
  status: string;
  data: T[];
  pagination: Pagination;
}

// -- Zap-Out types --

export interface ZapOutQuote {
  [key: string]: unknown; // Quote data varies by output token combination
}

export interface ZapOutTxRequest {
  position_id: string;
  bps: number;
  owner: string;
  slippage_bps: number;
  output: "allToken0" | "allToken1" | "both" | "allBaseToken";
  provider?: "OKX" | "JUPITER_ULTRA";
  type?: "meteora" | "meteora_damm_v2";
}

export interface ZapOutTxResponse {
  lastValidBlockHeight: number;
  closeTxs: string[];
  swapTxs: string[];
  closeTxsWithJito: string[];
  swapTxsWithJito: string[];
}

export interface ZapOutLandRequest {
  lastValidBlockHeight: number;
  closeTxsWithJito: string[];
  swapTxsWithJito?: string[];
}

export interface ZapOutLandResponse {
  method: string;
  signature: string;
}

// -- Claim Fee types --

export interface ClaimFeeTxRequest {
  position_id: string;
  owner: string;
  slippage_bps: number;
  swapToNative?: boolean;
  provider?: "OKX" | "JUPITER_ULTRA";
  type?: "meteora" | "meteora_damm_v2";
}

export interface ClaimFeeTxResponse {
  lastValidBlockHeight: number;
  claimTxsWithJito: string[];
  swapTxsWithJito: string[];
}

export interface ClaimFeeLandRequest {
  lastValidBlockHeight: number;
  claimTxsWithJito: string[];
  swapTxsWithJito?: string[];
}

export interface ClaimFeeLandResponse {
  method: string;
  signature: string;
}
