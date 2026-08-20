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
  if (n == null || isNaN(n)) return "0.00";
  const parts = Math.abs(n).toFixed(decimals).split(".");
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const sign = n < 0 ? "-" : "";
  return sign + parts.join(".");
}

export function formatUsd(n: number): string {
  return `$${formatNumber(n, 2)}`;
}

export function formatPercent(n: number): string {
  if (n == null || isNaN(n)) return "0.00%";
  const sign = n >= 0 ? "+" : "";
  return `${sign}${formatNumber(n, 2)}%`;
}

function formatAge(ageHour: number, ageStr?: string): string {
  // If API gives us a readable string like "3 hours", use it
  if (ageStr && ageStr.length > 1 && isNaN(Number(ageStr))) return ageStr;
  if (!ageHour || ageHour <= 0) return "just now";
  const mins = Math.round(ageHour * 60);
  if (mins < 1) return "just now";
  if (ageHour < 1) return `${mins}m`;
  if (ageHour < 24) return `${formatNumber(ageHour, 1)}h`;
  const days = Math.floor(ageHour / 24);
  const hours = Math.round(ageHour % 24);
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

export function rangeDot(inRange: boolean): string {
  return inRange ? "🟢" : "🔴";
}

export function rangeIndicator(inRange: boolean): string {
  return inRange ? `${rangeDot(true)} IN RANGE` : `${rangeDot(false)} OUT OF RANGE`;
}

function trendEmoji(n: number): string {
  return n >= 0 ? "📈" : "📉";
}

function safe(val: unknown, fallback = "N/A"): string {
  if (val == null || (typeof val === "number" && isNaN(val))) return fallback;
  return String(val);
}

// Renders rows as a tree list: all but the last get "├ ", the last gets "└ ".
export function formatTree(rows: string[]): string {
  return rows.map((r, i) => (i === rows.length - 1 ? "└ " : "├ ") + r).join("\n");
}

// -- Position formatting --

export function formatPosition(p: Position): string {
  // Build pair name: prefer "Token0/Token1", fallback to pairName
  const rawPair = p.pairName?.includes("/")
    ? p.pairName
    : (p.tokenName0 && p.tokenName1)
      ? `${p.tokenName0}/${p.tokenName1}`
      : p.pairName || "Unknown";

  const pair = escapeMarkdown(rawPair);
  const age = escapeMarkdown(formatAge(p.ageHour, p.age));
  const value = escapeMarkdown(formatUsd(p.currentValue ?? p.value ?? 0));
  const pnlPercent = p.pnl?.percent ?? 0;
  const pnlPct = escapeMarkdown(formatPercent(pnlPercent));
  const pnlVal = escapeMarkdown(formatUsd(p.pnl?.value ?? 0));
  const unclaimed = escapeMarkdown(formatUsd(p.uncollectedFee ?? p.unCollectedFee ?? 0));
  const dpr = escapeMarkdown(formatPercent(p.dpr ?? 0));
  const range = escapeMarkdown(rangeIndicator(p.inRange));
  const pool = escapeMarkdown(p.pool ? p.pool.slice(0, 8) + "..." : "N/A");
  const trend = trendEmoji(pnlPercent);

  // Header: pair name + strategy (skip strategy if empty)
  const header = p.strategyType
    ? `*${pair}* \\| ${escapeMarkdown(p.strategyType)}`
    : `*${pair}*`;

  const rows = [
    `🏊 Pool: \`${pool}\``,
    `⏱ Age: ${age}`,
    `💰 Value: ${value}`,
    `${trend} PnL: ${pnlPct} \\(${pnlVal}\\)`,
    `💵 Fees: ${unclaimed}`,
    `📊 DPR: ${dpr}`,
    `${range}`,
  ];

  // Only show price range if data exists
  if (p.priceRange?.length >= 2 && p.priceRange[0] !== 0 && p.priceRange[1] !== 0) {
    const priceLow = escapeMarkdown(formatNumber(p.priceRange[0], 6));
    const priceHigh = escapeMarkdown(formatNumber(p.priceRange[1], 6));
    rows.push(`📏 Range: ${priceLow} \\- ${priceHigh}`);
  }

  return [header, formatTree(rows)].join("\n");
}

export function formatPositions(positions: Position[]): string {
  if (!positions || positions.length === 0) {
    return escapeMarkdown("📭 No open positions.");
  }

  const header = `📊 *Open Positions \\(${escapeMarkdown(String(positions.length))}\\)*\n`;
  const body = positions.map((p, i) => {
    const idx = escapeMarkdown(String(i + 1));
    return `${idx}\\. ${formatPosition(p)}`;
  });

  return header + "\n" + body.join("\n\n");
}

// -- Overview formatting --

export function formatOverview(overview: Overview | null): string {
  if (!overview) return escapeMarkdown("📭 No overview data available.");

  const esc = escapeMarkdown;
  const safeUsd = (v: unknown) => esc(formatUsd(typeof v === "number" ? v : 0));
  const safePct = (v: unknown) => esc(formatPercent(typeof v === "number" ? v : 0));

  const totalFee = overview.total_fee;
  const totalPnl = overview.total_pnl;
  const winRate = overview.win_rate;

  // win_rate from API is a decimal (0.5454 = 54.55%), convert to percentage
  const winRatePct = typeof winRate?.ALL === "number" ? winRate.ALL * 100 : 0;

  const lines = [
    `📊 *Portfolio Overview*`,
    ``,
    `💰 *Flow*`,
    formatTree([
      `Inflow: ${safeUsd(overview.total_inflow)}`,
      `Outflow: ${safeUsd(overview.total_outflow)}`,
      `Fee: ${safeUsd(totalFee?.ALL ?? totalFee)}`,
    ]),
    ``,
    `📈 *PnL*`,
    formatTree([
      `All: ${safeUsd(totalPnl?.ALL ?? totalPnl)}`,
      `7D: ${safeUsd(totalPnl?.["7D"])}`,
      `1M: ${safeUsd(totalPnl?.["1M"])}`,
    ]),
    ``,
    `🎯 *Performance*`,
    formatTree([
      `APR: ${safePct(overview.apr)}`,
      `ROI: ${safePct(overview.roi)}`,
      `Win Rate: ${esc(formatPercent(winRatePct))}`,
    ]),
    ``,
    `📦 *Stats*`,
    formatTree([
      `Closed: ${esc(safe(overview.total_lp, "0"))}`,
      `Opening: ${esc(safe(overview.opening_lp, "0"))}`,
      `Pools: ${esc(safe(overview.total_pool, "0"))}`,
      `Avg Age: ${esc(formatAge(overview.avg_age_hour ?? 0))}`,
    ]),
  ];

  return lines.join("\n");
}

// -- Revenue formatting --

export function formatRevenue(entries: RevenueEntry[]): string {
  if (!entries || entries.length === 0) {
    return escapeMarkdown("📭 No revenue data available.");
  }

  const esc = escapeMarkdown;
  const header = `💵 *Revenue Summary*\n`;

  const rows = entries.map((e) => {
    const dot = (e.sum ?? 0) >= 0 ? "🟢" : "🔴";
    const date = esc(formatDate(e.close_day));
    const pnl = esc(formatUsd(e.sum ?? 0));
    const cumulative = esc(formatUsd(e.cumulative_pnl ?? 0));
    const pct = esc(formatPercent(e.pnl_percent ?? 0));
    return `${dot} ${date}: ${pnl} \\(${pct}\\) \\| Cum: ${cumulative}`;
  });

  return header + "\n" + rows.join("\n");
}

// -- Balance formatting --

export function formatBalance(balances: TokenBalance[]): string {
  if (!balances || balances.length === 0) {
    return escapeMarkdown("📭 No token balances found.");
  }

  const esc = escapeMarkdown;
  const header = `👛 *Wallet Balances*\n`;

  const total = balances.reduce((sum, b) => sum + (b.balanceInUsd ?? 0), 0);

  const rows = balances
    .filter((b) => (b.balanceInUsd ?? 0) > 0.01)
    .sort((a, b) => (b.balanceInUsd ?? 0) - (a.balanceInUsd ?? 0))
    .map((b) => {
      const symbol = esc(b.symbol || "???");
      const amount = esc(formatNumber(b.balance ?? 0, 4));
      const usd = esc(formatUsd(b.balanceInUsd ?? 0));
      return `• ${symbol}: ${amount} \\(${usd}\\)`;
    });

  const totalLine = `\n💰 *Total:* ${esc(formatUsd(total))}`;

  return header + "\n" + rows.join("\n") + totalLine;
}

// -- Pool formatting --

export function formatPoolInfo(pool: PoolInfo | null): string {
  if (!pool) return escapeMarkdown("📭 Pool not found.");

  const esc = escapeMarkdown;

  const tokenNames = pool.tokenInfo?.map((t) => t.symbol).join("/") ?? "Unknown";
  const fee = pool.feeInfo;

  const lines = [
    `🏊 *Pool: ${esc(tokenNames)}*`,
    ``,
    `🏷 Type: ${esc(pool.type || "N/A")}`,
  ];

  if (fee) {
    lines.push(
      ``,
      `💸 *Fees*`,
      formatTree([
        `Base: ${esc(formatPercent(fee.baseFeeRatePercentage ?? 0))}`,
        `Max: ${esc(formatPercent(fee.maxFeeRatePercentage ?? 0))}`,
        `Dynamic: ${esc(fee.dynamicFee ? "Yes" : "No")}`,
      ]),
    );
  }

  lines.push(
    ``,
    `💧 *Liquidity*`,
    formatTree([
      `Token X: ${esc(formatNumber(pool.amountX ?? 0, 4))}`,
      `Token Y: ${esc(formatNumber(pool.amountY ?? 0, 4))}`,
    ]),
  );

  return lines.join("\n");
}

// -- Discover pools formatting --

export function formatDiscoverPools(pools: DiscoverPool[]): string {
  if (!pools || pools.length === 0) {
    return escapeMarkdown("📭 No pools found.");
  }

  const esc = escapeMarkdown;
  const header = `🔍 *Top Pools by 24h Volume*\n`;

  const rows = pools.map((p, i) => {
    const idx = esc(String(i + 1));
    const pair = esc(`${p.token0_symbol || "?"}/${p.token1_symbol || "?"}`);
    const vol = esc(formatUsd(p.vol_24h ?? 0));
    const tvl = esc(formatUsd(p.tvl ?? 0));
    const binStep = esc(String(p.bin_step ?? "N/A"));

    return [
      `${idx}\\. *${pair}* \\| Bin Step: ${binStep}`,
      `   📊 Vol 24h: ${vol} \\| TVL: ${tvl}`,
      `   🏊 Pool: \`${esc(p.pool || "N/A")}\``,
    ].join("\n");
  });

  return header + "\n" + rows.join("\n\n");
}
