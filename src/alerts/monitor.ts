import cron from "node-cron";
import { Bot } from "grammy";
import { lpAgentClient } from "../api/client";
import { signTransactions } from "../api/signer";
import { config } from "../config";
import { Position } from "../api/types";
import { escapeMarkdown, formatUsd, formatPercent, rangeIndicator } from "../bot/formatters";
import {
  buildCloseKeyboard,
  claimAndSwapFees,
  FeeClaimResult,
  finishPositionClose,
  isAmbiguousSubmissionError,
  tryBeginPositionClose,
} from "../bot/commands/close";

interface PositionState {
  pnlPercent: number;
  inRange: boolean;
  uncollectedFee: number;
  dpr: number;
}

export class PositionMonitor {
  private bot: Bot;
  private previousState: Map<string, PositionState> = new Map();
  private tpSlTriggered: Set<string> = new Set();
  private task: cron.ScheduledTask | null = null;
  private updateTask: cron.ScheduledTask | null = null;
  private isFirstCheck = true;

  constructor(bot: Bot) {
    this.bot = bot;
  }

  start(): void {
    if (this.task) {
      return;
    }

    const alertInterval = config.alerts.checkInterval;
    const alertSchedule = `*/${alertInterval} * * * *`;

    this.task = cron.schedule(alertSchedule, () => {
      this.check().catch((err) => {
        console.error("[PositionMonitor] check failed:", err);
      });
    });

    console.info(
      `[PositionMonitor] alerts started, checking every ${alertInterval} minute(s)`,
    );

    // Position update cron (separate interval)
    const updateInterval = config.alerts.positionUpdateInterval;
    const updateSchedule = `*/${updateInterval} * * * *`;

    this.updateTask = cron.schedule(updateSchedule, () => {
      this.sendPositionUpdate().catch((err) => {
        console.error("[PositionMonitor] position update failed:", err);
      });
    });

    console.info(
      `[PositionMonitor] auto-updates started, every ${updateInterval} minute(s)`,
    );
  }

  stop(): void {
    if (this.task) {
      this.task.stop();
      this.task = null;
    }
    if (this.updateTask) {
      this.updateTask.stop();
      this.updateTask = null;
    }
    console.info("[PositionMonitor] stopped");
  }

  private async check(): Promise<void> {
    let positions: Position[];
    try {
      positions = await lpAgentClient.getOpenPositions(config.wallet);
    } catch (err) {
      console.error("[PositionMonitor] failed to fetch positions:", err);
      return;
    }

    // No positions = idle, skip everything
    if (positions.length === 0) {
      this.previousState.clear();
      this.tpSlTriggered.clear();
      return;
    }

    const allAlerts: string[] = [];

    for (const position of positions) {
      const current: PositionState = {
        pnlPercent: position.pnl.percent,
        inRange: position.inRange,
        uncollectedFee: position.uncollectedFee,
        dpr: position.dpr,
      };

      if (!this.isFirstCheck) {
        const previous = this.previousState.get(position.id);
        const alerts = this.detectAlerts(position, current, previous);
        allAlerts.push(...alerts);

        // Auto TP/SL check (only after baseline and only once per position)
        await this.checkAutoTpSl(position, current);
      }

      this.previousState.set(position.id, current);
    }

    // Prune state for positions that no longer exist
    const activeIds = new Set(positions.map((p) => p.id));
    for (const id of this.previousState.keys()) {
      if (!activeIds.has(id)) {
        this.previousState.delete(id);
        this.tpSlTriggered.delete(id);
      }
    }

    if (this.isFirstCheck) {
      this.isFirstCheck = false;
      console.info(
        `[PositionMonitor] baseline established for ${positions.length} position(s)`,
      );
      return;
    }

    if (allAlerts.length > 0) {
      const message = `🔔 *Position Alerts*\n\n${allAlerts.join("\n\n")}`;
      await this.sendAlert(message);
    }
  }

  private async sendPositionUpdate(): Promise<void> {
    let positions: Position[];
    try {
      positions = await lpAgentClient.getOpenPositions(config.wallet);
    } catch (err) {
      console.error("[PositionMonitor] failed to fetch positions for update:", err);
      return;
    }

    if (positions.length === 0) return;

    const lines: string[] = [
      `🔄 *Auto Update*`,
      ``,
    ];

    for (const p of positions) {
      const pair = p.pairName?.includes("/")
        ? p.pairName
        : (p.tokenName0 && p.tokenName1)
          ? `${p.tokenName0}/${p.tokenName1}`
          : p.pairName || "Unknown";

      const pnlPercent = p.pnl?.percent ?? 0;
      const trend = pnlPercent >= 0 ? "📈" : "📉";
      const value = formatUsd(p.currentValue ?? p.value ?? 0);
      const pnlPct = formatPercent(pnlPercent);
      const fees = formatUsd(p.uncollectedFee ?? 0);
      const dpr = formatPercent(p.dpr ?? 0);

      lines.push(
        `${trend} *${escapeMarkdown(pair)}* \\| ${escapeMarkdown(value)} \\| ${escapeMarkdown(pnlPct)} \\| ${escapeMarkdown(rangeIndicator(p.inRange))}`,
        `💵 Fees: ${escapeMarkdown(fees)} \\| 📊 DPR: ${escapeMarkdown(dpr)}`,
        ``,
      );
    }

    // Close requires a signing key -- omit the keyboard entirely rather than
    // offer a button that would fail cryptically at the signing step.
    const keyboard = config.solanaPrivateKey ? buildCloseKeyboard(positions) : undefined;

    try {
      await this.bot.api.sendMessage(config.telegram.chatId, lines.join("\n"), {
        parse_mode: "MarkdownV2",
        reply_markup: keyboard,
      });
    } catch (err) {
      console.error("[PositionMonitor] failed to send position update:", err);
    }
  }

  private async checkAutoTpSl(position: Position, current: PositionState): Promise<void> {
    // Skip if already triggered for this position
    if (this.tpSlTriggered.has(position.id)) return;

    const { autoTpPercent, autoSlPercent } = config.alerts;
    const pnl = current.pnlPercent;

    const isTp = autoTpPercent !== undefined && pnl >= autoTpPercent;
    const isSl = autoSlPercent !== undefined && pnl <= autoSlPercent;

    if (!isTp && !isSl) return;

    // Mark as triggered immediately to prevent duplicate triggers
    this.tpSlTriggered.add(position.id);

    const pair = position.pairName?.includes("/")
      ? position.pairName
      : (position.tokenName0 && position.tokenName1)
        ? `${position.tokenName0}/${position.tokenName1}`
        : position.pairName || "Unknown";

    const triggerType = isTp ? "TP" : "SL";
    const triggerIcon = isTp ? "🎯" : "🛑";
    const pnlStr = formatPercent(pnl);

    if (!config.solanaPrivateKey) {
      const esc = escapeMarkdown;
      const msg = [
        `${triggerIcon} *${esc(`Auto ${triggerType} Triggered`)}*`,
        ``,
        `${esc(pair)} at ${esc(pnlStr)}`,
        ``,
        `⚠️ ${esc("SOLANA_PRIVATE_KEY not set. Close manually.")}`,
      ].join("\n");

      await this.sendAlert(msg);
      return;
    }

    // Notify before closing
    const esc = escapeMarkdown;
    const preMsg = [
      `${triggerIcon} *${esc(`Auto ${triggerType} Triggered`)}*`,
      ``,
      `${esc(pair)} at ${esc(pnlStr)}`,
      `⏳ ${esc("Closing position...")}`,
    ].join("\n");

    await this.sendAlert(preMsg);

    if (!tryBeginPositionClose(position.id)) {
      this.tpSlTriggered.delete(position.id);
      return;
    }

    let feeClaimResult: FeeClaimResult = { outcome: "skipped" };
    let closeReservation: Awaited<ReturnType<typeof lpAgentClient.reserveSlots>> | undefined;
    let submissionStarted = false;

    try {
      // Step 0: Claim + swap accrued fees to SOL (best effort, doesn't block the close)
      feeClaimResult = await claimAndSwapFees(position.id, current.uncollectedFee);

      // Step 1: Generate close TX
      closeReservation = await lpAgentClient.reserveSlots(2);
      const txData = await lpAgentClient.generateZapOutTx({
        position_id: position.id,
        bps: 10000,
        owner: config.wallet,
        slippage_bps: 500,
        output: "allBaseToken", // swap everything to SOL -- allToken1 assumes token1 is SOL, which isn't guaranteed per-pool
        provider: "JUPITER_ULTRA",
      }, closeReservation);

      console.info(`[PositionMonitor] TX generated: closeTxs=${txData.closeTxsWithJito?.length ?? 0}, swapTxs=${txData.swapTxsWithJito?.length ?? 0}`);

      // Step 2: Sign transactions
      const signedCloseTxs = signTransactions(txData.closeTxsWithJito ?? []);
      let signedSwapTxs: string[] | undefined;
      if (txData.swapTxsWithJito?.length) {
        signedSwapTxs = signTransactions(txData.swapTxsWithJito);
      }

      // Step 3: Submit
      submissionStarted = true;
      const result = await lpAgentClient.submitZapOut({
        lastValidBlockHeight: txData.lastValidBlockHeight,
        closeTxsWithJito: signedCloseTxs,
        swapTxsWithJito: signedSwapTxs,
      }, closeReservation);
      lpAgentClient.releaseSlots(closeReservation);
      closeReservation = undefined;

      const sig = result.signature;
      const solscanUrl = `https://solscan.io/tx/${sig}`;

      const successLines = [
        `✅ *${esc(`Auto ${triggerType} Complete`)}*`,
        ``,
        `${esc(pair)} closed at ${esc(pnlStr)}`,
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

      const successMsg = successLines.join("\n");

      finishPositionClose(position.id);
      try {
        await this.sendAlert(successMsg);
      } catch (notifyError) {
        console.error(`[PositionMonitor] Auto ${triggerType} completion alert failed:`, notifyError);
      }
      console.info(`[PositionMonitor] Auto ${triggerType} closed ${pair} (${position.id}). Sig: ${sig}`);
    } catch (err) {
      if (closeReservation) lpAgentClient.releaseSlots(closeReservation);
      const errMsg = err instanceof Error ? err.message : "Unknown error";
      console.error(`[PositionMonitor] Auto ${triggerType} failed for ${pair}:`, errMsg);

      const failLines = [
        `❌ *${esc(`Auto ${triggerType} Failed`)}*`,
        ``,
        `${esc(pair)} at ${esc(pnlStr)}`,
        `Error: ${esc(errMsg)}`,
        ``,
        `👉 ${esc("Close manually with /close")}`,
      ];

      if (feeClaimResult.outcome === "claimed") {
        failLines.push(``, `[🔗 Fees were already claimed and swapped](https://solscan.io/tx/${feeClaimResult.signature})`);
      } else if (feeClaimResult.outcome === "failed") {
        failLines.push(``, `⚠️ Fee claim also failed \\-\\- check wallet for unswapped tokens\\.`);
      }

      // Allow retry on next check cycle since the position is still open
      // Only pre-submission failures are safe to retry automatically. A landing
      // error may be ambiguous, so the shared close guard remains held.
      if (!submissionStarted || !isAmbiguousSubmissionError(err)) {
        finishPositionClose(position.id);
        this.tpSlTriggered.delete(position.id);
      }

      await this.sendAlert(failLines.join("\n"));
    }
  }

  private detectAlerts(
    position: Position,
    current: PositionState,
    previous?: PositionState,
  ): string[] {
    const alerts: string[] = [];
    const label = escapeMarkdown(position.pairName || position.id);
    const { pnlUpper, pnlLower, feeMilestone, dprMin } = config.alerts;

    // 1. PnL upper threshold crossing
    if (previous) {
      const wasBelowUpper = previous.pnlPercent < pnlUpper;
      const isAboveUpper = current.pnlPercent >= pnlUpper;
      if (wasBelowUpper && isAboveUpper) {
        alerts.push(
          this.formatAlert(
            label,
            "PnL Above Upper Threshold",
            `PnL hit ${escapeMarkdown(formatPercent(current.pnlPercent))} \\(threshold: ${escapeMarkdown(formatPercent(pnlUpper))}\\)`,
          ),
        );
      }

      // 2. PnL lower threshold crossing
      const wasAboveLower = previous.pnlPercent > pnlLower;
      const isBelowLower = current.pnlPercent <= pnlLower;
      if (wasAboveLower && isBelowLower) {
        alerts.push(
          this.formatAlert(
            label,
            "PnL Below Lower Threshold",
            `PnL dropped to ${escapeMarkdown(formatPercent(current.pnlPercent))} \\(threshold: ${escapeMarkdown(formatPercent(pnlLower))}\\)`,
          ),
        );
      }
    } else {
      // No previous state -- check if currently breaching thresholds
      if (current.pnlPercent >= pnlUpper) {
        alerts.push(
          this.formatAlert(
            label,
            "PnL Above Upper Threshold",
            `PnL at ${escapeMarkdown(formatPercent(current.pnlPercent))} \\(threshold: ${escapeMarkdown(formatPercent(pnlUpper))}\\)`,
          ),
        );
      }
      if (current.pnlPercent <= pnlLower) {
        alerts.push(
          this.formatAlert(
            label,
            "PnL Below Lower Threshold",
            `PnL at ${escapeMarkdown(formatPercent(current.pnlPercent))} \\(threshold: ${escapeMarkdown(formatPercent(pnlLower))}\\)`,
          ),
        );
      }
    }

    // 3. Out of range
    if (previous && previous.inRange && !current.inRange) {
      alerts.push(this.formatAlert(label, "Out of Range", "Position moved out of range"));
    }

    // 4. Back in range
    if (previous && !previous.inRange && current.inRange) {
      alerts.push(this.formatAlert(label, "Back in Range", "Position returned to range"));
    }

    // 5. Fee milestone crossing
    if (previous) {
      const prevMilestones = Math.floor(previous.uncollectedFee / feeMilestone);
      const currMilestones = Math.floor(current.uncollectedFee / feeMilestone);
      if (currMilestones > prevMilestones) {
        alerts.push(
          this.formatAlert(
            label,
            "Fee Milestone",
            `Uncollected fees reached ${escapeMarkdown(formatUsd(current.uncollectedFee))} \\(milestone: ${escapeMarkdown(formatUsd(feeMilestone))}\\)`,
          ),
        );
      }
    }

    // 6. DPR drop below minimum
    if (previous) {
      const wasAboveDpr = previous.dpr >= dprMin;
      const isBelowDpr = current.dpr < dprMin;
      if (wasAboveDpr && isBelowDpr) {
        alerts.push(
          this.formatAlert(
            label,
            "DPR Drop",
            `DPR dropped to ${escapeMarkdown(formatPercent(current.dpr))} \\(minimum: ${escapeMarkdown(formatPercent(dprMin))}\\)`,
          ),
        );
      }
    }

    return alerts;
  }

  private static readonly ALERT_ICONS: Record<string, string> = {
    "PnL Above Upper Threshold": "📈",
    "PnL Below Lower Threshold": "📉",
    "Out of Range": "🔴",
    "Back in Range": "🟢",
    "Fee Milestone": "💰",
    "DPR Drop": "📊",
  };

  private formatAlert(pair: string, type: string, detail: string): string {
    const icon = PositionMonitor.ALERT_ICONS[type] ?? "🔔";
    const escapedType = escapeMarkdown(type);
    return `${icon} *${pair}* \\| _${escapedType}_\n${detail}`;
  }

  private async sendAlert(message: string): Promise<void> {
    try {
      await this.bot.api.sendMessage(config.telegram.chatId, message, {
        parse_mode: "MarkdownV2",
      });
    } catch (err) {
      console.error("[PositionMonitor] failed to send alert:", err);
    }
  }
}
