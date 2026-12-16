# PixForge — Simulated Pix & Resilient Webhook Workbench

**PixForge** é um laboratório interativo de engenharia financeira e sistemas distribuídos construído em monorepo TypeScript (`pnpm workspaces`), projetado para simular o ciclo completo de cobranças Pix, entregas assíncronas de webhooks com **Transactional Outbox**, **idempotência resistente a race conditions**, **proteção estrita contra SSRF**, **assinatura HMAC-SHA256** e observabilidade em tempo real via **Server-Sent Events (SSE) + Redis Pub/Sub**.

> [!IMPORTANT]
> **Aviso de Sandbox (Não-BCB):** O PixForge é um **simulador educacional e ambiente de testes técnicos**. Ele **não** possui integração com o Banco Central do Brasil (BCB), SPI ou DICT, nem realiza liquidação financeira real. Todos os payloads EMV gerados carregam explicitamente o identificador `pixforge.simulated.non-bcb` para impedir qualquer uso acidental em aplicativos bancários reais.

---

## Visão Geral do Monorepo

```text
PixForge/
├── apps/
│   ├── api/            # Fastify 5 + Drizzle ORM + BullMQ + SSE + Workers + OpenAPI 3.1
│   └── web/            # Next.js 15 (App Router) + Tailwind CSS + Framer Motion (Workbench 3 colunas)
├── packages/
│   └── shared/         # Contratos Zod e tipos TypeScript partilhados entre API e Web
├── docker-compose.yml  # PostgreSQL 16 + Redis 7 (127.0.0.1 + healthchecks via env)
├── render.yaml         # Blueprint de deploy para Render (API + preDeploy migrations)
└── tsconfig.base.json  # Configuração TypeScript strict neutra
```

---

## Arquitetura do Sistema

```mermaid
flowchart LR
  subgraph Client["Frontend Workbench (Next.js 15)"]
    UI["3-Column Dark Workbench (Framer Motion)"]
    SSEClient["EventSource (/v1/events/stream)"]
  end

  subgraph API["PixForge API (Fastify 5)"]
    Auth["API Key Auth (SHA-256) + Rate Limit (Lua/Redis)"]
    Idem["Idempotency Guard (Canonical JSON Hash)"]
    Charges["Charges Module (SELECT FOR UPDATE)"]
    WebhooksAPI["Webhooks & Demo Session API"]
    SSERoute["SSE Stream Route (25s Heartbeat)"]
  end

  subgraph Data["PostgreSQL 16 (Drizzle ORM)"]
    Tables["9 DER v2 Tables (charges, idempotency_keys, webhook_attempts)"]
    Outbox["outbox_events (Transactional Outbox)"]
  end

  subgraph Async["Async Engine (Workers + Redis 7)"]
    Dispatcher["Outbox Dispatcher (FOR UPDATE SKIP LOCKED)"]
    Queue["BullMQ Queue (webhook-deliveries, 5 attempts exp backoff)"]
    Worker["Webhook Worker (SSRF Guard + AES-256-GCM + HMAC-SHA256)"]
    PubSub["Redis Pub/Sub (pixforge:ws:id:events)"]
  end

  UI -->|"REST + Idempotency-Key"| Auth
  Auth --> Idem --> Charges
  Auth --> WebhooksAPI
  Charges -->|"1 Atomic TX"| Tables
  Charges -->|"1 Atomic TX"| Outbox
  Charges -->|"charge.created / charge.paid"| PubSub

  Dispatcher -->|"Poll SKIP LOCKED"| Outbox
  Dispatcher -->|"Enqueue deterministic jobId"| Queue
  Queue --> Worker
  Worker -->|"Audit every attempt"| Tables
  Worker -->|"webhook.attempt / delivered / dead_letter"| PubSub

  PubSub -->|"Dedicated Sub Client"| SSERoute
  SSERoute -->|"SSE Live Frames"| SSEClient
```

---

## Modelo de Dados — DER v2 (PostgreSQL 16)

```mermaid
erDiagram
  workspaces ||--o{ api_keys : owns
  workspaces ||--o{ charges : owns
  workspaces ||--o{ idempotency_keys : scopes
  workspaces ||--o{ webhook_endpoints : configures
  charges ||--o{ charge_events : emits
  charge_events ||--o{ outbox_events : schedules
  charge_events ||--o{ webhook_deliveries : fans_out
  webhook_endpoints ||--o{ webhook_deliveries : receives
  webhook_deliveries ||--o{ webhook_attempts : audits

  workspaces {
    uuid id PK
    text name
    boolean is_demo
    timestamptz expires_at
    timestamptz created_at
  }

  api_keys {
    uuid id PK
    uuid workspace_id FK
    varchar key_prefix
    varchar key_hash UK
    int rate_limit_rpm
    timestamptz last_used_at
    timestamptz revoked_at
  }

  charges {
    uuid id PK
    uuid workspace_id FK
    varchar external_id
    bigint amount_cents
    varchar status
    text pix_emv_payload
    jsonb metadata
    timestamptz expires_at
    timestamptz paid_at
  }

  idempotency_keys {
    uuid id PK
    uuid workspace_id FK
    varchar key
    varchar request_hash
    int response_status
    jsonb response_body
    varchar status
    timestamptz locked_at
    timestamptz expires_at
  }

  charge_events {
    uuid id PK
    uuid charge_id FK
    varchar type
    jsonb payload
    timestamptz created_at
  }

  outbox_events {
    uuid id PK
    uuid aggregate_id
    uuid event_id FK
    varchar topic
    jsonb payload
    varchar status
    int retry_count
    timestamptz locked_at
    varchar locked_by
    timestamptz next_retry_at
    timestamptz published_at
  }

  webhook_endpoints {
    uuid id PK
    uuid workspace_id FK
    text url
    text secret_encrypted
    boolean is_active
    boolean is_internal_demo
    varchar simulate_mode
  }

  webhook_deliveries {
    uuid id PK
    uuid event_id FK
    uuid endpoint_id FK
    varchar status
    int attempts_count
    timestamptz next_retry_at
    timestamptz last_attempt_at
  }

  webhook_attempts {
    uuid id PK
    uuid delivery_id FK
    int attempt_number
    int http_status
    int latency_ms
    jsonb request_headers
    text response_body
    text error_message
    boolean is_manual_replay
  }
```

### Constraints, Locks e Índices Estratégicos

| Tabela | Mecanismo / Índice | Propósito em Produção |
| :--- | :--- | :--- |
| `charges` | `CHECK (amount_cents > 0)` e `CHECK (status IN (...))` | Invariantes financeiras garantidas no motor do banco, não apenas na aplicação. |
| `charges` | `(workspace_id, status, created_at DESC)` | Listagem multi-tenant paginada sem *filesort*. |
| `charges` | Parcial `(expires_at) WHERE status = 'PENDING'` | Varredura cirúrgica apenas de cobranças ativas pendentes de expiração. |
| `idempotency_keys` | `UNIQUE (workspace_id, key)` | Exclusão mútua atómica contra requisições duplicadas em paralelo. |
| `outbox_events` | Parcial `(status, next_retry_at) WHERE status IN ('PENDING', 'FAILED')` + `FOR UPDATE SKIP LOCKED` | Múltiplas réplicas do dispatcher drenam a fila sem bloqueio nem duplicação, mantendo o índice pequeno conforme eventos passam para `PUBLISHED`. |
| `webhook_deliveries` | `UNIQUE (event_id, endpoint_id)`, `(endpoint_id, created_at DESC)` e parcial `(status, next_retry_at) WHERE status = 'FAILED'` | Idempotência no fan-out por endpoint e consulta rápida de entregas em retry/histórico. |
| `webhook_attempts` | `UNIQUE (delivery_id, attempt_number)` | Trilha de auditoria monotónica preservada inclusive em replays manuais (`is_manual_replay = true`). |

---

## Decisões de Engenharia

1. **Transactional Outbox + `FOR UPDATE SKIP LOCKED`**
   - Ao criar (`POST /v1/charges`) ou liquidar (`POST /v1/sandbox/charges/:id/pay` com `SELECT ... FOR UPDATE`), a alteração na tabela `charges`, o registo em `charge_events` e a entrada em `outbox_events` ocorrem **na mesma transação PostgreSQL**. Isso elimina o clássico problema de *dual-write* entre PostgreSQL e Redis/BullMQ.
   - O `OutboxDispatcher` utiliza `FOR UPDATE SKIP LOCKED`, cria `webhook_deliveries` com `ON CONFLICT DO NOTHING` e enfileira no BullMQ com `jobId` determinístico (`delivery-<id>`).

2. **Idempotência Resistente a Race Conditions com Hash Canónico**
   - Em `POST /v1/charges`, o corpo JSON é canonizado recursivamente (chaves ordenadas) antes do SHA-256 (`request_hash`).
   - O lock inicial insere `PROCESSING` via `ON CONFLICT (workspace_id, key) DO NOTHING`.
   - Mesmo `Idempotency-Key` + mesmo hash + `COMPLETED` devolve o status/body original com `Idempotency-Replayed: true`; hash divergente ou lock `PROCESSING` ativo devolve `409 Conflict`; falhas `5xx` liberam o lock para retry seguro.

3. **Proteção Estrita contra SSRF (`apps/api/src/lib/ssrf.ts`)**
   - Apenas `http:`/`https:`, rejeição de credenciais na URL (`user:pass@host`) e bloqueio prévio de hostnames locais (`localhost`, `*.local`, `*.internal`, `metadata.google.internal`).
   - Resolução DNS prévia (`dns.lookup(..., { all: true })`) bloqueando **todos** os intervalos privados/reservados IPv4 (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, multicast/broadcast) e IPv6 (`::`, `::1`, `fc00::/7`, `fe80::/10`, `ff00::/8`, IPv4-mapped `::ffff:0:0/96` e NAT64 `64:ff9b::/96`).
   - Redirecionamentos bloqueados (`redirect: "manual"`), timeout rígido de `5000ms` e corpo de resposta truncado em streaming a `4KB` (evitando OOM). Exceção controlada aplicada exclusivamente a endpoints marcados com `is_internal_demo = true` no banco.

4. **Cifragem AES-256-GCM em Repouso + Assinatura HMAC-SHA256 Anti-Replay**
   - API Keys (`sk_test_...`) nunca são salvas em texto limpo — apenas o prefixo e o hash SHA-256.
   - Segredos de webhook (`whsec_...`) são cifrados em repouso via **AES-256-GCM** (IV aleatório de 12 bytes + auth tag de 16 bytes) usando `WEBHOOK_SECRET_MASTER_KEY`.
   - Cada disparo inclui `X-PixForge-Timestamp` e `X-PixForge-Signature: t=<ts>,v1=<hmac_sha256>` sobre `<ts>.<rawBody>`, verificável em tempo constante via `crypto.timingSafeEqual`.

5. **Rate Limiting Atómico em Lua/Redis**
   - Executado via script Lua atómico (`INCR` + `PEXPIRE` + `PTTL`) por `api_key_id` (rotas autenticadas) e por IP em `POST /v1/demo/session`.
   - Expõe `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` e `Retry-After` (`429`), com estratégia explícita de fallback (`fail_open` com `X-RateLimit-Status: degraded-redis-unavailable` ou `fail_closed` com `503`) caso o Redis fique indisponível.

6. **Tempo Real via SSE + Redis Pub/Sub sem Memory Leaks**
   - Canal isolado por tenant (`pixforge:ws:<workspaceId>:events`), usando cliente Redis dedicado exclusivamente para `SUBSCRIBE`.
   - Subscrições contadas por referência (*ref-counting*): `UNSUBSCRIBE` automático quando o último cliente SSE daquele workspace desconecta (`req.raw.once('close')`), com heartbeat `: ping` a cada 25s e fallback em memória para testes.

---

## Documentação OpenAPI 3.1

- Especificação estática versionada: [`apps/api/openapi.yaml`](./apps/api/openapi.yaml)
- Endpoint ao vivo em JSON: `GET /openapi.json`

Principais rotas:
- `GET /health` · `GET /openapi.json`
- `POST /v1/demo/session` (provisionamento zero-friction `+24h` com rate limit por IP)
- `POST /v1/charges` · `GET /v1/charges` · `GET /v1/charges/:id` · `POST /v1/sandbox/charges/:id/pay`
- `GET/POST /v1/webhooks/endpoints` · `PATCH /v1/webhooks/endpoints/:id`
- `GET /v1/webhooks/deliveries` · `GET /v1/webhooks/deliveries/:id` · `POST /v1/webhooks/deliveries/:id/replay`
- `GET /v1/events/stream?apiKey=sk_test_...` (SSE)

---

## Execução Local

### Pré-requisitos
- Node.js `>= 20.0.0` e `pnpm >= 9.0.0`
- Docker + Docker Compose (ou PostgreSQL 16 + Redis 7 locais)

### Passo a passo

```bash
# 1. Instalar dependências do monorepo
pnpm install

# 2. Configurar variáveis de ambiente
cp .env.example .env
cp apps/web/.env.example apps/web/.env.local

# 3. Subir PostgreSQL 16 + Redis 7 (bind restrito a 127.0.0.1)
pnpm dev:infra

# 4. Executar migrations Drizzle e seed idempotente
pnpm db:migrate
pnpm db:seed

# 5. Iniciar API (porta 3333) e Frontend Workbench (porta 3000) em terminais separados
pnpm dev:api
pnpm dev:web
```

### Validação e Testes

```bash
# Rodar todos os testes unitários (Vitest - não requer DB/Redis ativos)
pnpm test

# Typecheck e build de produção do monorepo
pnpm --filter @pixforge/shared build
pnpm --filter @pixforge/api build
pnpm --filter @pixforge/web build
```

---

## Guia de Deploy em Produção (Vercel + Render/Railway + Neon + Upstash)

### 1. Banco de Dados e Redis Gerenciados
- **PostgreSQL 16 (Neon / Supabase):** crie um projeto PostgreSQL 16 e copie a connection string SSL (`DATABASE_URL`).
- **Redis 7 (Upstash):** crie um banco Redis com TLS (`rediss://...`) e copie a `REDIS_URL`.

### 2. Backend API (`apps/api`) no Render ou Railway
- **Render (Blueprint pronto):** importe o repositório usando [`render.yaml`](./render.yaml). O blueprint compila `@pixforge/shared` e `@pixforge/api`, executa `pnpm db:migrate` em `preDeployCommand`, inicia com `node dist/server.js` e monitora `/health`.
- **Railway / Docker:** aponte para [`apps/api/Dockerfile`](./apps/api/Dockerfile) com contexto na **raiz do repositório** (multi-stage build otimizado para pnpm workspaces, rodando como usuário não-root `node`).

### 3. Frontend (`apps/web`) na Vercel
- Importe o repositório na Vercel, defina **Root Directory** como `apps/web` (o arquivo [`apps/web/vercel.json`](./apps/web/vercel.json) já compila `@pixforge/shared` antes do build do Next.js) e configure `NEXT_PUBLIC_API_URL`.

### Checklist de Variáveis de Ambiente

| Serviço | Variável | Exemplo / Observação |
| :--- | :--- | :--- |
| **Vercel (`apps/web`)** | `NEXT_PUBLIC_API_URL` | `https://pixforge-api.onrender.com` (sem barra final) |
| **Render / Railway (`apps/api`)** | `NODE_ENV` | `production` |
| **Render / Railway (`apps/api`)** | `HOST` | `0.0.0.0` (obrigatório para containers/PaaS) |
| **Render / Railway (`apps/api`)** | `PORT` | `10000` (Render) ou `3333` (Railway/Docker) |
| **Render / Railway (`apps/api`)** | `DATABASE_URL` | `postgresql://user:pass@ep-xxx.neon.tech/pixforge?sslmode=require` |
| **Render / Railway (`apps/api`)** | `REDIS_URL` | `rediss://default:pass@xxx.upstash.io:6379` |
| **Render / Railway (`apps/api`)** | `WEBHOOK_SECRET_MASTER_KEY` | 64 chars hex (32 bytes): `openssl rand -hex 32` |
| **Render / Railway (`apps/api`)** | `WEB_ORIGIN` | `https://pixforge.vercel.app` (origem CORS exata do frontend) |
