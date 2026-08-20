import { Context } from "grammy";
import { lpAgentClient } from "../../api/client";
import { config } from "../../config";
import { formatOverview, formatRevenue, formatBalance } from "../formatters";

export async function handleOverview(ctx: Context): Promise<void> {
  try {
    console.info("[CMD] /overview requested");
    const overview = await lpAgentClient.getOverview(config.wallet, "meteora");
    const message = formatOverview(overview);
    await ctx.reply(message, { parse_mode: "MarkdownV2" });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[CMD] /overview failed:", errMsg);
    await ctx.reply(`⚠️ Failed to fetch overview: ${errMsg}`);
  }
}

export async function handleRevenue(ctx: Context): Promise<void> {
  try {
    console.info("[CMD] /revenue requested");
    const entries = await lpAgentClient.getRevenue(config.wallet);
    const message = formatRevenue(entries);
    await ctx.reply(message, { parse_mode: "MarkdownV2" });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[CMD] /revenue failed:", errMsg);
    await ctx.reply(`⚠️ Failed to fetch revenue: ${errMsg}`);
  }
}

export async function handleBalance(ctx: Context): Promise<void> {
  try {
    console.info("[CMD] /balance requested");
    const balances = await lpAgentClient.getTokenBalances(config.wallet);
    const message = formatBalance(balances);
    await ctx.reply(message, { parse_mode: "MarkdownV2" });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[CMD] /balance failed:", errMsg);
    await ctx.reply(`⚠️ Failed to fetch balances: ${errMsg}`);
  }
}
