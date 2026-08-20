import "dotenv/config";

function required(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}`);
  return val;
}

function optional(key: string, fallback: string): string {
  return process.env[key] || fallback;
}

// Distinguishes "not configured" from a real value -- optional() above can't
// represent that, since it always falls back to a set default.
function optionalNumber(key: string): number | undefined {
  const val = process.env[key];
  if (val === undefined || val.trim() === "") return undefined;
  const n = Number(val);
  if (!Number.isFinite(n)) throw new Error(`Invalid number for ${key}: "${val}"`);
  return n;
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
    autoTpPercent: optionalNumber("AUTO_TP_PERCENT"),
    autoSlPercent: optionalNumber("AUTO_SL_PERCENT"),
  },
} as const;
