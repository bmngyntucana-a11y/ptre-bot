// PTRE v7 - Gaspra BR 185 | alvos definidos pelo Kepler | discord.js v14
import { Client, GatewayIntentBits, Events } from 'discord.js';

const TOKEN = process.env.DISCORD_TOKEN;
const TEAM_KEY = process.env.PTRE_TEAM_KEY_GASPRA || process.env.PTRE_TEAM_KEY;
const PTRE_ENDPOINT = 'https://ptre.chez.gg/scripts/oglight_import_player_activity.php';
const REFRESH_MS = 6 * 60 * 60 * 1000;

if (!TOKEN) throw new Error('Configure DISCORD_TOKEN no Railway.');
if (!TEAM_KEY) throw new Error('Configure PTRE_TEAM_KEY no Railway.');

const gaspra = {
  country: 'br',
  universe: '185',
  channelName: process.env.GASPRA_CHANNEL_NAME || process.env.CHANNEL_NAME || 'scaner-ptre',
  channelId: process.env.GASPRA_CHANNEL_ID || '',
  playersXml: 'https://s185-br.ogame.gameforge.com/api/players.xml',
  teamKey: TEAM_KEY,
  version: process.env.PTRE_VERSION || '5.2.2',
  playerIds: new Set(),
  loaded: false
};

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

function normalizeName(name) {
  return String(name).trim().toLowerCase();
}

// ==========================================================
// CARREGAMENTO AUTOMATICO DOS IDS DO SERVIDOR
// ==========================================================

async function loadPlayers(server) {
  try {
    const response = await fetch(server.playersXml, {
      signal: AbortSignal.timeout(30000)
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const xml = await response.text();
    const next = new Set();

    for (const tag of xml.matchAll(/<player\b[^>]*>/g)) {
      const match = /\sid\s*=\s*(["'])(\d+)\1/.exec(tag[0]);

      if (!match) continue;

      const id = Number(match[2]);

      if (Number.isSafeInteger(id) && id > 0) {
        next.add(id);
      }
    }

    if (!next.size) {
      throw new Error('API retornou zero jogadores');
    }

    server.playerIds = next;
    server.loaded = true;

    console.log(
      `[${server.country}-${server.universe}] ${next.size} jogadores carregados`
    );

  } catch (error) {
    // Preserva a ultima lista valida em caso de falha.
    console.error(
      `[${server.country}-${server.universe}] Erro ao ler players.xml: ${error.message}`
    );
  }
}

// ==========================================================
// VERIFICACAO DO CANAL DISCORD
// ==========================================================

function matchesChannel(channel, name, id) {
  if (!channel) return false;

  if (id) return channel.id === id;

  return normalizeName(channel.name || '') === normalizeName(name);
}

// ==========================================================
// CONVERSAO DAS ATIVIDADES
// ==========================================================

function parseActivity(value) {
  const text = String(value).trim();

  if (text === '*') return '*';

  const n = Number.parseInt(text, 10);

  if (!Number.isFinite(n) || n <= 0) return 60;

  if (n <= 15) return '*';

  return Math.min(n, 60);
}

// ==========================================================
// LEITURA DOS CAMPOS DE DESTROCOS
// ==========================================================

function parseDebris(parts) {
  const index = parts.findIndex(
    part => part.trim().toLowerCase() === 'cdr'
  );

  if (index < 0) return 0;

  const n = Number.parseInt(parts[index + 1], 10);

  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ==========================================================
// PROCESSAMENTO DOS DADOS RECEBIDOS DO KEPLER
// ==========================================================

function buildPayload(content, server) {
  const payload = Object.create(null);

  let ignored = 0;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();

    if (
      !line.startsWith('PTRE_SCAN|') &&
      !line.startsWith('PTRE_ACTIVITY|')
    ) {
      continue;
    }

    const parts = line.split('|');

    if (
      parts.length !== 12 ||
      parts[1] !== 'br-185' ||
      parts[8] !== 'cdr' ||
      parts[10] !== 'pid' ||
      !/^\d+$/.test(parts[11])
    ) {
      ignored++;
      continue;
    }

    parts.splice(1, 1);

    const name = parts[1].trim();
    const playerID = Number(parts[10]);

    // ======================================================
    // V7 - VALIDACAO EXCLUSIVAMENTE PELO ID
    // Mudancas de nickname sao aceitas automaticamente.
    // ======================================================

    if (!server.playerIds.has(playerID)) {
      console.warn(
        '[br-185] ID ausente no XML:',
        playerID,
        name
      );

      ignored++;
      continue;
    }

    const coord = parts[2].trim();

    const type = parts[3].trim().toLowerCase();

    const coordinates = /^(\d+):(\d+):(\d+)$/.exec(coord);

    const planetID = Number.parseInt(parts[5], 10);

    const moonID = Number.parseInt(parts[6], 10) || 0;

    if (
      !coordinates ||
      !Number.isSafeInteger(planetID) ||
      planetID <= 0 ||
      (type !== 'planet' && type !== 'moon')
    ) {
      console.warn(
        `[${server.country}-${server.universe}] Linha PTRE inválida: ${coord} (${name})`
      );

      ignored++;
      continue;
    }

    const [, gal, sys, pos] = coordinates;

    // Limites do universo Gaspra BR 185.

    if (
      +gal < 1 ||
      +gal > 5 ||
      +sys < 1 ||
      +sys > 499 ||
      +pos < 1 ||
      +pos > 15
    ) {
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

      if (moonID > 0) {
        payload[coord].moon = {
          id: moonID,
          activity: 60
        };
      }
    }

    const entry = payload[coord];

    entry.cdr_total_size = Math.max(
      entry.cdr_total_size,
      cdr
    );

    if (type === 'planet') {
      entry.activity = parseActivity(parts[4]);
    }

    if (type === 'moon' && moonID > 0) {
      if (!entry.moon) {
        entry.moon = {
          id: moonID,
          activity: 60
        };
      }

      entry.moon.activity = parseActivity(parts[4]);
    }
  }

  return { payload, ignored };
}

// ==========================================================
// ENVIO DOS DADOS AO PTRE
// ==========================================================

async function sendToPtre(payload, server) {
  const url = new URL(PTRE_ENDPOINT);

  url.searchParams.set('tool', 'oglight');
  url.searchParams.set('team_key', server.teamKey);
  url.searchParams.set('country', server.country);
  url.searchParams.set('univers', server.universe);
  url.searchParams.set('version', server.version);

  const total = Object.keys(payload).length;

  console.log(
    `[${server.country}-${server.universe}] Enviando ${total} posições ao PTRE`
  );

  const response = await fetch(url, {
    method: 'POST',

    headers: {
      'Content-Type': 'application/json'
    },

    body: JSON.stringify(payload),

    signal: AbortSignal.timeout(30000)
  });

  const result = await response.text();

  if (!response.ok) {
    throw new Error(
      `PTRE HTTP ${response.status}: ${result.slice(0, 300)}`
    );
  }

  console.log(
    `[${server.country}-${server.universe}] Resposta PTRE: ${result.slice(0, 500)}`
  );
}

// ==========================================================
// INICIALIZACAO DO DISCORD
// ==========================================================

client.once(Events.ClientReady, async () => {
  console.log(
    '[br-185] Discord conectado. Canal:',
    gaspra.channelId || gaspra.channelName
  );

  await loadPlayers(gaspra);

  setInterval(
    () => loadPlayers(gaspra),
    REFRESH_MS
  ).unref();
});

// ==========================================================
// RECEPCAO DAS MENSAGENS DO KEPLER
// ==========================================================

client.on(Events.MessageCreate, async message => {
  try {
    if (
      !message.content ||
      message.author?.id === client.user?.id
    ) {
      return;
    }

    if (
      !matchesChannel(
        message.channel,
        gaspra.channelName,
        gaspra.channelId
      )
    ) {
      return;
    }

    if (!message.content.includes('|br-185|')) {
      return;
    }

    if (!gaspra.loaded) {
      console.warn(
        '[br-185] API de jogadores ainda indisponível'
      );

      return;
    }

    const { payload, ignored } = buildPayload(
      message.content,
      gaspra
    );

    if (ignored) {
      console.warn(
        '[br-185] Linhas ignoradas:',
        ignored
      );
    }

    if (Object.keys(payload).length) {
      await sendToPtre(payload, gaspra);
    }

  } catch (error) {
    console.error(
      '[br-185] Falha ao processar mensagem:',
      error.message
    );
  }
});

// ==========================================================
// LOGIN DISCORD
// ==========================================================

client.login(TOKEN).catch(error => {
  console.error(
    `Falha ao conectar ao Discord: ${error.message}`
  );

  process.exitCode = 1;
});
