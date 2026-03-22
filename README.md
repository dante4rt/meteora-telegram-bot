# Meteora Telegram Bot

Telegram bot that monitors your Meteora DLMM LP positions and sends alerts when thresholds are crossed. Powered by the [LP Agent API](https://docs.lpagent.io).

## Commands

| Command | Description |
|---------|-------------|
| `/positions` | Open LP positions with PnL, fees, range status |
| `/history` | Last 10 closed positions |
| `/overview` | Portfolio metrics (total PnL, win rate, APR) |
| `/revenue` | Daily/weekly/monthly revenue breakdown |
| `/balance` | Wallet token balances |
| `/discover` | Top 5 pools by 24h volume |
| `/pool <addr>` | Pool details (fees, liquidity, type) |
| `/alerts` | Current alert thresholds |

## Alerts

The bot checks your positions on a cron interval and notifies you when:

- PnL crosses upper/lower thresholds
- Position goes out of range (or back in)
- Unclaimed fees hit a milestone
- DPR drops below minimum

No open positions = no alerts, the monitor just idles.

## Setup

### 1. Get your keys

- **Telegram Bot Token** -- create via [@BotFather](https://t.me/BotFather)
- **Telegram Chat ID** -- send a message to your bot, then check `https://api.telegram.org/bot<TOKEN>/getUpdates`
- **LP Agent API Key** -- get from [lpagent.io](https://lpagent.io) (free tier: 5 RPM)
- **Wallet Address** -- your Solana wallet

### 2. Configure

```bash
cp .env.example .env
```

Edit `.env` with your values:

```env
TELEGRAM_BOT_TOKEN=your_token
TELEGRAM_CHAT_ID=your_chat_id
LPAGENT_API_KEY=your_api_key
WALLET_ADDRESS=your_solana_wallet

# Optional alert thresholds
ALERT_PNL_UPPER=20        # notify when PnL >= 20%
ALERT_PNL_LOWER=-10       # notify when PnL <= -10%
ALERT_FEE_MILESTONE=5     # notify every $5 in unclaimed fees
ALERT_DPR_MIN=1            # notify when DPR < 1%
ALERT_CHECK_INTERVAL=2    # check every 2 minutes
```

### 3. Run

```bash
npm install
npm run build
npm start
```

For development:

```bash
npm run dev
```

### Docker

```bash
docker build -t meteora-bot .
docker run -d --env-file .env --name meteora-bot meteora-bot
```

> [!NOTE]
> Free tier is limited to 5 requests per minute. The bot queues requests automatically so you won't hit rate limit errors, but responses may be slightly delayed under heavy use.

> [!WARNING]
> Never commit your `.env` file. It contains your API keys and wallet address.

## Rate Limiting

The API client tracks request timestamps and queues anything beyond 5 RPM. The alert monitor uses ~0.5 RPM (1 call every 2 minutes), leaving room for manual commands.

## Stack

- [grammY](https://grammy.dev) -- Telegram bot framework
- [LP Agent API](https://docs.lpagent.io) -- Meteora DLMM data
- TypeScript, node-cron, axios

## License

MIT
