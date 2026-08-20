import { Bot } from "grammy";
import { config } from "../config";
import { handlePositions, handleHistory, handleHistoryPageCallback } from "./commands/positions";
import { handleOverview, handleRevenue, handleBalance } from "./commands/overview";
import { handleDiscover, handlePool } from "./commands/discover";
import { handleClose, handleCloseCallback } from "./commands/close";
import { escapeMarkdown, formatTree } from "./formatters";

export function createBot(): Bot {
  const bot = new Bot(config.telegram.botToken);

  bot.on("message", (ctx, next) => {
    const from = ctx.from?.username ?? ctx.from?.id ?? "unknown";
    const text = ctx.message?.text ?? "(non-text)";
    console.info(`[Bot] Message from ${from}: ${text}`);
    return next();
  });

  bot.command("start", async (ctx) => {
    const welcome = [
      `🤖 *Meteora LP Monitor*`,
      ``,
      `Available commands:`,
      ``,
      `📊 /positions \\- Open LP positions`,
      `📜 /history \\- Recent closed positions`,
      `📈 /overview \\- Portfolio metrics`,
      `💵 /revenue \\- Revenue summary`,
      `👛 /balance \\- Wallet token balances`,
      `🔍 /discover \\- Top pools by volume`,
      `🏊 /pool \\<address\\> \\- Pool details`,
      `✅ /close \\- Close a position \\(swap to SOL\\)`,
      `⚠️ /alerts \\- Current alert thresholds`,
    ];

    await ctx.reply(welcome.join("\n"), { parse_mode: "MarkdownV2" });
  });

  bot.command("positions", handlePositions);
  bot.command("history", handleHistory);
  bot.command("overview", handleOverview);
  bot.command("revenue", handleRevenue);
  bot.command("balance", handleBalance);
  bot.command("discover", handleDiscover);
  bot.command("pool", handlePool);
  bot.command("close", handleClose);

  // Handle inline keyboard callbacks for /close and /history flows
  bot.on("callback_query:data", async (ctx, next) => {
    const data = ctx.callbackQuery.data;
    if (data.startsWith("close_")) {
      return handleCloseCallback(ctx);
    }
    if (data.startsWith("history_page:")) {
      return handleHistoryPageCallback(ctx);
    }
    return next();
  });

  bot.command("alerts", async (ctx) => {
    const a = config.alerts;
    const lines = [
      `⚠️ *Alert Thresholds*`,
      ``,
      formatTree([
        `📈 PnL Upper: ${escapeMarkdown(String(a.pnlUpper))}%`,
        `📉 PnL Lower: ${escapeMarkdown(String(a.pnlLower))}%`,
        `💰 Fee Milestone: ${escapeMarkdown("$" + String(a.feeMilestone))}`,
        `📊 Min DPR: ${escapeMarkdown(String(a.dprMin))}%`,
        `⏱ Check Interval: ${escapeMarkdown(String(a.checkInterval))} min`,
      ]),
    ];

    await ctx.reply(lines.join("\n"), { parse_mode: "MarkdownV2" });
  });

  bot.catch((err) => {
    console.error("[Bot] Unhandled error:", err.error);
  });

  return bot;
}
