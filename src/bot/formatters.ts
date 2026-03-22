import type {
  Position,
  Overview,
  RevenueEntry,
  TokenBalance,
  PoolInfo,
  DiscoverPool,
} from "../api/types";

const MD_SPECIAL = /[_*[\]()~`>#\+\-=|{}.!]/g;

export function escapeMarkdown(text: string): string {
  return String(text).replace(MD_SPECIAL, "\\$&");
}

export function formatNumber(n: number, decimals = 2): string {
  const parts = Math.abs(n).toFixed(decimals).split(".");
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const sign = n < 0 ? "-" : "";
  return sign + parts.join(".");
}

export function formatUsd(n: number): string {
  return `$${formatNumber(n, 2)}`;
}

export function formatPercent(n: number): string {
  const sign = n >= 0 ? "+" : "";
  return `${sign}${formatNumber(n, 2)}%`;
}

// -- Position formatting --

function rangeIndicator(inRange: boolean): string {
  return inRange ? "[IN RANGE]" : "[OUT OF RANGE]";
}

export function formatPosition(p: Position): string {
  const pair = escapeMarkdown(p.pairName);
  const strategy = escapeMarkdown(p.strategyType);
  const age = escapeMarkdown(p.age);
  const value = escapeMarkdown(formatUsd(p.currentValue));
  const pnlPct = escapeMarkdown(formatPercent(p.pnl.percent));
  const pnlVal = escapeMarkdown(formatUsd(p.pnl.value));
  const unclaimed = escapeMarkdown(formatUsd(p.uncollectedFee));
  const dpr = escapeMarkdown(formatPercent(p.dpr));
  const range = escapeMarkdown(rangeIndicator(p.inRange));

  const priceLow =
    p.priceRange.length >= 1
      ? escapeMarkdown(formatNumber(p.priceRange[0], 6))
      : escapeMarkdown("N/A");
  const priceHigh =
    p.priceRange.length >= 2
      ? escapeMarkdown(formatNumber(p.priceRange[1], 6))
      : escapeMarkdown("N/A");

  const lines = [
    `*${pair}* \\| ${strategy}`,
    `Age: ${age}`,
    `Value: ${value}`,
    `PnL: ${pnlPct} \\(${pnlVal}\\)`,
    `Unclaimed Fees: ${unclaimed}`,
    `DPR: ${dpr}`,
    `Status: ${range}`,
    `Price Range: ${priceLow} \\- ${priceHigh}`,
  ];

  return lines.join("\n");
}

export function formatPositions(positions: Position[]): string {
  if (positions.length === 0) {
    return escapeMarkdown("No open positions.");
  }

  const header = `*Open Positions \\(${escapeMarkdown(String(positions.length))}\\)*\n`;
  const body = positions.map((p, i) => {
    const idx = escapeMarkdown(String(i + 1));
    return `${idx}\\. ${formatPosition(p)}`;
  });

  return header + "\n" + body.join("\n\n");
}

// -- Overview formatting --

export function formatOverview(overview: Overview): string {
  const esc = escapeMarkdown;

  const lines = [
    `*Portfolio Overview*`,
    ``,
    `Total Inflow: ${esc(formatUsd(overview.total_inflow))}`,
    `Total Outflow: ${esc(formatUsd(overview.total_outflow))}`,
    `Total Fee \\(ALL\\): ${esc(formatUsd(overview.total_fee.ALL))}`,
    `Total PnL \\(ALL\\): ${esc(formatUsd(overview.total_pnl.ALL))}`,
    `Total PnL \\(7D\\): ${esc(formatUsd(overview.total_pnl["7D"]))}`,
    `Total PnL \\(1M\\): ${esc(formatUsd(overview.total_pnl["1M"]))}`,
    ``,
    `APR: ${esc(formatPercent(overview.apr))}`,
    `ROI: ${esc(formatPercent(overview.roi))}`,
    `Win Rate \\(ALL\\): ${esc(formatPercent(overview.win_rate.ALL))}`,
    ``,
    `Opening LPs: ${esc(String(overview.opening_lp))}`,
    `Closed LPs \\(ALL\\): ${esc(String(overview.closed_lp.ALL))}`,
    `Total Pools: ${esc(String(overview.total_pool))}`,
    `Avg Age: ${esc(formatNumber(overview.avg_age_hour, 1))}h`,
  ];

  return lines.join("\n");
}

// -- Revenue formatting --

export function formatRevenue(entries: RevenueEntry[]): string {
  if (entries.length === 0) {
    return escapeMarkdown("No revenue data available.");
  }

  const esc = escapeMarkdown;
  const header = `*Revenue Summary*\n`;

  const rows = entries.map((e) => {
    const date = esc(e.close_day);
    const pnl = esc(formatUsd(e.sum));
    const cumulative = esc(formatUsd(e.cumulative_pnl));
    const pct = esc(formatPercent(e.pnl_percent));
    return `${date}: ${pnl} \\(${pct}\\) \\| Cumulative: ${cumulative}`;
  });

  return header + "\n" + rows.join("\n");
}

// -- Balance formatting --

export function formatBalance(balances: TokenBalance[]): string {
  if (balances.length === 0) {
    return escapeMarkdown("No token balances found.");
  }

  const esc = escapeMarkdown;
  const header = `*Wallet Balances*\n`;

  const total = balances.reduce((sum, b) => sum + b.balanceInUsd, 0);

  const rows = balances
    .filter((b) => b.balanceInUsd > 0.01)
    .sort((a, b) => b.balanceInUsd - a.balanceInUsd)
    .map((b) => {
      const symbol = esc(b.symbol);
      const amount = esc(formatNumber(b.balance, 4));
      const usd = esc(formatUsd(b.balanceInUsd));
      return `${symbol}: ${amount} \\(${usd}\\)`;
    });

  const totalLine = `\n*Total:* ${esc(formatUsd(total))}`;

  return header + "\n" + rows.join("\n") + totalLine;
}

// -- Pool formatting --

export function formatPoolInfo(pool: PoolInfo): string {
  const esc = escapeMarkdown;

  const tokenNames = pool.tokenInfo.map((t) => t.symbol).join("/");
  const fee = pool.feeInfo;

  const lines = [
    `*Pool: ${esc(tokenNames)}*`,
    ``,
    `Type: ${esc(pool.type)}`,
    `Base Fee: ${esc(formatPercent(fee.baseFeeRatePercentage))}`,
    `Max Fee: ${esc(formatPercent(fee.maxFeeRatePercentage))}`,
    `Protocol Fee: ${esc(formatPercent(fee.protocolFeePercentage))}`,
    `Dynamic Fee: ${esc(fee.dynamicFee ? "Yes" : "No")}`,
    ``,
    `Liquidity X: ${esc(formatNumber(pool.amountX, 4))}`,
    `Liquidity Y: ${esc(formatNumber(pool.amountY, 4))}`,
  ];

  return lines.join("\n");
}

// -- Discover pools formatting --

export function formatDiscoverPools(pools: DiscoverPool[]): string {
  if (pools.length === 0) {
    return escapeMarkdown("No pools found.");
  }

  const esc = escapeMarkdown;
  const header = `*Top Pools by 24h Volume*\n`;

  const rows = pools.map((p, i) => {
    const idx = esc(String(i + 1));
    const pair = esc(`${p.token0_symbol}/${p.token1_symbol}`);
    const vol = esc(formatUsd(p.vol_24h));
    const tvl = esc(formatUsd(p.tvl));
    const binStep = esc(String(p.bin_step));

    return [
      `${idx}\\. *${pair}* \\| Bin Step: ${binStep}`,
      `   Vol 24h: ${vol} \\| TVL: ${tvl}`,
      `   Pool: \`${esc(p.pool)}\``,
    ].join("\n");
  });

  return header + "\n" + rows.join("\n\n");
}
