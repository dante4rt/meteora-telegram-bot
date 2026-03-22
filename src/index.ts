import { createBot } from "./bot/bot";
import { PositionMonitor } from "./alerts/monitor";

const bot = createBot();
const monitor = new PositionMonitor(bot);

bot.start({
  onStart: () => {
    console.info("[Bot] Meteora LP Monitor is running");
    monitor.start();
  },
});

// Graceful shutdown
const shutdown = () => {
  console.info("[Bot] Shutting down...");
  monitor.stop();
  bot.stop();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
