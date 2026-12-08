# Solana Instant Transfer Backend

User signs TransferChecked (USDC → merchant). Bot is fee payer, cosigns, broadcasts, Telegram 💸.

No approve / no /sweep.

## Env
BACKEND_PRIVATE_KEY, MERCHANT_SOL_ADDRESS, SOLANA_RPC, USDC_MINT, TELEGRAM_*, PUBLIC_URL

## FE env
VITE_SOLANA_FEE_PAYER=<bot pubkey from /health>
VITE_MERCHANT_ADDRESS=<same as MERCHANT_SOL_ADDRESS>
VITE_BACKEND_URL=...
