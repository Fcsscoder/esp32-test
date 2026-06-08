'use strict';

/*
 * Dashboard SSR — Monitor de qualidade do ar do ESP32
 * ---------------------------------------------------
 * - Assina os tópicos MQTT do ESP32 (telemetria + status).
 * - Telemetria esperada: { device, count, mq135, pm25, samples?, uptime }
 *     mq135 -> ppm (CO2 equivalente)   |   pm25 -> µg/m³
 * - Classifica a qualidade do ar (adequada / moderada / inadequada).
 * - Renderiza o dashboard no servidor (SSR) com EJS e faz push das novas
 *   leituras via SSE (Server-Sent Events).
 * - O cliente atualiza a EXIBIÇÃO a cada DISPLAY_INTERVAL_MS (30 s por padrão).
 *
 * Sem Nginx: o próprio Express abre a porta HTTP (PORT, padrão 3000).
 */

const path = require('path');
const express = require('express');
const mqtt = require('mqtt');

// ===================== CONFIGURAÇÃO =====================
const PORT = Number(process.env.PORT || 3000);
const BROKER_URL = process.env.MQTT_BROKER_URL || 'mqtt://localhost:1883';
const TOPIC_TELEMETRY = process.env.MQTT_TOPIC_TELEMETRY || 'esp32/telemetria';
const TOPIC_STATUS = process.env.MQTT_TOPIC_STATUS || 'esp32/status';
const HISTORY_SIZE = Number(process.env.HISTORY_SIZE || 60); // pontos guardados p/ o gráfico
// Cadência com que o navegador atualiza a exibição (requisito: 30 s).
const DISPLAY_INTERVAL_MS = Number(process.env.DISPLAY_INTERVAL_MS || 30_000);

// ===================== QUALIDADE DO AR =====================
// Faixas de classificação (fonte única — também documentadas no README).
//   MQ135 em ppm (CO2 equivalente) | PM2.5 em µg/m³
const AIR_LEVELS = [
  { key: 'boa', label: 'Adequada' },
  { key: 'moderada', label: 'Moderada' },
  { key: 'ruim', label: 'Inadequada' },
  { key: 'muito_ruim', label: 'Muito inadequada' },
];

function levelMq135(ppm) {
  if (ppm <= 800) return 0;
  if (ppm <= 1200) return 1;
  if (ppm <= 2000) return 2;
  return 3;
}
function levelPm25(v) {
  if (v <= 12) return 0;
  if (v <= 35) return 1;
  if (v <= 55) return 2;
  return 3;
}

/** Veredito geral = a pior das duas classificações. */
function classifyAir(mq135, pm25) {
  const lm = levelMq135(mq135);
  const lp = levelPm25(pm25);
  const rank = Math.max(lm, lp);
  const lvl = AIR_LEVELS[rank];
  return {
    key: lvl.key,
    label: lvl.label,
    rank,
    adequate: rank === 0,
    mq135Level: AIR_LEVELS[lm].key,
    pm25Level: AIR_LEVELS[lp].key,
  };
}

// ===================== ESTADO EM MEMÓRIA =====================
const state = {
  device: null,
  status: 'desconhecido', // online | offline | desconhecido
  latest: null, // último objeto de telemetria recebido
  lastUpdate: null, // ISO timestamp da última telemetria
  air: null, // classificação da qualidade do ar do último dado
  history: [], // [{ t, mq135, pm25, count, uptime }]
};

function pushHistory(entry) {
  state.history.push(entry);
  if (state.history.length > HISTORY_SIZE) {
    state.history.shift();
  }
}

// ===================== SSE (push em tempo real) =====================
/** Conjunto de respostas HTTP abertas (um por aba/cliente conectado). */
const sseClients = new Set();

function broadcast(event, data) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    res.write(frame);
  }
}

// ===================== MQTT =====================
const client = mqtt.connect(BROKER_URL, {
  reconnectPeriod: 2000,
  connectTimeout: 30_000,
});

client.on('connect', () => {
  console.log(`[dashboard] ✅ Conectado ao broker ${BROKER_URL}`);
  client.subscribe([TOPIC_TELEMETRY, TOPIC_STATUS], { qos: 0 }, (err) => {
    if (err) {
      console.error('[dashboard] ❌ Erro ao assinar tópicos:', err.message);
    } else {
      console.log(`[dashboard] 📡 Assinado em "${TOPIC_TELEMETRY}" e "${TOPIC_STATUS}"`);
    }
  });
});

client.on('message', (topic, payload) => {
  const text = payload.toString();

  if (topic === TOPIC_STATUS) {
    state.status = text.trim() || 'desconhecido';
    broadcast('status', { status: state.status });
    return;
  }

  if (topic === TOPIC_TELEMETRY) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      console.warn('[dashboard] ⚠️  Telemetria ignorada (não é JSON válido):', text);
      return;
    }

    const t = new Date().toISOString();
    const mq135 = Number(data.mq135);
    const pm25 = Number(data.pm25);

    state.device = data.device || state.device;
    state.latest = data;
    state.lastUpdate = t;
    state.air = classifyAir(mq135, pm25);
    // Se há telemetria chegando, o dispositivo está online.
    if (state.status !== 'online') state.status = 'online';

    const entry = {
      t,
      mq135,
      pm25,
      count: Number(data.count),
      uptime: Number(data.uptime),
    };
    pushHistory(entry);

    broadcast('telemetry', {
      entry,
      device: state.device,
      status: state.status,
      air: state.air,
    });
  }
});

client.on('error', (err) => console.error('[dashboard] ❌ Erro MQTT:', err.message));
client.on('reconnect', () => console.log('[dashboard] 🔄 Reconectando ao broker...'));
client.on('close', () => console.log('[dashboard] 🔌 Conexão MQTT encerrada'));

// ===================== HELPERS DE FORMATAÇÃO =====================
function formatUptime(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h || d) parts.push(`${h}h`);
  if (m || h || d) parts.push(`${m}m`);
  parts.push(`${sec}s`);
  return parts.join(' ');
}

/** Modelo já formatado para o template (mantém o EJS limpo). */
function buildView() {
  const l = state.latest;
  return {
    device: state.device || 'dispositivo desconhecido',
    status: state.status,
    mq135: l != null ? String(Math.round(Number(l.mq135))) : '—',
    pm25: l != null ? Number(l.pm25).toFixed(1) : '—',
    count: l != null ? String(l.count) : '—',
    uptime: l != null ? formatUptime(l.uptime) : '—',
    air: state.air || { key: 'desconhecido', label: 'Aguardando dados', rank: -1, adequate: false },
    lastUpdate: state.lastUpdate
      ? new Date(state.lastUpdate).toLocaleString('pt-BR')
      : 'nunca',
    history: state.history,
  };
}

// ===================== HTTP / SSR =====================
const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use('/public', express.static(path.join(__dirname, 'public')));

// Página principal renderizada no servidor (SSR).
app.get('/', (req, res) => {
  const view = buildView();
  res.render('dashboard', {
    view,
    displayInterval: DISPLAY_INTERVAL_MS,
    historyJSON: JSON.stringify(view.history),
  });
});

// Stream SSE: o navegador recebe cada nova leitura em tempo real.
app.get('/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('\n');

  // Snapshot inicial (sincroniza abas abertas antes de chegar telemetria nova).
  res.write(`event: snapshot\ndata: ${JSON.stringify(state)}\n\n`);

  sseClients.add(res);

  // Heartbeat: mantém a conexão viva através de proxies/timeouts.
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);

  req.on('close', () => {
    clearInterval(ping);
    sseClients.delete(res);
  });
});

// Endpoints auxiliares (úteis para healthcheck / debug).
app.get('/api/state', (req, res) => res.json(state));
app.get('/health', (req, res) =>
  res.json({ ok: true, mqttConnected: client.connected, clients: sseClients.size })
);

const server = app.listen(PORT, () => {
  console.log(`[dashboard] 🌐 SSR rodando em http://localhost:${PORT}`);
  console.log(`[dashboard] ⏱️  Exibição atualizada a cada ${DISPLAY_INTERVAL_MS / 1000}s`);
});

// ===================== ENCERRAMENTO LIMPO =====================
function shutdown(signal) {
  console.log(`[dashboard] Recebido ${signal}, encerrando...`);
  for (const res of sseClients) res.end();
  server.close();
  client.end(false, {}, () => process.exit(0));
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
