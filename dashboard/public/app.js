'use strict';

/*
 * Cliente do dashboard de qualidade do ar.
 * O HTML já chega renderizado pelo servidor (SSR). Aqui:
 *  - desenhamos o gráfico a partir do histórico embutido;
 *  - escutamos o SSE (/events) mas só ATUALIZAMOS A EXIBIÇÃO a cada
 *    DISPLAY_INTERVAL (30 s): a telemetria que chega fica num buffer e é
 *    aplicada de uma vez no fim de cada ciclo.
 */

const HISTORY_MAX = 60;
const DISPLAY_INTERVAL = Number(document.body.dataset.displayInterval) || 30000;

// Histórico semeado pelo servidor (SSR) — evita o gráfico "piscar" vazio.
let history = [];
try {
  history = JSON.parse(document.getElementById('bootstrap').textContent) || [];
} catch (_) {
  history = [];
}

// Última telemetria recebida ainda não exibida (aplicada no ciclo de 30 s).
let pending = null;

const canvas = document.getElementById('chart');

// ---------- Helpers ----------
function formatUptime(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const parts = [];
  if (d) parts.push(d + 'd');
  if (h || d) parts.push(h + 'h');
  if (m || h || d) parts.push(m + 'm');
  parts.push(sec + 's');
  return parts.join(' ');
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function setStatus(status) {
  const badge = document.getElementById('statusBadge');
  if (badge) badge.className = 'status-badge status-' + status;
  setText('statusText', status);
}

function setAir(air) {
  if (!air) return;
  const banner = document.getElementById('airBanner');
  if (banner) banner.className = 'air air--' + air.key;
  setText('airVerdict', air.label);
}

// ---------- Gráfico (canvas vanilla, sem libs externas) ----------
function niceRange(values, padRatio) {
  let min = Math.min.apply(null, values);
  let max = Math.max.apply(null, values);
  if (!isFinite(min) || !isFinite(max)) { min = 0; max = 1; }
  if (min === max) { min -= 1; max += 1; }
  const pad = (max - min) * (padRatio || 0.15);
  return { min: min - pad, max: max + pad };
}

function drawChart() {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 600;
  const cssH = canvas.clientHeight || 280;
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const pad = { l: 48, r: 48, t: 14, b: 26 };
  const w = cssW - pad.l - pad.r;
  const h = cssH - pad.t - pad.b;

  const styles = getComputedStyle(document.documentElement);
  const cLine = styles.getPropertyValue('--line').trim() || '#243152';
  const cMuted = styles.getPropertyValue('--muted').trim() || '#8aa0c0';
  const cMq135 = styles.getPropertyValue('--mq135').trim() || '#c084fc';
  const cPm25 = styles.getPropertyValue('--pm25').trim() || '#38bdf8';

  if (!history.length) {
    ctx.fillStyle = cMuted;
    ctx.font = '14px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Aguardando dados do ESP32…', cssW / 2, cssH / 2);
    return;
  }

  const mq = history.map((p) => p.mq135);
  const pm = history.map((p) => p.pm25);
  const mqR = niceRange(mq, 0.2);
  const pmR = niceRange(pm, 0.2);
  const n = history.length;

  const xAt = (i) => pad.l + (n === 1 ? w / 2 : (i / (n - 1)) * w);
  const yMq = (v) => pad.t + h - ((v - mqR.min) / (mqR.max - mqR.min)) * h;
  const yPm = (v) => pad.t + h - ((v - pmR.min) / (pmR.max - pmR.min)) * h;

  // Grade horizontal + rótulos dos dois eixos
  ctx.font = '11px ui-monospace, monospace';
  ctx.textBaseline = 'middle';
  const steps = 4;
  for (let i = 0; i <= steps; i++) {
    const y = pad.t + (i / steps) * h;
    ctx.strokeStyle = cLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(pad.l + w, y);
    ctx.stroke();

    const mqVal = mqR.max - (i / steps) * (mqR.max - mqR.min);
    const pmVal = pmR.max - (i / steps) * (pmR.max - pmR.min);
    ctx.fillStyle = cMq135;
    ctx.textAlign = 'right';
    ctx.fillText(String(Math.round(mqVal)), pad.l - 6, y);
    ctx.fillStyle = cPm25;
    ctx.textAlign = 'left';
    ctx.fillText(pmVal.toFixed(0), pad.l + w + 6, y);
  }

  // Rótulos de tempo (primeiro e último ponto)
  function hhmm(iso) {
    const d = new Date(iso);
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }
  ctx.fillStyle = cMuted;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(hhmm(history[0].t), pad.l, pad.t + h + 8);
  ctx.textAlign = 'right';
  ctx.fillText(hhmm(history[n - 1].t), pad.l + w, pad.t + h + 8);

  // Linhas
  function plot(yFn, values, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    values.forEach((v, i) => {
      const x = xAt(i);
      const y = yFn(v);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // último ponto destacado
    const lastX = xAt(n - 1);
    const lastY = yFn(values[n - 1]);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(lastX, lastY, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }

  plot(yMq, mq, cMq135);
  plot(yPm, pm, cPm25);
}

// ---------- Tabela ----------
function prependRow(entry) {
  const body = document.getElementById('readingsBody');
  if (!body) return;
  const empty = body.querySelector('tr.empty');
  if (empty) empty.remove();

  const tr = document.createElement('tr');
  tr.className = 'row-new';
  const time = new Date(entry.t).toLocaleTimeString('pt-BR');
  tr.innerHTML =
    '<td>' + time + '</td>' +
    '<td>' + Math.round(Number(entry.mq135)) + '</td>' +
    '<td>' + Number(entry.pm25).toFixed(1) + '</td>' +
    '<td>' + entry.count + '</td>';
  body.insertBefore(tr, body.firstChild);

  while (body.children.length > HISTORY_MAX) {
    body.removeChild(body.lastChild);
  }
}

// ---------- Aplica a telemetria pendente (chamado a cada DISPLAY_INTERVAL) ----------
function flushPending() {
  if (!pending) return;
  const payload = pending;
  pending = null;

  const entry = payload.entry;
  history.push(entry);
  if (history.length > HISTORY_MAX) history.shift();

  setText('mq135Value', String(Math.round(Number(entry.mq135))));
  setText('pm25Value', Number(entry.pm25).toFixed(1));
  setText('countValue', String(entry.count));
  setText('uptimeValue', formatUptime(entry.uptime));
  setText('lastUpdate', new Date(entry.t).toLocaleString('pt-BR'));
  setText('airMq135', String(Math.round(Number(entry.mq135))));
  setText('airPm25', Number(entry.pm25).toFixed(1));
  if (payload.device) setText('deviceName', payload.device);
  if (payload.status) setStatus(payload.status);
  if (payload.air) setAir(payload.air);

  prependRow(entry);
  drawChart();
}

// ---------- SSE ----------
function connect() {
  const es = new EventSource('/events');

  es.addEventListener('snapshot', (e) => {
    try {
      const snap = JSON.parse(e.data);
      if (Array.isArray(snap.history) && snap.history.length >= history.length) {
        history = snap.history.slice(-HISTORY_MAX);
        drawChart();
      }
      if (snap.status) setStatus(snap.status);
      if (snap.air) setAir(snap.air);
    } catch (_) {}
  });

  // Telemetria fica pendente e só é exibida no ciclo de 30 s.
  es.addEventListener('telemetry', (e) => {
    try { pending = JSON.parse(e.data); } catch (_) {}
  });

  // Status de conexão (online/offline) é aplicado de imediato.
  es.addEventListener('status', (e) => {
    try { setStatus(JSON.parse(e.data).status); } catch (_) {}
  });

  // O EventSource reconecta sozinho; só registramos o erro.
  es.onerror = () => console.warn('[dashboard] SSE desconectado, tentando reconectar…');
}

// ---------- Init ----------
window.addEventListener('resize', drawChart);
drawChart();
connect();
// A exibição dos dados de sensor é atualizada na cadência configurada (30 s).
setInterval(flushPending, DISPLAY_INTERVAL);
