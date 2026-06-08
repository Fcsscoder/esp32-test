'use strict';

/*
 * Cliente do dashboard.
 * O HTML já chega renderizado pelo servidor (SSR). Aqui apenas:
 *  - desenhamos o gráfico a partir do histórico embutido;
 *  - escutamos o SSE (/events) e atualizamos os valores em tempo real.
 */

const HISTORY_MAX = 60;

// Histórico semeado pelo servidor (SSR) — evita o gráfico "piscar" vazio.
let history = [];
try {
  history = JSON.parse(document.getElementById('bootstrap').textContent) || [];
} catch (_) {
  history = [];
}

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

  const pad = { l: 42, r: 44, t: 14, b: 26 };
  const w = cssW - pad.l - pad.r;
  const h = cssH - pad.t - pad.b;

  const styles = getComputedStyle(document.documentElement);
  const cLine = styles.getPropertyValue('--line').trim() || '#243152';
  const cMuted = styles.getPropertyValue('--muted').trim() || '#8aa0c0';
  const cTemp = styles.getPropertyValue('--temp').trim() || '#ff8a3d';
  const cHum = styles.getPropertyValue('--hum').trim() || '#3da9ff';

  if (!history.length) {
    ctx.fillStyle = cMuted;
    ctx.font = '14px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Aguardando dados do ESP32…', cssW / 2, cssH / 2);
    return;
  }

  const temps = history.map((p) => p.temp);
  const hums = history.map((p) => p.hum);
  const tR = niceRange(temps, 0.2);
  const hR = niceRange(hums, 0.2);
  const n = history.length;

  const xAt = (i) => pad.l + (n === 1 ? w / 2 : (i / (n - 1)) * w);
  const yTemp = (v) => pad.t + h - ((v - tR.min) / (tR.max - tR.min)) * h;
  const yHum = (v) => pad.t + h - ((v - hR.min) / (hR.max - hR.min)) * h;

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

    const tVal = tR.max - (i / steps) * (tR.max - tR.min);
    const hVal = hR.max - (i / steps) * (hR.max - hR.min);
    ctx.fillStyle = cTemp;
    ctx.textAlign = 'right';
    ctx.fillText(tVal.toFixed(1), pad.l - 6, y);
    ctx.fillStyle = cHum;
    ctx.textAlign = 'left';
    ctx.fillText(hVal.toFixed(0), pad.l + w + 6, y);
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

  plot(yTemp, temps, cTemp);
  plot(yHum, hums, cHum);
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
    '<td>' + Number(entry.temp).toFixed(1) + '</td>' +
    '<td>' + Number(entry.hum).toFixed(1) + '</td>' +
    '<td>' + entry.count + '</td>';
  body.insertBefore(tr, body.firstChild);

  while (body.children.length > HISTORY_MAX) {
    body.removeChild(body.lastChild);
  }
}

// ---------- Atualização ao receber telemetria ----------
function applyTelemetry(payload) {
  const entry = payload.entry;
  history.push(entry);
  if (history.length > HISTORY_MAX) history.shift();

  setText('tempValue', Number(entry.temp).toFixed(1));
  setText('humValue', Number(entry.hum).toFixed(1));
  setText('countValue', String(entry.count));
  setText('uptimeValue', formatUptime(entry.uptime));
  setText('lastUpdate', new Date(entry.t).toLocaleString('pt-BR'));
  if (payload.device) setText('deviceName', payload.device);
  if (payload.status) setStatus(payload.status);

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
    } catch (_) {}
  });

  es.addEventListener('telemetry', (e) => {
    try { applyTelemetry(JSON.parse(e.data)); } catch (_) {}
  });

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
