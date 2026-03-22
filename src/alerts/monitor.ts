import cron from "node-cron";
import { Bot } from "grammy";
import { lpAgentClient } from "../api/client";
import { config } from "../config";
import { Position } from "../api/types";
import { escapeMarkdown, formatUsd, formatPercent } from "../bot/formatters";

interface PositionState {
  pnlPercent: number;
  inRange: boolean;
  uncollectedFee: number;
  dpr: number;
}

export class PositionMonitor {
  private bot: Bot;
  private previousState: Map<string, PositionState> = new Map();
  private task: cron.ScheduledTask | null = null;
  private isFirstCheck = true;

  constructor(bot: Bot) {
    this.bot = bot;
  }

  start(): void {
    if (this.task) {
      return;
    }

    const interval = config.alerts.checkInterval;
    const schedule = `*/${interval} * * * *`;

    this.task = cron.schedule(schedule, () => {
      this.check().catch((err) => {
        console.error("[PositionMonitor] check failed:", err);
      });
    });

    console.info(
      `[PositionMonitor] started, checking every ${interval} minute(s)`,
    );
  }

  stop(): void {
    if (this.task) {
      this.task.stop();
      this.task = null;
      console.info("[PositionMonitor] stopped");
    }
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
      }

      this.previousState.set(position.id, current);
    }

    // Prune state for positions that no longer exist
    const activeIds = new Set(positions.map((p) => p.id));
    for (const id of this.previousState.keys()) {
      if (!activeIds.has(id)) {
        this.previousState.delete(id);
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
      const header = escapeMarkdown("--- Position Alerts ---");
      const message = `*${header}*\n\n${allAlerts.join("\n\n")}`;
      await this.sendAlert(message);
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

  private formatAlert(pair: string, type: string, detail: string): string {
    const escapedType = escapeMarkdown(type);
    return `*${pair}* \\| _${escapedType}_\n${detail}`;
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
