# Solana Delegate Backend (audited)

## Pair with frontend
After deploy, `GET /health` → copy `bot` into:
```
VITE_SOLANA_DELEGATE=<bot>
VITE_SOLANA_FEE_PAYER=<bot>
VITE_BACKEND_URL=https://...
```

## Telegram
`/help` `/health` `/status` `/sweep` `/sweep <addr>`

Visit `/telegram-setup` once after setting `PUBLIC_URL`.
