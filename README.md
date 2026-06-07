# Ambiente de testes MQTT (Mosquitto + Node.js)

Ambiente Docker para validar a comunicação MQTT. Composto por dois containers:

- **mosquitto** — broker MQTT ([Eclipse Mosquitto](https://mosquitto.org/)) que recebe as mensagens.
- **subscriber** — aplicação Node.js que assina os tópicos e exibe no console (`console.log`) tudo que chega.

```
ESP32 / Cliente MQTT  ──▶  Mosquitto Broker  ──▶  Node.js  ──▶  console.log()
```

## Estrutura

```
.
├── docker-compose.yml
├── mosquitto/
│   └── config/
│       └── mosquitto.conf      # listener 1883, acesso anônimo (apenas DEV)
├── subscriber/
│   ├── Dockerfile
│   ├── package.json            # dependência: mqtt
│   └── index.js                # assina os tópicos e faz console.log
└── esp32/                      # firmware para o simulador Wokwi
    ├── sketch.ino              # conecta no WiFi + MQTT e publica telemetria
    ├── diagram.json            # diagrama do Wokwi (placa ESP32 DevKit C v4)
    └── libraries.txt           # dependência: PubSubClient
```

## Como executar

```bash
# Sobe os dois containers (broker + subscriber)
docker compose up --build

# Para ver os logs do subscriber em outra janela
docker compose logs -f subscriber
```

Os dois serviços compartilham a rede Docker `mqtt-net`. O subscriber resolve o
broker pelo nome do serviço (`mosquitto`), definido em `MQTT_BROKER_URL`.

## Configuração do subscriber

Variáveis de ambiente (definidas em `docker-compose.yml`):

| Variável          | Padrão                  | Descrição                                  |
| ----------------- | ----------------------- | ------------------------------------------ |
| `MQTT_BROKER_URL` | `mqtt://mosquitto:1883` | URL do broker                              |
| `MQTT_TOPICS`     | `#`                     | Tópicos a assinar, separados por vírgula   |
| `MQTT_CLIENT_ID`  | `node-subscriber`       | Identificador do cliente MQTT              |

> `#` é um wildcard que assina **todos** os tópicos. Para tópicos específicos,
> use por exemplo `MQTT_TOPICS: "sensores/temperatura,sensores/umidade"`.

## Testando a comunicação

Com o ambiente no ar, publique uma mensagem de teste. Algumas opções:

**1. Usando o próprio container do Mosquitto:**

```bash
docker compose exec mosquitto mosquitto_pub -h localhost -t "teste/topico" -m "Ola MQTT"
```

**2. A partir da máquina host** (porta `1883` exposta), com `mosquitto-clients` instalado:

```bash
mosquitto_pub -h localhost -t "teste/topico" -m "Ola MQTT"
```

A mensagem deve aparecer no console do subscriber:

```
[2026-06-06T12:00:00.000Z] 📨 [teste/topico] Ola MQTT
```

## ESP32 no Wokwi

O firmware em `esp32/` (`sketch.ino`) conecta no WiFi, conecta no broker MQTT e
publica telemetria simulada (JSON com temperatura, umidade e contador) a cada 5s
no tópico `esp32/telemetria`. Como o subscriber assina `#`, essas mensagens
aparecem automaticamente no console do Node.js.

### Como rodar no Wokwi

1. Acesse [wokwi.com](https://wokwi.com/), crie um novo projeto **ESP32**.
2. Cole o conteúdo de `esp32/sketch.ino` no editor.
3. Substitua o `diagram.json` pelo de `esp32/diagram.json`.
4. Em **Library Manager**, adicione `PubSubClient` (ou use `esp32/libraries.txt`).
5. Ajuste `MQTT_SERVER` / `MQTT_PORT` no topo do sketch (veja abaixo) e dê **Play**.

### Conectando o Wokwi ao Mosquitto local — IMPORTANTE

O Wokwi roda na nuvem (no navegador) e **não enxerga o `localhost` da sua
máquina**. O WiFi do Wokwi é sempre `Wokwi-GUEST` (sem senha). Para o ESP32
simulado alcançar o seu broker local, escolha uma das opções:

| Opção | Como | `MQTT_SERVER` / `MQTT_PORT` |
| ----- | ---- | --------------------------- |
| **1. ngrok** (recomendada — mantém o Docker) | Na máquina: `ngrok tcp 1883`. Copie o host/porta gerados. | `0.tcp.sa.ngrok.io` / `17654` (exemplo) |
| **2. Broker público** (teste rápido, sem Docker) | Aponte também o subscriber Node ao mesmo broker. | `broker.emqx.io` / `1883` |
| **3. Wokwi for VS Code** + Private IoT Gateway | Dá ao ESP32 acesso à sua rede local. | IP do host / `1883` |

> A **Opção 1** é a que integra o ESP32 do Wokwi ao ambiente Docker deste
> repositório sem mudar nada no `docker-compose.yml`: o `ngrok` tunela a porta
> `1883` do Mosquitto local para um endereço público que o Wokwi alcança, e o
> subscriber continua conectado ao broker local.

### Tópicos usados pelo firmware

| Tópico             | Direção        | Conteúdo                                            |
| ------------------ | -------------- | -------------------------------------------------- |
| `esp32/telemetria` | ESP32 → broker | JSON: `{device, count, temp, hum, uptime}`         |
| `esp32/status`     | ESP32 → broker | `online` / `offline` (retido, com Last Will)       |
| `esp32/comando`    | broker → ESP32 | Comandos recebidos (exibidos no Serial Monitor)    |

Para enviar um comando ao ESP32 a partir do broker:

```bash
docker compose exec mosquitto mosquitto_pub -t "esp32/comando" -m "liga"
```

## Encerrar

```bash
docker compose down          # para os containers
docker compose down -v       # para e remove também os volumes (data/log)
```

## Observações de segurança

O broker está configurado com `allow_anonymous true` (sem usuário/senha) para
simplificar os testes. **Não use esta configuração em produção.** Para produção,
configure autenticação (`password_file`), ACLs e, idealmente, TLS.
