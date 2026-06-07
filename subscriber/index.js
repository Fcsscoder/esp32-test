'use strict';

const mqtt = require('mqtt');

// Configuração via variáveis de ambiente (com valores padrão para uso local)
const BROKER_URL = process.env.MQTT_BROKER_URL || 'mqtt://localhost:1883';
const TOPICS = (process.env.MQTT_TOPICS || '#')
  .split(',')
  .map((t) => t.trim())
  .filter(Boolean);
const CLIENT_ID =
  process.env.MQTT_CLIENT_ID || `node-subscriber-${Math.random().toString(16).slice(2, 8)}`;

function timestamp() {
  return new Date().toISOString();
}

console.log(`[${timestamp()}] Conectando ao broker: ${BROKER_URL}`);
console.log(`[${timestamp()}] Client ID: ${CLIENT_ID}`);
console.log(`[${timestamp()}] Tópicos a assinar: ${TOPICS.join(', ')}`);

const client = mqtt.connect(BROKER_URL, {
  clientId: CLIENT_ID,
  reconnectPeriod: 2000, // tenta reconectar a cada 2s caso caia
  connectTimeout: 30_000,
});

client.on('connect', () => {
  console.log(`[${timestamp()}] ✅ Conectado ao broker`);

  client.subscribe(TOPICS, { qos: 0 }, (err, granted) => {
    if (err) {
      console.error(`[${timestamp()}] ❌ Erro ao assinar tópicos:`, err.message);
      return;
    }
    granted.forEach((g) => {
      console.log(`[${timestamp()}] 📡 Assinado em "${g.topic}" (QoS ${g.qos})`);
    });
  });
});

client.on('message', (topic, payload) => {
  const message = payload.toString();
  console.log(`[${timestamp()}] 📨 [${topic}] ${message}`);
});

client.on('reconnect', () => {
  console.log(`[${timestamp()}] 🔄 Reconectando...`);
});

client.on('error', (err) => {
  console.error(`[${timestamp()}] ❌ Erro de conexão:`, err.message);
});

client.on('close', () => {
  console.log(`[${timestamp()}] 🔌 Conexão encerrada`);
});

// Encerramento limpo (Ctrl+C / docker stop)
function shutdown(signal) {
  console.log(`[${timestamp()}] Recebido ${signal}, encerrando...`);
  client.end(false, {}, () => process.exit(0));
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
