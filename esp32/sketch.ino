/*
 * ESP32 + MQTT  —  Monitor de qualidade do ar (Firmware p/ o simulador Wokwi)
 * ---------------------------------------------------------------------------
 * Conecta no WiFi, conecta no broker MQTT (Mosquitto) e monitora a qualidade
 * do ar com dois sensores SIMULADOS por software:
 *
 *   - MQ135  -> gás / qualidade do ar, em ppm (CO2 equivalente)
 *   - PM2.5  -> material particulado fino, em µg/m³
 *
 * Cadência (conforme requisito):
 *   - LEITURA  do sensor a cada READ_INTERVAL    (1 s)   -> atualiza/acumula
 *   - ENVIO    para a nuvem  a cada PUBLISH_INTERVAL (30 s) -> publica a MÉDIA
 *     das leituras feitas no período (~30 amostras por mensagem).
 *
 * Bibliotecas (declaradas em libraries.txt):
 *   - PubSubClient (Nick O'Leary)
 *
 * >>> ONDE O BROKER ESTÁ? <<<
 * O Wokwi roda na nuvem e NÃO enxerga o "localhost" da sua máquina.
 * Para o ESP32 simulado alcançar o seu Mosquitto local (Docker), escolha:
 *
 *   Opção 1 (recomendada, mantém o Docker local):
 *     Exponha o broker com um túnel TCP. Na sua máquina rode:
 *         ngrok tcp 1883
 *     Copie o host e a porta gerados (ex.: "0.tcp.sa.ngrok.io" / 17654)
 *     para MQTT_SERVER e MQTT_PORT abaixo.
 *
 *   Opção 2 (teste rápido, sem o Docker local):
 *     Use um broker público:  MQTT_SERVER = "broker.emqx.io";  MQTT_PORT = 1883;
 *     (Lembre de apontar o subscriber/dashboard Node.js para o mesmo broker.)
 *
 *   Opção 3 (avançada): Wokwi for VS Code + Private IoT Gateway,
 *     que dá ao ESP32 acesso à sua rede local (use o IP do host).
 */

#include <WiFi.h>
#include <PubSubClient.h>

// ===================== CONFIGURAÇÃO WIFI =====================
// No Wokwi use sempre esta rede aberta (SSID fixo, sem senha).
const char *WIFI_SSID = "Wokwi-GUEST";
const char *WIFI_PASS = "";

// ===================== CONFIGURAÇÃO MQTT =====================
const char *MQTT_SERVER = "157.245.137.229"; // IP público do servidor onde roda o Mosquitto
int         MQTT_PORT   = 1883;              // porta do broker
const char *MQTT_CLIENT_ID = "esp32-wokwi";

// (Opcional) autenticação — deixe vazio se o broker for anônimo
const char *MQTT_USER = "";
const char *MQTT_PASS = "";

// Tópicos
const char *TOPIC_TELEMETRY = "esp32/telemetria"; // ESP32 publica aqui
const char *TOPIC_STATUS    = "esp32/status";     // online/offline (retained + LWT)
const char *TOPIC_COMMAND   = "esp32/comando";    // ESP32 assina aqui

// ===================== TEMPO / ESTADO ========================
const unsigned long READ_INTERVAL    = 1000;  // lê o sensor a cada 1 s
const unsigned long PUBLISH_INTERVAL = 30000; // envia para a nuvem a cada 30 s
unsigned long lastRead    = 0;
unsigned long lastPublish = 0;
unsigned long msgCount    = 0;

// Valores instantâneos simulados (random walk para variar de forma suave)
float mq135ppm = 450.0; // qualidade do ar (CO2 equivalente), ppm
float pm25     = 12.0;  // material particulado fino, µg/m³

// Acumuladores do período (para publicar a média das leituras de 1 s)
double mq135Sum   = 0.0;
double pm25Sum    = 0.0;
unsigned long sampleCount = 0;

#define LED_PIN 2 // LED onboard do ESP32 DevKit (GPIO2)

WiFiClient wifiClient;
PubSubClient mqtt(wifiClient);

// ------------------------------------------------------------
// Conecta no WiFi (bloqueante, com feedback no Serial)
// ------------------------------------------------------------
void connectWiFi() {
  Serial.printf("[WiFi] Conectando em \"%s\"", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);

  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
    Serial.print(".");
  }

  Serial.println();
  Serial.print("[WiFi] Conectado! IP: ");
  Serial.println(WiFi.localIP());
}

// ------------------------------------------------------------
// Callback de mensagens recebidas (tópicos assinados)
// ------------------------------------------------------------
void onMessage(char *topic, byte *payload, unsigned int length) {
  Serial.printf("[MQTT] Mensagem recebida em \"%s\": ", topic);
  for (unsigned int i = 0; i < length; i++) {
    Serial.print((char)payload[i]);
  }
  Serial.println();
}

// ------------------------------------------------------------
// (Re)conecta no broker MQTT. Configura Last Will (LWT) para que
// o broker publique "offline" automaticamente se o ESP32 cair.
// ------------------------------------------------------------
void connectMQTT() {
  while (!mqtt.connected()) {
    Serial.printf("[MQTT] Conectando em %s:%d ...\n", MQTT_SERVER, MQTT_PORT);

    bool ok = mqtt.connect(
        MQTT_CLIENT_ID,
        MQTT_USER, MQTT_PASS,
        TOPIC_STATUS,   // tópico do Last Will
        1,              // QoS do LWT
        true,           // LWT retido
        "offline");     // mensagem do LWT

    if (ok) {
      Serial.println("[MQTT] Conectado!");
      // Anuncia presença (mensagem retida)
      mqtt.publish(TOPIC_STATUS, "online", true);
      // Assina o tópico de comando
      mqtt.subscribe(TOPIC_COMMAND);
      Serial.printf("[MQTT] Assinado em \"%s\"\n", TOPIC_COMMAND);
    } else {
      Serial.printf("[MQTT] Falhou (rc=%d). Nova tentativa em 2s...\n", mqtt.state());
      delay(2000);
    }
  }
}

// ------------------------------------------------------------
// LEITURA (a cada 1 s): atualiza os valores simulados com um
// random walk limitado e acumula para a média do período.
// ------------------------------------------------------------
void readSensors() {
  // MQ135 (ppm): passeio aleatório de ±20 ppm, limitado a faixa plausível
  mq135ppm += random(-20, 21);
  if (mq135ppm < 380)  mq135ppm = 380;
  if (mq135ppm > 2500) mq135ppm = 2500;

  // PM2.5 (µg/m³): passeio aleatório de ±2.0, não-negativo
  pm25 += (random(-20, 21) / 10.0);
  if (pm25 < 0)   pm25 = 0;
  if (pm25 > 180) pm25 = 180;

  mq135Sum += mq135ppm;
  pm25Sum  += pm25;
  sampleCount++;

  Serial.printf("[SENSOR] MQ135=%.0f ppm | PM2.5=%.1f ug/m3 (amostra %lu)\n",
                mq135ppm, pm25, sampleCount);
}

// ------------------------------------------------------------
// ENVIO (a cada 30 s): publica a MÉDIA das leituras do período
// e zera os acumuladores.
// ------------------------------------------------------------
void publishTelemetry() {
  if (sampleCount == 0) return; // nada lido ainda

  float mq135Avg = (float)(mq135Sum / sampleCount);
  float pm25Avg  = (float)(pm25Sum / sampleCount);
  msgCount++;

  char payload[200];
  snprintf(payload, sizeof(payload),
           "{\"device\":\"%s\",\"count\":%lu,\"mq135\":%.0f,\"pm25\":%.1f,"
           "\"samples\":%lu,\"uptime\":%lu}",
           MQTT_CLIENT_ID, msgCount, mq135Avg, pm25Avg, sampleCount, millis() / 1000);

  bool ok = mqtt.publish(TOPIC_TELEMETRY, payload);

  // Pisca o LED a cada publicação
  digitalWrite(LED_PIN, HIGH);
  delay(50);
  digitalWrite(LED_PIN, LOW);

  Serial.printf("[MQTT] %s -> %s | %s\n",
                TOPIC_TELEMETRY, ok ? "OK" : "ERRO", payload);

  // Zera os acumuladores para o próximo período
  mq135Sum = 0.0;
  pm25Sum  = 0.0;
  sampleCount = 0;
}

// ------------------------------------------------------------
void setup() {
  Serial.begin(115200);
  delay(100);
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);

  Serial.println("\n=== ESP32 MQTT — Qualidade do ar (Wokwi) ===");

  connectWiFi();

  mqtt.setServer(MQTT_SERVER, MQTT_PORT);
  mqtt.setCallback(onMessage);
}

// ------------------------------------------------------------
void loop() {
  // Garante WiFi e MQTT conectados
  if (WiFi.status() != WL_CONNECTED) {
    connectWiFi();
  }
  if (!mqtt.connected()) {
    connectMQTT();
  }
  mqtt.loop(); // mantém a conexão viva e processa mensagens recebidas

  unsigned long now = millis();

  // LEITURA do sensor a cada 1 s (sem bloquear o loop)
  if (now - lastRead >= READ_INTERVAL) {
    lastRead = now;
    readSensors();
  }

  // ENVIO para a nuvem a cada 30 s
  if (now - lastPublish >= PUBLISH_INTERVAL) {
    lastPublish = now;
    publishTelemetry();
  }
}
