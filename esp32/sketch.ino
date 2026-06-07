/*
 * ESP32 + MQTT  —  Firmware para o simulador Wokwi
 * --------------------------------------------------
 * Conecta no WiFi, conecta no broker MQTT (Mosquitto) e publica
 * telemetria simulada (temperatura, umidade, contador) em JSON a cada
 * PUBLISH_INTERVAL ms. Também assina um tópico de comando para demonstrar
 * a comunicação no sentido inverso (broker -> ESP32).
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
 *     (Lembre de apontar o subscriber Node.js para o mesmo broker.)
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
const unsigned long PUBLISH_INTERVAL = 5000; // publica a cada 5 s
unsigned long lastPublish = 0;
unsigned long msgCount = 0;

// Valores simulados de sensor (random walk para variar de forma suave)
float temperature = 25.0;
float humidity    = 55.0;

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
// Atualiza os valores simulados de sensor (random walk limitado)
// ------------------------------------------------------------
void updateSimulatedSensor() {
  temperature += (random(-10, 11) / 10.0); // ±1.0 °C
  humidity    += (random(-10, 11) / 10.0); // ±1.0 %

  if (temperature < 18) temperature = 18;
  if (temperature > 32) temperature = 32;
  if (humidity < 30) humidity = 30;
  if (humidity > 80) humidity = 80;
}

// ------------------------------------------------------------
// Monta o JSON e publica a telemetria
// ------------------------------------------------------------
void publishTelemetry() {
  updateSimulatedSensor();
  msgCount++;

  char payload[160];
  snprintf(payload, sizeof(payload),
           "{\"device\":\"%s\",\"count\":%lu,\"temp\":%.1f,\"hum\":%.1f,\"uptime\":%lu}",
           MQTT_CLIENT_ID, msgCount, temperature, humidity, millis() / 1000);

  bool ok = mqtt.publish(TOPIC_TELEMETRY, payload);

  // Pisca o LED a cada publicação
  digitalWrite(LED_PIN, HIGH);
  delay(50);
  digitalWrite(LED_PIN, LOW);

  Serial.printf("[MQTT] %s -> %s | %s\n",
                TOPIC_TELEMETRY, ok ? "OK" : "ERRO", payload);
}

// ------------------------------------------------------------
void setup() {
  Serial.begin(115200);
  delay(100);
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);

  Serial.println("\n=== ESP32 MQTT (Wokwi) ===");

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

  // Publica em intervalos regulares (sem bloquear o loop)
  unsigned long now = millis();
  if (now - lastPublish >= PUBLISH_INTERVAL) {
    lastPublish = now;
    publishTelemetry();
  }
}
