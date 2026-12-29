// PTRE v5 - exclusivo Gaspra BR 185 | Kepler v3.4 | discord.js v14
import { Client, GatewayIntentBits, Events } from 'discord.js';

const TOKEN = process.env.DISCORD_TOKEN;
const TEAM_KEY = process.env.PTRE_TEAM_KEY_GASPRA || process.env.PTRE_TEAM_KEY;
const PTRE_ENDPOINT = 'https://ptre.chez.gg/scripts/oglight_import_player_activity.php';
const REFRESH_MS = 6 * 60 * 60 * 1000;

if (!TOKEN) throw new Error('Configure DISCORD_TOKEN no Railway.');
if (!TEAM_KEY) throw new Error('Configure PTRE_TEAM_KEY no Railway.');

const gaspraIds = new Set([100260, 100107, 100023, 100216, 100018, 100012, 100043, 100007, 100006, 100005, 100605, 100079, 100044, 100021, 100108, 100042, 100174, 100266, 100092, 100046, 100113, 100086, 100034, 100091, 100095, 100290, 100070, 100035, 100230, 100061, 100667, 100256, 100051, 100076, 100143, 100121, 100010, 100085, 100016]);
const expectedNames = {"100260": "Excel", "100107": "Gripen", "100023": "semnome", "100216": "IInT3rC3pTaDoR", "100018": "Frank", "100012": "Onimusha", "100043": "suplicio", "100007": "Anonymus", "100006": "NIKAOOO", "100005": "EndopLazmikBirKuluM", "100605": "kdn", "100079": "Gaspar", "100044": "YOSHIMINE", "100021": "SELDIN", "100108": "Coelho Fofinho", "100042": "Semann", "100174": "Nigiri", "100266": "cR3ml1ns", "100092": "XXXX", "100046": "Blood", "100113": "Davy JoNeS", "100086": "Fabio37", "100034": "Principe Trunks", "100091": "NiGeTEEE", "100095": "Mario62", "100290": "Zhalfiriano", "100070": "Papai Smurf", "100035": "Google Planilhas", "100230": "Morween", "100061": "Mirandaplace", "100667": "Albafica", "100256": "Covero0", "100051": "Czar Zibal", "100076": "Frankenstein", "100143": "Biribinha", "100121": "PAIZAO DA 7PC", "100010": "Ahab", "100085": "Seth", "100016": "SpeK"};
const gaspra = {
  country: 'br',
  universe: '185',
  channelName: process.env.GASPRA_CHANNEL_NAME || process.env.CHANNEL_NAME || 'scaner-ptre',
  channelId: process.env.GASPRA_CHANNEL_ID || '',
  playersXml: 'https://s185-br.ogame.gameforge.com/api/players.xml',
  teamKey: TEAM_KEY,
  version: process.env.PTRE_VERSION || '5.2.2',
  players: new Map(),
  playerIds: new Set(),
  allowedIds: gaspraIds,
  loaded: false
};

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

function decodeXmlEntities(value) {
  return value.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[0-9a-f]+);/gi, entity => {
    const named = {
      '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>'
    };
    const lower = entity.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(named, lower)) return named[lower];
    const hex = /^&#x([0-9a-f]+);$/i.exec(entity);
    const dec = /^&#(\d+);$/i.exec(entity);
    const code = hex ? Number.parseInt(hex[1], 16) : dec ? Number.parseInt(dec[1], 10) : -1;
    return code >= 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : entity;
  });
}

function normalizeName(name) {
  return String(name).trim().toLowerCase();
}

function cleanPlayerName(name) {
  // Mantém o comportamento do index.js antigo para apelidos como Nome (123).
  return String(name).replace(/\s*\(\d+\)\s*$/g, '').trim();
}

async function loadPlayers(server) {
  try {
    const response = await fetch(server.playersXml, {
      signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const xml = await response.text();
    const next = new Map();

    for (const tag of xml.matchAll(/<player\b[^>]*\/?\s*>/g)) {
      const attrs = {};
      for (const match of tag[0].matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/g)) {
        attrs[match[1]] = decodeXmlEntities(match[3]);
      }
      if (/^\d+$/.test(attrs.id || '') && attrs.name) {
        next.set(normalizeName(attrs.name), Number(attrs.id));
      }
    }
    if (next.size === 0) throw new Error('API retornou zero jogadores');

    if (server.allowedIds) {
      const known = new Set(next.values());
      const missing = [...server.allowedIds].filter(id => !known.has(id));
      if (missing.length) console.warn('[br-185] IDs ausentes no XML:', missing.join(', '));
      const actualNames = new Map([...next].map(([name,id]) => [id,name]));
      let confirmed = 0;
      for (const id of server.allowedIds) {
        if (!known.has(id)) continue;
        if (actualNames.get(id) === normalizeName(expectedNames[id])) confirmed++;
        else console.warn('[br-185] Nick divergente no XML:', id, expectedNames[id], '=>', actualNames.get(id));
      }
      console.log('[br-185] IDs e nomes conferidos no XML:',confirmed,'/',server.allowedIds.size);
      server.playerIds = known;
    }
    server.players = next;
    server.loaded = true;
    console.log(`[${server.country}-${server.universe}] ${next.size} jogadores carregados`);
  } catch (error) {
    // Em caso de falha temporária, o último mapa válido é preservado.
    console.error(`[${server.country}-${server.universe}] Erro ao ler players.xml: ${error.message}`);
  }
}

function matchesChannel(channel, name, id) {
  if (!channel) return false;
  if (id) return channel.id === id;
  return normalizeName(channel.name || '') === normalizeName(name);
}

function parseActivity(value) {
  const text = String(value).trim();
  if (text === '*') return '*';
  const n = Number.parseInt(text, 10);
  if (!Number.isFinite(n) || n <= 0) return 60;
  if (n <= 15) return '*';
  return Math.min(n, 60);
}

function parseDebris(parts) {
  const index = parts.findIndex(part => part.trim().toLowerCase() === 'cdr');
  if (index < 0) return 0;
  const n = Number.parseInt(parts[index + 1], 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function buildPayload(content, server) {
  const payload = Object.create(null);
  let ignored = 0;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('PTRE_SCAN|') && !line.startsWith('PTRE_ACTIVITY|')) continue;

    const parts = line.split('|');
    if (parts.length !== 12 || parts[1] !== 'br-185' ||
        parts[8] !== 'cdr' || parts[10] !== 'pid' || !/^\d+$/.test(parts[11])) {
      ignored++;
      continue;
    }
    parts.splice(1, 1);
    const name = cleanPlayerName(parts[1]);
    const knownID = server.players.get(normalizeName(name));
    const playerID = Number(parts[10]);
    if (!server.allowedIds.has(playerID) || !server.playerIds.has(playerID) ||
        (knownID && knownID !== playerID)) {
      console.warn('[br-185] ID divergente, fora da lista ou ausente no XML:', playerID, name);
      ignored++;
      continue;
    }

    const coord = parts[2].trim();
    const type = parts[3].trim().toLowerCase();
    const coordinates = /^(\d+):(\d+):(\d+)$/.exec(coord);
    const planetID = Number.parseInt(parts[5], 10);
    const moonID = Number.parseInt(parts[6], 10) || 0;
    if (!coordinates || !Number.isSafeInteger(planetID) || planetID <= 0 ||
        (type !== 'planet' && type !== 'moon')) {
      console.warn(`[${server.country}-${server.universe}] Linha PTRE inválida: ${coord} (${name})`);
      ignored++;
      continue;
    }

    const [, gal, sys, pos] = coordinates;
    if (server.allowedIds && (+gal < 1 || +gal > 5 || +sys < 1 || +sys > 499 || +pos < 1 || +pos > 15)) {
      ignored++;
      continue;
    }
    const cdr = parseDebris(parts);
    if (!payload[coord]) {
      payload[coord] = {
        id: planetID,
        player_id: playerID,
        teamkey: server.teamKey,
        mv: false,
        activity: 60,
        galaxy: Number(gal),
        system: Number(sys),
        position: Number(pos),
        main: false,
        cdr_total_size: cdr
      };
      if (moonID > 0) payload[coord].moon = { id: moonID, activity: 60 };
    }

    const entry = payload[coord];
    entry.cdr_total_size = Math.max(entry.cdr_total_size, cdr);
    if (type === 'planet') entry.activity = parseActivity(parts[4]);
    if (type === 'moon' && moonID > 0) {
      if (!entry.moon) entry.moon = { id: moonID, activity: 60 };
      entry.moon.activity = parseActivity(parts[4]);
    }
  }

  return { payload, ignored };
}

async function sendToPtre(payload, server) {
  const url = new URL(PTRE_ENDPOINT);
  url.searchParams.set('tool', 'oglight');
  url.searchParams.set('team_key', server.teamKey);
  url.searchParams.set('country', server.country);
  url.searchParams.set('univers', server.universe);
  url.searchParams.set('version', server.version);

  const total = Object.keys(payload).length;
  console.log(`[${server.country}-${server.universe}] Enviando ${total} posições ao PTRE`);
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000)
  });
  const result = await response.text();
  if (!response.ok) {
    throw new Error(`PTRE HTTP ${response.status}: ${result.slice(0, 300)}`);
  }
  console.log(`[${server.country}-${server.universe}] Resposta PTRE: ${result.slice(0, 500)}`);
}


client.once(Events.ClientReady, async () => {
  console.log('[br-185] Discord conectado. Canal:', gaspra.channelId || gaspra.channelName);
  await loadPlayers(gaspra);
  setInterval(() => loadPlayers(gaspra), REFRESH_MS).unref();
});

client.on(Events.MessageCreate, async message => {
  try {
    if (!message.content || message.author?.id === client.user?.id) return;
    if (!matchesChannel(message.channel, gaspra.channelName, gaspra.channelId)) return;
    if (!message.content.includes('|br-185|')) return;
    if (!gaspra.loaded) {
      console.warn('[br-185] API de jogadores ainda indisponível');
      return;
    }
    const { payload, ignored } = buildPayload(message.content, gaspra);
    if (ignored) console.warn('[br-185] Linhas ignoradas:', ignored);
    if (Object.keys(payload).length) await sendToPtre(payload, gaspra);
  } catch (error) {
    console.error('[br-185] Falha ao processar mensagem:', error.message);
  }
});

client.login(TOKEN).catch(error => {
  console.error(`Falha ao conectar ao Discord: ${error.message}`);
  process.exitCode = 1;
});
