import { Context } from "grammy";
import { InlineKeyboard } from "grammy";
import axios from "axios";
import { lpAgentClient, type RateLimitReservation } from "../../api/client";
import { config } from "../../config";
import { signTransactions } from "../../api/signer";
import { escapeMarkdown, formatUsd, formatPercent } from "../formatters";
import { Position } from "../../api/types";

// In-memory store for pending close operations (single-user, so a simple map works)
const pendingCloses = new Map<string, {
  position: Position;
  step: "select" | "confirm";
  confirmedAt?: number;
}>();
const closingPositionIds = new Set<string>();

const CONFIRM_TTL_MS = 2 * 60_000;

// Shared by /close and the auto-update broadcast -- registers each position for the
// close_select/close_confirm callback flow and returns one button per position.
export function buildCloseKeyboard(positions: Position[]): InlineKeyboard {
  // Prune positions no longer open -- otherwise a stale broadcast button proceeds
  // to a live quote call for a position that's already closed.
  const activeIds = new Set(positions.map((p) => p.id));
  for (const id of pendingCloses.keys()) {
    if (!activeIds.has(id)) pendingCloses.delete(id);
  }

  const keyboard = new InlineKeyboard();
  for (const p of positions) {
    if (closingPositionIds.has(p.id)) continue;

    const pair = p.pairName?.includes("/")
      ? p.pairName
      : (p.tokenName0 && p.tokenName1)
        ? `${p.tokenName0}/${p.tokenName1}`
        : p.pairName || "Unknown";

    const value = formatUsd(p.currentValue ?? p.value ?? 0);
    const pnl = formatPercent(p.pnl?.percent ?? 0);
    const label = `${pair} | ${value} | ${pnl}`;

    // Preserve an in-progress confirm step (and its TTL timestamp) -- this runs
    // on every auto-update tick too, and would otherwise clobber a user
    // mid-confirm back to "select", or drop confirmedAt and defeat the TTL.
    const existing = pendingCloses.get(p.id);
    pendingCloses.set(p.id, {
      position: p,
      step: existing?.step ?? "select",
      confirmedAt: existing?.confirmedAt,
    });

    keyboard.text(label, `close_select:${p.id}`).row();
  }
  return keyboard;
}

// Below this, gas + swap fees on the claim would likely exceed the fees recovered,
// and it isn't worth spending 2 of the 5 rate-limit slots (see MIN_FEE_USD in
// LP Agent's own compound-fee tutorial, which uses the same $1 default).
const MIN_FEE_CLAIM_USD = 1;
const ATOMIC_TX_SLOT_BUDGET = 2;

export function tryBeginPositionClose(positionId: string): boolean {
  if (closingPositionIds.has(positionId)) return false;
  closingPositionIds.add(positionId);
  pendingCloses.delete(positionId);
  return true;
}

export function finishPositionClose(positionId: string): void {
  closingPositionIds.delete(positionId);
}

export function isAmbiguousSubmissionError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return true;
  const status = error.response?.status;
  return status === undefined || status >= 500;
}

export type FeeClaimResult =
  | { outcome: "skipped" }
  | { outcome: "claimed"; signature: string }
  | { outcome: "failed" };

// decrease-tx only swaps withdrawn liquidity, never accrued fees -- this claims
// and swaps fees to SOL first. Best effort: a failure here is logged and does
// not block the position close itself (also covers "0 fees to claim" as an error).
export async function claimAndSwapFees(positionId: string, uncollectedFeeUsd: number): Promise<FeeClaimResult> {
  if (uncollectedFeeUsd < MIN_FEE_CLAIM_USD) return { outcome: "skipped" };

  let reservation: RateLimitReservation | undefined;
  try {
    reservation = await lpAgentClient.reserveSlots(ATOMIC_TX_SLOT_BUDGET);
    const claimTx = await lpAgentClient.generateClaimFeeTx({
      position_id: positionId,
      owner: config.wallet,
      slippage_bps: 500,
      swapToNative: true,
      provider: "JUPITER_ULTRA",
    }, reservation);

    if (!claimTx.claimTxsWithJito?.length) return { outcome: "skipped" };

    const signedClaimTxs = signTransactions(claimTx.claimTxsWithJito);
    const signedSwapTxs = claimTx.swapTxsWithJito?.length
      ? signTransactions(claimTx.swapTxsWithJito)
      : undefined;

    const result = await lpAgentClient.submitClaimFee({
      lastValidBlockHeight: claimTx.lastValidBlockHeight,
      claimTxsWithJito: signedClaimTxs,
      swapTxsWithJito: signedSwapTxs,
    }, reservation);

    console.info(`[CMD] Fees claimed for ${positionId}. Signature: ${result.signature}`);
    return { outcome: "claimed", signature: result.signature };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    console.error(`[CMD] Fee claim failed for ${positionId}, proceeding with close:`, msg);
    return { outcome: "failed" };
  } finally {
    if (reservation) lpAgentClient.releaseSlots(reservation);
  }
}

// Plain-text note appended to error replies (no parse_mode, so no escaping needed --
// Telegram auto-linkifies bare URLs) when fees already landed before a later step failed.
function feeClaimNote(result: FeeClaimResult): string {
  if (result.outcome === "claimed") {
    return `\n\n💵 Fees were already claimed and swapped: https://solscan.io/tx/${result.signature}`;
  }
  if (result.outcome === "failed") {
    return `\n\n⚠️ Fee claim also failed -- check wallet for unswapped tokens.`;
  }
  return "";
}

export async function handleClose(ctx: Context): Promise<void> {
  try {
    if (!config.solanaPrivateKey) {
      await ctx.reply("SOLANA_PRIVATE_KEY not set in .env. Required for closing positions.");
      return;
    }

    console.info("[CMD] /close requested");
    const positions = await lpAgentClient.getOpenPositions(config.wallet);

    if (positions.length === 0) {
      await ctx.reply("📭 No open positions to close.");
      return;
    }

    const keyboard = buildCloseKeyboard(positions);
    keyboard.text("❌ Cancel", "close_cancel").row();

    await ctx.reply("👉 Select a position to close:", {
      reply_markup: keyboard,
    });

    console.info(`[CMD] /close showing ${positions.length} position(s)`);
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[CMD] /close failed:", errMsg);
    await ctx.reply(`⚠️ Failed to fetch positions: ${errMsg}`);
  }
}

export async function handleCloseCallback(ctx: Context): Promise<void> {
  const data = ctx.callbackQuery?.data;
  if (!data) return;
  let activeClosePositionId: string | undefined;
  let closeSubmissionStarted = false;

  try {
    await ctx.answerCallbackQuery();

    // Cancel
    if (data === "close_cancel") {
      pendingCloses.clear();
      await ctx.editMessageText("❌ Close cancelled.");
      return;
    }

    // Position selected → show quote and confirm
    if (data.startsWith("close_select:")) {
      const positionId = data.replace("close_select:", "");
      const pending = pendingCloses.get(positionId);

      if (!pending) {
        await ctx.editMessageText("⚠️ Position not found. Try /close again.");
        return;
      }

      const p = pending.position;
      const pair = p.pairName?.includes("/")
        ? p.pairName
        : (p.tokenName0 && p.tokenName1)
          ? `${p.tokenName0}/${p.tokenName1}`
          : p.pairName || "Unknown";

      console.info(`[CMD] Close selected: ${pair} (${positionId})`);

      // Get quote
      let quote;
      try {
        quote = await lpAgentClient.getZapOutQuote(positionId, 10000);
        console.info("[CMD] Zap-out quote received:", JSON.stringify(quote).slice(0, 200));
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        console.error("[CMD] Quote failed:", msg);
        await ctx.editMessageText(`⚠️ Failed to get quote: ${msg}`);
        pendingCloses.delete(positionId);
        return;
      }

      // Build confirmation message
      const esc = escapeMarkdown;
      const pnlPercent = p.pnl?.percent ?? 0;
      const value = formatUsd(p.currentValue ?? p.value ?? 0);
      const pnl = formatPercent(pnlPercent);
      const fees = formatUsd(p.uncollectedFee ?? p.unCollectedFee ?? 0);
      const trend = pnlPercent >= 0 ? "📈" : "📉";

      const lines = [
        `❓ *Close Position*`,
        ``,
        `Pair: *${esc(pair)}*`,
        `💰 Value: ${esc(value)}`,
        `${trend} PnL: ${esc(pnl)}`,
        `💵 Unclaimed Fees: ${esc(fees)}`,
        ``,
        `Action: Close 100% and swap to SOL`,
        ``,
        `Are you sure\\?`,
      ];

      // Write through the map, not the retrieved reference -- a cron tick can
      // replace the map entry while the quote fetch above is in flight, which
      // would otherwise orphan this mutation and leave the map at "select".
      pendingCloses.set(positionId, { position: p, step: "confirm", confirmedAt: Date.now() });

      const confirmKeyboard = new InlineKeyboard()
        .text("✅ Confirm Close", `close_confirm:${positionId}`)
        .text("❌ Cancel", "close_cancel");

      await ctx.editMessageText(lines.join("\n"), {
        parse_mode: "MarkdownV2",
        reply_markup: confirmKeyboard,
      });
      return;
    }

    // Confirmed → execute close
    if (data.startsWith("close_confirm:")) {
      const positionId = data.replace("close_confirm:", "");
      const pending = pendingCloses.get(positionId);
      const isExpired = pending?.confirmedAt !== undefined && Date.now() - pending.confirmedAt > CONFIRM_TTL_MS;

      if (!pending || pending.step !== "confirm" || isExpired) {
        await ctx.editMessageText("⚠️ Session expired. Try /close again.");
        return;
      }

      if (!tryBeginPositionClose(positionId)) {
        await ctx.editMessageText("⚠️ This position is already being closed.");
        return;
      }
      activeClosePositionId = positionId;

      const p = pending.position;
      const pair = p.pairName?.includes("/")
        ? p.pairName
        : (p.tokenName0 && p.tokenName1)
          ? `${p.tokenName0}/${p.tokenName1}`
          : p.pairName || "Unknown";

      console.info(`[CMD] Closing position: ${pair} (${positionId})`);
      await ctx.editMessageText(`⏳ Closing ${pair}... claiming fees.`);

      // Step 0: Claim + swap accrued fees to SOL (best effort, doesn't block the close)
      const uncollectedFeeUsd = p.uncollectedFee ?? p.unCollectedFee ?? 0;
      const feeClaimResult = await claimAndSwapFees(positionId, uncollectedFeeUsd);

      await ctx.editMessageText(`⏳ Closing ${pair}... generating and submitting transaction.`);

      // Step 1: Generate close transaction
      let txData;
      let reservation: RateLimitReservation | undefined;
      try {
        reservation = await lpAgentClient.reserveSlots(ATOMIC_TX_SLOT_BUDGET);
        txData = await lpAgentClient.generateZapOutTx({
          position_id: positionId,
          bps: 10000,
          owner: config.wallet,
          slippage_bps: 500,
          output: "allBaseToken", // swap everything to SOL -- allToken1 assumes token1 is SOL, which isn't guaranteed per-pool
          provider: "JUPITER_ULTRA",
        }, reservation);
        console.info("[CMD] Zap-out TX generated:", {
          closeTxs: txData.closeTxsWithJito?.length ?? 0,
          swapTxs: txData.swapTxsWithJito?.length ?? 0,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        console.error("[CMD] Generate TX failed:", msg);
        if (reservation) lpAgentClient.releaseSlots(reservation);
        await ctx.editMessageText(`⚠️ Failed to generate transaction: ${msg}${feeClaimNote(feeClaimResult)}`);
        finishPositionClose(positionId);
        activeClosePositionId = undefined;
        return;
      }

      // Step 2: Sign transactions
      let signedCloseTxs: string[];
      let signedSwapTxs: string[] | undefined;
      try {
        signedCloseTxs = signTransactions(txData.closeTxsWithJito ?? []);
        if (txData.swapTxsWithJito?.length) {
          signedSwapTxs = signTransactions(txData.swapTxsWithJito);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        console.error("[CMD] Signing failed:", msg);
        lpAgentClient.releaseSlots(reservation);
        await ctx.editMessageText(`⚠️ Failed to sign transactions: ${msg}${feeClaimNote(feeClaimResult)}`);
        finishPositionClose(positionId);
        activeClosePositionId = undefined;
        return;
      }

      // Step 3: Submit and land
      let result;
      try {
        closeSubmissionStarted = true;
        result = await lpAgentClient.submitZapOut({
          lastValidBlockHeight: txData.lastValidBlockHeight,
          closeTxsWithJito: signedCloseTxs,
          swapTxsWithJito: signedSwapTxs,
        }, reservation);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        console.error("[CMD] Submit TX failed:", msg);
        if (!isAmbiguousSubmissionError(err)) {
          finishPositionClose(positionId);
          activeClosePositionId = undefined;
        }
        await ctx.editMessageText(`⚠️ Failed to submit transaction: ${msg}${feeClaimNote(feeClaimResult)}`);
        // Keep the in-flight guard: a transport error can leave landing outcome
        // ambiguous, and starting another irreversible close would be unsafe.
        return;
      } finally {
        lpAgentClient.releaseSlots(reservation);
      }

      finishPositionClose(positionId);
      activeClosePositionId = undefined;
      console.info(`[CMD] Position closed. Signature: ${result.signature}`);

      const esc = escapeMarkdown;
      const solscanUrl = `https://solscan.io/tx/${result.signature}`;
      const successLines = [
        `✅ *Position Closed*`,
        ``,
        `Pair: *${esc(pair)}*`,
        `Method: ${esc(result.method || "JITO")}`,
        ``,
        `[🔗 View on Solscan](${esc(solscanUrl)})`,
      ];

      if (feeClaimResult.outcome === "claimed") {
        const feeClaimUrl = `https://solscan.io/tx/${feeClaimResult.signature}`;
        successLines.push(`[🔗 View Fee Claim](${esc(feeClaimUrl)})`);
      } else if (feeClaimResult.outcome === "failed") {
        successLines.push(``, `⚠️ Fee claim failed \\-\\- check wallet for unswapped tokens\\.`);
      }

      await ctx.editMessageText(successLines.join("\n"), {
        parse_mode: "MarkdownV2",
        link_preview_options: { is_disabled: true },
      });

      return;
    }
  } catch (error) {
    if (activeClosePositionId && !closeSubmissionStarted) {
      finishPositionClose(activeClosePositionId);
    }
    const errMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[CMD] Close callback error:", errMsg);
    // Can't editMessageText if the error is in answerCallbackQuery
    try {
      await ctx.editMessageText(`⚠️ Error: ${errMsg}`);
    } catch {
      // ignore
    }
  }
}
