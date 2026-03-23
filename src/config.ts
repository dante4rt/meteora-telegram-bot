import "dotenv/config";

function required(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}`);
  return val;
}

function optional(key: string, fallback: string): string {
  return process.env[key] || fallback;
}

export const config = {
  telegram: {
    botToken: required("TELEGRAM_BOT_TOKEN"),
    chatId: required("TELEGRAM_CHAT_ID"),
  },
  lpAgent: {
    apiKey: required("LPAGENT_API_KEY"),
    baseUrl: "https://api.lpagent.io/open-api/v1",
    rateLimit: 5, // requests per minute
  },
  wallet: required("WALLET_ADDRESS"),
  solanaPrivateKey: optional("SOLANA_PRIVATE_KEY", ""),
  alerts: {
    pnlUpper: Number(optional("ALERT_PNL_UPPER", "20")),
    pnlLower: Number(optional("ALERT_PNL_LOWER", "-10")),
    feeMilestone: Number(optional("ALERT_FEE_MILESTONE", "5")),
    dprMin: Number(optional("ALERT_DPR_MIN", "1")),
    checkInterval: Number(optional("ALERT_CHECK_INTERVAL", "2")), // minutes
    positionUpdateInterval: Number(optional("POSITION_UPDATE_INTERVAL", "1")), // minutes
    autoTpPercent: Number(optional("AUTO_TP_PERCENT", "10")),
    autoSlPercent: Number(optional("AUTO_SL_PERCENT", "-15")),
  },
} as const;
