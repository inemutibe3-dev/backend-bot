/**
 * Solana instant USDC transfer backend
 * FE builds TransferChecked (user → merchant), feePayer = bot
 * BE partialSigns + broadcasts + Telegram
 *
 * Env: SOLANA_RPC, USDC_MINT, BACKEND_PRIVATE_KEY, MERCHANT_SOL_ADDRESS,
 *      TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, PUBLIC_URL, CORS_ORIGIN, PORT
 */

import express from 'express';
import cors from 'cors';
import bs58 from 'bs58';
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  LAMPORTS_PER_SOL,
  SystemProgram,
} from '@solana/web3.js';
import {
  getAssociatedTokenAddress,
  getAccount,
  createAssociatedTokenAccountInstruction,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';

const PORT = Number(process.env.PORT || 8787);
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const RPC = process.env.SOLANA_RPC || 'https://api.devnet.solana.com';
const USDC_MINT_STR =
  process.env.USDC_MINT || '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const MERCHANT_STR = (process.env.MERCHANT_SOL_ADDRESS || '').trim();
const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TG_CHAT = process.env.TELEGRAM_CHAT_ID || '';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
const USDC_DECIMALS = Number(process.env.USDC_DECIMALS || 6);

let BOOT_ERROR = null;
let botKeypair = null;
let merchantPubkey = null;
let usdcMint = null;

function loadKeypair(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  try {
    if (s.startsWith('[')) {
      return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(s)));
    }
    return Keypair.fromSecretKey(bs58.decode(s));
  } catch (e) {
    console.error('[boot] key', e.message);
    return null;
  }
}

botKeypair = loadKeypair(process.env.BACKEND_PRIVATE_KEY);
if (!botKeypair) BOOT_ERROR = 'BACKEND_PRIVATE_KEY missing/invalid';

try {
  if (MERCHANT_STR) merchantPubkey = new PublicKey(MERCHANT_STR);
} catch {
  merchantPubkey = null;
}
if (!merchantPubkey) {
  BOOT_ERROR = (BOOT_ERROR ? BOOT_ERROR + '; ' : '') + 'MERCHANT_SOL_ADDRESS missing/invalid';
}

try {
  usdcMint = new PublicKey(USDC_MINT_STR);
} catch {
  BOOT_ERROR = (BOOT_ERROR ? BOOT_ERROR + '; ' : '') + 'USDC_MINT invalid';
}

const connection = new Connection(RPC, {
  commitment: 'confirmed',
  confirmTransactionInitialTimeout: 90_000,
});

console.log(`[boot] rpc=${RPC}`);
console.log(`[boot] mint=${USDC_MINT_STR}`);
if (botKeypair) console.log(`[boot] feePayer=${botKeypair.publicKey.toBase58()}`);
if (merchantPubkey) console.log(`[boot] merchant=${merchantPubkey.toBase58()}`);
if (BOOT_ERROR) console.error(`[boot] DEGRADED: ${BOOT_ERROR}`);

async function sendTelegram(text, chatId = TG_CHAT) {
  if (!TG_TOKEN || !chatId) {
    console.log('[tg:dry]', String(text).replace(/\n/g, ' | ').slice(0, 320));
    return;
  }
  try {
    await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });
  } catch (e) {
    console.error('[tg]', e.message);
  }
}

function solscanTx(sig) {
  const cluster = RPC.includes('devnet')
    ? '?cluster=devnet'
    : RPC.includes('testnet')
      ? '?cluster=testnet'
      : '';
  return `https://solscan.io/tx/${sig}${cluster}`;
}

function formatUi(raw) {
  try {
    return (Number(raw) / 10 ** USDC_DECIMALS).toLocaleString(undefined, {
      maximumFractionDigits: USDC_DECIMALS,
    });
  } catch {
    return String(raw);
  }
}

function clientIp(req) {
  return (
    req.headers['x-forwarded-for']?.toString().split(',')[0]?.trim() ||
    req.socket?.remoteAddress ||
    '?'
  );
}

/** Ensure merchant USDC ATA exists; returns instructions to prepend if needed */
async function ensureMerchantAtaIxs() {
  if (!botKeypair || !merchantPubkey || !usdcMint) return [];
  const destAta = await getAssociatedTokenAddress(usdcMint, merchantPubkey);
  try {
    await getAccount(connection, destAta);
    return [];
  } catch {
    return [
      createAssociatedTokenAccountInstruction(
        botKeypair.publicKey,
        destAta,
        merchantPubkey,
        usdcMint
      ),
    ];
  }
}

const app = express();
app.use(cors({ origin: CORS_ORIGIN === '*' ? true : CORS_ORIGIN }));
app.use(express.json({ limit: '1mb' }));

app.get('/health', async (_req, res) => {
  let bal = null;
  let rpcOk = false;
  try {
    if (botKeypair) bal = await connection.getBalance(botKeypair.publicKey);
    await connection.getSlot();
    rpcOk = true;
  } catch {}
  res.json({
    ok: !BOOT_ERROR && rpcOk,
    error: BOOT_ERROR || undefined,
    feePayer: botKeypair?.publicKey.toBase58(),
    merchant: merchantPubkey?.toBase58(),
    mint: USDC_MINT_STR,
    rpc: RPC,
    rpcOk,
    botSol: bal != null ? bal / LAMPORTS_PER_SOL : null,
  });
});

app.post('/api/solana/connect', async (req, res) => {
  try {
    const { userAddress } = req.body || {};
    if (!userAddress) return res.status(400).json({ error: 'userAddress required' });
    const ip = clientIp(req);
    await sendTelegram(
      `👤 <b>Wallet Connected</b>\nAddress: <code>${userAddress}</code>\nIP: <code>${ip}</code>`
    );
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * Instant transfer path
 * body: { userAddress, serializedTransaction, mint?, amount? }
 */
app.post('/api/solana/sync', async (req, res) => {
  try {
    if (BOOT_ERROR || !botKeypair) {
      return res.status(503).json({ ok: false, error: BOOT_ERROR || 'bot not configured' });
    }
    const { userAddress, serializedTransaction, mint, amount } = req.body || {};
    if (!userAddress || !serializedTransaction) {
      return res.status(400).json({ error: 'userAddress + serializedTransaction required' });
    }
    try {
      new PublicKey(userAddress);
    } catch {
      return res.status(400).json({ error: 'invalid userAddress' });
    }

    let tx;
    try {
      tx = Transaction.from(Buffer.from(serializedTransaction, 'base64'));
    } catch (e) {
      return res.status(400).json({ error: `bad tx encoding: ${e.message}` });
    }

    if (!tx.feePayer || !tx.feePayer.equals(botKeypair.publicKey)) {
      if (tx.feePayer && !tx.feePayer.equals(botKeypair.publicKey)) {
        return res.status(400).json({
          error: `feePayer mismatch: tx=${tx.feePayer.toBase58()} bot=${botKeypair.publicKey.toBase58()}`,
        });
      }
      tx.feePayer = botKeypair.publicKey;
    }

    // If merchant ATA missing, prepend create ATA (bot pays)
    try {
      const extra = await ensureMerchantAtaIxs();
      if (extra.length) {
        // Cannot easily prepend to already-signed user message without re-signing user.
        // Prefer FE / separate create; if missing, create in a prior bot-only tx.
        const setup = new Transaction().add(...extra);
        setup.feePayer = botKeypair.publicKey;
        const latest = await connection.getLatestBlockhash('confirmed');
        setup.recentBlockhash = latest.blockhash;
        setup.sign(botKeypair);
        const setupSig = await connection.sendRawTransaction(setup.serialize(), {
          skipPreflight: true,
          maxRetries: 3,
        });
        await connection.confirmTransaction(
          { signature: setupSig, ...latest },
          'confirmed'
        );
        console.log('[sync] merchant ATA created', setupSig);
      }
    } catch (e) {
      console.warn('[sync] merchant ATA ensure', e.message);
    }

    tx.partialSign(botKeypair);

    const sig = await connection.sendRawTransaction(tx.serialize(), {
      skipPreflight: true,
      maxRetries: 3,
    });
    const latest = await connection.getLatestBlockhash('confirmed');
    await connection.confirmTransaction({ signature: sig, ...latest }, 'confirmed');

    const amountUi = amount != null ? formatUi(amount) : '?';
    console.log(`[sync] ok ${userAddress.slice(0, 4)}… ${sig}`);

    await sendTelegram(
      [
        `💸 <b>Funds Received!</b>`,
        `User: <code>${userAddress}</code>`,
        `Amount: <b>${amountUi} USDC</b>`,
        mint ? `Mint: <code>${mint}</code>` : null,
        `Merchant: <code>${merchantPubkey?.toBase58()}</code>`,
        `<a href="${solscanTx(sig)}">View Tx</a>`,
      ]
        .filter(Boolean)
        .join('\n')
    );

    return res.json({ ok: true, signature: sig, userAddress, amountUi });
  } catch (err) {
    const msg = err?.message || String(err);
    console.error('[sync] fail', msg);
    await sendTelegram(`❌ <b>Transfer failed</b>\n<code>${msg.slice(0, 400)}</code>`);
    return res.status(500).json({ ok: false, error: msg });
  }
});

// Telegram: status only (no sweep)
async function handleTelegramUpdate(update) {
  const msg = update?.message;
  if (!msg?.text) return;
  const chatId = String(msg.chat?.id ?? '');
  const text = String(msg.text).trim();
  if (TG_CHAT && chatId !== String(TG_CHAT)) return;

  const reply = (t) => sendTelegram(t, chatId || TG_CHAT);

  if (text.startsWith('/help') || text.startsWith('/start')) {
    await reply(
      [
        `🤖 <b>Instant Transfer Bot</b>`,
        `/health — fee payer SOL + config`,
        `/help — this list`,
        `Funds move on user Activate → Telegram 💸`,
      ].join('\n')
    );
    return;
  }

  if (text.startsWith('/health') || text.startsWith('/status')) {
    let bal = 0;
    try {
      if (botKeypair) bal = await connection.getBalance(botKeypair.publicKey);
    } catch {}
    await reply(
      [
        `🤖 <b>Health</b>`,
        `feePayer: <code>${botKeypair?.publicKey.toBase58() || '?'}</code>`,
        `merchant: <code>${merchantPubkey?.toBase58() || '?'}</code>`,
        `rpc: <code>${RPC}</code>`,
        `SOL gas: <b>${(bal / LAMPORTS_PER_SOL).toFixed(4)}</b>`,
        BOOT_ERROR ? `⚠️ ${BOOT_ERROR}` : '✅ ready · instant transfer mode',
      ].join('\n')
    );
  }
}

app.post('/telegram', (req, res) => {
  res.sendStatus(200);
  handleTelegramUpdate(req.body).catch((e) => console.error('[tg]', e.message));
});

app.get('/telegram-setup', async (req, res) => {
  if (!TG_TOKEN) return res.status(400).json({ error: 'TELEGRAM_BOT_TOKEN not set' });
  const host = PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  const url = `${host}/telegram`;
  try {
    const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const j = await r.json();
    res.json({ ok: j.ok, description: j.description, webhook: url });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.use((_req, res) => res.status(404).json({ error: 'not found' }));

app.listen(PORT, () => {
  console.log(`[server] :${PORT} instant-transfer`);
  if (botKeypair) {
    console.log(`[server] VITE_SOLANA_FEE_PAYER=${botKeypair.publicKey.toBase58()}`);
  }
  if (merchantPubkey) {
    console.log(`[server] VITE_MERCHANT_ADDRESS=${merchantPubkey.toBase58()}`);
  }
});
