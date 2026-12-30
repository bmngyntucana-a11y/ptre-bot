// PTRE v8.1 - Gaspra BR 185 | alvos definidos pelo Kepler | discord.js v14
import { createHash } from 'node:crypto';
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

async function loadPlayers(server) {
  try {
    const response = await fetch(server.playersXml, {
      signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const xml = await response.text();
    const next = new Set();

    for (const tag of xml.matchAll(/<player\b[^>]*>/g)) {
      const match = /\sid\s*=\s*(["'])(\d+)\1/.exec(tag[0]);
      if (!match) continue;
      const id = Number(match[2]);
      if (Number.isSafeInteger(id) && id > 0) next.add(id);
    }
    if (!next.size) throw new Error('API retornou zero jogadores');

    server.playerIds = next;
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
  const names = new Map();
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
    const name = parts[1].trim();
    const playerID = Number(parts[10]);
    if (!server.playerIds.has(playerID)) {
      console.warn('[br-185] ID ausente no XML:', playerID);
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
    if (+gal < 1 || +gal > 5 || +sys < 1 || +sys > 499 || +pos < 1 || +pos > 15) {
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
    if (entry.player_id !== playerID || entry.id !== planetID) { ignored++; continue; }
    if (name) names.set(playerID,name);
    entry.cdr_total_size = Math.max(entry.cdr_total_size, cdr);
    if (type === 'planet') entry.activity = parseActivity(parts[4]);
    if (type === 'moon' && moonID > 0) {
      if (!entry.moon) entry.moon = { id: moonID, activity: 60 };
      entry.moon.activity = parseActivity(parts[4]);
    }
  }

  return { payload, names, ignored };
}

function detalhe(etapa, http, data) {
  function safe(v) {
    if (!['string','number'].includes(typeof v)) return '';
    let str = String(v);
    for (const secret of [TEAM_KEY,TOKEN,relayID,sourceHook]) {
      if (!secret) continue;
      for (const form of [secret,encodeURIComponent(secret)]) str=str.split(form).join('[oculto]');
    }
    return str.replace(/https?:\/\/\S+/gi,'[url]').replace(/\bTM-[\w-]+/gi,'[oculto]')
      .replace(/[\w-]{25,}/g,'[oculto]').replace(/[\x00-\x1f]+/g,' ').slice(0,320);
  }
  const msg=[data?.message,data?.error,data?.alert,data?.message_debug]
    .map(safe).filter(Boolean).join(' | ').slice(0,500);
  console.warn('[PTRE_DIAG]',JSON.stringify({etapa,http,codigo:safe(data?.code),
    player_id_configurado:/^[1-9]\d*$/.test(owner),motivo:msg || 'sem mensagem legivel'}));
}

async function respostaPTRE(response,etapa) {
  let data;
  try { data=await response.json(); } catch { data=null; }
  if (!response.ok || Number(data?.code)!==1) {
    detalhe(etapa,response.status,data);
    throw new Error(!response.ok ? 'HTTP_'+response.status : data ? 'RECUSADO' : 'FORMATO');
  }
  return data;
}

function conferirLote(data,payload,http) {
  const valid=Number(data.positions_valid_count);
  const dropped=Number(data.positions_dropped_count);
  const rows=Object.entries(payload);
  const seen=new Set();
  const dbg=String(data.message_debug || '');
  const re=/\[br-185-(\d+)\]\s*(\d+)[.:](\d+)[.:](\d+)[PL]:/gi;
  for (const m of dbg.matchAll(re)) {
    const key=[+m[2],+m[3],+m[4]].join(':');
    if (payload[key]?.player_id!==Number(m[1])) { seen.clear(); break; }
    seen.add(key);
  }
  if (dropped>0 && valid+dropped===rows.length && seen.size===valid) {
    for (const [coord,entry] of rows) {
      if (!seen.has(coord)) console.warn('[POSICAO_NAO_LISTADA]',entry.player_id,coord,
        'confirmado_na_equipe=',confirmed.has(entry.player_id));
    }
  } else console.warn('[LOTE_SEM_DETALHE] sem identificacao individual confiavel');
  detalhe('ATIVIDADE_PARCIAL',http,data);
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
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000)
  });
  const data = await respostaPTRE(response, 'ATIVIDADE');
  const complete = Number(data.positions_valid_count)===total &&
    Number(data.positions_dropped_count)===0 && Number(data.activity_count)>0;
  if (!complete) conferirLote(data,payload,response.status);
  console.log(complete ? '[ATIVIDADE_OK]' : '[ATIVIDADE_VERIFICAR]',
    'validas=',data.positions_valid_count,'total=',total,'atividades=',data.activity_count,
    'descartadas=',data.positions_dropped_count,'ids=',[...new Set(Object.values(payload).map(p=>p.player_id))].join(','));
}

// Gaspra BR. Sincronização experimental de alvos compartilhados.
// Referência de formato: https://openuserjs.org/scripts/GeGe_GM/EasyPTRE/source
// O canal recebe os dados reais do Kepler. Nenhuma lista fixa de alvos.
// PTRE_SYNC_TARGETS=0 desliga apenas a sincronização de alvos.
// PTRE_PRIVATE_IDS=100001,100002 impede que esses IDs sejam adicionados à lista.
// PTRE_PLAYER_ID e PTRE_CLIENT_ID são opcionais. Não use IDs de terceiros.
// GASPRA_WEBHOOK_ID contém apenas o número do webhook, nunca a URL ou o token.
const syncOn = process.env.PTRE_SYNC_TARGETS !== '0';
const sourceHook = process.env.GASPRA_WEBHOOK_ID || '1499318598790021140';
const hidden = new Set((process.env.PTRE_PRIVATE_IDS || '').split(',').map(Number));
const owner = process.env.PTRE_PLAYER_ID || '';
const relayID = process.env.PTRE_CLIENT_ID || createHash('sha256')
  .update('br185-ptre-relay-' + sourceHook).digest('hex').slice(0,26);
const pending = new Map();
const confirmed = new Set();
const linked = new Set();
let syncing = false;
let warnedSource = false;
let nextSync = 0;
let failures = 0;

function table(id) {
  return 'https://ptre.chez.gg/advanced_activity_table.php?country=br&univers=185&player_id=' + id;
}

function observe(payload, names) {
  for (const {player_id:id} of Object.values(payload)) {
    const pseudo = names.get(id);
    if (!pseudo || hidden.has(id) || id === Number(owner)) continue;
    if (!linked.has(id)) {
      console.log('[TABELA]', id, table(id));
      linked.add(id);
    }
    if (syncOn && !confirmed.has(id)) pending.set(id,pseudo);
  }
}

// A operação de alvos nunca bloqueia a de atividades.
async function targetRequest(records) {
  const url = new URL('https://ptre.chez.gg/scripts/api_sync_data_v2.php');
  const params = {tool:'ptre-relay',country:'br',univers:'185',version:'8.1.0',
    team_key:TEAM_KEY,ptre_id:relayID,ui_lang:'br'};
  if (/^[1-9]\d*$/.test(owner)) params.current_player_id = owner;
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({push:records ? {targets:records} : {},pull:['targets']})
  });
  const json = await respostaPTRE(response, records ? 'GRAVAR_ALVOS' : 'LER_ALVOS');
  const list = json?.data?.targets;
  if (!Array.isArray(list)) throw new Error('LISTA_AUSENTE');
  const result = new Map();
  for (const row of list) {
    const id = Number(row?.id);
    if (!Number.isSafeInteger(id) || id<=0 || typeof row.pseudo!=='string' ||
        !row.pseudo.trim() || result.has(id)) throw new Error('LISTA_INVALIDA');
    result.set(id,{id:row.id,pseudo:row.pseudo});
  }
  return result;
}

async function syncTargets() {
  if (!syncOn || syncing || !pending.size || Date.now()<nextSync) return;
  syncing = true;
  try {
    const batch = new Map(pending);
    const previous = await targetRequest();
    const merged = new Map(previous);
    for (const [id,pseudo] of batch) {
      if (!merged.has(id)) merged.set(id,{id,pseudo});
    }
    if (merged.size>300) throw new Error('LIMITE_300');
    const changed = merged.size!==previous.size;
    const after = changed ? await targetRequest([...merged.values()]) : previous;
    if ([...previous.keys()].some(id=>!after.has(id))) throw new Error('LISTA_INCOMPLETA');
    let missing=0;
    for (const id of batch.keys()) {
      if (after.has(id)) {
        confirmed.add(id);
        pending.delete(id);
        console.log('[ALVO_CONFIRMADO]',id,table(id));
      } else {
        missing++;
        console.warn('[ALVO_NAO_CONFIRMADO]',id);
      }
    }
    console.log('[ALVOS] solicitados=',batch.size,'confirmados=',batch.size-missing,
      'pendentes=',pending.size,'total_equipe=',after.size);
    if (missing) throw new Error('PARCIAL');
    failures=0;
    nextSync=Date.now()+60000;
  } catch (e) {
    const reason=/^(HTTP_\d+|FORMATO|RECUSADO|LISTA_AUSENTE|LISTA_INVALIDA|LISTA_INCOMPLETA|LIMITE_300|PARCIAL)$/.test(e.message)
      ? e.message : 'REDE_OU_FORMATO';
    if (['HTTP_401','HTTP_403','LISTA_INCOMPLETA'].includes(reason)) {
      nextSync=Infinity;
      console.warn('[ALVOS_SUSPENSOS]',reason,'| revise a configuração antes de reiniciar. Atividades continuam.');
      return;
    }
    const wait=Math.min(3600,120*2**Math.min(failures++,5));
    nextSync=Date.now()+wait*1000;
    console.warn('[ALVOS_PENDENTES]',reason,'quantidade=',pending.size,
      'nova_tentativa_s=',wait,'| envio de atividades independente');
  } finally { syncing=false; }
}
setInterval(syncTargets,65000).unref();

const fila = [];
let ultimo = 0;
let pronto = 0;
let canal = 0;
let aviso = 0;

async function processar(item) {
  const { id, texto, chegada } = item;
  try {
    const { payload, names, ignored } = buildPayload(texto, gaspra);
    const n = Object.keys(payload).length;
    if (ignored) console.warn(id, 'Linhas ignoradas:', ignored);
    if (!n) return;
    observe(payload,names);
    const inicio = Date.now();
    console.log(id, 'posicoes=' + n, 'interno_ms=' + (inicio - chegada));
    await sendToPtre(payload, gaspra);
    console.log(id, 'ptre_ms=' + (Date.now() - inicio));
  } catch (e) {
    console.error(id, 'Falha no lote:', /^(HTTP_\d+|FORMATO|RECUSADO)$/.test(e.message) ? e.message : 'REDE_OU_FORMATO');
  }
}

async function atualizar() {
  const anterior = gaspra.playerIds;
  await loadPlayers(gaspra);
  const ok = anterior !== gaspra.playerIds;
  setTimeout(atualizar, ok ? REFRESH_MS : 10000).unref();
  if (!gaspra.loaded) return;
  while (fila.length) {
    const item = fila.shift();
    if (Date.now() - item.chegada <= 60000) {
      await processar(item);
    } else {
      console.warn(item.id, 'Lote expirou aguardando XML');
    }
  }
}

client.once(Events.ClientReady, () => {
  pronto = Date.now();
  console.log('[ALVOS] sincronizacao=',syncOn,'| somente webhook de dados do Kepler');
  console.log('[br-185] v8.1 Discord conectado:', gaspra.channelId || gaspra.channelName);
  setInterval(() => {
    const agora = Date.now();
    const segundos = Math.floor((agora - (ultimo || pronto)) / 1000);
    if (segundos >= 30 && agora - aviso >= 30000) {
      aviso = agora;
      console.log('[br-185] Sem lote ha', segundos, 's | canal_ms=',
        canal ? agora - canal : 'sem mensagens',
        'XML=', gaspra.loaded, 'fila=', fila.length, 'Discord=', client.isReady());
    }
  }, 5000).unref();
});

client.on(Events.MessageCreate, m => {
  if (m.author?.id === client.user?.id) return;
  if (!matchesChannel(m.channel, gaspra.channelName, gaspra.channelId)) return;
  if (m.webhookId !== sourceHook) {
    if (!warnedSource && m.content?.includes('|br-185|')) {
      console.warn('[ORIGEM_IGNORADA] confira GASPRA_WEBHOOK_ID');
      warnedSource=true;
    }
    return;
  }
  canal = Date.now();
  if (!/^\s*PTRE_(SCAN|ACTIVITY)\|br-185\|/m.test((m.content || '').trim())) return;
  const item = { id: m.id, texto: m.content, chegada: canal };
  console.log(m.id, 'discord_ms=' + (canal - m.createdTimestamp),
    'intervalo_ms=' + (canal - (ultimo || pronto || canal)));
  ultimo = canal;
  if (gaspra.loaded) return void processar(item);
  if (fila.length >= 100) console.warn(fila.shift().id, 'Fila cheia, lote removido');
  fila.push(item);
  console.log(m.id, 'Aguardando XML, fila=', fila.length);
});

void atualizar();
client.login(TOKEN).catch(error => {
  console.error('Falha ao conectar ao Discord:', error.message);
  process.exit(1);
});
