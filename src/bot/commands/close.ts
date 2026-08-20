import { Context } from "grammy";
import { InlineKeyboard } from "grammy";
import { lpAgentClient } from "../../api/client";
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
    const pair = p.pairName?.includes("/")
      ? p.pairName
      : (p.tokenName0 && p.tokenName1)
        ? `${p.tokenName0}/${p.tokenName1}`
        : p.pairName || "Unknown";

    const value = formatUsd(p.currentValue ?? p.value ?? 0);
    const pnl = formatPercent(p.pnl?.percent ?? 0);
    const label = `${pair} | ${value} | ${pnl}`;

    // Preserve an in-progress confirm step -- this runs on every auto-update
    // tick too, and would otherwise clobber a user mid-confirm back to "select".
    const existing = pendingCloses.get(p.id);
    pendingCloses.set(p.id, { position: p, step: existing?.step ?? "select" });

    keyboard.text(label, `close_select:${p.id}`).row();
  }
  return keyboard;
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

      const p = pending.position;
      const pair = p.pairName?.includes("/")
        ? p.pairName
        : (p.tokenName0 && p.tokenName1)
          ? `${p.tokenName0}/${p.tokenName1}`
          : p.pairName || "Unknown";

      console.info(`[CMD] Closing position: ${pair} (${positionId})`);
      await ctx.editMessageText(`⏳ Closing ${pair}... generating transaction.`);

      // Step 1: Generate close transaction
      let txData;
      try {
        txData = await lpAgentClient.generateZapOutTx({
          position_id: positionId,
          bps: 10000,
          owner: config.wallet,
          slippage_bps: 500,
          output: "allToken1", // swap everything to SOL (token1 = SOL in Meteora)
          provider: "JUPITER_ULTRA",
        });
        console.info("[CMD] Zap-out TX generated:", {
          closeTxs: txData.closeTxsWithJito?.length ?? 0,
          swapTxs: txData.swapTxsWithJito?.length ?? 0,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        console.error("[CMD] Generate TX failed:", msg);
        await ctx.editMessageText(`⚠️ Failed to generate transaction: ${msg}`);
        pendingCloses.delete(positionId);
        return;
      }

      // Step 2: Sign transactions
      let signedCloseTxs: string[];
      let signedSwapTxs: string[] | undefined;
      try {
        await ctx.editMessageText(`⏳ Closing ${pair}... signing transactions.`);
        signedCloseTxs = signTransactions(txData.closeTxsWithJito ?? []);
        if (txData.swapTxsWithJito?.length) {
          signedSwapTxs = signTransactions(txData.swapTxsWithJito);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        console.error("[CMD] Signing failed:", msg);
        await ctx.editMessageText(`⚠️ Failed to sign transactions: ${msg}`);
        pendingCloses.delete(positionId);
        return;
      }

      // Step 3: Submit and land
      try {
        await ctx.editMessageText(`⏳ Closing ${pair}... submitting transaction.`);
        const result = await lpAgentClient.submitZapOut({
          lastValidBlockHeight: txData.lastValidBlockHeight,
          closeTxsWithJito: signedCloseTxs,
          swapTxsWithJito: signedSwapTxs,
        });

        console.info(`[CMD] Position closed. Signature: ${result.signature}`);

        const esc = escapeMarkdown;
        const sig = result.signature;
        const solscanUrl = `https://solscan.io/tx/${sig}`;

        const successLines = [
          `✅ *Position Closed*`,
          ``,
          `Pair: *${esc(pair)}*`,
          `Method: ${esc(result.method || "JITO")}`,
          ``,
          `[🔗 View on Solscan](${esc(solscanUrl)})`,
        ];

        await ctx.editMessageText(successLines.join("\n"), {
          parse_mode: "MarkdownV2",
          link_preview_options: { is_disabled: true },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        console.error("[CMD] Submit TX failed:", msg);
        await ctx.editMessageText(`⚠️ Failed to submit transaction: ${msg}`);
      }

      pendingCloses.delete(positionId);
      return;
    }
  } catch (error) {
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
