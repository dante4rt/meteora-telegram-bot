import { Context } from "grammy";
import { lpAgentClient } from "../../api/client";
import { formatDiscoverPools, formatPoolInfo, escapeMarkdown } from "../formatters";

export async function handleDiscover(ctx: Context): Promise<void> {
  try {
    console.info("[CMD] /discover requested");
    const result = await lpAgentClient.discoverPools({
      sortBy: "vol_24h",
      pageSize: 5,
    });

    const message = formatDiscoverPools(result.data);
    await ctx.reply(message, { parse_mode: "MarkdownV2" });
    console.info(`[CMD] /discover replied with ${result.data.length} pool(s)`);
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[CMD] /discover failed:", errMsg);
    await ctx.reply(`⚠️ Failed to discover pools: ${errMsg}`);
  }
}

export async function handlePool(ctx: Context): Promise<void> {
  try {
    const text = ctx.message?.text ?? "";
    const parts = text.trim().split(/\s+/);
    const poolAddress = parts[1];

    if (!poolAddress) {
      await ctx.reply(
        "ℹ️ Usage: `/pool <address>`\n\nProvide a pool address to look up\\.",
        { parse_mode: "MarkdownV2" },
      );
      return;
    }

    console.info(`[CMD] /pool requested for ${poolAddress}`);
    const pool = await lpAgentClient.getPoolInfo(poolAddress);
    const message = formatPoolInfo(pool);
    await ctx.reply(message, { parse_mode: "MarkdownV2" });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[CMD] /pool failed:", errMsg);
    await ctx.reply(`⚠️ Failed to fetch pool info: ${errMsg}`);
  }
}
