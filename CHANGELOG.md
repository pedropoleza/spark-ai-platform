# CHANGELOG

Histórico organizado por feature/bugfix. Versionamento semântico informal — pegar marcos por funcionalidade, não por release date.

---

## [2026-12-27] A IA não entra na conversa que a equipe já leva (H154)

### Fixed
- **A IA respondia o lead no meio da conversa da equipe** quando nunca tinha falado com ele, porque só olhava as últimas 24
  horas e as 20 últimas mensagens. Agora vale a conversa dos últimos 30 dias, inclusive o que a equipe digita no celular.
- O botão da IA na conversa não mostra mais DESLIGADO quando a equipe parou de escrever há mais de 3 dias: a IA já voltava a
  responder ali.

### Added
- **Pausa que passa sozinha**, por agente (`handoff_policy.resume_after_human_silence`): quando alguém da equipe escreve, a IA
  espera o tempo configurado (60 minutos por padrão) e volta a responder, sem ninguém religar. Desligada em todos.

## [2026-12-28] Márcia: a mensagem da equipe conta mesmo antes de a IA falar (H160)

### Fixed
- **O lembrete automático saía por cima da mensagem que a equipe tinha acabado de mandar pelo celular**, quando a IA ainda
  não tinha falado com aquele lead. Agora a sequência é encerrada. Liga por agente (`welcome_flow.team_before_ai`).
- **"Ok" para a equipe não é deixa para a IA pedir os mesmos dados de novo.** Quem manda dado ou pergunta continua sendo
  atendido na hora.

## [2026-12-28] Márcia: resposta não é chegada, e a hora é a que o lead leu (H157 e H158)

### Fixed
- **Quem chegou com a IA desligada e respondeu depois era tratado como recém-chegado:** a IA calava e, 3 horas depois,
  pedia os dados que a pessoa já tinha mandado. Agora ela confere na conversa se a pessoa já tinha escrito. Liga por
  agente (`welcome_flow.reply_is_not_entry`).
- **Lead de outro fuso que aceitava "às 9" podia ser marcado às 9 de Nova York.** Agora só sai o horário que ele leu ou
  pediu; na dúvida, a IA pergunta. Vale para todos os agentes.

## [2026-12-24] A IA não se pausa mais por causa de um aviso atrasado (H151)

### Fixed
- **O CRM às vezes repete, minutos depois, o aviso de uma mensagem que a própria IA mandou**, e ela lia como "a equipe
  assumiu" e parava de atender aquele lead. Agora confere o registro dos próprios envios antes de pausar. Mensagem de
  gente continua pausando, inclusive quando o aviso atrasa.
- Quem religou a IA à mão não vê mais ela ser pausada de novo por uma mensagem de antes de religar.

## [2026-12-23] As IAs não ficam mais surdas por causa do nosso limite (H149)

### Fixed
- **O CRM pausava a entrega de mensagens para todas as IAs** (09/11, 27/11, 12/12 e 21/12): o limite de 50 chamadas por
  minuto por IP recusava entrega legítima, e com menos de 90% de sucesso ele parava de mandar. Agora a rota confere a
  assinatura do CRM e nunca recusa o que ele assinou. O limite continua valendo para quem chega sem assinatura.
- Conta no teto de gasto responde 200 com o motivo, em vez de 402.

- Com a renovação da chave da agência recusada de vez, a função ficava 60 s presa depois de responder, esperando um par
  que não viria (57 vezes em 1h40 de 23/12, no log como `Task timed out`). Agora só espera se ainda há tentativa no ar.

### Removed
- `GHL_WEBHOOK_SECRET`: o CRM não usa segredo compartilhado, e configurar a variável recusaria todas as mensagens.

## [2026-12-17] Alves Cury: reunião o quanto antes e o fuso do lead no contato (H140)

### Added
- **Antecedência mínima por agente** (`slot_min_notice_minutes`): a IA não enxerga horário antes de agora + N
  minutos; o que ela já ofereceu continua valendo. Migration `20261217192713`.
- **Horário preferido "O quanto antes"** (`preferred_time_slot = "soonest"`): o código escolhe as 2 opções mais
  próximas, nunca antes das 9h no relógio do lead sem ele pedir, com 2 horas de antecedência por padrão. O modelo
  recebe também a última oferta, porque "a primeira" é a que o lead leu.
- **Fuso do lead gravado no contato** (`timezone_config.sync_contact_timezone`): a confirmação e os lembretes do
  workflow do cliente saem na hora do lead. Grava o que o lead disse; o que só está no cadastro espera o agendamento.

### Fixed
- El Paso é fuso da montanha, não central.

## [2026-12-08] Márcia: boas-vindas novas sem a IA falando junto (H135)

### Fixed
- **A IA respondia no meio do roteiro de boas-vindas** (H135): o lead dizia "ok" à saudação do workflow e a IA
  explicava o produto e pedia os dados no mesmo instante em que o workflow pedia. Agora o turno espera a
  etiqueta do roteiro sair (`welcome_flow.hold_tag`) e a confirmação pura logo depois do roteiro não é
  respondida (`welcome_flow.silence_ack_after_welcome`), com o follow-up recomeçando dali.

## [2026-11-30] Alves Cury: relatos de 19 e 20/11 e data mês/dia (#492)

### Fixed
- **Releitura de mensagem antiga disparava a IA** (H131, Diego): abrir a conversa reenvia o inbound antigo com
  `status: "read"`; com mais de 2 min de idade ele não entra mais na fila.
- **A IA entrava no meio da conversa da equipe** (H132, Maicon): onde a IA nunca falou, 2 respostas da equipe
  a mensagens do lead em 24 h contam como humano assumindo (F52 e pílula).
- **Follow-up antes do horário que o lead disse** (H133, Vivi): "saio às 9 da noite" empurra a sequência para
  depois disso.

### Added
- **`personality.date_format = "us"`** (H134, #492): mês/dia e "hoje"/"amanhã" na saída, por agente. Ligado na
  Bruna e no Bruno da Alves Cury.

## [2026-11-25] Guardas de agenda (Alves Cury, chamados 492, 527 e 548)

### Fixed
- **Horário em dia que o lead disse que estava fora** (H128, #492): viagem, "essa semana não", "só volto
  sábado" e "esses dias não" tiram os horários do período da lista do turno. A agenda é buscada a partir da
  volta quando a janela fica curta.
- **Data que o lead lê ao contrário** (H127, #492): "10/11" sai "10 de novembro", escrito pelo código; os
  guardas leem os dois formatos.
- **Reunião movida sem o lead escolher** (H129, #527): quem já tem reunião só tem a agenda mexida quando disse
  o horário novo ou aceitou uma oferta. A instrução de reagendamento também mudou.
- **Conversão de fuso errada na oferta** (H130, #548): cada "X no seu horário (Y ET)" é conferido e corrigido.
  "CT" escrito pelo lead é Connecticut, não fuso central.
- **Correção de data que trazia de volta a semana recusada** (H128): par certo fora da janela não é mais
  "corrigido".

## [2026-10-26] SparkBot: cadastro e agendamento (caso Ana Gusmão, #456)

### Fixed
- **Cadastro com dono "self" dava 404** (H108): `create_contact` e `update_contact` mandavam
  `assigned_to: "self"` cru pro Spark Leads, que procura um usuário chamado "self". Agora passam pelo
  `resolveAssignedUserId` (o usuário do rep na conta). As 7 chamadas com "self" em 30 dias deram 404.
- **Telefone de outra pessoa no cadastro** (H108): o "assunto pendente" do H59 tirava o telefone do 1º
  candidato da busca (192 turnos em 60 dias); agora só do termo buscado. E o `create_contact` recusa
  telefone ou e-mail de outro contato do CRM quando o rep digitou outro.
- **Reunião recusada pela duração ou pelo nome do calendário** (H108): o `create_appointment` usa a
  duração que o calendário aceita (`durationOptions`) e resolve nome, slug e "default" pro id do
  calendário (41 de 196 agendamentos em 60 dias morriam com "calendar_id inválido").

## [2026-10-26] Follow-up da Márcia e vigia da Alves Cury

### Fixed
- **3º toque de follow-up vetado pelo próprio roteiro do admin** (H107, chamado #455): o guarda de
  pergunta repetida do H88 lia o passo 3 da Márcia como repetição do passo 2 (família `horario`, por
  causa do "na hora do aperto") e cancelava o toque. Desde 31/08 nenhum 3º toque saiu na conta.
  Pedido que vem do texto do admin pra aquele toque não conta mais como repetição.

### Added
- **Vigia diário da Alves Cury** (H109): cron da Vercel às 14:00 UTC em
  `/api/cron/vigia-conta?loc=YuR0LCZomFzrfkDK2ezo,siRf2qA6jkuWNYZXSgay`. Temporário, por uma semana:
  revisar em 02/11/2026 e tirar a linha do `vercel.json` se o acompanhamento acabar.

---

## [Em desenvolvimento] — 2026-05-03+

- Documentação fundacional: README real, CLAUDE.md, docs/DECISIONS, docs/RUNBOOK, CHANGELOG.

---

## [v0.5.1] — 2026-05-04 — Setup Wizard + dedup rep_identities (H21/H22)

### Fixed
- **CRITICAL: check-admin 500 em sub-accounts novas** (H21):
  identifyRepByGhlUser caía em UNIQUE violation quando GHL API não
  retornava phone. Causa: tentava INSERT com placeholder `webonly:<id>`
  já existente. Fix: lookup em camadas — (3a) por ghl_user_id em qualquer
  rep, (3b) por phone OR placeholder. Append link se achou.
- **Botão SparkBot não aparecia em sub-accounts novas**: consequência
  do bug acima — loader.js dependia de check-admin retornar ok=true pra
  injectar o ícone.
- **Cleanup DB**: rep duplicado `84ab5b5b...` (criado quando GHL não
  retornou phone) merged ao Pedro principal `1eeb02cc...` (11 msgs
  transferidas + duplicado deletado).

### Added
- **Setup Wizard no AI Hub** (H22):
  - Card destaque acima das tabs em `/agents/account-assistant`
  - QR code dinâmico do número WhatsApp + link wa.me com mensagem
    pré-preenchida "Olá SparkBot, vamos começar!"
  - Botões "Abrir WhatsApp" + "Copiar link"
  - Polling 5s do endpoint `/api/agents/sparkbot/onboarding-status`
  - Auto-some quando primeira msg detectada (transição mostra
    "✅ Ativado!" por 3s antes de remover)
  - Aviso se admin não tem phone cadastrado no GHL
- Lib `qrcode` + `@types/qrcode` no package.json
- Endpoint `/api/agents/sparkbot/onboarding-status` (GET, SSO auth)
- Env `SPARKBOT_WHATSAPP_NUMBER` (default `+18134079657`)

---

## [v0.5.0] — 2026-05-04 — Pre-launch (Brazillionaires production-ready)

Pacote one-shot pra deixar SparkBot pronto pros agentes brasileiros nos
EUA da Brazillionaires (sub-accounts dentro da agency do Pedro). Foco em
adoção, não margem.

### Added
- **Onboarding inline pós-aceite dos termos** (H16): rep aceita → bot lê
  `location.timezone` direto do GHL → auto-confirma o fuso → manda guia
  rápido com 4 exemplos de uso, tudo numa msg. Antes era 3 turnos
  (terms → fuso → uso). Agente pode mudar fuso depois ("to em SP agora").
  Files: `processor.ts:runOnboardingAfterTerms`, `terms.ts:buildOnboardingMessage`,
  `terms.ts:formatTimezoneHumanFriendly` (mapping IANA→Cidade+abrev).
- **Internal team flag** (H17): agency owner/admins NÃO são cobrados.
  Detecção em camadas: (1) env `INTERNAL_TEAM_PHONES` lista, (2) role
  `agency`/`agency_owner` em ghl_users, (3) heurística "5+ ghl_users".
  Migration 00048 adiciona `is_internal` em rep_identities.
  `trackAndCharge` skipa `chargeWallet` mas mantém audit trail
  (`usesCustomKey: true`).
- **Hard cap mensal de gasto** (H18): default $100/sub-account/mês.
  Quando atingido, `cap_blocked=true` em usage_records, charge skipado,
  bot continua respondendo (UX preservada). Coluna
  `monthly_spend_cap_usd` em agent_configs. Migration 00049 + helper
  `isMonthlyCapReached` em billing/charge.ts. NULL = sem cap.

### Changed
- **Markup 20% → 10%** (Pedro 2026-05-04): foco em adoção. Cobre fees
  escondidos (GHL marketplace ~5%, Stripe se mudar). Pode subir depois.
- **CORS allowlist** (H19): novo `lib/utils/cors.ts` com regex allowlist
  (gohighlevel.com, leadconnectorhq.com, msgsndr.com, sparkleads.pro,
  próprio app + preview deploys, localhost dev). Aplicado em 6 endpoints
  `/api/sparkbot/*`. Antes era `Allow-Origin: *`. Inclui `Vary: Origin`.
- **Iframe sandbox** (H20): atributo `sandbox` no iframe injetado pelo
  loader.js — `allow-scripts allow-same-origin allow-forms allow-popups
  allow-modals`. Limita capabilities mantendo UX (mic, fetch, links).
- **Strings user-facing renomeadas Sparkbot → SparkBot**: title pages,
  card titles, error messages. Variable/type names mantidos (sparkbot_*
  no DB e código).

### Fixed
- **`charged_at` e `ghl_charge_id` em billing/charge.ts**: colunas não
  existem na tabela `usage_records` (Postgres rejeitaria, PostgREST
  silenciosamente droppa). Removido `charged_at` (created_at já cobre);
  trocado `ghl_charge_id` → `wallet_charge_id` (existing column).

### Schema
- Migration 00048: `rep_identities.is_internal boolean DEFAULT false`
- Migration 00049: `agent_configs.monthly_spend_cap_usd numeric DEFAULT 100`,
  `usage_records.cap_blocked boolean DEFAULT false`,
  `idx_usage_records_location_month` index.

---

## [v0.4.2] — 2026-05-03 — Audio fixes + multi-provider dedup completo

### Fixed
- **Whisper falha silenciosa**: erros `429 quota_exceeded`, `401 invalid_key`, `429 rate_limited` agora propagam código estruturado via `transcribeAudioFromUrlVerbose`. Mensagem específica ao rep. Logs com severidade adequada (`⚠️ OPENAI QUOTA EXCEEDED`). Commits `81b2241`, `9cb5b39`, `f062788`.
- **Claude rejeitando todo histórico**: bot caiu 100% em GPT-4.1 silenciosamente porque histórico tinha user msgs com `content=""`. Filter no load + nunca persistir vazio + cleanup retroativo de 4 rows. Commit `f7f8911`.
- **Bot alucinando contact_id**: prompt-builder agora exige re-search antes de qualquer tool com contact_id. NUNCA reuse IDs do histórico (contatos podem ter sido deletados/renomeados). Commit `ac0edb4`.
- **Dedup multi-provider**: GHL+Stevo geram 2 webhooks com `messageId` diferentes pra mesma msg física. Stack de 7 camadas implementada:
  1. In-memory mutex (sub-segundo intra-lambda) — `52cd38d`
  2. SELECT por `ghl_message_id`
  3. `sparkbot_dedup_locks` UNIQUE PK (race <100ms cross-lambda) — `91d13d5`
  4. CONTENT-MATCH (15s window) — `b2094b4`
  5. TIMING-MATCH (5s window, audio/imagem) — `24a6946`
  6. UNIQUE constraint `sparkbot_messages.ghl_message_id`
  7. Placeholder rejection (smart — só sem attachment) — `102f20a`, `1daee41`
- **Áudio webhook sem URL**: Stevo manda body="Audio Message." + audio_url em `attachments`. Reprocessa explícito quando detecta. Commit `1daee41`.

### Added
- **Splitter de mensagens WhatsApp**: bot escreve `---` em linha sozinha → bolhas separadas (max 3 partes, 300ms delay). Commit `91d13d5`.
- **Formatação WhatsApp no system prompt**: `*negrito*`, `_itálico_`, listas numeradas, splitter. Web UI mantém markdown completo. Commit `91d13d5`.
- **Tool calls completos no metadata**: `sparkbot_messages.metadata.tool_calls` agora persiste `{name, input, result_preview}` (truncado 800 chars). Commit `ac0edb4`.
- **`primary_error`/`secondary_error` propagation**: quando Claude falha, mensagem real do erro chega ao metadata + log Vercel. Antes era silent fallback. Commit `ac0edb4`.

---

## [v0.4.1] — 2026-05-02 — Validation pass

### Fixed
- 6 bugs encontrados pelos agentes de validação aplicados antes do rollout WhatsApp:
  - REACTION rejected upstream → adicionado em `validTypes`
  - Idempotency UNIQUE catch dead code → use `error.code === "23505"`
  - Whisper double-bill on race → mutex em memória
  - `__sparkbot_restored` flag never set → variável local `restoredFromCache`
  - Migration sem versionar → `00043_*.sql` criada
  - `loadSilenceDecision` fail-open em PGRST116 → recusa proativo pra rep órfão
- Commit `8082ea5`.

### Added
- Sticky tabular cache extendido pra áudio (`kind === "audio"`). Antes só `text`. Commit `4519fd3`.

---

## [v0.4.0] — 2026-05-02 — WhatsApp readiness

Marco maior: Sparkbot prep pra ir live no WhatsApp via Stevo (Evolution).

### Added
- **Multi-hub Sparkbot**: aceita qualquer location com agent ativo `account_assistant` (antes era single-hub via env var). Cache em memória 5min. Commit `52cd38d`.
- **Idempotency**: `sparkbot_messages.ghl_message_id` UNIQUE INDEX + lookup upfront + UNIQUE constraint catch. Migration `00043`.
- **Silence tracking**: `consecutive_proactive_without_reply`, `proactive_paused_at`, `proactive_warned_at`, `last_inbound_at` em `rep_identities`. Threshold: 0/1=normal, 2=warning soft, 3=warning hard, ≥4=pause. Reset em qualquer inbound. Files `silence-gate.ts` + `silence` schema em `00043`.
- **BR-aware phone normalize**: `normalizePhone(raw, defaultCountry)`. 10/11 dígitos → `+55` se BR, `+1` se US. `inferCountryFromTimezone`. Antes assumia US sempre, quebrava import BR.
- **Sticky tabular cache (WhatsApp parity)**: rep manda CSV → "sim" → bot reusa. TTL 30min, `webhook-handler.ts`. Antes só Web UI tinha.
- **REACTION emoji handling**: 👍✅👌🆗✔✓💯🙏👏❤ → "sim"; 👎❌🚫 → "não, cancela". Strip variation selectors + skin tones.
- **`testSessionId` gate em executeTool**: tools risk≠safe retornam mock JSON em test mode. Antes test em prod mexia no CRM real.
- **Outbound channel routing**: `pickOutboundChannel()` lê `ASSISTANT_OUTBOUND_CHANNEL` env. Default `SMS` (Stevo agora). Futuro `auto` com window 24h check.

---

## [v0.3.x] — 2026-05-01 — Tabular import + JWKS auth

### Fixed
- **Tabular import notes**: handler tinha `void notes; // futuro` — TODO abandonado. Agora cria `/contacts/{id}/notes` em paralelo. Commit `deb6928`.
- **Sticky tabular attachment** (Web UI primeiro): cache server-side em `sparkbot_messages.metadata.attachment_full`, TTL 30min. Antes rep precisava reanexar a cada turn. Commit `deb6928`.
- **`confirmed_by_rep` schema injection**: tools com gate ativo agora declaram o param dinamicamente (`withConfirmationParam`). Antes LLM ficava em loop "Confirma? → sim → bloqueado". Commit `91d2eda`.
- **Owner/assigned_to em import**: `import_contacts_from_data.assigned_to` aceita `'self'` ou user_id. Plus `create_contact.assigned_to` e `update_contact.assigned_to`. Commit `3ff9564`.
- **JWKS verification** (Sparkbot Web UI auth): tokens GHL sem `kid`, multi-issuer (default-platform vs default-crm-marketplace), endpoint correto `/robot/v1/metadata/jwk`. 8+ commits sequenciais. Commits `e5782e3` → `df8796b` → `82dcf63` → `1cd6e7a`.
- **Loader Custom JS**: postscribe parsing quirks com `<` em strings JS. Solução: `fetch + new Function(code)` em vez de `<script src=>`. Reentrância: aceita re-exec se debug fn não montou. Commits `5ac7f50`, `2c21c85`, `03061a3`.

### Added
- **Suporte a uploads no Sparkbot Web UI**: imagem, PDF, CSV, XLSX. Commit `65a9681`.
- **Allowlist de admins por env var**: `ASSISTANT_ALLOWED_AGENCY_USERS` como fallback quando GHL API não retorna user. Commit `3d53e16`.

---

## [v0.2.x] — 2026-04-28/29 — Stress tests + ultra-review

### Added
- **NLG Carrier Knowledge Base com RAG (pgvector)**: ingest de 66/68 transcripts da Brazillionaires + 19/19 tests pass. Voyage AI embeddings (1024 dims, downgrade do OpenAI 1536). 2 KBs: `national_life_group` (técnica) + `agency_brazillionaires` (treinamento). Commits `a683655` → `eea6408` → `6be2713`.
- **Sprint 0 — 4 CRITICAL** do ultra-review 2026-04-29 fixados (`c66b956`).
- **12 bugs P0/HIGH** do ultra-review 2026-04-28 fixados (`6076dd7`).

### Process
- Reviews documentados em `_planning/_review-2026-04-2[89]/` com TL;DR + métricas + status pós-batch.

---

## [v0.2.0] — 2026-04-27 — Tool catalog V2

### Added
- **Tool catalog 38 ferramentas** em 11 módulos (`account-assistant/tools/`). Commit `0f0adc8`.
- **System rules dinâmicas**: 14 regras seed proativas (briefing pré-meeting, no-show, opp parada, etc). Commit `712e0d8`.
- **Dispatcher proativo + UI**: cron Vercel + simulate endpoint. Commits `a54d8c3`, `f6e293e`.
- **`schedule_reminder` + `cancel_reminder` + `list_my_reminders`**. Commit `c93b018`.
- **pg_cron a cada 30s** (substitui Vercel daily cron). Commit `753b6a1`.

### Fixed
- Sparkbot reusa webhook principal com route-by-location (não webhook próprio). Commit `9196973`.

---

## [v0.1.0] — 2026-04-24 — Sparkbot V1

### Added
- **Account Assistant (Sparkbot) V1**: design doc + schema + identity/terms. Commits `1016fec` → `8f66d03`.
- **Sparkbot UI**: página `/agents/account-assistant` com aba de teste. Commit `45e39f7`.
- **Test sessions persistentes**: histórico preservado entre msgs. Commit `3e3e265`.
- **Tool calls completos expostos pra debug**. Commit `7fe18e8`.

### Fixed
- Rebrand Matrix → Spark revertido. Commit `b068b46`.
- API consistency: error helper + Zod em rotas. Commit `9705185`.

---

## Convenções

- **Commits são source of truth**. Pra histórico completo, ver `git log`.
- Adicione entry aqui quando fizer release ou marco visível ao usuário.
- Datas em ISO. SHAs curtos (7 chars).
- Categorias padrão: `### Added` / `### Fixed` / `### Changed` / `### Removed` / `### Process`.
