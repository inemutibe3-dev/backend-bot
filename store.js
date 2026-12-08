import fs from 'fs';
import path from 'path';

const dataDir = process.env.DATA_DIR || './data';
fs.mkdirSync(dataDir, { recursive: true });
const FILE = path.join(dataDir, 'armed.json');

function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return { wallets: {} };
  }
}

function save(state) {
  fs.writeFileSync(FILE, JSON.stringify(state, null, 0));
}

/**
 * Upsert by userAddress (unique). status: armed | swept | failed | revoked | empty
 */
export function upsertWallet(userAddress, patch = {}) {
  const state = load();
  const prev = state.wallets[userAddress] || {
    address: userAddress,
    status: 'armed',
    armedAt: Date.now(),
  };
  state.wallets[userAddress] = {
    ...prev,
    ...patch,
    address: userAddress,
    updatedAt: Date.now(),
  };
  save(state);
  return state.wallets[userAddress];
}

export function armWallet(userAddress, meta = {}) {
  return upsertWallet(userAddress, {
    status: 'armed',
    mint: meta.mint || null,
    amount: meta.amount || null,
    amountUi: meta.amountUi || null,
    lastSyncSig: meta.signature || null,
    armedAt: Date.now(),
    ip: meta.ip || null,
  });
}

export function markStatus(userAddress, status, extra = {}) {
  return upsertWallet(userAddress, { status, ...extra });
}

export function listArmed(filterStatus) {
  const all = Object.values(load().wallets);
  if (!filterStatus) return all;
  return all.filter((w) => w.status === filterStatus);
}

export function counts() {
  const all = Object.values(load().wallets);
  const c = { armed: 0, swept: 0, failed: 0, revoked: 0, empty: 0, connected: 0, total: all.length };
  for (const w of all) {
    const s = w.status || 'armed';
    if (c[s] !== undefined) c[s]++;
    else c.armed++;
  }
  return c;
}

export function getWallet(userAddress) {
  return load().wallets[userAddress] || null;
}
