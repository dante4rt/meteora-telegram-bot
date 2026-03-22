import { Context } from "grammy";
import { lpAgentClient } from "../../api/client";
import { config } from "../../config";
import { formatPositions, formatPosition } from "../formatters";

export async function handlePositions(ctx: Context): Promise<void> {
  try {
    const positions = await lpAgentClient.getOpenPositions(config.wallet);

    if (positions.length === 0) {
      await ctx.reply("No open positions\\.", { parse_mode: "MarkdownV2" });
      return;
    }

    const message = formatPositions(positions);
    await ctx.reply(message, { parse_mode: "MarkdownV2" });
  } catch (error) {
    const errMsg =
      error instanceof Error ? error.message : "Unknown error occurred";
    await ctx.reply(`Failed to fetch positions: ${errMsg}`);
  }
}

export async function handleHistory(ctx: Context): Promise<void> {
  try {
    const result = await lpAgentClient.getHistoricalPositions(
      config.wallet,
      1,
      10,
    );
    const positions = result.data;

    if (positions.length === 0) {
      await ctx.reply("No historical positions found\\.", {
        parse_mode: "MarkdownV2",
      });
      return;
    }

    const header = `*Position History \\(last ${positions.length}\\)*\n\n`;
    const body = positions
      .map((p, i) => `${i + 1}\\. ${formatPosition(p)}`)
      .join("\n\n");

    await ctx.reply(header + body, { parse_mode: "MarkdownV2" });
  } catch (error) {
    const errMsg =
      error instanceof Error ? error.message : "Unknown error occurred";
    await ctx.reply(`Failed to fetch history: ${errMsg}`);
  }
}
