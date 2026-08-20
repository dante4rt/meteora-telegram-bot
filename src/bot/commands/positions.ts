import { Context, InlineKeyboard } from "grammy";
import { lpAgentClient } from "../../api/client";
import { config } from "../../config";
import { formatPositions, formatPosition } from "../formatters";

const HISTORY_PAGE_SIZE = 5;

export async function handlePositions(ctx: Context): Promise<void> {
  try {
    console.info("[CMD] /positions requested");
    const positions = await lpAgentClient.getOpenPositions(config.wallet);
    const message = formatPositions(positions);
    await ctx.reply(message, { parse_mode: "MarkdownV2" });
    console.info(`[CMD] /positions replied with ${positions.length} position(s)`);
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[CMD] /positions failed:", errMsg);
    await ctx.reply(`⚠️ Failed to fetch positions: ${errMsg}`);
  }
}

async function renderHistoryPage(page: number): Promise<{ text: string; keyboard?: InlineKeyboard }> {
  const result = await lpAgentClient.getHistoricalPositions(config.wallet, page, HISTORY_PAGE_SIZE);
  const positions = result.data;

  if (positions.length === 0) {
    return { text: "📭 No historical positions found\\." };
  }

  const { currentPage, totalPages, pageSize } = result.pagination;
  const header = `📜 *Position History* \\(page ${currentPage}/${Math.max(totalPages, 1)}\\)\n\n`;
  const body = positions
    .map((p, i) => `${(currentPage - 1) * pageSize + i + 1}\\. ${formatPosition(p)}`)
    .join("\n\n");

  const keyboard = new InlineKeyboard();
  if (result.pagination.hasPreviousPage) keyboard.text("◀ Prev", `history_page:${currentPage - 1}`);
  if (result.pagination.hasNextPage) keyboard.text("Next ▶", `history_page:${currentPage + 1}`);

  // InlineKeyboard defaults to [[]] (one empty row), not [], so checking
  // inline_keyboard.length alone never omits the keyboard -- check the row itself.
  return { text: header + body, keyboard: keyboard.inline_keyboard[0].length ? keyboard : undefined };
}

export async function handleHistory(ctx: Context): Promise<void> {
  try {
    console.info("[CMD] /history requested");
    const { text, keyboard } = await renderHistoryPage(1);
    await ctx.reply(text, { parse_mode: "MarkdownV2", reply_markup: keyboard });
    console.info("[CMD] /history replied (page 1)");
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[CMD] /history failed:", errMsg);
    await ctx.reply(`⚠️ Failed to fetch history: ${errMsg}`);
  }
}

export async function handleHistoryPageCallback(ctx: Context): Promise<void> {
  const data = ctx.callbackQuery?.data;
  if (!data) return;

  try {
    await ctx.answerCallbackQuery();
    const page = Number(data.replace("history_page:", ""));
    console.info(`[CMD] /history page ${page} requested`);
    const { text, keyboard } = await renderHistoryPage(page);
    await ctx.editMessageText(text, { parse_mode: "MarkdownV2", reply_markup: keyboard });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : "Unknown error";
    // A duplicate tap on the same page re-sends identical content -- Telegram
    // rejects that edit as a no-op, which just means the page is already shown.
    if (errMsg.includes("message is not modified")) return;

    console.error("[CMD] History page callback failed:", errMsg);
    try {
      await ctx.editMessageText(`⚠️ Failed to load page: ${errMsg}`);
    } catch {
      // ignore -- edit can fail if the message content is unchanged or gone
    }
  }
}
