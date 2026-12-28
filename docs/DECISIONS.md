# Decision Log — Spark AI Hub

Index de decisões arquiteturais referenciadas no código. Códigos `H<n>`, `C<n>`, `P<n>`, `NB-<n>` aparecem como anchors em comments inline tipo `// H8 (review 2026-04-28): ...`.

**Convenção:**
- `H<n>` — High-priority finding do review (HIGH severity)
- `C<n>` — Critical bug fixed
- `P<n>` — Priority bug (P0 = blocker, P1 = high)
- `NB-<n>` — "New Bug" encontrado durante validation agent run

Quando criar nova entry: pegue próximo número disponível na categoria, adicione linha aqui + comment no código.

---

## Críticos (`C<n>`)

| Code | File:line | Data | Sumário | Ref |
|------|-----------|------|---------|-----|
| **C1** | `proactive/reminder-runner.ts:186` | 2026-04-29 | Tenta enviar WhatsApp real via GHL conversations/messages. Antes deste fix, lembretes WhatsApp NUNCA chegavam no celular — só marcavam pending_v3_send que ninguém consumia. Agora com fallback pro web channel se GHL falha. | `_planning/_review-2026-04-29/00-RELATORIO-EXECUTIVO.md` |
| **C2** | (resolvido em commit `c66b956`) | 2026-04-30 | Webhook chamava processIncoming SEM conversationHistory → bot era amnésico em produção real (synthetic-test funcionava porque lia agent_test_messages). | `_planning/_review-2026-04-29/` |
| **C3** | (commit `e5782e3`) | 2026-04-30 | Firebase JWKS verify pra Sparkbot. Service account real do GHL (não `securetoken@system`), tokens sem `kid`, JWKS endpoint `/robot/v1/metadata/jwk`, alternância entre service accounts. | `src/app/api/sparkbot/check-admin/route.ts` |
| **C4** | `webhook-handler.ts:476` + `transcribe/route.ts:81` | 2026-04-30 | Cobra Whisper se webhook recebeu áudio. Antes, `transcribeAudioFromUrl` rodava mas NUNCA cobrava — Sparkbot WhatsApp Whisper 100% free. Plus: `agent_id` deve ser `hubAgent.id` (FK válida), não `rep_id`. | review 04-29 |

## Highs (`H<n>`)

| Code | File:line | Data | Sumário | Ref |
|------|-----------|------|---------|-----|
| **H105** | `lib/queue/human-takeover.ts` (`saidaQueDecide`/`pareceEcoDoEnvio`/`contatoDaEquipe`/`decidirPausaPeloHistorico`) + `queue-processor.ts` (F52) + `follow-up-scheduler.ts` (gate de dono + reunião futura) + `agents/contact-controls.ts` (pill) + migration `20261016200000_skip_if_team_contacted.sql` + teste `scripts/test-equipe-assumiu.ts` | 2026-10-16 | **A IA atravessava a equipe da Jussara (ticket #445, caso Thiago).** A Thamires ligou, mandou a ficha e marcou a reunião; a IA seguiu conversando e no dia seguinte o follow-up perguntou "posso te mandar uma cotação hoje?" com a reunião às 12pm. Três furos no detector + follow-up cego pra reunião marcada pela equipe + modo estrito opt-in. Detalhe na seção H105. | bug em prod 2026-10-16 (Jussara) |
| **H106** | `lib/queue/queue-processor.ts` (leitura do `conversation_state` no início do turno) + caso C8 em `scripts/test-targeting-exclusao-ativa.ts` | 2026-10-19 | **A IA calou no 3º turno de um lead ativo por causa de um timeout do banco (Alves Cury, lead Mara, 17/10).** O supabase-js devolveu `data: null` sem lançar; o `trigger_once` achou que era 1º contato, re-avaliou a frase do anúncio contra "Por conta propria" e gravou `targeting_skip`. Agora erro na leitura do estado faz o turno falhar e voltar pra fila (retry 1, 5 e 15 min). | bug em prod 2026-10-17 (Alves Cury) |
| **H107** | `lib/queue/followup-repeat-guard.ts` (`isRepeatedAsk` ganha `textoDoAdmin`) + `lib/queue/follow-up-scheduler.ts` (passa o `custom_message` do toque) + teste `scripts/test-followup-repeat-guard.ts` + replay `scripts/_replay-h107.ts` | 2026-10-26 | **O 3º toque de follow-up da Márcia não saía desde 31/08 (chamado #455).** O guarda de pergunta repetida do H88 lia o passo 3 escrito pelo admin ("na hora do aperto... me diz quando podemos conversar") como repetição do passo 2 ("Vamos marcar um horário"), pela família `horario`, e cancelava o toque. Agora pedido que vem do texto do admin pra aquele toque não conta como repetição; pedido que o modelo acrescenta continua julgado. Replay: 42 de 42 pulos reais deixam de vetar o literal do passo. | bug em prod 2026-10-26 (Márcia/Horizon) |
| **H108** | `tools/contacts.ts` (`create_contact`/`update_contact` pelo `resolveAssignedUserId` + `conferirDadoDigitado`) + `contact-resolver/typed-data.ts` + `contact-resolver/pending-subject.ts` (telefone só do termo buscado) + `tools/calendar.ts` (`resolverCalendarioId`, `ajustarDuracaoAoCalendario`) + `tools/types.ts` (dica de id por entidade) + `ghl/operations.ts` (`searchDuplicateContact`) + teste `scripts/test-sparkbot-contato-agenda-h108.ts` | 2026-10-26 | **O SparkBot tentou cadastrar o contato com o telefone de OUTRA pessoa e não conseguiu marcar a reunião (caso Ana Gusmão, #456).** Quatro defeitos na mesma conversa: `assigned_to: "self"` ia cru pro Spark Leads (404, 7 de 7 em 30 dias); o "assunto pendente" do H59 pegava o telefone do 1º candidato da busca (192 turnos em 60 dias); 30 min fixos num calendário que só aceita 60; calendário passado pelo nome (41 de 196 `create_appointment` em 60 dias). Detalhe na seção H108. | bug em prod 2026-10-26 (Vergus Finance) |
| **H109** | `vercel.json` (cron `/api/cron/vigia-conta?loc=YuR0LCZomFzrfkDK2ezo,siRf2qA6jkuWNYZXSgay`, 14:00 UTC) | 2026-10-26 | **Vigia diário da Alves Cury, temporário: uma semana, revisar em 02/11/2026.** Promessa do Pedro à cliente em 22/10 (análise diária das conversas por alguns dias). O `vigia-conta` do pg_cron roda sem `?loc=` e só cobre as contas da Marina. | promessa à cliente 2026-10-22 |
| **H97** | `lib/queue/targeting.ts` (`avaliarExclusao`/`checkContactExclusion`) + `queue-processor.ts` + `follow-up-scheduler.ts` + `monitoring/vigia-conta.ts` + teste `scripts/test-targeting-exclusao-ativa.ts` | 2026-09-28 | **A exclusão do público (H81) só barrava a 1ª mensagem.** Em `trigger_once` com conversa ativa o processor pula o targeting INTEIRO (H51/H96) e o runner de follow-up nunca olhou targeting, então "não atender quem tem a tag active client" não valia pra quem virou cliente DEPOIS de entrar. Conta da Jussara (agente `a297dadc`, 28/09): a IA respondeu clientes com apólice e prometeu coisas a eles. **Fix:** onde o targeting é pulado (conversa ativa em trigger_once, retomada manual) e antes de cada toque de follow-up, avalia SÓ as folhas `negate`; a inclusão segue pulada, o comportamento de ativação não muda. **Semântica:** projeção da MESMA árvore com inclusão = match e exclusão avaliada de verdade. Consequências: (a) nunca barra quem o gate completo deixaria passar com as mesmas tags (a árvore é E/OU de folhas, virar inclusão pra match só ajuda), então não recria o "responde a 1ª e morre"; conferido em 9.216 combinações; (b) na forma que a frota usa (grupo só de exclusões ligado por E) é veto puro. Folha `message` negada fica neutra (conteúdo é gatilho de entrada). Neutro nunca inverte (H81). **Retomada manual não vence a exclusão:** `ai_resumed_at` nunca é limpo (38 conversas ativas da Jussara carregam um de julho) e o MC-5 grava o mesmo campo em recuperação automática. **Fail-open de verdade:** erro no GET do contato = não excluído (diferente do `.catch(() => null)` do gate completo, que leria erro como "sem tags"). Audit: `targeting_skip` com `exclusion: true` + `path` (`inbound_turn`/`followup_runner`), tipo antigo de propósito porque a RPC `medir_latencia_resposta` já o conta como silêncio com motivo; o `vigia-conta` não trata exclusão como lead barrado. Turno e runner cancelam a sequência de follow-up (padrão H89/MC-8). Custo: zero I/O pra agente sem `negate`; no runner reusa o GET do DND. Frota em 28/09: 3 agentes com `negate`, todos no formato grupo-de-exclusão-por-E: Jussara (trigger_once, ativo) e os 2 da Bianca (gate_ongoing, inativos). Teste 76/76, incluindo ponta a ponta de `processMessageQueue` e `processScheduledFollowUps` com Supabase falso; 12 checks falham sem o fix. | bug em prod 2026-09-28 (Jussara) |
| **H78** | `core/coherence-gate.ts` (`GENERIC_WRITE_VERB_REGEX` + família `proactivity_off`) · `scripts/test-coherence-gate.ts` | 2026-08-14 | **"Tudo certo, parei" com `tools: []` — o opt-out de proativos era uma frase, não um estado.** Ticket #95 (Precious Planning): a rep Bianca Soares mandou **"Stop"** (05/08 02:16) depois de um aviso pós-reunião; o bot confirmou *"Tudo certo, parei. Qualquer coisa é só chamar!"* **sem chamar tool nenhuma** (registro da mensagem: `tools: []`) e os avisos continuaram (05/08 15:02, 06/08 12:00, 06/08 23:39) até o cliente abrir ticket. A pref persistida seguia `post_meeting: enabled=true` — o dispatcher LÊ a pref certinho a cada disparo; o estado é que nunca foi ESCRITO. Classe H73 (comportamento que só vive no texto). O coherence-gate (H43) existia exatamente pra isso mas tinha DOIS buracos: (a) o catch-all genérico de verbos-de-escrita não incluía **parei/desativei/desliguei/silenciei** — "Tudo certo, parei" não casava família nenhuma NEM o genérico; (b) a promessa em FUTURO ("não vou mais te mandar/lembrar") escapa de qualquer catch-all de pretérito. **Fix**: (a) 4 verbos novos no `GENERIC_WRITE_VERB_REGEX` — qualquer write de verdade (set_proactivity/pause_*/cancel_*) satisfaz o genérico, então FP ~zero; (b) família `proactivity_off` (\"não vou mais mandar/enviar/avisar/lembrar/incomodar/cobrar\") satisfeita por set_proactivity/set_daily_briefing/cancel_reminder/cancel_scheduled_message/cancel_followup/pause_followup/pause_bulk_job/cancel_bulk_job/cancel_guided_outreach — **o \"mais\" é obrigatório** (antes ou depois do verbo): \"não vou mandar nada agora\" fala de um envio específico, não de desligar, e sem essa exigência o FP seria constante. Violação sem write no turno → re-run com diretiva corretiva (o LLM executa a tool de verdade); com write → reescrita honesta (regra de ouro do gate, nada duplica). **Dado corrigido junto (OK do Pedro)**: prefs da Bianca desligadas como ela pediu dia 05 (`post_meeting`/`task_reminder` off + briefing off) e a pausa-por-silêncio do Luciano (ticket #150) limpa — o contador dele subiu porque o inbound estava MORTO na queda de 14/08, não porque ele silenciou. test-coherence-gate 26/26 (7 casos novos, incluindo a frase literal do flagrante + FP guards) · tsc verde. | ticket #95 Precious Planning · queda WhatsApp 2026-08-14 |
| **H92** | `api/agents/process-batch/route.ts` · `queue/queue-processor.ts` (claim+reaper) · `monitoring/vigia-fila.ts` (novo) · `api/cron/vigia-fila` · RPC `medir_latencia_resposta` · crons `vigia-fila-3min`/`vigia-latencia-diario` | 2026-09-18 | **A IA respondia certo, mas tarde — e "tarde" não aparecia em métrica nenhuma.** Duas reclamações no mesmo dia ("a IA não tá respondendo" na Marina, "o bot não tá agendando" na Horizon) e nenhuma era o que parecia: na Horizon os 23 silêncios do dia tinham TODOS motivo legítimo (`ai_paused` por humano, `targeting_skip`, `deactivated_by_rule_skip`, `entry_suppressed`) e a lead do print foi agendada em **36s**; a resposta que o cliente achou que era da IA tinha sido digitada por um humano. O problema real é a **CAUDA**: p50 de segundos nas duas contas, mas Horizon com p90 de 46min e 13,5% acima de 10min, Marina com 32 casos acima de 1h em 7 dias. O H89 (vigia de contas mudas) não pega isso — conta que responde em 4h está "funcionando" por volume, e é justamente a que gera reclamação. **Fixes:** (1) `process-batch` rodava `processMessageQueue` e `processScheduledFollowUps` em `Promise.all` sob 60s — quando o loop de follow-up estourava (sinal real: "24 órfãs encerradas pelo reaper, lambda morreu no meio do loop de follow-up"), a lambda morria inteira e levava junto as mensagens já marcadas `processing`, que só voltavam pelo reaper 5min depois; agora a fila roda PRIMEIRO e sozinha (teto 35s) e o follow-up com o que sobra. (2) `fetchError` do claim era engolido no mesmo `return {processed:0}` do "nada a fazer" — fila parada e fila vazia eram indistinguíveis de fora; agora vira signal. (3) reaper de órfãs era `console.warn`; agora audita `queue_orphans_reaped`. (4) `vigiarFilaParada` (3min) força dreno e só alerta se sobrar — auto-cura, porque a causa exata da cauda ainda não está isolada e o lead não paga a conta da investigação. (5) `vigiarLatencia` (diário) mede p50/p90/% lentas por conta; silêncio COM motivo não conta como falha. ⚠️ **Lição de método:** a primeira medição, feita à mão com `row_number`, pareava mensagem com resposta por ORDEM e inflou o atraso da Marina de ~0 pra 133min — quase levou a corrigir o lugar errado. O pareamento certo é "a primeira resposta DEPOIS desta mensagem", e por isso virou RPC: o cálculo tem que ser um só. Testes: `_test-vigia-fila.ts` 5/5 (detecta presa, calcula idade, aciona dreno, limpa). |
| **H85** | `lib/account-assistant/weekday-text-guard.ts` (novo) + `calendar-grounding.ts` + `processor.ts` + `tools/calendar.ts` + `core/coherence-gate.ts` + `lib/queue/handoff-intent.ts` (novo) + `lib/account-assistant/booking-link.ts` (novo) + `core/turn-lock.ts` (novo) + migrations 00130/00131 | 2026-08-26 | **Review de uso de 13→25/08 (1.799 msgs lidas uma a uma) → 6 correções, cada uma trocando instrução de prompt por dado determinístico.** Relatório: `_planning/review-uso-2026-08-25/RELATORIO.md`. (1) **weekday-text-guard**: o `[CALENDÁRIO REAL]` do H68 cobria 3 semanas e os 13 pares dia/data errados do período estavam TODOS fora dela (9 batendo com o calendário de 2025 — assinatura do H68). Caso Ana Paula 20/08: bot afirmou que 24/09 era domingo, depois quarta; a rep corrigiu 4× ("Você está me deixando preocupada") e ele reafirmou a cada rodada. Agora o nome do dia é DERIVADO da data no texto de saída, nas 2 ordens, com concordância de artigo — horizonte infinito. Rodado contra as 1.094 msgs reais: tocou 9, ZERO falso positivo nas outras 1.085. ⚠️ A conjunção "e" ficou FORA dos verbos da ordem B: com ela, "24/09 e quinta 15/10" virava afirmação e o guard reescrevia o item seguinte. (2) Janela do grounding 3→6 semanas (horizonte real: prova de licença e revisão de apólice são marcadas com 1-2 meses). (3) **calendar_name no retorno** do agendamento: o sucesso trazia `booked_label` mas não o calendário, então o bot narrava de memória — caso Daniely 17/08, confirmou "1.2 Segundo Encontro" e anunciou "1.1 Primeiro". Sem nome, o prompt manda OMITIR. (4) **leaksInternalCheck**: a diretiva do coherence-gate entra como `{role:"user"}` dizendo "não exponha isto" (H73 puro) e 4 respostas chegaram ao rep respondendo à auditoria ("não executei nenhuma ferramenta neste turno"). Re-run que fala do próprio maquinário é descartado. Dois padrões mais largos foram REJEITADOS por falso positivo contra as 1.094 msgs e ficam anotados no código. (5) **handoff por intenção** (ver H86). (6) **turn-lock** (ver H87). |
| **H86** | `lib/queue/handoff-intent.ts` (novo) + `should-respond.ts` + `types/agent.ts` + migration `00130` + teste `scripts/test-handoff-intent.ts` | 2026-08-26 | **`custom_keywords_handoff` era `body.includes()` e o default seeded trazia o substantivo solto "pessoa" — em 31 dos 32 agent_configs.** Das 29 interrupções reais em `handoff_notifications`, 28 vieram desse gatilho e NENHUMA era pedido: "vivo só com uma pessoa" e "Moro com um pessoa" (respostas de estado civil da TRIAGEM), "quanto por cento que a pessoa recebe" (produto), "cuidando de pessoas idosas". A IA calava exatamente quando o lead preenchia o underwriting. Correção em DOIS eixos: **código** — pedir humano é ato de fala; entrada com espaço segue substring, entrada de 1 palavra vira ALVO e exige ser objeto de verbo de fala/transferência, desejo, ou pergunta de presença; mensagem curta (≤45 chars) conta pela presença ("humano por favor" não tem verbo e É pedido); bloqueio de narrativa sobre terceiro ("tenho que falar com a pessoa" = o cônjuge) e de uso adjetival ("erro humano", "recursos humanos"). **dado** — migration tira "pessoa" das 31 contas e põe as frases inequívocas. ⚠️ A janela nasceu com 45 chars e foi APERTADA pra adjacência depois do replay: com ela larga, "não tem interesse de conversar com alguém que não é aquela pessoa do vídeo" ainda casava. Replay nas 29 reais: 28 eliminadas, o único pedido de verdade ("To falando com humano? Ou IA") preservado. Lição: **substantivo comum solto nunca é gatilho de intenção em PT.** |
| **H87** | `lib/account-assistant/core/turn-lock.ts` (novo) + `webhook/stevo-handler.ts` + migration `00131` + teste `scripts/test-turn-lock.ts` | 2026-08-26 | **Rajada de mensagens do rep virava lambdas concorrentes lendo históricos parciais.** Caso Daniely 24/08 23:51 — 4 msgs em 27s: 23:51:33 o bot pergunta "qual Thaty?", 23:51:51 ele AGENDA "Thaty Gomes", 23:51:55 a rep responde "Outro número". No briefing seguinte, TRÊS reuniões às 18h. As defesas não alcançavam: `STEVO_DEBOUNCE_MS=0` e o `shouldStillRespond` só roda PRÉ-ENVIO — quando ele nota, a tool já rodou (e o código se recusa, com razão, a descartar turno com efeito colateral: jogar o texto fora não desmarca a reunião). **A trava tinha que vir ANTES da tool.** `sparkbot_turn_locks`: 1 linha por rep, quem chega depois ESPERA e só então lê o histórico — filosofia "espera, não descarta", nenhuma mensagem engolida. Teto 15s calibrado em 4.732 turnos reais (p50 5,7s · p99 13,3s · máx 41,4s): cobre 99% e no pior caso 15+41 cabe no maxDuration=60. TTL 75s cobre lambda morta; claim rouba lock vencido atomicamente; release só apaga o PRÓPRIO lock. **Medi antes de construir a mais**: procurei em 6 semanas os casos de "afirmou ação após pergunta sem resposta" — os 5 achados são legítimos (rep respondeu por áudio/"sim"). O modelo não chuta por hábito; chutou porque a concorrência empilhou 3 perguntas. Serializar É a correção — guard extra de "escolha pendente" seria complexidade sem defeito. E2E: sem lock 4 de 5 turnos leem histórico obsoleto, com lock 0. |
| **H88** | `lib/queue/lead-day-guard.ts` (novo) + `lib/queue/followup-repeat-guard.ts` (novo) + `action-executor.ts` + `queue-processor.ts` (`tentarReRotearTargeting`) + `follow-up-scheduler.ts` + `reactive-trigger.ts` + `sales-prompt-builder.ts` (cap 8000→16000 + escada de ângulos) + `api/agents/test/route.ts` + `scripts/apply-alves-cury-v4.ts` | 2026-08-31 | **Quase-churn Alves Cury (Marcos desativou os 2 agentes em 28/08: "bagulho so ta me fazendo perder os leads tudo").** Investigação completa em `_planning/alves-cury-feedbacks-2026-08/RELATORIO-CHURN-2026-08-31.md`. Achados e fixes: (1) **CUSTOM_INSTRUCTIONS_CAP=8000 truncava EM SILÊNCIO o final das instruções** — a v3.3 tinha 10,6K chars, então as "REGRAS ANTI-INCIDENTE" (campanha, 2 tempos, anti-"hoje/amanhã", máx 2 balões) NUNCA chegaram ao modelo; os "vazamentos de regra" da janela 26-28/08 eram regra invisível. Cap → 16000. (2) **Religa parcial + targeting frágil = lead de anúncio mudo**: só a Bruna foi religada em 26/08 (recrutamento 100% invisível) e as regras por template exato não casavam anúncio sem texto (10 targeting_skips em 3 dias; Marcos setava campo na mão por lead). Config v4: ativação por palavra-chave de intenção + headline do anúncio + campos AI/tUpk; código: `tentarReRotearTargeting` (MC-3v2) re-roteia o grupo pros OUTROS agentes ativos quando o gate do agente da fila não casa. (3) **Corrida do seletor GU-7**: Marcos pausou o Bruno 8s ANTES do outreach dele sair (turno em voo passa o gate no início) → a Bruna herdou o lead de recrutamento e, sem a regra de campanha (truncada), NEGOU recrutamento na cara do lead 60s após o opener do Bruno. Fix: re-check de `ai_paused_at` imediatamente antes do envio (`send_cancelled_paused_mid_turn`) + regra de campanha v4 "PROIBIDO negar a outra frente" (reconhece + handed_off). (4) **Follow-up repetia pergunta ignorada** ("em qual estado?" 3× pra 3 leads — o "pediu nome 5×" da Lucy de volta): a escada global do prompt EMPURRAVA a re-pergunta ("#1: ficou pendente o X, pode me mandar?"); agora escada de ÂNGULOS + guard determinístico `isRepeatedAsk` (família de dado + Dice token-set; regenera 1× com proibição, repetiu → toque cancelado). ⚠️ `\b` do JS é ASCII-only — "amanhã\b" NUNCA casa; lookarounds unicode. (5) **lead-day-guard**: reusa o H85 (pares dia↔data) no lead-facing + rótulo relativo colado em horário vira absoluto ("hoje às 7" → "quinta-feira, 27/08, às 7 da noite") ou cai quando mente — o banimento por prompt vazou em prod em 27/08. (6) **Recap de booking determinístico** (escola booked_label): bolha com horário/data divergente do slot REAL agendado é trocada pelo rótulo; sem menção de hora, rótulo anexado. (7) Canal do trigger reativo = canal do último inbound do lead (era SMS fixo — na conta do Marcos o provider custom de SMS ecoa pelo WhatsApp e DUPLICAVA a timeline). (8) Claim atômico no reactive-trigger via `sparkbot_dedup_locks` (dois ContactUpdate simultâneos passavam ambos no check-then-insert). (9) Title default do appointment "Zoom - <agente> - <lead>". A "duplicação" do print do cliente NÃO era bug nosso (eco do provider dele — provado na API); a conversa MANUAL do Marcos com a lead Andréia é a spec de tom da v4. Testes: `test-lead-day-guard.ts` 19/19 (replay de strings reais) + `test-followup-repeat-guard.ts` 14/14 (replay dos 4 casos reais). Agentes seguem `inactive` — religar é do Pedro/Marcos. |
| **H82** | `proactive/event-router.ts` (`extractContactTagsEvents`) + `proactive/reactive-trigger.ts` (guarda anti-reabertura) + teste `scripts/test-tag-trigger-contactupdate.ts` | 2026-08-26 | **"Tag adicionada → IA age" nunca funcionou porque o handler escutava um evento que o app não assina.** A F27.D (2026-05-29) implementou `tag_added` a partir de `CONTACTTAGUPDATE`, a flag `PROACTIVE_EVENTS_ENABLED` está em prod desde ~maio e não há allowlist — mas em 60 dias os únicos `reactive_trigger_fired` da frota são `custom_field_changed` (7, Alves Cury). **Teste controlado ao vivo (26/08, conta da Bianca):** criei contato descartável, adicionei tag, observei 45s — chegaram `ContactCreate` e `ContactUpdate`, **zero `ContactTagUpdate`**. Ou seja: o webhook de tag existe como conceito no nosso código e não como evento entregue. O `ContactUpdate` que chega traz o contato INTEIRO, tags incluídas — é de lá que a tag passa a ser lida. Sem diff antes/depois (mesma limitação do custom field), então as guardas são as mesmas e a `hasConversation` foi ESTENDIDA pra `tag_added` (sem ela, um ContactUpdate solto reabriria do zero a conversa de quem já está sendo atendido). Empilha com: `matchedTriggerKey` pulando folha `negate` (H81), dedup 24h por (agente, contato, `tag_added:<tag>`), e o gate `should_respond` do turno — que cobre o caso "SDR mandou a 1ª mensagem à mão e só depois marcou a tag" (a IA espera o lead responder em vez de falar por cima). Cap de 30 tags por payload. Teste 12/12. |
| **H81** | `lib/queue/targeting.ts` (`evalLeaf`/`evalLeafRaw`) + `types/agent.ts` + `lib/utils/validation.ts` + UI `agent-detail-view.tsx` + teste `scripts/test-targeting-negate.ts` | 2026-08-26 | **Não existia EXCLUSÃO no targeting — abrir gate em conta que é a operação inteira do cliente não tinha como dizer "menos quem é cliente".** As folhas `message`/`attribution` tinham `not_contains`, mas `tag`/`custom_field`/`pipeline_stage` eram só `includes() ? match : no_match`. Foi a lacuna que virou o incidente da Jussara (19/08: gate aberto → IA atendeu 24 contatos entre clientes, fornecedores e contatos pessoais, 66 sends, reversão no mesmo dia). Fix: `negate?: boolean` por folha, aplicado num wrapper (`evalLeaf` chama `evalLeafRaw` e inverte). **Propriedade de segurança: NEUTRO NUNCA É INVERTIDO** — folha malformada (tag vazia, operador ausente, `message` sem texto/proativo/conversa ativa) continua neutra; inverter neutro transformaria regra quebrada em catch-all que atende TODOS, o oposto do objetivo. Reusa o `deburr` do H70 (exclusão é acento/caixa-insensível: "Membro da Agência" barra "membro da agencia"). No zod pelo motivo do H72 (`z.object()` estripa chave desconhecida e a rota persiste o body VALIDADO — sem a linha, salvar pelo painel APAGARIA a exclusão). UI: checkbox "EXCLUIR" na folha — regra de exclusão invisível seria mina pro rep que edita o grupo depois. Teste 17/17 com payloads reais da conta da Bianca, incluindo o caso perigoso (cliente que ORIGINALMENTE veio de anúncio casa o filtro de anúncio e precisa ser barrado). Additive: sem `negate`, comportamento byte-idêntico. |
| **H85** | `queue/handoff-notify.ts` (`notifyLlmHandoffToRep` + fallback 2 do `resolveOwnerRep`) + `queue-processor.ts` (bloco 8b) + `types/agent.ts` (`notify_rep_on_llm_handoff`) + zod | 2026-08-26 | **A IA prometia "já te retorno" e ninguém era avisado.** O agente lead-facing fecha o turno em `conversation_status=handed_off` em reembolso, cobrança, visto, jurídico e teste de humanidade insistente — e o único caminho de aviso, `notifications.on_handed_off`, é **dead-write documentado** (F29/C2-3 removeu da UI: "runtime nunca enviava email"). O swarm adversarial de 25/08 marcou como crítico em 7 de 7 conversas: a promessa dependia de alguém abrir o painel por acaso. Fix: `notifyLlmHandoffToRep` avisa a dona por WhatsApp (SparkBot) com o que o lead disse + o que a IA respondeu, reusando resolver/cooldown 4h/auditoria do F37. **Opt-in por agente** (`handoff_policy.notify_rep_on_llm_handoff`, default FALSE) — NÃO reusa `notify_rep_via_sparkbot` porque aquele já vem `true` no merge de defaults e ligaria WhatsApp pra frota inteira sem ninguém pedir. **2 achados no caminho:** (a) `resolveOwnerRep` só resolvia por `active_location_id`, então conta dividida em 2 sub-contas (Marina opera na Support, agente de pós-venda vive na Personal) não notificava NINGUÉM → fallback 2 por `ghl_users[].location_id`; (b) a Marina estava com `proactive_paused_at` desde 20/08 (pausa de SILÊNCIO, sem responder ao SparkBot desde 13/08) e o filtro do fallback a excluía — o fallback 2 fura a pausa de silêncio e respeita só a pausa DURA de `loop_guard`, exatamente como o silence-gate já faz com lembrete `requested` (silence-gate.ts:92). Ligado só no agente da Marina. |
| **H80** | `lib/queue/slot-window.ts` + `queue-processor.ts` (busca de free-slots) + `api/agents/test/route.ts` + migration `20260825165000_slot_window_days.sql` + teste `scripts/test-slot-window.ts` | 2026-08-25 | **Janela de free-slots era 7d FIXO → agenda esparsa deixava "semana que vem" invisível (caso Marina/Sandra).** O turno lead-facing busca slots de `now` a `now+7d` hardcoded. A agenda da Marina Couto ("Orientação em grupo", ~2 encontros/semana) tinha 1 slot visível na janela vs 4 em 14d (medido em prod 25/08 via `_diag-marina-slots.ts`): lead pedindo "semana que vem" caía fora da lista → slot-guard H58 bloqueava (16 casos/30d) ou, pós-mitigação de prompt (§5.B do plano), a IA coletava WhatsApp e prometia "o time te chama" — callback humano evitável (caso Sandra 24/08). Fix: `slot_window_days` em agent_configs (knob por agente; NULL/inválido = 7, frota intacta; **teto 31** — o free-slots do Spark Leads recusa range >31d, "Date range cannot be more than 31 days" medido). Helper único `slotWindowDays()` usado pelo queue-processor E pelo endpoint de teste (paridade stress×prod). Marina = 14 (decisão Pedro 25/08: "pelo menos 14 dias"). Sem UI — set via SQL/script. |
| **H79** | `account-assistant/tools/tags.ts` (`add_tag` verify-after-write) | 2026-08-20 | **"Tag adicionada ✅" e a tag não estava no card — falso positivo SEM alucinação (caso Rafael/Jussara).** Rastro completo: `search_contacts` resolveu o contato certo por telefone, `add_tag` POST aceito (`added:["no-show"]`, grafia exata da conta, H75 ok) — e em ≤15min a tag SUMIU e "triagem" APARECEU. Nada nosso tocou o contato (execution_log vazio, agente lead pausado); a conta tem workflows ON "No-Show Follow-Up Jussara"/"(ST) Enviar mensagem NO-SHOW" — padrão gatilho-que-se-consome (dispara na tag → re-etiqueta → remove). A tool era fire-and-forget: confiava no POST e nunca relia. Fix: após aplicar, espera ~2,5s, RELÊ o contato e compara por `tagKey`; sumiu → `removidas_logo_apos_aplicar` + instrução de narração honesta (descrição da tool ensina); releitura falhando é best-effort. Mesma escola do H58 (não afirmar o que não verificou). Limite conhecido: remoção mais lenta que a janela de releitura escapa. Commit `2b5d901`. |
| **H77** | `account-assistant/tools/meetings.ts` (novo) · `tools/index.ts` · `prompt-builder.ts` (seção FATHOM) · `scripts/test-meeting-summaries-tool.ts` · spark-os: `api/ingest/meetings/{summaries,attach}/route.ts` | 2026-08-14 | **Fathom no SparkBot — visibilidade + attach, não um pipeline novo.** A forense do caso Guilherme derrubou a premissa do review ("a capacidade está viva e o SparkBot não tem acesso"): o pipeline Fathom→nota **já existia no OS** (2026-07-20, `lc_fathom_new_recording` → escada de match → `writeContactNote`) e a location dele (`E6nskmJvk1wDe6FuRAu9`) é justamente a ÚNICA ligada — 19 notas entregues, incluindo uma NO DIA da reclamação (30/07 20:51). O bot negava por 2 furos: (a) o prompt não sabia verificar (corrigido no H76, mas com MARCADOR ERRADO — mandava procurar 'fathom.video'/'VIEW RECORDING', que é a nota da integração NATIVA; a do OS começa '🟣 Resumo da reunião (Fathom)' — corrigido agora, procura os dois); (b) 14 de 33 eventos param em `review` (reunião sem lead identificável — internas tipo 'Treinamento', zero invitee email, sem appointment na janela) e essa fila era INVISÍVEL de fora. **Armadilha confirmada no dado**: o payload do workflow traz `contact_id` na raiz, mas é SEMPRE o contato-fallback da integração ('Spark', `vJ4C2e2dCqo4hDnKpwmN`) — usá-lo teria escrito as 14 notas no contato errado; a decisão do pipeline de nunca chutar estava certa, faltava dar pro REP o poder de desempatar. **Fix (2 portas no OS + 2 tools no SparkBot, contrato H57 = bearer da fonte `sparkbot`, mesma env `SPARK_OS_WA_URL`/`_TOKEN` com origin derivado)**: `get_meeting_summaries` (safe) lista os eventos da location com status/motivo — o bot responde 'o Fathom pegou?' com FATO e só diz 'não tem integração' com lista vazia; `attach_meeting_summary` (medium, H8) salva um `review` no contato que o rep confirmar — o OS re-valida (evento da location, contato da location via `getContact`, status), reusa `formatFathomNote`+`writeContactNote`, idempotente (mesmo contato → devolve a nota existente; contato DIFERENTE → 409, nunca sobrescreve), `matched_via='sparkbot_attach'`. Fuso da nota do espelho `ghl_locations`. test-meeting-summaries-tool 12/12 (stub HTTP, cobre env ausente/409/idempotência/clamp/registry) · motor-parity 7/7 · tsc verde nos DOIS repos. **Pendente 👤**: ligar o workflow Fathom nas outras contas (só a do Guilherme posta no webhook) — é provisioning, não código. | review 30/07–13/08 item #2 · caso Guilherme |
| **H76** | `proactive/reminder-runner.ts` · `proactive/dispatcher.ts` · `queue/handoff-notify.ts` · `proactive/{bulk,followup}-completion-notifier.ts` · `proactive/silence-gate.ts` · `tools/{identity,messages,tags,calendar,types}.ts` · `ghl/operations.ts` · `queue/queue-processor.ts` · `billing/wallet-block.ts` · `prompt-builder.ts` | 2026-08-14 | **Onda de confiabilidade do review 30/07–13/08 (2.265 msgs lidas uma a uma, 51 reps).** Sete fixes, todos com caso de prod nomeado: **(1) Lembretes no mesmo minuto se engoliam no transporte** — o default do `dedupeKey` (`fonte:rep:minuto`, aviso já registrado no H71) fazia DOIS lembretes distintos do mesmo rep vencendo juntos virarem "duplicata" no SparkZap: o 2º sumia COM a task marcada `completed` (9 perdidos em 15d — Raquel 2×3→1, Milton 2→1, Natalia 2→1). Fix na CLASSE inteira: todo remetente proativo passa chave por EVENTO (task.id / rule.id+target / contactId / jobId / sequenceId), não por rep — reminder-runner, dispatcher, handoff-notify (2 pontos), bulk- e followup-completion-notifier. **(2) Opt-out de lembrete não desligava** (caso Taciana: "Pode parar de me mandar as tasks" → "Pronto, desativei" → chegaram mais 6, alguns atrasados 2 dias): a pref só era checada no AGENDAMENTO. Agora `set_proactivity` CANCELA os `ghl_task_reminder` pendentes na hora, o runner RE-checa a pref na entrega (fail-open), e nudge automático tem teto de defer de 24h morrendo `cancelled` sem selo de atraso (o "(lembrete atrasado — era pra ter chegado 10/08)" 6× seguidas era ruído, não serviço; lembrete PEDIDO mantém 3 dias+failed+sinal). **(3) Editar texto de mensagem agendada criava irmã em vez de substituir** (caso Angel: 4 ajustes de texto = 4 agendamentos, a cliente Iara recebeu a MESMA mensagem 4×): pending do mesmo (rep, contato, horário ±2min) agora é EDIÇÃO — atualiza o texto do existente e devolve `replaced:true`. E `schedule_message_to_contact` ganhou `until` pra recorrência com data-fim (caso Matheus: o bot pedia PRO REP lembrar de cancelar; `advanceTask` completa a série quando a próxima execução passa do fim). **(4) Silêncio não segura mais lembrete PEDIDO**: a pausa de silêncio existe pra parar nudge em quem sumiu, mas segurava o lembrete que o rep agendou de propósito (sinal de 08/08: 3 dias em defer até expirar `failed`). `requested` agora FURA pausa de silêncio; pausa `loop_guard` (IA×IA) continua barrando tudo — distinção via `proactive_pause_source` (col da 00125, já em prod). **(5) `bulk_update_tags`** (caso Claudia Fehribach: "tira 2 tags dos 95 contatos" não tinha caminho — o LLM tentou `search_contacts` 25× num turno, estourou o budget e travou a rep em "problema técnico" por DUAS SEMANAS, 21 ocorrências no período): loop no SERVIDOR, padrão do `create_appointments_batch`/H42 (budget 40s, cap 200 ids ou filter FEL cap 500, retorno parcial honesto com `remaining_contact_ids`), risk high, grafia via resolver H75. **(6) Beco do calendário quebrado** (51 erros de `create_appointment`; Legacy 3 dias no mesmo loop, Cleybart criou calendário novo pra escapar): `list_calendars` declara `bookable`+motivo (inativo/sem team member — `isActive` novo no tipo), resolução de default só considera os utilizáveis, e o erro 422 vira code `calendar_unbookable` com instrução de NÃO re-oferecer. **(7) Aviso de pausa sem nome era ruído** (Jussara ~20×, Priscila ~30× recebendo "Pausei a IA num contato" sem saber QUAL): agora vai nome+telefone (fallback `firstName`, GET no CRM se o caller não trouxe — barato, cooldown 4h já limita) + instrução de como reverter. **Bônus**: wallet bloqueada >7d passa de aviso diário pra SEMANAL + sinal de admin `high` (Renan recebeu o MESMO aviso 14 dias; a 5XQL está bloqueada desde 17/07 — fadiga não é informação); prompt ensina que áudio do rep JÁ chega transcrito (Claudia: "não consigo transcrever" com a transcrição na tela), que apólice se busca via `get_contacts_filtered` por custom field (Cleybart/Roger), e seção FATHOM (Guilherme foi negado 5× e chamou o bot de burro — os resumos caem nas notas do contato via Spark OS: checar `get_contact_notes` por 'fathom.video' ANTES de negar; NUNCA afirmar que a integração não existe). test-silence-gate 18/18 (3 novos) · test-tag-resolver 33/33 · test-targeting-atribuicao OK · tsc limpo. Pendente da mesma review (não nesta onda): integração Fathom de verdade (puxar `meeting_summaries` do OS), agrupamento de rajada, política do silence-gate pro `post_meeting` (65% da base pausada), "Cancelar" ignorado. | review 30/07–13/08 · casos Milton/Raquel/Taciana/Angel/Claudia/Guilherme |
| **H75** | `ghl/tag-resolver.ts` (novo) · `account-assistant/tools/tags.ts` · `ai/action-executor.ts` (`add_tag`/`remove_tag`/`tagBookedByAi`) · `ai/reaction-engine.ts` · `scripts/{test-tag-resolver,consolidate-tag-variants}.ts` | 2026-08-12 | **O nome da tag era a string crua que o LLM escreveu, e o CRM cria a tag que não existe — automação amarrada na outra grafia nunca dispara.** Queixa da Jussara: *"marque no show, pedi pro robô colocar e não foi disparado as msg de no show"* (contato `+1 318 754-8673`). A queixa do dia **não era bug**: o bot fez `search_contacts` + `add_tag(["no-show"])`, a tag está no contato, e o workflow `No-Show Follow-Up Jussara` só dispara na janela comercial (~8h ET do próximo dia útil — Carolina e Marcia foram taggeadas sexta 19:33 e receberam segunda 08:05). A forense em cima disso é que achou o defeito real: a conta tem **três** tags pro mesmo conceito (`no-show`, `no show`, `lost - no show`) porque `add_tag` mandava a grafia do turno direto pro `POST /contacts/{id}/tags`, sem casar com o catálogo. **Correlação que prova o trigger e o dano de uma vez: 13 de 13 contatos com `no-show` receberam a sequência; 4 de 4 com `no show` receberam ZERO** (Vinicius 24/06, PH 03/07, Amanda 27/07, Cristiana 28/07) — e o bot respondeu "Tag no show adicionada ✅" nas quatro. Confirmação correta, efeito nenhum, ninguém tinha como perceber. Se o gatilho fosse status de appointment não haveria correlação com a grafia. **Fix**: `resolveTagsForWrite` casa contra as tags REAIS da location — caixa, acento e separador não distinguem (`No-Show` == `no show` == `no_show`), catálogo cacheado 10min com stale-while-revalidate. **Três decisões de design:** (a) **não casa por semelhança** — `no-shw` não vira `no-show` sozinho, porque tag errada dispara automação errada e isso é pior que o silêncio; near-miss volta em `similar` pro bot AVISAR (limiar 0,80, calibrado no alvo real: typo de 1 letra em tag curta dá 0,857, e o 0,88 inicial deixava passar justamente o caso que o campo existe pra pegar). (b) **duas grafias já existentes desempatam pela mais usada** — uma contagem por candidato, só nesse caso raro, cacheada; não é prova de qual o workflow escuta (a API não expõe trigger), mas a órfã é por definição a que quase ninguém tem; empate prefere a pedida, senão alfabética (determinístico). (c) **fail-open** — sem catálogo, grava a string crua (status `unresolved`): o resolver nunca impede a tag de ser aplicada. `remove_tag` passa a tirar TODAS as variantes (quem pede pra tirar quer o conceito fora, não a grafia). Ligado nos **quatro** pontos de escrita, não só no do SparkBot: o `action.tag` do lead-facing é igualmente texto livre do modelo, e `tagBookedByAi` hardcodava `agendado pela ia` (conta com `Agendado pela IA` racharia o rastro em duas). Mesma classe do H70 (acento decidindo se o bot fala) e do H73 (config que só vivia no prompt): o identificador que aciona a automação vinha de texto livre, sem casar com o que existe do outro lado. **Limpeza**: `consolidate-tag-variants.ts` (dry-run default, `--contato`, `--somente-remover`) — ⚠️ mover a tag DISPARA a automação, o que em contato antigo vira mensagem retroativa pro lead do cliente; por isso a consolidação é decisão caso a caso e não lote. Só a `cristiana` foi movida (decisão do Pedro); Amanda ficou de fora por ter remarcado depois do no-show. test-tag-resolver 33/33 (novo, reproduz o caso pelos dois lados) · test-activation-automation 21/21 · test-cost-wave-b 29/29 · tsc verde. | queixa Jussara 2026-08-11 |
| **H74** | `types/agent.ts` (`AttributionField`/`AttributionOp`/`AttributionScope`) · `queue/targeting.ts` (`valorDeAtribuicao` + folha `attribution` + `needsContact`) · `utils/validation.ts` · `hub/agents/[agentId]/agent-detail-view.tsx` · `scripts/{test-targeting-atribuicao,probe-targeting-anuncio-marina}.ts` | 2026-08-11 | **Ativação por ORIGEM do contato ("só atende quem veio de anúncio").** Pedro pediu um if/else por UTM no gatilho. Primeira apuração deu falso-negativo: amostrei Horizon/Liberty/Jussara (300 contatos) e achei **zero UTM**, porque naquelas contas o lead entra por clique-para-WhatsApp e o CTWA não gera UTM — concluí "não dá". **O Pedro corrigiu**: na Marina's Support Account aparece. Estava certo — 464 de 500 contatos com campos de atribuição, e o `GET /contacts/{id}` (o MESMO que o targeting já chamava) devolve `attributionSource` completo: `sessionSource, medium, campaign, campaignId, adId, adSetId, utmCampaign, utmMedium, utmContent, referrer, url`. Custo de API pra suportar: **zero**. Lição de método: amostra de 3 contas não é a frota — o dado existia, só não naquelas contas. **Decisão de design nº1: o discriminador é `sessionSource`, não "UTM preenchido".** Na Marina são 313 `Paid Social` × 190 `Social media` (DM orgânica) × 1 `Direct traffic`; os `utm*` são o nome do conjunto/criativo escolhido pelo anunciante, servem pra recortar campanha e não pra decidir "é anúncio?" — `any + is_set` casaria orgânico junto (está no teste, explicitamente). **Decisão nº2: default é PRIMEIRO toque.** Visto em prod (Andrea Zimmerman): entrou por `Paid Social`, depois mandou DM orgânica e o `lastAttributionSource` virou `Social media` — filtrar por último toque perderia exatamente o lead de anúncio que voltou a falar. `attribution_scope: "last"` fica disponível pra quem quiser o contrário. **Decisão nº3: contato sem atribuição não casa filtro de anúncio** (só `not_contains`/`not_set`) — nas contas de CTWA os 3 campos vêm `undefined` e a identificação lá continua por tag (`anuncio`/`ctwa-lead`, aplicadas pelo Spark OS no inbound); sem essa regra, a conta inteira entraria por acidente. **Dois pontos que quase viraram bug silencioso:** (a) `needsContact` em `checkContactMatchesTargeting` listava só `tag`/`custom_field` — sem incluir `attribution` o GET do contato nem aconteceria e a regra NUNCA casaria em produção, com o gate falhando aberto (agente respondendo a todos) em vez de dar erro; (b) o zod de `targeting_rules` estripa chave desconhecida e a rota persiste o body VALIDADO — os campos novos sumiriam no primeiro save da UI (mesma armadilha do H72/`require_contact_before_booking`). Folha `attribution` NÃO é neutra em conversa ativa nem em proativo (diferente da folha `message`): a origem do contato não muda com o turno. Na UI entra como condição do editor Avançado (E/OU), com seletor de campo, operador (incluindo "está preenchido"/"está vazio") e 1º-contato × mais-recente. **Validação end-to-end**: `probe-targeting-anuncio-marina.ts` roda o caminho COMPLETO de produção (com o GET real no Spark Leads) contra 40 contatos da conta — 20 ativam, 20 não, **zero divergência** contra o campo cru. test-targeting-atribuicao 22/22 (novo, payloads reais) · test-targeting-message 61/61 (sem regressão) · tsc/build verdes. | pedido Pedro 2026-08-11 |
| **H73** | `queue/queue-processor.ts` (`devePausarAposAgendamento` + bloco 10b) · `scripts/test-post-booking-stop.ts` | 2026-08-07 | **`post_booking.behavior` nunca foi enforced — "parar depois de agendar" era só uma frase no prompt.** Queixa do cliente da Liberty Financial (`oEEbKRN0rQHdee13Bn1u`): "o bot continua mesmo depois de fazer o agendamento, sendo que na configuração do AI Hub ele está configurado para não continuar". Ele não mandou exemplo; a forense achou. A config `{"behavior":"stop_and_handoff"}` estava salva no agente ativo e **as únicas referências a `post_booking` no runtime eram a outro campo** (`require_contact_before_booking`) — o comportamento existia só como texto em `buildPostBookingInstructions` ("NAO continue a conversa"), que o modelo lê no turno do agendamento e esquece no seguinte. **Provado no contato `lWZEh9p46XcuWgITgIWa`** (Marta, 02/08): `book_appointment` 02:45:44 → mensagem de handoff 02:45:47 (correto até aqui) → **`book_appointment` de novo 02:46:32** → "Tenho disponibilidade na segunda às 10h AM ou às 2 PM ET" 02:47:19 → agendou de novo 02:49:50 → de novo 02:50:51 → e em 03/08 uma conversa inteira nova, re-oferecendo horário (inclusive o "não consigo ouvir áudios" do H72). **Fix**: turno que fecha com `booked` + `stop_and_handoff` grava `ai_paused_at`/`ai_paused_reason='post_booking:stop_and_handoff'` — **reusa o gate de pausa que já existe** (`processGroup` linha ~463 + a aba "Pausadas" do painel, onde um humano religa em 1 clique) em vez de criar gate novo pra manter. Política extraída pra `devePausarAposAgendamento` (pura, exportada, 7 cenários testados); a checagem de que o agendamento REALMENTE aconteceu fica no chamador (consulta ao `execution_log`) — **claim falso barrado pelo guard H58 não pausa**, senão o lead ficaria sem resposta E sem reunião. `jaPausado` impede reescrever o carimbo a cada turno (lição H52: pausa que se renova vira permanente). **Alcance medido antes de subir**: 20 dos 28 agentes lead-facing têm `stop_and_handoff`, 12 ativos — todos passam a fazer o que o cliente configurou. As 274 conversas já em `booked` não são pausadas retroativamente (só no próximo turno delas). ⚠️ Com a IA pausada, pedido de reagendamento do lead não é respondido — é o significado de "passar pra humano"; quem quiser a IA cuidando disso usa `continue_until_appointment`. test-post-booking-stop 7/7 (novo) · tsc/build verdes. | queixa do cliente Liberty 2026-08-07 |
| **H72** | `ai/action-executor.ts` (`moveAppointment`) · `queue/queue-processor.ts` (`substituirRotuloDeAudio`) · `queue/janela-de-envio.ts` (novo) + `queue/follow-up-scheduler.ts` · `auth/sso.ts` + `api/sparkbot/check-admin/route.ts` · `scripts/{audit-fuso-locations,fix-fuso-locations,forense-agendamento-marcia,test-repro-fuso-marcia,test-reschedule-sem-duplicata,test-audio-rotulo,test-janela-de-envio}.ts` | 2026-08-07 | **O fuso da conta estava errado em 43 das 160 locations — e o fix de 04/08 estava coagindo o horário PRA ele.** Cinco chamados da Márcia (Five Star Ricos) e um da Luciana apontavam pro mesmo lugar; em 04/08 a gente respondeu "corrigido em definitivo" e voltou em 05 e 06/08. **O diagnóstico de fuso estava certo; o fix não.** O H66 coage o `start_time` "pro fuso da conta" antes de gravar — e o fuso da conta, no NOSSO banco, era `America/Sao_Paulo` numa conta de Nova York: a coerção reproduzia o erro com fidelidade. **A causa não estava no agendamento:** `/api/sparkbot/check-admin` gravava em `locations.timezone` o fuso do **NAVEGADOR** de quem abrisse o widget dentro do Spark Leads, e `/api/agents/ui-auth` resetava pra `America/New_York` (o `upsertLocation` escrevia SEMPRE nome e fuso, caindo nos fallbacks quando o caller não passava). Com brasileiros no time, conta americana virava BRT — e esse campo alimenta as **duas pontas**: o rótulo do horário que o lead LÊ (`formatAvailableSlots`) e o offset ISO que vai pro CRM (`coerceStartTimeToTimezone`), então elas divergem exatamente 1h. Auditoria contra a API do Spark Leads: **43 divergentes, 38 delas `America/Sao_Paulo` em conta dos EUA, 5 com agente lead-facing ATIVO** (Horizon, Liberty, Agencia Up, Dream Team, Five Rings) e a conta da Luciana 1h fora (`America/New_York` → `US/Central`). Flagrante em prod (conversa `3Hvmd9IDbbpJhx573oAr`, 06/08 23:09 UTC): a IA ofereceu "5:00 PM", o lead aceitou, a automação confirmou "04:00 PM" e **o próprio cliente final reclamou** ("Então o horário e as 4 e não as 5?") — e a IA pediu desculpa e aceitou a data errada, repetindo o padrão do H68. 43/43 corrigidas a partir da API (fonte que o SSO já usava); causa corrigida em `bfc8251`. **Três defeitos de motor achados na mesma forense:** (1) **reagendar duplicava reunião** (caso Anne `+1 508 665-7240`, "o sistema agendou ela para hoje E amanhã") — era delete-then-create com o DELETE num `catch {}` VAZIO: delete falhando, o código seguia e criava assim mesmo. Provado no log: reschedule às 08:42 criou o de 06/08 e o de 05/08 ficou vivo até ser cancelado à MÃO às 09:21. Agora reagendar é **UPDATE** (preserva o ID, uma reunião só, não redispara a automação de "novo agendamento" — que era o "mandou a confirmação de novo"); só cai no delete+create se o PUT for recusado; e **se o DELETE falhar, ABORTA** — duplicata silenciosa é pior que erro honesto, e o guard H58 traduz o throw pro lead. Extraído pra `moveAppointment()` porque `executeActions` instancia o próprio `GHLClient` e não dava pra testar. (2) **"a IA não consegue ouvir áudio" não era o áudio** — chega com URL válida em 145 de 146 casos em 7 dias e transcreve certo (3/3 em áudios reais da conta). A transcrição era ANEXADA por baixo e o corpo continuava começando com o rótulo cru `🎤 Mensagem de voz (0:17)`: o modelo lia a primeira linha como áudio inacessível e se desculpava **com a transcrição logo abaixo** (flagrante na conversa `pqLVt4TltuQZfCLIM04v`, 16:45:36). Agora o rótulo é SUBSTITUÍDO pela transcrição, e a falha real vira texto explícito — a recusa passa a ser honesta em vez de aleatória. (3) **follow-up de madrugada** (caso `(862) 371-8457`, "a mensagem foi meia-noite") — `scheduled_at = agora + delay` sem checagem NENHUMA de horário; lead que sumia às 23h recebia o toque de 1h à meia-noite. Módulo novo `janela-de-envio.ts`: 08h-21h **no fuso da conta**, avançando em passos de 1h (imune a DST e a offset quebrado). Vale pra frota. **O que NÃO era nosso, com prova:** a duração de 30 min do calendário (**nenhum dos dois repos escreve config de calendário** — só cria appointment e lê free-slots; a mudança saiu de edição humana ou snapshot da agência) e o lembrete de reunião cancelada (o appointment está `cancelled` correto e a IA não encostou nele — zero linhas no log; nosso motor não manda lembrete de reunião, vem de workflow da conta). Devolutiva caso a caso, com telefone e horário, em `_planning/ia-agendamento-2026-08-07/DEVOLUTIVA.md`. repro-fuso (novo) · reschedule-sem-duplicata 3/3 (novo) · audio-rotulo 6/6 (novo) · janela-de-envio 10/10 (novo, com virada de ano e DST) · slot-guard 20/20 · h66 16/16 · booking-guard 34/34 · weekday 68/68 · tsc/build verdes num worktree limpo do main. | chamados #89/#90/#91/#93/#99 · `spark-os/_planning/sessoes/PROMPT_IA_AGENDAMENTO.md` |
| **H71** | `account-assistant/webhook-commands/{parse,authorize,run,audit,config}.ts` · `api/webhooks/sparkbot-command/route.ts` · `supabase/migrations/20260806041954_sparkbot_webhook_commands.sql` · `scripts/test-webhook-command.ts` | 2026-08-06 | **Comandos via webhook do Spark Leads → SparkBot.** Pedro pediu um jeito de as automações de dentro das contas mandarem ordem pro bot: `notification` (o texto vai cru pro WhatsApp do corretor) ou `prompt` (o bot responde e a resposta DELE vai — proatividade sob comando). Endpoint `POST /api/webhooks/sparkbot-command`, flag `SPARKBOT_WEBHOOK_COMMANDS_ENABLED` (kill switch pra automação em loop). **A decisão que define a feature é o DESTINO.** O payload de automação do Spark Leads já traz `phone` = telefone do **LEAD**; aceitá-lo como destino mandaria o aviso do corretor pro cliente dele. `CAMPOS_DESTINO` exclui `phone`/`contact_phone` de propósito e o erro explica isso — é a armadilha mais fácil de reintroduzir por "simpatia" com o payload, e é o que a seção 1 do teste trava. **`location_id` não é segredo** (aparece em URL de painel, link de formulário e print de tela): ele diz *de qual conta veio*, nunca *quem mandou é autorizado*. A trava real é a combinação com a regra do telefone — quem descobrir um location id só consegue avisar corretor **daquela mesma conta**, que é justamente quem já receberia o aviso dela. Três travas em ordem: segredo opcional (`SPARKBOT_COMMAND_SECRET`, header ou body, comparação de tempo constante) → location cadastrada em `locations` → `repAtendeLocation` (`active_location_id` ou `ghl_users[].location_id`), mais bloqueio de `terms_rejected_at`. **Modo `prompt` só recebe tools `safe`**, derivadas do `TOOL_REGISTRY` e não de lista fixa (tool nova nasce liberada se for de leitura, nunca se for de escrita): comando roda **sem humano no circuito** — não existe "Confirma?" no meio de um turno disparado por automação, e liberar escrita significaria automação mal configurada disparando campanha ou remarcando agenda sem ninguém ver. Se o Pedro pedir escrita depois, o caminho é um campo explícito (`allow_actions`), não afrouxar o default. **Os dois modos terminam em `deliverProactiveMessage`** — não por economia de código: é o que faz o comando herdar o gate de opt-in do WhatsApp (anti-ban Meta), a resolução de hub e a persistência em `sparkbot_messages`, então o corretor vê no painel mesmo se o WhatsApp falhar. **Quiet hours e silence gate NÃO se aplicam** (quem escolheu a hora foi a automação da própria conta; engolir aviso pedido explicitamente repetiria o erro do "inbound MUDO", 4.013 sinais presos sem ninguém ver) — no lugar, trava quantitativa: cap diário de 50/corretor/24h contando `sent`+`running`, e rate limit de 30/min por location **antes** da auditoria, que é o que impede loop de inflar a tabela. **Corrida real corrigida antes de subir:** o modo prompt leva ~20s e a auditoria só era gravada no fim — dois webhooks idênticos em 60s não se enxergavam (`acharDuplicata` procurava `sent`, e ainda não existia linha nenhuma) e o corretor recebia duas mensagens. Agora a linha nasce `status='running'` **antes** de executar (claim) e `running` conta como duplicata; `finalizarComando` fecha com o resultado, e linha órfã em running (lambda morta no meio) é sinal visível, não bug. Reforço no banco: índice único parcial `(location_id, request_id) WHERE request_id IS NOT NULL AND status IN ('running','sent')` — o predicado de status é deliberado, sem ele uma tentativa REJEITADA seguraria a vaga e o Pedro nunca reenviaria aquele evento depois de arrumar a automação. **Códigos HTTP de propósito** (400/401/403/404/429/503, não 200-pra-tudo): o log de workflow do Spark Leads mostra o status, então o erro fica visível dentro da conta sem abrir a plataforma. A auditoria grava também as **rejeitadas**, com motivo legível — é a diferença entre "meu webhook não chegou" virar investigação ou virar consulta. Migration aplicada em prod e conferida contra `information_schema` + `pg_indexes`, **com a linha no ledger** (`supabase_migrations.schema_migrations`) pra não repetir a órfã do H70. test-webhook-command 57/57 (novo) · tsc/build verdes, 0 violação de Edge Runtime. | pedido Pedro 2026-08-05 · handoff da sessão `feat/webhook-commands` |
| **H70** | `queue/targeting.ts` + `filter-engine/text-ops.ts` · `account-assistant/identity.ts` + `ai/action-executor.ts` + `queue/queue-processor.ts` · `supabase/migrations/20260716204119_activation_mode.sql` · `tools/reminders.ts` · `proactive/silence-gate.ts` (+dispatcher/reminder-runner) · `queue/follow-up-scheduler.ts` + `ai/reaction-engine.ts` + `types/agent.ts` + `hub/agents/[agentId]/agent-detail-view.tsx` · `scripts/{test-phone-normalization,test-targeting-message,test-silence-gate}.ts` | 2026-08-05 | **Onda de recuperação do trabalho que nunca chegou em produção.** Saiu da auditoria de 8 agentes (`_planning/auditoria-trabalho-perdido-2026-08-05.md`), disparada pela suspeita do Pedro de que sessões paralelas estavam deployando direto no Vercel. **A suspeita estava errada** — o Vercel já está ligado no GitHub (`vercel git connect` responde "already connected"; todo deploy de prod carrega o alias `-git-main-`). O vazamento é outro: (a) código que nunca virou commit (~410 linhas em 10 arquivos + a migration `activation_mode`, salvos em `wip/working-tree-2026-08-05`); (b) migration aplicada à mão via MCP sem arquivo (o banco tinha 00124–00129 órfãs; 8 números com 2-3 conteúdos disputando o mesmo nome entre branches); (c) branch que nunca vira merge (`sparkbot` 23 commits, `assistente-humano` 8, `multi-location-loop` 1). **Seis recuperações, cada uma num PR:** (1) **`deburr` no gate de ativação** (#6) — o F9 do H45 só tinha entrado no filter-engine/executor; `targeting.ts` e o `norm()` do text-ops comparavam com trim+toLowerCase. 8 agent_configs têm regra ACENTUADA e ativam por FRASE (Gian, Bruna, Bruno, Jussara, Matheus) → lead escreve "informacoes", regra diz "informações", bot MUDO. 1.183 targeting_skip em 30d. Prova de que já doía: na config do Matheus alguém escreveu as duas grafias à mão. (2) **telefone BR** (#7) — a IA gravava o número cru do lead e o `+1` da location o transformava em `+131999232306` (inexistente): contato recém-qualificado sem entrega. Heurística "11 díg com 9 no 3º = celular BR" é segura porque **area code N9X não existe** — os 80 estão reservados pela NANP pra futura expansão (CONFERIDO, não assumido; se liberarem, revisar). (3) **membership durável do H51** (#8) — o main tinha o `trigger_once` mas ele dependia de `conversationActive`, derivado de campos que só existem DEPOIS de uma resposta OK: se a 1ª falhava, ou se a ativação era por conteúdo, o follow-up voltava ao targeting e morria. Junto foi a migration órfã, com o nome em TIMESTAMP do ledger. (4) **`schedule_reminder` grava o contato** (#9) — o reminder-runner JÁ lia `task_payload.contact_id`; o insert nunca gravava (F10 do H45). (5) **recado de silêncio vira rodapé** (#9) — flagrado no PRIMEIRO briefing pós-H69: a mensagem da Nathalia Barbosa abriu com "Se não rolar resposta hoje eu dou um tempo nos lembretes…" e só embaixo o "☀️ Bom dia". `warningPrefix`→`warningNote` + `appendSilenceNote`; nenhuma decisão do gate mudou. As 2 falhas que `test-silence-gate` carregava desde o H43 (asserções na copy antiga) foram junto. (6) **desqualificação pós-follow-up + ação "criar no funil"** (#10) — a automação "Lead desqualificado" nunca disparava pro lead que sumiu (só rodava com inbound), e o H62 refez o GATILHO sem levar a AÇÃO (só havia `move_pipeline`, que pula quem não tem opp). **Regra que ficou:** ao recuperar de branch/working tree, NUNCA pegar o arquivo inteiro — as cópias de 01/07 e da `sparkbot` reverteriam H66, H58, H61, H62, H68, o piso de 1h do follow-up e a resolução de funil por nome. Só os trechos. **Flags ligadas junto** (medidas antes): `COHERENCE_PIPELINE_FAMILY=1` (padrão pipeline_add escrito e medido em 30d com falso-positivo 0, nunca ligado) e `BULK_PAUSED_REMINDER_ENABLED=1` (0 jobs pausados hoje = sem avalanche retroativa). test-targeting-message 61/61 (era 50, e os 6 casos de acento falham 12× contra o main de ontem) · test-phone-normalization 23/23 (novo) · test-silence-gate 16/16 (era 8/10) · tsc/build verdes. | auditoria 2026-08-05 · PRs #6-#10 |
| **H69** | `proactive/cron-evaluator.ts` (`isCronDue` + cache de formatter) + `api/cron/sparkbot-proactive/route.ts` (`runScheduledRuleForReps`/`processScheduledRep`, orçamento + concorrência) + `proactive/daily-briefing.ts` (`hasContent`, lookup de contato em paralelo) + `proactive/daily-briefing-prompt.ts` (agendas pré-renderizadas) + `scripts/{test-cron-due,test-briefing-prompt,diag-briefing}.ts` | 2026-08-05 | **O Resumo matinal era uma corrida de 60 segundos, e a agenda do Google não contava como conteúdo (caso Natalia Freguglia).** A Natalia pediu ao SparkBot o resumo diário de compromissos e recebia só uma frase genérica — nem reunião do Spark Leads, nem compromisso do Google. **Três defeitos independentes, todos medidos em prod:** (1) **A JANELA.** `shouldFireCron` só é verdadeiro no MINUTO exato do cron (`0 8 * * 1-5`) e o loop de regras scheduled atendia os reps EM SÉRIE, gastando segundos com cada um (calls no Spark Leads + LLM); quem não coubesse no minuto perdia o briefing do dia inteiro, e como a ordem dos reps é estável eram sempre os mesmos. Prova determinística: em `assistant_alert_state` **nenhum disparo passa de `:01:01`** depois da hora cheia — o teto é o fim do minuto. Placar: **43 reps elegíveis, 15 alcançados em 05/08, 8 em 04/08, 6 em 03/08, 2 em 31/07, 1 em 30/07**; a Natalia sem briefing desde 28/07, a Michelle Melo desde 22/05, e 9 reps (Paulo Abreu, Willian Poubel, Adriana Marques, Ana Lemika, Julia Cipriano, Karen, Legacy Agency, Renan Sampaio, Thais Garrett) **nunca receberam um**. Mesma classe do `sparkbot-new-rep-scaling`: laço serial que quebra em silêncio quando a frota cresce. Fix: `isCronDue(cron, tz, grace)` mantém a regra vencida por 180min **travada no mesmo dia local** (um briefing das 8h não pode chegar de madrugada) — o tick seguinte pega quem sobrou, e o dedup diário de `assistant_alert_state` continua barrando quem já recebeu, então a janela **não duplica envio, só para de perder**; mais orçamento de 20s no laço (não comer o tempo dos runners de entrega que rodam logo abaixo) e 4 reps em paralelo. (2) **O GOOGLE NÃO CONTAVA.** A H48 buscava os bloqueios do Google mas eles ficavam FORA do `hasContent` — iam só de carona quando alguma OUTRA seção tivesse dado. Pra quem toca a agenda no Google (que foi justamente quem pediu o recurso) o dia inteiro sumia: zero reunião no CRM ⇒ contexto `null` ⇒ `skipped_empty` ⇒ nenhuma mensagem. A Natalia tinha **5 compromissos reais** em 05/08 (FPL, Mel Oliveira e Cynthia, M4, BREAK KIDS, Mentoria 2) — o código buscou os cinco e jogou fora. Fix: bloco do Google dispara o briefing sozinho. (3) **QUANDO CHEGAVA, O MODELO RESUMIA.** O prompt mandava listar cada compromisso E limitava a 10 linhas no total; com 3 reuniões + 7 bloqueios o limite ganhava e o Pedro recebia "Dia lotado — workout, almoço, Vincit e mais alguns compromissos" no lugar da agenda. Fix: as duas listas vão PRONTAS no prompt, linha a linha, com ordem de copiar sem resumir — mesma escola do `booked_label` (H50) e da tabela de datas (H68); o limite de linhas passou a valer só pro que o modelo escreve de próprio punho. **De quebra**: o nome do contato era resolvido em série, 1 call por reunião → agora 1 call por contato DISTINTO em paralelo com cap (era parte do custo que estourava a janela do item 1). `scripts/diag-briefing.ts <telefone>` mostra numa tela o que o briefing de um rep enxerga hoje e se seria enviado ou descartado — foi assim que os 5 compromissos da Natalia apareceram. **Entregue via Pull Request** (#2), não push direto: a suspeita do Pedro era deploy perdido, e a apuração mostrou que o Vercel JÁ está ligado no GitHub (`vercel git connect` confirma o repo; os 6 deploys de prod amostrados carregam o alias `-git-main-`) — o vazamento real é trabalho parado em branch não-mergeada e migration aplicada à mão sem arquivo. test-cron-due 23/23 (novo, com simulação da frota: 11/43 antes, 43/43 depois) · test-briefing-prompt 22/22 (novo) · test-cron-reactive-throttle e test-loop-guard-pause 18/18 · tsc/build verdes. | queixa Pedro 2026-08-05 (print do número da Natalia) |
| **H68** | `account-assistant/calendar-grounding.ts` (novo) + `prompt-builder.ts` (runtime context) + `agent-platform/modules/scheduling.ts` (regra 1) + `ai/sales-prompt-builder.ts` + `weekday-guard.ts` (`inferExpectedWeekday`, `checkDayOfMonthMatches`) + `tools/calendar.ts` (4 sites) + `tools/types.ts`/`core/run-sparkbot-turn.ts`/`processor.ts` (`repMessage`) + `scripts/test-calendar-grounding.ts` | 2026-08-04 | **O bot mapeava dia-da-semana ↔ data pelo calendário de 2025 (casos Milton e Sidney).** Milton pediu "quinta-feira, dia 6 de agosto"; o bot respondeu "quinta 07/08" (07/08/2026 é SEXTA). O rep corrigiu DUAS vezes e o bot insistiu, devolvendo um menu com as duas datas erradas ("Quinta-feira = 07/08 / Quarta-feira = 06/08") e a errada pré-marcada; o rep desistiu e refez pelo outro número (ele tem 2 rep_identities: +1 561 908-1973 "Legacy Agency" e +1 561 808-9586). **Varredura determinística de 21 dias** (regex + weekday calculado no Postgres, sem LLM no meio): SparkBot **401 pares "dia + data", 66 errados (16,5%), 17 reps**; lead-facing **84 pares, 7 errados (8,3%), 3 agentes**. **73 de 73 errados batem com o calendário de 2025 e nenhum com o de 2026** — erro de aritmética espalharia ±1/±7; isso é o modelo lembrando do ano de treino (2025→2026 desloca todo weekday em +1). Contra-prova do mecanismo: o lead-facing erra 10× menos porque quase sempre COPIA a lista de slots gerada por código. **Dano real**: 2 reuniões de cliente criadas no dia errado (Sidney 14/07 — "quinta" virou sexta 17/07 e "sexta" virou sábado 18/07); quando o rep reclamou ("não, sexta é quinta-feira") o bot respondeu "está certo então, foi marcada corretamente ✅". As outras 64 ficaram na conversa (propostas, menus, perguntas) — o `booked_label` do H50 segurou a narração do "Marcado!". **Por que o H50 não pegou**: (a) a guarda só age na CHAMADA DE TOOL, não no texto/menu; (b) era opt-in — só roda se o LLM passar `expected_weekday`, e ele esquece. **Fix em 3 camadas**: (1) `buildCalendarGrounding` injeta a TABELA real de 3 semanas no runtime context dos dois motores (661 chars, ~165 tok, user message não-cacheada) — o modelo copia em vez de calcular; (2) regra 1 do módulo de agendamento reescrita (mandava "calcule a data E confirme" — pedia exatamente o que ele não sabe fazer) + proíbe devolver menu de datas quando o rep discorda; (3) servidor deixa de depender do modelo: `inferExpectedWeekday` tira o dia-da-semana da FALA do rep (caso Sidney) e `checkDayOfMonthMatches` cruza o "dia N" que o rep falou com o dia gravado (caso Milton), ambos conservadores (só com referência única e sem ambiguidade) e `retryable`. **Duas correções vieram de MEDIR a própria trava, não de supor:** (a) a janela estava errada — `repMessage` era só a fala do turno, e no fluxo de confirmação esse turno é o CLIQUE do botão, cuja mensagem embute a pergunta INTEIRA do bot (com o dia e a data que ELE propôs): a trava conferia o bot contra ele mesmo. Das 174 criações/alterações de reunião em 30 dias, **ZERO** tinham o pedido original na fala do próprio turno → agora usa a janela das últimas falas do rep com `stripOptionEcho`; (b) backtest contra esses 30 dias mostrou que a inferência barraria 7 agendamentos e, revisando um a um, só ~3 eram erro real (nos outros a janela pegou um dia-da-semana de outro assunto) — como a mensagem mandava "re-chame com start_time NESSA data", nesses casos a trava empurraria pro dia ERRADO. No modo INFERIDO a correção passou a não ditar data: manda conferir o `[CALENDÁRIO REAL]` e oferece a saída de passar `expected_weekday` explícito (que aí cai na trava normal do H50). No modo explícito o bloqueio duro do H50 segue igual. test-calendar-grounding 24/24 · weekday-guard 46/46 (era 28) · motor-parity 7/7 · sales-parity 5/5 · lead-cache-parity 10/10 · slot-guard 20/20 · h66 16/16 · booking-guard 34/34 · batch 11/11 · override-gate 25/25 · tsc/build verdes. | queixa Milton 2026-08-04 |
| **H67** | spark-os: `src/lib/wa/stanza-id.ts` (novo) + `wa/pacer.ts` (stableId) + `wa/store.ts` (lookupPhoneLid) + `tests/wa/stanza-id.test.ts` | 2026-08-04 | **Proatividade do SparkBot 100% morta desde o cutover pro SparkZap — o `Id` da mensagem, não o LID.** Pedro pediu 3 lembretes pra manhã seguinte e não recebeu NENHUM. O `Id` que o pacer manda no `/chat/send/text` vira o **STANZA ID** no WhatsApp e o servidor **recusa id longo** com `server returned error 479`. A chave de idempotência do proativo é `sparkbot:proactive:<fonte>:<repId uuid>:<minuto>:<bolha>` = **81 a 100 chars**; a da resposta a inbound é `sparkbot:<waMessageId>:<bolha>` = ~31. Placar de 7 dias no hub `RBFxlEQZobaDjlF2i5px`: **prioridade 1 → 454 enviadas / 0 mortas · prioridade 3 (proativo) → 0 enviadas / 154 mortas** (30 reps). Na frota: 8.964 entregues TODAS com id ≤ 46 chars, 156 mortas TODAS com id ≥ 81. **Teste A/B em prod** (mesma sessão/destino, minutos de diferença, variando SÓ o `ghl_message_id`): 23 chars entrega; 83 (hex puro) e 85 (formato do proativo) dão 479 — descarta charset, rajada, LID e "conta restrita". **Refuta o H64/F1**: o 479 NÃO era conta migrada pro endereçamento LID (o mesmo destinatário recebe do mesmo número com id curto, e outras sessões no MESMO engine entregam), logo **o upgrade do engine não era o destrave da proatividade** — segue valendo pelo 463/timelock, sem urgência de incidente. **Fix**: `toStanzaId` mantém id curto e legal (rastreabilidade) e troca o longo por hash SHA-256 **determinístico** de 32 chars (retry reusa o mesmo id → idempotência no engine intacta); `wa_outbox.ghl_message_id` não muda (dedupe da fila e mapeamento pro Spark Leads iguais). Junto: `lookupPhoneLid` passa a derrubar o sufixo de device do LID (`123456:6@lid`) que fazia o fallback do 479 tomar "must be a user JID with no device part". **Validado em prod**: as 3 linhas REAIS do Pedro (id de 85 chars, 3 falhas cada de manhã) saíram na 1ª tentativa depois do deploy (`SB8C82…`, `SBD3F5…`, `SB4D0A…`). stanza-id 8/8 · suíte OS 363/363 · tsc/build verdes. | queixa Pedro 2026-08-04 · spark-os `e4f1e92` |
| **H66** | `lib/ai/slot-guard.ts:coerceStartTimeToTimezone` + `lib/ai/action-executor.ts` (book+reschedule, `coerceActionStartTime`) + `lib/queue/queue-processor.ts` (thread `timezone`) + `scripts/test-h66-offset-guard.ts` | 2026-08-04 | **Coerção de fuso no start_time do booking lead-facing (caso +1 267 746, Five Star — 1º dia do IA-first).** O LLM FALA o horário certo ("hoje às 1:00 PM ET") mas emitiu o ISO com offset de BRASÍLIA (`2026-08-04T13:00:00-03:00`) → reunião caiu **12 PM ET** na agenda ("a IA fez agendamento em um horário com a cliente e na nossa agenda outro horário"). O guard H58 não pega porque o instante deslocado coincidiu com OUTRO slot livre — ele valida "é um slot real", não "é o slot que você falou". Mesma classe do H50 (weekday no rep-facing): defesa por prompt não basta. **Fix determinístico**: o WALL-CLOCK do ISO é a intenção (é o que o LLM falou) — o offset é DESCARTADO e recalculado pro fuso da location (DST-aware via Intl, 2 passadas; `America/New_York` default). Vale pra offset errado, `Z` e ISO sem offset; não-parseável passa intocado (slot-guard rejeita depois). Rastro: `offset_coerced_from` no payload do execution_log. Incidência no 1º dia: 1 de 4 bookings (~25%); os outros 3 saíram -04:00 corretos. Prompt da conta ganhou a regra explícita ("SEMPRE -04:00, NUNCA -03:00/Z") como cinto+suspensório. test-h66 16/16 (caso real + DST inverno/borda + Chicago + integração com H58) · h61 41/41 · slot-guard 20/20 · booking-guard 34/34 · tsc/build verdes. | queixa Roberta no grupo 2026-08-04 12:06 ET + `_planning/five-star-ricos-2026-07-21/REUNIAO-2026-08-03-IA-FIRST.md` |
| **H65** | `lib/queue/meeting-location.ts` (novo) + `lib/ai/action-executor.ts` (3 sites de create + cura no update) + `lib/queue/meeting-links.ts` (doc) + `scripts/{test-meeting-location,probe-meeting-location-default,fix-missing-meeting-location}.ts` | 2026-08-04 | **Reunião do agente lead-facing nascia SEM local (caso Liberty Financial).** A automação de confirmação do Spark Leads manda "Local do nosso encontro: {{appointment.address}}" e o lead recebia EM BRANCO — sem o Google Meet que a conta tem configurado como default do calendário. Causa: o executor mandava `meetingLocationType:"phone"` FIXO quando o calendário não tinha link hardcoded no mapa do caso Marina (`meeting-links.ts`) — e passar tipo sem address SOBRESCREVE o default do calendário, zerando o local. **Provado contra o Spark Leads real** (probe com `toNotify:false`, 3 variantes + 4 no update): create sem NENHUM campo de local → `https://meet.google.com/…` ✅; com `meetingLocationId:"default"` (o default documentado!) → vazio ❌; com `meetingLocationType:"phone"` → vazio ❌ (reproduz o bug). Experimento natural no CRM confirma: reuniões criadas pela UI têm link (Meet pro membro do Meet, Zoom pro do Zoom), as `third_party` (nossas) 0/3 tinham. **Fix**: no create não mandar campo de local nenhum. **Não é só do Liberty** — a Jussara (`Consulta Inicial`, `kind:custom` com link fixo de Zoom) tinha 45 reuniões `third_party` e TODAS sem local. **Update é diferente**: o Spark Leads nunca regenera o local no PUT (provado: 3 receitas falharam, só `type+meetingLocationId+overrideLocationConfig` preenche) → `healMissingMeetingLocation` cura best-effort quando o address está vazio, lendo a config REAL do calendário (`teamMembers[].locationConfigurations`, kind→type, `custom`/`address` repassam o link literal); nunca sobrescreve local preenchido e roda com `toNotify:false` (não dispara automação). Script de recuperação rodou no Liberty: 2 reuniões futuras curadas (incl. a da Marta Lúcia, 10/08). test-meeting-location 23/23 · tsc/build verdes. | queixa Pedro 2026-08-04 |
| **H64** | plataforma: `api/webhooks/spark-zap/delivery/route.ts` (desfaz efeitos de enqueue otimista) + `proactive/{reminder-runner,followup-runner}.ts` + `queue/handoff-notify.ts` + `ai/{action-executor,reaction-engine}.ts` + `tools/calendar.ts` + `ghl/operations.ts` (matchPipelineStage) + `agents/contact-controls.ts` · spark-os: `wa/pacer.ts` + `wa/store.ts` (lookupPhoneLid) | 2026-08-04 | **Execução F1-F3 do ultra-review 2026-08-03.** **F1 (entrega)**: (a) spark-os — WhatsApp 479 = conta migrada pra LID recusando envio por telefone (matou ~70% das proativas na semana do cutover); agora classificado (E479, transiente, sem risco no breaker) + **fallback imediato pro `<lid>@lid` do wa_lid_map com aprendizado em wa_phone_alias** (mesmo desenho do 9º dígito BR); (b) plataforma — o callback de não-entrega DESFAZ os efeitos do enqueue otimista: desconta o counter de silêncio (despausa se <3) e libera o cooldown 4h do handoff (caso Mila); reminder-runner só conta silêncio com `via=whatsapp` (paridade dispatcher); TypeError de 17 dias no handoff-notify (leadCtx parcial) guardado. Data-fix: 10 reps despausados do silêncio fantasma. **F2**: followup-runner rep-side estava MORTO desde 29/07 — head-of-line: filtro de status da sequência era client-side e 62 pendings de sequências mortas ocupavam o LIMIT 60 pra sempre (cron verde). Filtro server-side no `!inner` + 62 canceladas; validado ao vivo (6 sent minutos após o deploy). **F3**: assignee→dono do calendário pra QUALQUER role (caso Legacy Agency, era admin-only); reschedule sem calendário → resolve action→config ou erro claro (era calendarId "" → 422); move_pipeline resolve funil/etapa por id OU nome nos 2 motores (nome no campo de id falhava 100% em silêncio); anti-eco cobre send_error_message/book_blocked_no_contact (message_ids + filtro `.in` no runtime e no pill — o bot pausava lendo a resposta à SUA pergunta como humano). Testes: plataforma test-ur-aug-fixes 12/12 + regressões (25/25, 34/34; lead-awareness 35/36 com falha PRÉ-existente); OS 355/355. Pendente da F1: validar o fallback LID com tráfego real pós-deploy. | `_planning/ultrareview-plataforma-2026-08-03/RELATORIO.md` |
| **H63** | `account-assistant/tools/tasks.ts` (lembrete inline nas 4 tools) + `proactive/task-reminders.ts` (retorno `TaskReminderResult`) | 2026-08-03 | **Lembrete de task agendado INLINE na tool (caso Milton).** Milton (+1 561 808-9586, location KtMB) criou tasks pelo SparkBot ("⚡ Task criada! Lembrete pra ligar...") e NENHUM lembrete disparou. Causa: o `ghl_task_reminder` era 100% event-driven (webhook TASKCREATE do FORGE-3), e o webhook do marketplace só chega de location com o app INSTALADO — a API via token de agência funciona sem o app (create_task passa), o webhook não. KtMB: **zero** ghl_task_reminder na história; m4qw: 2.297. O motor em si está saudável (1.069 disparos desde 20/07; `PROACTIVE_EVENTS_ENABLED=1`, sem allowlist). **Fix**: `create_task` agenda o lembrete inline (temos task/due/assignee/contato na mão — zero dependência de webhook); `update_task` (due/assignee) reagenda com o estado REAL via GET; `complete_task` mata o lembrete pendente (desmarcar reagenda); `delete_task` mata junto. Idempotente com o caminho do webhook (`scheduleTaskReminder` cancela o pendente da task antes de inserir). **Anti-promessa-falsa** (princípio H50): a tool devolve `reminder.scheduled/fire_at/reason` e a description manda narrar A PARTIR disso — scheduled=false → NÃO prometer lembrete. **No mesmo caso**: `STEVO_SEND_ENABLED=0` na Vercel (Pedro deletou o Stevo 03/08; o degrau morto da escada proativa só atrasava o fallback; gate de envio segue via `SPARKBOT_SEND_ENABLED=1`). **Achado paralelo (frente aberta, spark-os)**: 117 falhas de entrega SparkZap desde 29/07 — WuzAPI erro 479 em ~12 reps (incl. o número do Pedro), padrão de endereçamento LID; sem o Stevo de resgate esses reps ficam sem proativo → fix é resolver `wa_lid_map` phone→LID no envio do OS. | queixa Milton 2026-08-03 |
| **H62** | `types/agent.ts` (trigger union) + `lib/queue/agent-activated-automation.ts` (novo) + `lib/queue/queue-processor.ts` (ramo 11c + dedup fresco) + rotas `contact-pause`/`contact-activate`/`conversations/resume` + `components/hub/pickers.tsx` (preferId+legado) + `agent-detail-view.tsx` (trigger na Cat + pickers nas ações) + `lib/utils/validation.ts` + `scripts/test-activation-automation.ts` | 2026-08-03 | **Trigger de automação "agente ativado pro contato" (pedido Pedro).** Decisão-chave: NÃO criar sistema paralelo — é um 3º kind no motor de automações que JÁ existia (`agent_configs.automations` + reaction-engine H36 + Cat Automações), com executor/dedup/UI prontos. Dispara 1×/(agente,contato): (a) automático no ramo **11c** do queue-processor quando `conversationActive` era false no início do turno (mesma transição do trigger_once/H51); (b) manual pelas **3 portas** (contact-pause resume, contact-activate switch, aba Pausadas) via `runAgentActivatedAutomations` (revalida agente↔location, resolve `channel` do último message_queue, fail-soft total). Dedup compartilhado em `conversation_state.triggered_automations`. **Religar o AGENTE (status→active) NÃO dispara** (despausa em massa ≠ ativação per-contato — comentado na rota). UI: opção no select de gatilho + **pickers dinâmicos F35 nas ações** (tag/funil+etapa/campo puxados da conta; `CustomFieldPicker` ganhou `preferId` — custom vai como ID porque o executor trata prefixo `contact.` como campo padrão e o GHL descarta slug em silêncio; valor legado ganha option de fallback pra não renderizar em branco). **Review adversarial (19 agentes, 4 lentes, 12 confirmados/3 refutados) endureceu:** dedup relido FRESCO na entrada do bloco de reações + união fresca antes do write (a 1ª versão tinha janela do turno inteiro + last-write-wins que apagava ids dos ramos 11a/11b → send_text em dobro pro lead); rotas rodam runner ANTES do reenqueue (dedup persiste antes de worker pegar o turno recuperado) e contact-activate pausa os outros ANTES do runner (invariante GU-7); maxDuration 20→30 + withDeadline(12s). Zero migration/flag: opt-in por natureza (só roda se o admin criar a regra). test-activation-automation 21/21 · tsc/build verdes. | `_planning/automacao-ativacao-agente/PLANO.md` |
| **H61** | `lib/ai/action-executor.ts` (idempotência book/reschedule) + `lib/ai/slot-guard.ts:isSameSlotInstant` + `lib/queue/ad-context.ts` (novo) + `lib/queue/queue-processor.ts` (gate `ad_context_skip`) + `lib/ai/openai-client.ts:parseAIResponse` + `lib/ai/lead-silence.ts` + migration 00130 | 2026-08-01 | **Incidente Five Star/Marcia (queixas Roberta; Marcia pediu "desativa a IA").** 3 frentes: (1) **Booking idempotente** — rajada >debounce vira 2 turnos; o 2º re-emitia `book_appointment` pro MESMO horário, o slot já tinha saído do free-slots (consumido pelo turno 1), o guard H58 bloqueava e o executor mandava "Desculpa, nao consegui agendar" 20s depois do "confirmado!" (caso Adriana Cruz, 2× na mesma manhã — o appointment estava certinho). Fix: no `!slotCheck.ok` (book E reschedule), ANTES de lançar, `findExistingAppointment`; mesmo start_time ±60s (`isSameSlotInstant`) → sucesso idempotente (`mode:"idempotent_noop"`, sem erro falso, sem tocar o calendário; no reschedule também evita entrar à toa no delete-then-create). Fetch extra SÓ no caminho que já falhava. (2) **Gate de contexto de anúncio** (opt-in `agent_configs.suppress_ad_context_turn`, migration 00130, default false): lead de CTWA chega com "📢 Veio de anúncio…" sem ter digitado nada e a IA respondia explicação completa EM CIMA do welcome do workflow (15-27 leads/dia na conta). Turno 100% contexto-de-anúncio (sem texto real, sem mídia crua, sem syntheticTrigger) → skip com audit `ad_context_skip`; a IA engaja na 1ª msg REAL. Detector puro em `ad-context.ts`. (3) **MC-9 completado** — o `parseAIResponse` ainda hardcodava `should_send_message:true` no return (contradizendo o próprio docstring MC-9): sinal de silêncio por flag morria no parser; restaurado pass-through (só false LITERAL vira false — executor já tratava, hardening B6). E o override `lead_question` casava `?` de query-string de URL → strip de URLs antes do check. `allow_silent_turns` segue OFF na frota (opt-in). **v2 (review adversarial 20 agentes, 14 achados confirmados):** (a) o skip do ad-context virou TRANSFORMAÇÃO (`ad_context_softened`) — o wrapper CTWA carrega o texto REAL do lead (pre-fill OU digitado; o gateway não distingue), skip duro engolia pergunta genuína, consumia frase de ativação de trigger_once-por-frase e tirava o lead do follow-up; agora o turno roda com instrução determinística injetada no corpo (targeting roda antes com o body original). (b) `pickFutureAppointment` (puro, exportado) prefere o appointment que casa o instante — contato com 2+ futuros não compara mais contra o "primeiro do array"; reschedule-noop exige `dup.id === action.appointment_id` quando o LLM passou id (mover B pro horário de A não vira falso sucesso). (c) gate-OFF mantém a rede legada no vazio ("Pode me contar mais?" = byte-idêntico ao prod pré-H61; mudez só pra quem ligou `allow_silent_turns`) + audit `gate_on` real via `decision.gateOn` + `model_silent_fallback` pra medir a frota. (d) regex de URL não engole "?" solto no fim ("abre esse link https://x?" = pergunta real). Pendências documentadas: MC-3 conta pending sem filtro de status e DROPA a 2ª msg do lead na janela de 120s (pré-existente, `inbound-message/route.ts:728-733`); `lead_history` de agente com override depende de `LEAD_CACHE_OPTIMIZED=1` (gap F37 pré-existente — não desligar a env sem saber disso). test-h61 41/41 · slot-guard 20/20 · booking-guard 34/34 · takeover 36/36 · ur1 25/25 · ur2 33/33 · tsc/build verdes (silence-gate 8/10 e lead-awareness 35/36 já falhavam em origin/main — pré-existente, não tocado). | `_planning/five-star-ricos-2026-07-21/ANALISE-INCIDENTE-2026-08-01.md` |
| **H60** | `lib/billing/wallet-block.ts` (carência+cooldown+copy) + `lib/billing/charge.ts` (gate nos 2 caminhos) + `account-assistant/processor.ts` (cooldown do aviso) + `scripts/{test-wallet-grace,wallet-unblock}.ts` | 2026-08-01 | **Carência de débito na wallet + dreno ARMADO (caso Wesley).** O rep Wesley (+1 754 971-2912, location l02Pc) foi bloqueado com **$0.31 visíveis na wallet**: o turno custou $0.397 e o GHL rejeita QUALQUER cobrança > saldo (não deixa cruzar $0) → o H52 bloqueava na 1ª falha → "tenho crédito, por que parou?". O auto-drain (00127, 2026-07-27) que resolveria o residual **existia mas nunca rodou**: flag `WALLET_AUTO_DRAIN_ENABLED` jamais ligada em prod (7 locations bloqueadas, todas `wallet_drain_attempted_at NULL`) e só no cron, DEPOIS do bloqueio. Escala: sinal "cobrança no wallet falhou" com **2.532 ocorrências desde 05/06**; jA6u ciclou bloqueada→reativada 5×. **Fixes:** (1) **carência de débito** (`WALLET_GRACE_USD`, default $2; 0 = H52 puro): "insufficient funds" vira débito do SparkBot — bot segue respondendo (mesmo espírito do cap mensal), cron de retry (5min) recobra quando a recarga cai (o desbloqueio automático + reenqueue JÁ existiam e funcionam — jA6u se recuperou sozinha hoje), e só bloqueia quando o débito 30d da location cruza o teto (perda máx/location = teto). Fail-OPEN na leitura do débito. Gate nos 2 call sites do `markWalletBlocked`. (2) **`WALLET_AUTO_DRAIN_ENABLED=1` setada na Vercel** — com a carência, o dreno roda no cron ANTES de qualquer bloqueio (CAS independe de blocked) e zera o residual pra disparar o auto-recharge do HL. (3) **Cooldown 4h do aviso ao rep** (D3 do diagnóstico 07-20, nunca implementado — Jussara levou 6 avisos seguidos): dedup determinístico pelo histórico persistido, casando o marcador "créditos de IA desta conta acabaram" (NÃO remover a frase da copy sem migrar o marcador). (4) **Copy ensina o caminho**: Configurações → Faturamento → Carteira e Recarga + manter a recarga automática ativa (o HL TRAVA o gatilho em "< $0" — dropdown não deixa acima de zero, Pedro conferiu 07-27 — e o saldo nunca cruza zero sozinho; é exatamente o dreno que faz esse gatilho disparar). Limitação conhecida (aceita): claim do retry é FIFO global sem fairness por location — pool atual 47 records/$6.77 contra janela de 40, sem fome dura; RPC de fairness segue pendente do DIAGNOSTICO 07-20. test-wallet-grace 23/23 · test-wallet-drain 17/17 · tsc/build verdes. | queixa Wesley 2026-08-01 + `_planning/wallet-block-falso-positivo-2026-07-20/DIAGNOSTICO.md` |
| **H58** | `lib/ai/slot-guard.ts` (novo) + `lib/ai/action-executor.ts` (gate book/reschedule) + `lib/queue/queue-processor.ts` (threading) + `scripts/{setup-alves-cury-v2,stress-alves-cury-v2,test-slot-guard}.ts` | 2026-07-29 | **Caso Alves Cury (prints 07-28): correção geral Bruna/Bruno + guard determinístico de booking.** Incidentes reais: booking sem escolha do lead (07-23, `book_appointment` no MESMO turno da msg "deixa eu ver a agenda"), "com família" inventado (modelo copiou o EXEMPLO do prompt), troca pra espanhol por um "Hola" solto, thread da campanha ERRADA continuada (trigger AI=Venda → Bruna continuou o recrutamento do histórico do Bruno), rajada de 4 balões, pergunta repetida 3x. **Causa-raiz #1: `system_prompt_override` carregava o prompt CRU do N8n** (mustache `{{ $('Webhook')... }}` literal + tool fantasma "Get Appointment Available Slots") e ENTERRAVA as custom_instructions boas do porte (override substitui custom_instructions e pula a seção F37). **Fixes:** (1) override=null → caminho canônico do builder; (2) custom_instructions += `# REGRAS ANTI-INCIDENTE` (idioma/Hola, anti-fabricação, campanha-desta-conversa, agendamento em 2 TEMPOS, máx 2 balões, pergunta pendente variada) + conversation_examples com os erros reais; (3) ai_model → sonnet-4-6; (4) **guard H58 em CÓDIGO** (plataforma toda): book/reschedule só aceitam start_time que bata (epoch, ±60s) com um free-slot REAL do turno — fora da lista lança "horario indisponivel" → `isBookingConflictError` → lead recebe correção honesta, sem booking fantasma (fecha a pendência weekday-guard lead-facing do H50 + lição H42 no reschedule); (5) **modo TESTE:** targeting dos 2 agentes → tag (`teste-ia-venda`/`teste-ia-recrut`, que também é o trigger reativo) + status active — lead real não casa; `--restore-prod-targeting` devolve produção. UNIQUE(location_id,type) impede clone → o próprio agente É o teste (paridade total). **Stress 13/13** (replay dos incidentes, endpoint de teste + LLM real): Hola→PT · frase ES→ES · sem família fabricada · oferta sem action → escolha explícita → book com slot real + weekday certo · ≤2 balões · re-pergunta variada. **👤 PENDENTE CRÍTICO: 2º bot vivo na conta** (outbound `src=workflow` + 3 msgs alheias no histórico + avatares diferentes nas duplicatas = N8n antigo ou workflow GHL) — desligar ANTES de reativar produção, senão as duplicatas continuam. test-slot-guard 20/20 · tsc/build verdes. | prints WhatsApp 2026-07-29 + `_planning/alves-cury-v2/` |
| **H57** | `webhook/wa-transport.ts` + `webhook/sparkzap-send.ts` + `webhook/sparkzap-parser.ts` (novos) + `api/webhooks/spark-zap/route.ts` (novo) + `webhook/stevo-handler.ts` (despacho por transporte) + `webhook/stevo-parser.ts` (campo `transport`) + `proactive/whatsapp-delivery.ts` + `marina-daily.ts` + `scripts/test-sparkzap-transport.ts` | 2026-07-28 | **SparkBot no SparkZap — engine própria de WhatsApp, atrás de flag OFF.** O SparkBot falava com os reps por um white-label de painel (Stevo): sem API de webhook (a URL de entrega é setting de painel — o apagão de 19h em 2026-06-17 só saiu re-apontando à mão), formato que muda sem aviso (tap de botão em 2 shapes, fix 2026-06-18) e SPOF de terceiro. A Spark passou a ter engine própria (**SparkZap**, fork WuzAPI/whatsmeow no droplet, control plane no repo `spark-os`). **Decisão de arquitetura: FEDERAÇÃO, não fusão** — o banco daqui continua separado (117 migrations + pg_cron 30s + billing acoplado tornariam a fusão cara e arriscada; o ganho que o Pedro quer hoje é sair do Stevo, e federar entrega isso inteiro). O Spark OS vira o TRANSPORTE: contrato HTTP + bearer nos dois sentidos e **o token de sessão do WhatsApp NUNCA vem pra cá** (um control plane só = um lugar só pra revogar/pausar/medir). **Saída**: `pickWaTransport(phone)` (flag `SPARKBOT_WA_TRANSPORT` + allowlist `SPARKZAP_REPS` pra rollout por rep) escolhe entre `stevo-send` e `sparkzap-send`, que espelha o `StevoSendResult` byte-a-byte (mesmo splitter `---`, mesmo contrato de erro) e POSTa na porta `POST /api/ingest/wa/send` do OS com `dedupeKey` por bolha (o handler roda em `waitUntil` e pode ser reexecutado). **CONSOLIDAÇÃO no mesmo dia:** outra sessão construiu as mensagens RICAS no motor do gateway do OS (commit `07bfea7` de lá: `rich.ts` + botões/lista/enquete no `engine.ts` + pacer com `payload` + `fireDrain` pós-200) — a rota direta `agent-send` desta ponte foi REMOVIDA do OS e ficou UMA porta, pela FILA (durabilidade + erro visível + antiban uniformes; `fireDrain` mata a objeção de latência). O `sparkzap-send` TRUNCA labels client-side (botão ≤20, row ≤24/72) porque o `rich.ts` REJEITA em vez de truncar. **Entrada**: rota nova com bearer fail-closed → `sparkzap-parser` traduz o envelope do engine (`{type,event}` → `{event,data}`) e **REUSA `parseStevoWebhook`** → `handleStevoInbound`. Um parser só: os fixes de prod (templateButtonReplyMessage/Matheus, vCard/Caua) valem pros 2 motores, e a escada de idempotência de 7 camadas fica intacta — o `Info.ID` do WhatsApp é o MESMO nos dois motores, então a camada 6 (UNIQUE em `ghl_message_id`) mata a duplicata do dual-run de graça. **Armadilha resolvida (LID)**: o engine endereça DM por `@lid` e o `resolveSenderPhone` devolve `""` → a mensagem sumiria SEM RASTRO; por isso o inbound passa pela ponte do OS (que tem o `wa_lid_map` com milhares de pares) e, no caminho direto, LID não resolvido vira signal `unresolved_lid` em vez de descarte mudo. **Detecção de apagão preservada**: a rota nova grava em `stevo_webhook_samples` com `_source:"sparkzap"` (sem o base64), então `checkInboundSilence`/`/api/health` continuam medindo inbound real. **Botão/lista**: SUPORTADOS pela porta (motor rico do OS); falta só o teste de rendering em aparelho real (Android+iPhone). 422 da validação vira `unsupported` → fallback de TEXTO (opções numeradas); o gate de interativo continua o `STEVO_INTERACTIVE_ENABLED` (vale pros 2 transportes). Proativos: SparkZap-first → Stevo → Spark Leads (a escada de fallback existente virou a rede de segurança do transporte novo; guard `!sentViaWhatsapp` evita entrega dupla). tsc 0 · build verde · `test-sparkzap-transport.ts` 59/59 · regressão `test-stevo-parser` 58/58 e `test-stevo-send` 57/57. **Rollback**: `SPARKBOT_WA_TRANSPORT=stevo` + redeploy. | `_planning/sparkzap-transporte/PLANO.md` + `spark-os/_planning/SPARKBOT_SPARKZAP_BRIDGE.md` |
| **H55** | `loop-guard.ts` (`isHumanProofMsg`) + `processor.ts` + `webhook/stevo-handler.ts` (tool_calls + `buildProcessorConfig`) + `core/processor-config.ts` (novo) + `webhook-handler.ts` + `tools/messages.ts` (dedup) + `llm-client.ts` + `proactive/dispatcher.ts` + `scripts/test-ultra-review-fixes.ts` | 2026-07-22 | **Onda C — consolidação do ultra-review das Ondas A+B** (17 agentes/5 lentes; `_planning/ultrareview-consolidacao-2026-07-22.md`). Ondas A+B confirmadas SAUDÁVEIS em prod (B3 write quente −70/85%, A2 −38%, A4 −73%, billing 99,4%); os problemas eram vizinhos. **Onda 0 (prod):** Melissa destravada (P0 loop-guard), 3 msgs erradas do Gustavo corrigidas (P0), config do hub enable_*=false→true. **C1 (P0) loop-guard:** o tap em opção interativa é persistido com o eco da pergunta (H47-F2), inflando content_len acima do piso `LOOP_MIN_USER_LEN=40` → o guard bot-a-bot (H52) silenciava reps REAIS no fluxo interativo do Agendamento V2 (caso Melissa, rep pausada 2× + pedido por áudio engolido). Fix: `isHumanProofMsg` (tap via `interactive_reply`/`selection_id`/marker de content; áudio via `input_kind`/🎤) QUEBRA a contagem — bot em loop nunca toca botão nem grava áudio; loop REAL de texto (Fabiana) segue detectado. **C2 (P1):** stevo-handler persiste `tool_calls` (rota ~97% do tráfego não persistia → falha de tool indiagnosticável, caso Bianca create_opportunity 4×). **C3 (P1):** `schedule_message_to_contact` dedup idempotente (rep+location+next_run_at+contact+message) — previne a duplicata do Gustavo (turnos sobrepostos). **C4 (P1 estrutural):** `buildProcessorConfig` helper único nas 3 rotas; a rota Stevo ignorava `agent_configs` (config hardcoded) → A5 (disabled_tools) INERTE no WhatsApp + edições de config não chegavam. `enable_audio/image/pdf` default true (áudio load-bearing; config do hub 747cbdb1 corrigido em prod ANTES do deploy). **C6 (P2):** `call_usage`+`cache_creation_tokens` nos error paths do llm-client + `call_usage` no dispatcher proativo (fecha gaps do B0). Deferido (P2): limpeza das 8 linhas de prompt de tools desligadas (Anthropic constrange tool_use → texto morto, não crash) + unique-index parcial pro dedup. Testes: test-ultra-review-fixes 25/25 + ur1 25/25 + ur2 33/33 + wave-a 43/43 + takeover 36/36 + weekday 28/28 + tsc 0 + build. Review inline (harness de subagent falhou 2×) confirmou paridade dos 14 campos de config + 1 hub ativo/enable_*=true + zero dups. Deploy `5d0b855` Ready. | `_planning/ultrareview-consolidacao-2026-07-22.md` |
| **H54** | `prompt-builder.ts` (`buildRepContextBlock`, system rep+timezone-invariante) + `processor.ts` + `proactive/dispatcher.ts` + `llm-client.ts` (`call_usage`) + handlers (metadata) + tools/{index,filter-tools,calendar,bulk-messages-v2,carrier_kb} | 2026-07-21 | **Onda B deploy 1 — dieta do prefixo (estudo de custo).** (B3) FORMATO DE HORA + CONTEXTO DO REP + MEMORIA eram a UNICA variacao por-rep do system, movidos verbatim pro runtime context (inbound E proativo): system byte-identico por config = 55 reps compartilham UM cache (~$50/mes; 83%% dos colds tinham outro rep quente <60min). Linha estatica EXCECAO DE CONFIANCA na # SEGURANCA DE SUPERFICIE declara os blocos injetados confiaveis/prioritarios (anti-spoof; autoridade do manual_context preservada). (B2) Dieta de descriptions, tools 103K->92K chars: confirmed_by_rep 349->175 chars x23 (required INTACTO), FEL_DOCS 4 copias->1 (fonte unica # FILTER ENGINE, que nao depende mais da count_filtered desligada no A5), create_appointment/preview+schedule_bulk_v2/query_carrier_knowledge com pointer pra secao do system (titulos conferidos verbatim). (B0) `call_usage` por chamada LLM na metadata de sparkbot_messages — review pegou que so o webhook-handler persistia (rota Stevo = ~97%% do trafego) -> stevo-handler incluido; reruns coherence/anti-repeat somam call_usage + cache_creation. Review adversarial 3 lentes: ZERO P0/P1, 1 confirmado + 6 P2 aplicados. Validar pos-deploy: 1 conversa de rep COM manual_context (Jussara) honrando a diretiva; queries do baseline (cache-write/turno deve cair); metadata.call_usage populando. Suites: wave-b 29/29, wave-a 43/43, 6 regressoes, motor-parity 7/7, tsc, build. PENDENTE: B1 tool-search defer (flag propria), B4 secoes condicionais, B5 proativos F8. | `_planning/sparkbot-custo-2026-07-20/{ESTUDO,EXECUCAO}.md` |
| **H53** | `processor.ts` (A1/A2) + `llm-client.ts` (`shouldEndOnTerminalTool`, `disableCache`, `terminalTools`, stopped_reason `terminal_tool`) + `core/run-sparkbot-turn.ts` + `proactive/dispatcher.ts` (A4) + `billing/pricing.ts` (A3, `isKnownModel`) + `billing/charge.ts` + `repositories/usage-records.repo.ts` (`markChargeFailReason`) + migration `00126_charge_fail_reason.sql` + `prompt-builder.ts` (A6) | 2026-07-21 | **Onda A do estudo de custo (31 agentes/6 lentes + verificação adversarial; ESTUDO em `_planning/sparkbot-custo-2026-07-20/`).** Contexto: reclamações de "caro" (caso Opta Finance $83/30d); auditoria provou ZERO sobre-cobrança e margem NEGATIVA ~-$80/mês (coleta ~$495 pós-fee GHL vs ~$575 de fatura real). **A1 — REVERTE o F4/H44 (TTL 1h):** medido net-negativo (18% dos gaps >1h = frios de qualquer jeito vs 10% na janela 5-60min que ele salvava) E sub-cobrado (Anthropic fatura write 1h a 2× = $6/M; pricing.ts cobrava 1,25× = ~$56-63/mês invisíveis ao cost_usd). Mecanismo `cacheTtl` fica; nenhum caller passa "1h". Se reativar: ler `usage.cache_creation.ephemeral_{5m,1h}` e cobrar o bucket 1h a 2×. **A2 — `present_options` vira tool TERMINAL:** o texto da chamada LLM seguinte era DESCARTADO pelo processor (o texto final é o `interactiveFallbackText` determinístico) — 683 chamadas/mês de ~76K tok pagas à toa (~$30/mês). O loop encerra com `text:""`/`stopped_reason:"terminal_tool"` SÓ quando a resposta tem EXATAMENTE esse tool_use, payload válido (mesma validação da extração) e exec ok; senão comportamento antigo. Decisão pura exportada `shouldEndOnTerminalTool` (testável). Coherence-gate pula (guard `if(result.text)`); proativo NÃO registra terminal. **A3 — pricing:** `claude-sonnet-5` estava FORA da tabela → DEFAULT gpt-4.1-mini = sub-cobrança ~8× nos 3 agentes Alves Cury/Raquel (3 semanas invisível); adicionado a preço de tabela $3/$15. `claude-opus-4-6` estava 3× ERRADO pra cima ($15/$75 era Opus 4.1 → $5/$25); opus-4-7/4-8 preventivos; `isKnownModel` + admin_signal high no trackAndCharge quando modelo cai no DEFAULT. **A4 — proativo scheduled sem cache:** cadência 24h > TTL máx 1h → cache_read=0 estrutural (126/126 runs do Resumo matinal); `disableCache` remove os markers; + DB: 4 regras scheduled sonnet→haiku (Resumo matinal $0.16→~$0.04/run). Reativas (Pós-reunião relê 44%) seguem cacheando. **A6:** prompt se contradizia — linha 160 ensinava o "TTL 30 min" que o H49 declarou ALUCINAÇÃO e a regra 📊 proíbe; corrigida pra "rascunho de import por 24h" (mecanismo real). Header "~43 tools" (eram 108) sem número. **A7:** `charge_fail_reason` em usage_records (preenchida nos catches, limpa no markWalletCharged) — "pendente" passa a distinguir wallet-sem-saldo de bug; achado "claims órfãos" foi REFUTADO em campo (reaper 15min funciona). DB: 10 tools zero-uso-30d em `disabled_tools` do hub (pares de segurança preservados). Anti-findings REGISTRADOS pra não re-derivar: compressão de história rep-facing NÃO vale (30 turnos ≈ 1,6K tok); reruns coherence = 0,24% dos turnos; NÃO migrar Sonnet 5 por custo (tokenizer +30%); `search_contacts` legacy é a tool #1 (25% dos calls) — não aposentar. Testes: test-cost-wave-a 43/43 + 6 suítes de regressão + tsc + build; review adversarial 4 lentes pré-deploy. | `_planning/sparkbot-custo-2026-07-20/{ESTUDO,EXECUCAO}.md` |
| **H52** | `billing/wallet-block.ts` (novo) + migration 00124 + `billing/charge.ts` + `processor.ts` + `queue/queue-processor.ts` + `proactive/dispatcher.ts` + `utils/deadline.ts` (novo) + `llm-client.ts` + `loop-guard.ts` (novo) + `webhook/sparkbot-send.ts` + `terms.ts` + `queue/follow-up-scheduler.ts` + `tools/calendar.ts` + `ai/openai-client.ts` + `contact-resolver/normalize.ts` + `tools/identity.ts` + `prompt-builder.ts` | 2026-07-17 | **Correções da ultra-review de OPERAÇÃO** (33 agentes/9 dimensões sobre prod; relatório em `_planning/ultrareview-operacao-2026-07-16/RELATORIO.md`). **(1) Bloqueio por wallet sem saldo (decisão Pedro 2026-07-17):** location sem crédito → IA para de gastar LLM (SparkBot responde determinístico "saldo acabou → recarga na wallet do Spark Leads; suporte +1 786 771-7077"; lead-facing skipa + audita `wallet_blocked_skip` + avisa a dona 1x/24h; dispatcher proativo skipa). Marca/limpa em `locations.wallet_blocked_at` no charge (insufficient funds ⇄ cobrança ok) — **desbloqueio automático** via cron de retry (~15min pós-recarga). Cache 60s por lambda; fail-open; kill-switch `WALLET_BLOCK_DISABLED=1`. Contexto: 2 locations rodaram DE GRAÇA (~$72). **(2) Anti-timeout de verdade (casos Luciano blackout 6d8h + Fabiana):** o budget de 45s só era checado ENTRE passos; buraco A = chamada LLM com timeout próprio de 60s+retries (agora por-request = budget restante+5s, retry só se sobra >30s); buraco B = UMA tool lenta estourava por dentro (agora `withDeadline` por tool, cap 30s; estourou → resultado sintético "tempo esgotado, CONFIRA antes de repetir" + fallback gracioso). Signal de time_budget ganhou `last_tools`. **(3) Loop-guard bot-a-bot (P0 Fabiana):** 6 trocas agent→user consecutivas <90s com texto ≥40 chars = IA×IA → silencia turno + pausa proativos + signal (identidade fantasma d23d0501 neutralizada no DB via terms_rejected). **(4) Splitter sem perda:** cap 3→5 bolhas e excedente FUNDIDO na última (antes: `slice(0,3)` descartava — caso Andrea, 2 de 4 mensagens entregues 2×). **(5) Termos aceitam formato numerado** ("1. Aceito ✅"/"1 aceito"/"eu aceito") — o web_ui exibia opções numeradas que o próprio parser não entendia (caso Willian, ~12 tentativas → churn; destravado na mão) + signal "rep preso no gate 3+ msgs/24h". **(6) Follow-up:** branch ai_paused cancelava NADA e deixava row 'processing' eterna (11 zumbis) → cancela o toque; contato deletado (GHL contact not found) → cancela a sequência inteira (antes refalhava attempt por attempt, 22 occ). **(7) Dedup create_appointment:** mesmo contato+calendário+start ±2min não-cancelado → rejeita apontando o id (confirm duplo do Caua criava 2 reuniões); bypass `allow_duplicate`. **(8) Lead-facing:** imagem improcessável (sticker .webp) derrubava os 3 tiers → retry único SEM imagem + marcador textual. **(9) Resolver:** degrau Levenshtein ≤2 em tokens ≥5 chars ("Nilzete"→"Niuzete Fialho" saía not_found com Dice 0,67). **(10)** dedup de captura de `missed_capability` (15min, Dice ≥0,75 — funil tinha ~40% duplicata) + prompt proíbe prometer lembrete recorrente inexistente (caso Nathalia, 3 falsas confirmações). Testes: test-ur1-guards 23/23 + test-ur2-fixes 27/27 + regressões (weekday 28/28, override 25/25, batch 11/11, takeover 36/36); review adversarial 4 lentes pré-deploy. | `_planning/ultrareview-operacao-2026-07-16/{PLANO,RELATORIO,EXECUCAO}.md` |
| **H45** | `contact-resolver/{normalize,resolve,active-contact,index}.ts` (novo) + `proactive/reminder-runner.ts` + `proactive/dispatcher.ts` + `processor.ts` + `prompt-builder.ts` + `filter-engine/executor.ts` + `tools/contacts.ts` + `scripts/{probe-fernanda-search,stress-contact-resolver}.ts` | 2026-06-26 | **Resolução de contato (herança de contexto + motor de busca fuzzy com score).** Bug SISTÊMICO: bot perde o "quem" e/ou a busca exata falha → "não achei, me passa o telefone" (medido: 45/sem + 28 "me passa o telefone", 14 reps, tudo Sonnet — não é fallback). Caso âncora Fernanda Lira: proativo tinha `contact_id` (jogado fora) E ela está cadastrada com typo "fernan**a**da" → busca por "Fernanda Lira"=0. 2 defeitos confirmados: (A) `contact_id` morria em 3 hops (entrega proativa não gravava na metadata, loader de histórico não lia metadata, seed cross-turn era dead-code lendo `turn.tool_calls` sempre undefined); (B) fast-path usava `GET /contacts/?query=` (deprecated, termo cru, sem fallback/acento/fuzzy/score). **11 fixes (F1-F11):** F1/F8 proativos gravam `contact_id` na metadata; F2/F3 processor lê o `contact_id` mais recente (3h, fonte REAL) + `recent_contacts` (F10) e injeta bloco "CONTATO EM CONTEXTO" no runtime context (user message — não mexe no cache H44); F4 regra de prompt herança=PISTA (re-valida via `get_contact`, NUNCA id cego — anti-alucinação `:422-425` de pé); F5/F6 `resolveContact()` (escada GET-variantes nome completo→primeiro→último + telefone E.164/sufixo, score token-set+Dice, deburr NFD) com `search_contacts` devolvendo `confidence`/`match_score`; F7 prompt decide por score (high/needs_confirm/ambiguous/low); F9 `deburr` no filter-engine (`in`/`not_in`/contains/eq/starts_with); F11 remove dead-code. **Princípio anti-alucinação:** herança só de fonte real (chave `contact_id` ≠ `ghl_contact_id` que é o card do próprio rep) + re-validação + confirmação de nome inline. **Review adversarial (4 frentes) → 6 fixes aplicados:** sole-result fabricava gap (→ gap=0 c/ 1 candidato); recencyBoost cruzava threshold (→ recência só desempata, score=similaridade pura); `not_in` sem deburr; F10 lia shape errado de create/get/update_contact; colisão de sufixo de telefone (→ E.164 completo=1.0, sufixo≤0.7, nunca "high" sozinho); placeholder "(sem nome)" tokenizado. **Stress test 36/36 contra a CRM real** ("Fernanda Lira"→"fernanada lira" score 0.9/gap 0.4=high; homônimos Maria/João/Pedro→ambiguous lista; telefone formato-invariante). tsc 0 · motor-parity 7/7 · sales-parity 5/5 · proactivity 14/14 · build. **Follow-up (não-bloqueante, em PLANO):** F10 race no profile JSONB (RPC jsonb_set), text-ops targeting deburr, schedule_reminder capturar contact_id, dead export autoRegisterFromToolResult. | `_planning/sparkbot-contact-resolution-2026-06/` (INCIDENT/ESTUDO/PLANO) |
| **H44** | `prompt-builder.ts` (buildSparkbotSystemPrompt + buildSparkbotRuntimeContext) + `processor.ts` (runtime + branch tabular) + `proactive/dispatcher.ts` + `llm-client.ts` (RunWithToolsInput.cacheTtl + breakpoint F3 + stablePrefixCache) + `core/run-sparkbot-turn.ts` | 2026-06-24 | **Redução de custo SparkBot — Fase 1 (4 cache-fixes "reposicionar, não reescrever").** Estudo+plano em `_planning/sparkbot-cost-reduction-2026-06/` (ESTUDO/PLANO/BASELINE/baseline-snapshot). Baseline medido (`usage_records` 30d, 1898 turnos): o maior custo único é **cache-WRITE de 37.9M tok ≈ $142/mês (metade da conta)** = ~20K/turno = o system de ~22K sendo re-escrito quase TODO turno. **F1** (megaprêmio): os 5 blocos voláteis (`conversationalLayer`: repStyle/smartDefaults/turnContext/silenceRecovery/verbosity) saíram do FIM do system (re-escreviam o prefixo todo turno) pra dentro de `buildSparkbotRuntimeContext` (user message não-cacheada) → system vira byte-estável por-conversa. Strings verbatim; gotcha do branch `tabular` de `buildUserMessage` (dropava o `header`) corrigido pra não perder os blocos. **F2**: dispatcher proativo deixa de concatenar o suffix `# MODO PROATIVO`+`rule.prompt_instruction`(+JSON do dia no briefing) DENTRO do system (era `cache=0`, Resumo matinal read 0%) → system puro = prefixo estável; suffix vai pra user message. Share com inbound é EXTRA condicional (modelo+tools+location) — tools ainda divergem (F8, Fase 2). **F3**: 3º cache breakpoint (sobravam 2 de 4) no penúltimo message — ganho oportunístico do prefixo-comum do histórico (5min default, muda todo turno). **F4**: TTL 1h no prefixo estável (tools+system) **só no inbound** (`cacheTtl` threaded; gap inter-turno 5-60min = 10.1% medido, net-positivo); proativo fica 5m (one-shot, 1h seria write 2x puro). **Review adversarial (4 frentes):** parity ok byte-a-byte, cache/API ok (≤3 breakpoints, ttl GA no SDK 0.90, sem 400), edge-cases ok. Achado high "F2 não compartilha com inbound (modelo/tools divergem)" → escopado honestamente nos comments + F8 (Fase 2). tsc 0 · motor-parity 7/7 · sales-parity 5/5 · proactivity 14/14 · build OK. **Validar pós-deploy 👤:** rodar de novo as 2 queries de `baseline-snapshot.md` (cache_write deve despencar, read% subir; briefing sai de 0). Fases 2-4 (prefixo enxuto / compressão+memória / 3 tiers) não iniciadas. | `_planning/sparkbot-cost-reduction-2026-06/PLANO.md` |
| **H43** | `proactive/silence-gate.ts` + `proactive/system-rules.ts` + `agent-platform/modules/behavior.ts` + `conversational/{templates,next-steps,turn-context}.ts` + `core/{coherence-gate,repeat-guard}.ts` + `prompt-builder.ts` + `tools/calendar.ts` + `terms.ts` + `processor.ts` + `types/account-assistant.ts` | 2026-06-24 | **Humanização Onda 1 (Pacote ROI do estudo de 7 dias).** Estudo multi-agente de 2015 msgs/28 reps (`_planning/sparkbot-humanizacao-2026-06/` ESTUDO+PLANO; 39 fixes em 5 ondas). Achado central: infra proativa rica mas **só 2 de ~14 gatilhos rodam**, e os 2 que disparam (post_meeting verbatim + silence-warning colado na saudação) são os 2 mais robóticos (loop auto-alimentado); + não há tool de "números da conta" (pedido #1). **Lote 1 deployado (commits 1666859+96efccb):** 1.1 silence-warning vira tom de colega (era o pior tom 7/7); 1.2 post_meeting varia o fraseado + tira o menu colado; 1.3 mata o "quer follow-up?" automático (next-step vira exceção, suprimido em rajada — templates.ts/next-steps.ts/behavior.ts); 1.4 confirma o DELTA não o estado; 1.5 detector determinístico de rajada (`turn-context.ts` consecutive_writes ≥3 → "MODO RAJADA" no prompt); 1.6 force-slot por-rep (`auto_force_slot` liga após 5 forças confirmadas na própria agenda → para de perguntar "confirmar mesmo assim?"); 1.7 herda contato do proativo pós-call; 1.9 termos não atropela pedido real (`buildTermsInteractive(ackPrefix)` + heurística no processor — caso Matheus); 2.1 `commit_draft`/`apply_flow` na família "message" do coherence-gate (fechava o furo da falsa confirmação da Jussara); 2.2 repeat-guard lookback 2→5 (caso Leidi). tsc 0 · parity 7/7 · coherence 14/14 · repeat 11/11 · override 25/25 · terms 27/27 · build. **Pendente 👤:** 3.1 `TASK_ORCHESTRATOR_ENABLED`. Ondas 3-5 (proatividade/capacidades) não iniciadas. | `_planning/sparkbot-humanizacao-2026-06/PLANO.md` |
| **H42** | `tools/calendar.ts` (assignee→dono + `create_appointments_batch`) + `agent-platform/modules/scheduling.ts` + `prompt-builder.ts` (error-map + nome + promessa-futura) + `tools/identity.ts` (`set_rep_preferred_name`) + `core/coherence-gate.ts` + `types/account-assistant.ts` + `scripts/test-appointments-batch.ts` | 2026-06-23 | **Post-mortem caso Manuela (admin Flórida, location BR) — 6 erros num agendamento de 14 reuniões.** (1) **Permissão (P0, recorreu em prod):** admin marcando no calendário de OUTRA pessoa (Carreira da Ana Paula) batia em GHL 422 "user id not part of calendar team" porque o código auto-atribuía ao PRÓPRIO rep (não-membro). O gate `repIsAdmin` (D1) liberou o override mas NÃO o assignee. Fix: quando admin e a reunião iria pro próprio rep mas ele não é membro, resolve o assignee pro DONO do calendário (1º team member, via `getCalendarDetails`); + prompt ensina "admin marca em qualquer calendário", mapeia o erro, e anti-bounce ("não repita a mesma recusa 2×"). (2) **Confirmação cega → dia/hora errados:** o confirm não mostrava dia-da-semana validado nem fuso; a rep aprovou "terça 01/07" (=QUARTA; real 30/06) e horários no fuso errado. Fix de prompt: confirm SEMPRE com dia-da-semana+data+hora COM fuso explícito, valida weekday↔data (recomputa se não fechar), lista item-a-item em massa. (3) **Nome "Manoela" ignorando "sou a Manuela":** `display_name` vinha cru do GHL sem override. Fix: tool `set_rep_preferred_name` (padrão do timezone) + `preferred_name` em `RepProfile.preferences` + prompt honra a correção. (4) **Promessa-morta** ("toda sexta te mando lembrete" nunca agendado): regra de prompt — prometer lembrete recorrente exige `schedule_reminder` antes; + removida tool fantasma `schedule_recurring_reminder` do coherence-gate. (5) **Timeout** (14-de-uma-vez, 9h de silêncio): já corrigido pelo `TURN_BUDGET_MS` + agora **`create_appointments_batch`** (1 tool call cria N reuniões num loop server-side, budget 40s devolve parcial, cap 30) — evita os N round-trips do LLM que estouravam a lambda. **Hora errada das 14 foi do script de recovery** (hardcode `-03:00`), não do bot (a tz dela no sistema era `America/New_York`). tsc 0 · override-gate 25/25 · motor-parity 7/7 · batch 11/11 · build OK. **Aberto (decisão Pedro):** estender coherence-gate a promessas futuras (risco falso-positivo, pede eval). | conversa Manuela `+19544771397` |
| **H41** | migrations `00115_task_orchestrator.sql` + `00116_agent_media_bucket.sql` + `task-orchestrator/{config,core,materializer,flow-pdf,types}.ts` + `repositories/task-drafts.repo.ts` + `tools/task-orchestrator.ts` (11 tools) + `ghl/operations.ts` (`sendMediaToContact`) + `prompt-builder.ts` (seção gated) + `scripts/{test,smoke,e2e-orchestrator-live,probe-f5-attachment}.ts` | 2026-06-20 | **Motor de Orquestração de Tarefas (caso Jussara) — SparkBot monta fluxos de follow-up GRANDES por chat.** Vai além do H33: N msgs, multi-turno, mídia/PDF, 1 ou N contatos. Fecha **L7** (perdia o fluxo entre turnos) e **L11** (afirmava "agendado" sem agendar — 7 confirmações falsas da Jussara). **Princípio anti-alucinação:** a tarefa é OBJETO PERSISTENTE no DB (`task_drafts`/`draft_steps`/`task_events`); o bot relê via `show_draft`, muta via tools determinísticas que devolvem o estado REAL, e só afirma "agendado" a partir do COUNT REAL do INSERT (rollback honesto se parcial). **Materializa em `followup_sequences`/`followup_messages`** (NÃO bulk — `UNIQUE(job_id,contact_id)` bloqueia N-msgs/1-contato) → o cron `followup-runner` (30s) entrega com pause-on-reply/DND/opt-out de graça. Bucket `agent-media` criado na 00116 (nunca existia apesar de documentado). **11 tools gated por `TASK_ORCHESTRATOR_ENABLED`** (registro + seção de prompt; OFF = prompt idêntico ao de hoje); 3 são risk:high (H8): commit_draft, send_media_to_contact, apply_flow_to_contacts. PDF via pdf-lib. **Probe prod 2026-06-21:** anexo chega NATIVO no WhatsApp via GHL `/conversations/messages`→Stevo (a nota "SMS vira caption" é só da rota Stevo direta `/send/text`); legenda limpa (URL assinada expira). E2E real validado. **Ultra-review (37 agentes/7 dimensões, 24/29 confirmados):** fix-now = IDOR (resolvers travam rep_id com draft_id explícito), cap apply (200 contatos/2000 msgs + validateGhlId), idempotência (não duplica seq pro mesmo draft+contato), `intra_day_delay_s` (era ignorado → multi-msg/dia saía junto), signals de falha (materialize/PDF), legenda vazia ≠ URL. **Fora MVP** (de propósito): tag-trigger auto, recorrência cíclica, send_condition per-passo, interpolação `{first_name}`, UI no /hub, assignedTo no runner. **Pra ligar (👤):** `TASK_ORCHESTRATOR_ENABLED=1` + validar 1 conversa LLM-driven + avisar Jussara. 50 unit + 18 smoke + tsc + build verdes. | `_planning/jussara-sparkbot/` (ESTUDO/PLANO/EXECUCAO) |
| **H40** | migrations `00113_group_campaigns.sql` + `00114_group_campaigns_agent_id_nullable.sql` + `webhook/stevo-groups.ts` + `webhook/stevo-send.ts` (`normalizeStevoNumber` preserva `@g.us`) + `repositories/stevo-instances.repo.ts` (`getStevoInstanceForRep`) + `tools/group-campaigns.ts` (2 multitools) + `group-campaigns/{config,spam-advisor,copy}.ts` + `terms.ts`+`processor.ts` (Terms Parte 2) + `proactive/{bulk-message-runner,recurring-runner}.ts` (branch grupo) + `scripts/test-group-campaign.ts` | 2026-06-18 | **Campanhas em GRUPOS de WhatsApp via SparkBot + API Stevo (caso Matheus "2 posts/dia 7:30").** Reusa o motor Bulk V2: 1 campanha = job `target_type='groups'` + N recipients (1 por grupo, `contact_id`=JID satisfaz `UNIQUE(job_id,contact_id)`; cols novas `target_jid`+`group_name`). O runner intercepta no topo de `sendToContact`→`sendToGroup` (resolve instância dedicada → `sendGroupText` JID via Stevo). Pacing/jitter do runner = anti-ban; variação por grupo via `variation_mode='light'` OU variations explícitas. Recorrente (Matheus) via `recurring_campaigns` (`target_type`/`group_targets`) — cada ocorrência = job filho novo → sem colisão UNIQUE. **delivery_channel NÃO mudou** (grupo segue 'whatsapp_web_sms'; target_type é ortogonal). **5 gates:** flag `GROUP_CAMPAIGNS_ENABLED` (registro das tools, default OFF) · **instância DEDICADA** (`stevo_instances.kind`; NUNCA a compartilhada do SparkBot — ban derrubaria o DM de TODOS) · **Terms & Segurança PARTE 2** (gate determinístico no processor reusando `parseTermsResponse`; reject NÃO silencia, é reversível) · advisor de spam (regex, block só em combo extremo) · announce-only (warn). `group_campaign` é risk:high (H8). **Review adversarial (5 frentes) achou 7, todos corrigidos:** P0 `recurring_campaigns.agent_id`+`outreach_runs.agent_id` eram NOT NULL mas grupo não tem agente → 00114 relaxou; P1 loop de termos (rep que recusava não reabilitava) → gate 1b captura accept mesmo com `rejected_at`; +4 P2 (quiet_hours não pula grupo recorrente, insert de recipients checa erro, setters logam erro, `getStevoInstanceForRep` distingue `misconfigured`). tsc+build+43 testes verdes. **Pra ligar:** provisionar instância dedicada (`kind='dedicated'`, chaveada pela location do rep) + `GROUP_CAMPAIGNS_ENABLED=1` (+ `RECURRING_CAMPAIGNS_ENABLED=1` pro recorrente). | plano `_planning/group-campaigns-whatsapp/PLANO.md` + copy `COPY.md` |
| **H39** | `app/api/cron/sparkbot-proactive/route.ts` (`processReactivePolling`, `processPostMeetingPolling`, `claimReactivePollSlot`, reactive movido pós-runners) + `lib/utils/concurrency.ts` (`mapWithConcurrency`) + migrations `00103_proactive_rules_reactive_last_polled.sql` + `00104_pg_cron_reactive_poll_due_guard.sql` + `scripts/test-cron-reactive-throttle.ts` | 2026-06-10 | **Throttle + isolamento do polling reactive (post_meeting) do cron proativo.** Dois problemas (defesa-em-profundidade, não-bloqueante pro launch). **(1) Guard do pg_cron sempre-verdadeiro:** o `EXISTS (assistant_proactive_rules WHERE enabled=true)` das 00053/00070 era SEMPRE true em prod (post_meeting reactive + Resumo matinal scheduled ficam enabled), então o endpoint disparava a cada 30s e rodava o polling GHL `/calendars/events` todo tick (~51k calls/dia à toa — o "auto-DDoS removido" do header das migrations não valia nesse ramo). Fix: coluna `reactive_last_polled_at` (00103, default epoch) + guard 00104 separa **scheduled** (continua "sempre acorda" — `shouldFireCron` casa o MINUTO exato no tz do rep, throttlar quebraria o Resumo matinal; reduzir exigiria precomputar next_run_at, follow-up) de **reactive** (só acorda poll-due, `reactive_last_polled_at <= now()-5min`). No endpoint, `claimReactivePollSlot` faz claim ATÔMICO (`UPDATE ... WHERE reactive_last_polled_at <= cutoff RETURNING`) — atômico porque o `pg_try_advisory_xact_lock(8675309)` é xact-scoped e NÃO serializa os lambdas (ver NB-7); fail-OPEN se a coluna faltar. O grace de 30min do post_meeting cobre folgado polls a cada 5min. **Por que NÃO remover o EXISTS de rules (a outra opção):** quebraria o Resumo matinal (precisa wake minute-precision) E o post_meeting em períodos quietos (só rodaria quando coincidisse reminder/bulk pending). Em prod, com Resumo matinal enabled, o scheduled ainda acorda a cada 30s — a economia REAL de calls GHL vem do throttle no endpoint, não do guard; o guard fica honesto + defesa pra configs reactive-only. **(2) Starvation + fan-out síncrono:** `processPostMeetingPolling` fazia N calls GHL SÍNCRONAS (1 por rep×location, ~18) DENTRO do loop de rules, ANTES de `fireScheduledReminders`/`fireBulkRecipients`; com GHL lento (timeout 20s/call + 2 retries) o tick estourava `maxDuration=60` e starvava os runners de entrega. Fix: (a) reactive movido pra DEPOIS de TODOS os runners (runners primeiro = nunca starvam) com start-budget (pula se o tick já passou de 40s — grace cobre); (b) calls paralelizadas via `mapWithConcurrency` (worker-pool, cap 12, ordem preservada, falha isolada `{ok:false}`) + bulk-fetch de `company_id` num query (era N+1). Sem mudança de comportamento observável com GHL saudável. Teste `test-cron-reactive-throttle.ts` (ordem/cap/isolamento/cobertura, sem DB) + tsc limpo. | revisão pré-launch 2026-06-10 |
| **H38** | `lib/ghl/auth.ts` (`generateLocationToken`, `coalesceCompanyRefresh`, `isCompanyTokenNearExpiry`, `inFlightCompanyRefresh`, `getCompanyToken` agora devolve `expires_in`/`updated_at`) + `lib/ghl/token-refresher.ts` (`refreshCompanyToken`, `upsertCompanyTokens`) + `lib/ghl/client.ts` (comment no `retryOnAuth`) + `scripts/test-ghl-auth-selfheal.ts` | 2026-06-10 | **Self-heal do COMPANY token (SPOF de auth).** O `retryOnAuth` (client.ts) só invalidava o cache do LOCATION token e re-tentava; o retry re-busca `/oauth/locationToken` com o COMPANY token de `getCompanyToken`, que NÃO tinha refresh inline. Se a causa raiz do 401 era o company token expirado (o cron diário `/api/cron/refresh-ghl-token` falhou), o fetch do locationToken também dava 401 e a ÚNICA recuperação era o próximo cron + re-run manual — SPOF real flagado em revisão pré-launch (defesa-em-profundidade, não outage vivo). Fix: `generateLocationToken` orquestra com self-heal — no 401 do locationToken renova o company token INLINE 1× (`refreshCompanyToken`: lê `refresh_token` salvo → POST grant_type=refresh_token → UPSERT do par novo, reusa a lógica/upsert do cron via `upsertCompanyTokens`) e re-tenta. Mutex `inFlightCompanyRefresh` keyed por **companyId** (separado do location mutex) coalesce N locations → 1 refresh. **Corrida de rotação cross-lambda:** se o refresh inline lança (o `refresh_token` lido já foi rotacionado por outra lambda), re-lê o DB mesmo assim — se a outra lambda gravou o par fresco, recupera; senão dá erro limpo. **Proativo (opcional):** `isCompanyTokenNearExpiry` (pura) usa `expires_in`+`updated_at` da Token Refresher; <2h pra expirar → renova ANTES de usar (fail-soft: dentro da margem o token atual ainda vale, falha não é fatal). Kill switch `GHL_PROACTIVE_COMPANY_REFRESH=0` desliga só o proativo (o reativo é o fix do SPOF, sempre on). Observabilidade: `reportError` (dedup por title estável) com `high` quando o self-heal engata (sinaliza cron degradado) e `critical` quando falha mesmo após o refresh. Orquestração via deps injetáveis → teste `test-ghl-auth-selfheal.ts` (18/18, sem rede/DB): expirado→inline→sucesso, refresh-falha→erro limpo, rotação cross-lambda, proativo+fail-soft, coalesce N→1. | hardening pré-launch 2026-06-10 |
| **H37** | migration `00102_bulk_recipients_claim_columns.sql` + `proactive/bulk-message-runner.ts` (`reclaimOrphanedSending`, `isOrphanedSending`, claim carimba `claim_token`/`claimed_at`, `refreshJobCounters` deps injetáveis) + `scripts/test-bulk-reclaim-orphans.ts` | 2026-06-10 | **Reclaim de recipients órfãos em 'sending' no bulk-runner.** `bulk_message_recipients` não tinha `claim_token`/`claimed_at` (00050) e nada revertia 'sending'→'pending'. Quando o lambda do Vercel morria (timeout maxDuration=60s, OOM, deploy no meio) ENTRE o claim atômico (pending→sending) e o UPDATE final (→sent/failed), a row ficava presa em 'sending' PRA SEMPRE: (1) `refreshJobCounters()` exige `sending===0` → job ficava 'running' eternamente e o rep nunca recebia a notificação de conclusão (`notifyRepJobCompleted` nunca disparava); (2) `bulk-runner-health-check` Check 2 só olha 'pending' overdue → straggler 'sending' invisível pro alerta. Fix espelha `followup_messages` (00067): migration 00102 (aditiva/nullable) adiciona `claim_token`+`claimed_at`+index parcial+backfill defensivo; o runner carimba `claimed_at` no claim e roda `reclaimOrphanedSending` no começo de cada tick, revertendo 'sending' com claim há >3min (folga sobre o maxDuration de 60s — nenhum lambda vivo ainda segura a row), pra ser re-claimado no mesmo tick. Mesma classe do reaper H12 do message_queue. **Tradeoff de idempotência:** reverter uma row cujo GHL send REALMENTE completou (mas o lambda morreu antes do UPDATE) causa 1 reenvio — aceito: a janela de 3min torna raríssimo e 1 msg duplicada << job preso pra sempre; diferente do H12 NÃO há UNIQUE (tipo `ghl_message_id`) como seguro final, então a idade é a única proteção. `claimed_at` NULL (claim pré-00102 ou lambda velho em deploy rolling) cai no fallback de `scheduled_at` como proxy de idade. Teste `test-bulk-reclaim-orphans.ts` (fake client em memória): órfã→pending→re-send→job 'completed' + casos de idade + live row recente preservada. | bug encontrado via análise 2026-06-10 |
| **H36** | `account-assistant/tools/calendar.ts` (`mapWithConcurrency`, `GHL_AVAILABILITY_CONCURRENCY`, handler `list_my_free_slots`) | 2026-06-10 | **Bound no fan-out de disponibilidade.** `list_my_free_slots` disparava 1 `/free-slots` por calendar do rep (`userCalendars`, SEM cap) + 1 `/events` por calendar da location (`eventCalendars`, capado em 30) — TUDO em paralelo via `Promise.all`. Rep team_member de dezenas de calendars = thundering herd (o mutex de token em `lib/ghl/auth.ts` cita "37 requests paralelas" desta exata tool) → latência evitável + pressão de 429 no caminho MAIS sensível a latência. Fix: helper inline `mapWithConcurrency` (worker pool, ordem preservada, não engole erro) aplicado aos DOIS maps com teto `GHL_AVAILABILITY_CONCURRENCY=8`. Em vez de capar tamanho da lista (perderia calendars), batcha: location típica (≤8 calendars) dispara tudo de uma vez (zero latência extra), rep com dezenas degrada pra batches. Semântica de falha parcial intacta (`.catch`→`ok:false`, counters `eventsFailed`/`eventsMissingField`/`eventsNotFound`). Sem dep nova (não há p-limit/Bottleneck no repo). Mitigações pré-existentes (token mutex, 429 retry-after, ~20s AbortController) já tornavam não-urgente. | hardening 2026-06-10 |
| **H35** | migration `00075_modular_agent_platform.sql` + `types/agent-platform.ts` + `repositories/agent-platform.repo.ts` + `lib/agent-platform/entitlements.ts` + `api/agents/route.ts` | 2026-05-24 | **Plataforma Modular de Agentes — Fase 0 (fundações).** Reestruturação: SparkBot vira incluso/grátis; venda/recrut/custom viram **upsell pago** montado a partir de **módulos** sobre um **motor único** (o do SparkBot). Eixo central **rep-facing** (SparkBot, fala com o user) × **lead-facing** (venda/recrut/custom, fala com leads, cada um na sua sub-account/canal). Fase 0 é **aditiva, sem mudança de comportamento**: 4 tabelas novas (`agent_templates`, `agent_modules`, `agent_module_instances`, `agent_entitlements`) + colunas `audience`/`template_key`/`expires_at` em `agents` (backfill: account_assistant=rep, demais=lead). Seed: 3 templates (sparkbot/sales/recruitment) + 9 módulos de catálogo + entitlement auto pros agentes lead ATIVOS (não quebra ninguém). **Gate de entitlement** (`checkAgentEntitlement`/`decideEntitlement`): SparkBot sempre liberado; lead-facing exige entitlement ativo OU admin; **flag `AGENT_ENTITLEMENTS_ENFORCED` default OFF = log-first** (não bloqueia até validar). Liberação manual: `scripts/grant-entitlement.ts`. Teste 14/14. Próximo: Fase 1 (decompor prompt do SparkBot em módulos + motor unificado com paridade). | plano `_planning/plataforma-modular/PLANO.md` |
| **H34** | `account-assistant/tools/calendar.ts` (`buildOverridePayload`, `resolveCalendarChoice`, `set_scheduling_pref`) + `prompt-builder.ts` (seção AGENDAR REUNIÃO) + `types/account-assistant.ts` (`preferences.scheduling`) + `api/sparkbot/scheduling-prefs/route.ts` + `embed/sparkbot/page.tsx` | 2026-05-22 | **Agendamento V2** — fluxo "resolve tudo → 1 confirm (override-aware) → pronto" (saiu da conversa Jonathan Duque, 7 turnos pra 1 reunião). **D1 (afrouxa H26):** rep PODE forçar slot bloqueado/min-notice (`ignoreFreeSlotValidation`/`ignoreDateRange`) na PRÓPRIA agenda (assignee self/não-setado/round-robin OU `== getRepGhlUserId`); agenda de OUTRO user segue admin-only; `toNotify=false` (client-facing) segue admin-only SEMPRE. **D2:** preferência de calendário/duração em `profile.preferences.scheduling` — resolução nome-dito > pref salva > único (`resolveCalendarChoice`), bot aprende no 1º uso (`set_scheduling_pref`) + setting na UI (engrenagem no painel web, endpoint JWT per-rep). **D3:** duração = default do calendário (ajustável). Prompt: 1 `present_options` no fim, conflito → Confirmar-mesmo-assim/Editar embutido (1 passo). Teste gate+resolução 17/17. | plano `_planning/agendamento-v2/PLANO.md` |
| **H1** | `account-assistant/llm-client.ts:16` | 2026-04-28 | Stress test mostrou 6 de 7 falhas conversacionais (hallucinations, compliance flexível) em GPT-4.1 fallback — nenhuma em Claude. Em vez de fallback agressivo, agora tenta Anthropic Sonnet → Haiku → OpenAI só em terminal failure. `STRICT_CLAUDE_ONLY=1` desativa OpenAI. | `_planning/ultra-review-findings.md` |
| **H2** | `lib/queue/processor.ts:137` | 2026-04-28 | Cada grupo de mensagens é INDEPENDENTE no processor. Antes, falha de 1 grupo abortava o batch inteiro. | review 04-28 |
| **H4** | `lib/ai/prompt-builder.ts:860` | 2026-04-28 | Schema do data-fields tinha único formato; agora suporta múltiplos para diferentes carrier KBs. | review 04-28 |
| **H6** | `lib/ai/action-executor.ts:263` | 2026-04-28 | GHL API retorna formato variável (objeto vs array, depending on endpoint). Normaliza antes de processar. | review 04-28 |
| **H8** | `account-assistant/tools/index.ts:113` | 2026-04-28 | Gate de confirmação enforced em CÓDIGO, não só prompt. `confirmation_mode` (always/medium_and_high/high_only) bloqueia execução se LLM não enviar `confirmed_by_rep:true`. Schema injetado dinamicamente em `withConfirmationParam`. | `_planning/_review-2026-04-28/code-review/sparkbot-tools.md` |
| **H9** | `account-assistant/llm-client.ts:37` | 2026-04-28 | Tool result truncation preserva HEAD+TAIL — antes truncava só o final, exatamente onde `get_conversation_history` retorna msgs MAIS RECENTES. Pre-meeting briefing system-rules.ts:36-43 estava recebendo dados truncados. | review 04-28 |
| **H11** | `lib/queue/processor.ts:52` | 2026-04-28 | `LIMIT 100` por chamada do processor. Atomic claim do reaper evita oversubscription. | review 04-28 |
| **H12** | `lib/queue/processor.ts:47` | 2026-04-28 | Reaper inline. Antes msgs em status `processing` ficavam stuck se lambda crashasse — agora reaper detecta e libera (>30min). | review 04-28 |
| **H13** | `account-assistant/llm-client.ts:340` | 2026-05-03 | `cache_creation_input_tokens` ausente do `totalPromptTokens`. Subfaturava ~40K tokens por nova sessão (1º turn é cache miss → tools+system vão pra `cache_creation`, código só somava `input + cache_read`). Fix: somar os 3 buckets, igual formato OpenAI. | bug observado em prod 2026-05-03 |
| **H14** | `account-assistant/identity.ts` + `processor.ts` + `dispatcher.ts` | 2026-05-03 | Timezone do REP (não da location) é fonte da verdade. Rep BR levou lembrete em horário NY porque processor pegava `location.timezone` (set como America/New_York pelo admin da agência). Captura `user.timezone` do GHL no identify, persiste em `rep_identities.timezone`, lazy backfill no processor pra rows pré-00045. Resolution: `rep.timezone → location.timezone → America/New_York`. | bug observado em prod 2026-05-03 |
| **H14b** | `account-assistant/tools/identity.ts` + `prompt-builder.ts` | 2026-05-03 | Refinamento Pedro: GHL.user.timezone é fonte de verdade silenciosa (sem perguntar na frente). Tool `confirm_rep_timezone` pra mudança manual ('to em SP agora'). Após scheduling, bot SEMPRE informa fuso usado + oferece troca ('Lembrete agendado pra 11:18 AM (Florida — EDT). Outro fuso? me avisa.'). Migration 00046: coluna `timezone_confirmed_at` distingue confirmação verbal vs auto-detect. | conversa 2026-05-03 |
| **H15** | `account-assistant/prompt-builder.ts` | 2026-05-03 | Anti-hallucination: bot respondeu "Lembrete agendado pra 11:18 ✓" sem chamar `schedule_reminder`. Causa: prompt confuso (medium_and_high dizia "executa E informa 'feito'" mas gate código bloqueia medium sem `confirmed_by_rep`). Fix: confirmText alinhado com código + bloco "REGRA INVIOLÁVEL — NUNCA finja que tool rodou" + sub-regra dedicada pra `schedule_reminder` (5 passos). | bug observado em prod 2026-05-03 |
| **H16** | `account-assistant/processor.ts:90-100` + `terms.ts` | 2026-05-04 | Onboarding inline pós-aceite dos termos: ao invés de perguntar fuso pro rep, lê de `location.timezone` do GHL e auto-confirma + manda guia rápido de exemplos numa única mensagem. Reduz fricção de 3 turnos pra 1. Agente pode mudar fuso depois ("to em SP agora"). | conversa Pedro 2026-05-04 |
| **H17** | `account-assistant/identity.ts:detectIsInternal` + migration 00048 | 2026-05-04 | Internal team (agency owner/admins) NÃO é cobrado pelo wallet GHL. Detecção em camadas: env `INTERNAL_TEAM_PHONES` → role `agency`/`agency_owner` → heurística "5+ ghl_users". Flag `is_internal` em rep_identities; `trackAndCharge` skipa charge mas mantém audit em usage_records via `usesCustomKey: true`. | conversa Pedro 2026-05-04 |
| **H18** | `lib/billing/pricing.ts:61` + `charge.ts:isMonthlyCapReached` + migration 00049 | 2026-05-04 | Hard cap mensal de $100/sub-account pra blindar runaway (loop, abuso, bug). Markup ajustado pra 10% (de 20%) — Pedro foco em adoção. Quando cap atingido: `cap_blocked=true` em usage_records + skip `chargeWallet` + bot continua respondendo (UX preservada). Coluna `monthly_spend_cap_usd` em agent_configs (default 100, NULL = sem cap). | conversa Pedro 2026-05-04 |
| **H19** | `lib/utils/cors.ts` + endpoints `/api/sparkbot/*` | 2026-05-04 | CORS allowlist centralizado. Antes: `Access-Control-Allow-Origin: *` em 6 endpoints. Agora: regex allowlist (gohighlevel.com, leadconnectorhq.com, msgsndr.com, sparkleads.pro, próprio app, localhost dev). Inclui `Vary: Origin` pra cache-correctness. | audit security 2026-05-03 |
| **H20** | `embed/sparkbot/loader/route.ts:iframe` | 2026-05-04 | Iframe sandbox attribute: `allow-scripts allow-same-origin allow-forms allow-popups allow-modals`. Limita capacidades do iframe enquanto preserva UX (mic, fetch ao próprio domínio, links). | audit security 2026-05-03 |
| **H21** | `account-assistant/identity.ts:identifyRepByGhlUser` | 2026-05-04 | check-admin 500 em sub-account nova (Pedro reportou em v3xt9lZ3GhEGvyvl6sgN). Causa: GHL API não retornou phone, code caía em INSERT com `webonly:<ghlUserId>` placeholder, batendo unique violation com rep_identity criada em session anterior. Fix: lookup em camadas — (3a) por ghl_user_id em ANY rep, (3b) por phone OR placeholder. Append link se achou; senão cria. + DB cleanup: merge 84ab5b5b... no Pedro principal. | bug observado em prod 2026-05-04 |
| **H22** | `components/agents/account-assistant/setup-wizard.tsx` + `api/agents/sparkbot/onboarding-status/route.ts` | 2026-05-04 | Setup Wizard no AI Hub: card destaque com QR code WhatsApp + link wa.me + polling 5s do endpoint pra detectar primeira msg do rep. Auto-some quando ativa (`first_time=false`). Mostra aviso se admin não tem phone cadastrado no GHL (reason_no_phone). Lib `qrcode` adicionada. | conversa Pedro 2026-05-04 |
| **H23** | `account-assistant/tools/identity.ts:switchActiveLocation` + `block_calendar_slot` + `report_missed_capability` | 2026-05-04 | 3 tools novas: switch_active_location (rep multi-tenant troca sub-account ativa), block_calendar_slot (compromisso pessoal sem ser appointment com cliente), report_missed_capability (auto-registra "rep pediu X que não consigo" pro painel admin). | conversa Pedro 2026-05-04 |
| **H24** | `lib/account-assistant/tools/bulk-messages.ts` + 7 tools | 2026-05-04 | Tools de disparo em massa com drip mode (anti-WhatsApp ban): preview/schedule/list/get_progress/pause/resume/cancel. Filtro por tag, drip 90s±30s entre msgs, variation via Haiku, cap 100/dia/sub-account, quiet_hours obrigatório. Migration 00050. | conversa Pedro 2026-05-04 |
| **H25** | `app/admin/signals/*` + `lib/admin-signals/recorder.ts` + `middleware.ts` | 2026-05-04 | Painel /admin/signals (Basic Auth via env `ADMIN_PANEL_PASSWORD`) rastreando 4 tipos: failure/missed_capability/error/idea com fingerprint dedup (sha256 type+title). Hook em executeTool auto-registra erros. Tool `report_missed_capability` registra gaps de capacidade quando bot diz "não consigo". Migration 00051. | conversa Pedro 2026-05-04 |
| **H26** | `account-assistant/tools/calendar.ts` (createAppointment, updateAppointment) + helper `buildOverridePayload` | 2026-05-14 | 4 override flags em appointments. **3 destrutivas admin-only** via H17 `is_internal` (`ignoreFreeSlotValidation`/`ignoreDateRange`/`toNotify=false`) — gate em `buildOverridePayload`, audit signal `idea` com fingerprint estável (recorder dedupa → counter no painel). **`overrideLocationConfig` auto-ativado** pra qualquer rep quando passa `meeting_location_type`/`meeting_location` — conserta bug silencioso onde GHL descartava esses params. Schema NÃO expõe `overrideLocationConfig` standalone — sempre derivado dos params de meeting location. update_appointment ganha `meeting_location_type`/`meeting_location` (não existiam). `block_calendar_slot` fora do escopo (endpoint /block-slots não aceita flags). | conversa Pedro 2026-05-14 |
| **H27** | `account-assistant/filter-engine/*` (types, capabilities, cache, resolvers, compiler, executor, audit, interpolator, disclaimers) + `tools/filter-tools.ts` (4 tools novas) + migration 00063 (filter_executions) | 2026-05-15 | **Filter Engine universal** — fonte única de verdade pra filtrar contatos/opps. DSL JSON FEL (AND/OR/NOT aninhados, aliases auto stageName→stageId, customField por slug ou UUID, opportunity joins transparentes), capability matrix versionado (probe-friendly), paginação ilimitada com cap defensivo 5000 (env `FILTER_ENGINE_MAX_PAGES`), cache TTL 10min pra pipelines + customFields. 4 tools expostas ao LLM: `get_contacts_filtered`, `get_opportunities_filtered`, `count_filtered` (1-call otimizado), `describe_filter_capabilities`. Tools legacy (search_contacts, list_opportunities, list_birthdays_today) ficam como wrappers retrocompat — dateOfBirth client-side fallback automático via engine. Audit log em `filter_executions` table (debug + perf + abuse detect). | plano `_planning/filter-engine-and-bulk-v2.md` |
| **H28** | `account-assistant/tools/bulk-messages-v2.ts` + reuso helpers de bulk-messages.ts | 2026-05-15 | **Bulk Messages V2** sobre Filter Engine. 2 tools novas: `preview_bulk_message_v2` + `schedule_bulk_message_v2`. Multi-segment (N filters × N templates num job), dedup automático por contact_id, interleave opcional. Disclaimers tier: SEMPRE pergunta lista quente/fria; risk disclaimer dispara em >50 quentes ou >10 frios. Interpolação rica `{first_name}`, `{tags[0]}`, `{custom.slug}`, `{opportunity.stage_name}`. Snapshot do texto final por recipient (col `personalized_message`, audit). Migration 00063 adiciona `segment_label` + `personalized_message` em bulk_message_recipients. Bulk V1 (schedule_bulk_message) continua funcional como wrapper. Resolve caso Gustavo 2026-05-15 (mensagem diferente por stage). | plano `_planning/filter-engine-and-bulk-v2.md` seção 5 |
| **H29** | `account-assistant/conversational/{templates, turn-context, next-steps, smart-defaults}.ts` + wire em prompt-builder + processor | 2026-05-15 | **Conversational UX foundation**: 4 módulos novos. (1) 7 visual templates canônicos (LIST_RESULT, ACTION_PROPOSAL, SUCCESS_NEXT, ERROR_RETRY, MENU_OPTIONS, RECAP_HIGH_RISK, DIAGNOSTIC) — toda resposta cai num. (2) TurnContext layer registra entidades resolvidas (contact, opp, stage, etc) → próxima tool reusa sem re-perguntar (caso Gustavo "qual contato?"). (3) NEXT_STEP_MAP — após cada write tool, bot oferece 1 sugestão concreta. (4) Smart Defaults: timezone, location, assigned_to, channel, intervalo — bot NÃO pergunta, infere de rep.* e env. | plano `_planning/conversational-ux-master-plan.md` |
| **H30** | `account-assistant/conversational/{voice-detector, disambiguation, error-recovery, multi-action}.ts` + MAX_ITERATIONS 6→10 | 2026-05-15 | **Proactive UX**: (1) Adaptive voice (detect & mirror) — short/verbose/urgent/neutral, injetado dinamicamente. (2) Disambiguation by Elimination — ranqueia candidatos por score (last_activity, mentioned_in_turn, exact_match, tag relevante); auto-pick se top > 0.7 + gap > 0.2. (3) ERROR_RECOVERY_MAP — 12 padrões de erro com plano de recovery automático (slot ocupado → get_free_slots; duplicado → update; rate limit → retry; etc). (4) Multi-action chaining guidance + MAX_ITERATIONS bump pra suportar até 6 ações em chain no mesmo turn. | plano `_planning/conversational-ux-master-plan.md` |
| **H31** | `account-assistant/tools/recap.ts` + `tools/identity.ts:setVerbosityPreference` + `filter-engine/disclaimers.ts:formatDisclaimersChecklist` | 2026-05-15 | **Adaptive personalization**: (1) Recap mode tool — comando "recap"/"resumo" lista últimas writes da sessão em formato bullet. (2) Verbosity preference persistida em rep_profile.preferences.verbosity (brief/normal/detailed) — bot adapta TODAS respostas; rep fala "menos texto" e bot lembra. (3) Combined Disclaimers — quando há 2+ disclaimers, vira CHECKLIST único com "tudo ok" como aceite global (reduz 3 turns pra 1). Undo Last Write pulado (V2 opcional). | plano `_planning/conversational-ux-master-plan.md` |
| **H33** | `account-assistant/followup/` (10 módulos) + `tools/followup.ts` (8 tools) + `proactive/followup-runner.ts` + `proactive/followup-completion-notifier.ts` + migration 00067 + `webhook-handler.ts` hook + prompt-builder + dashboard tab | 2026-05-18 | **Follow-up Feature** — sequências inteligentes de mensagens agendadas pra contatos, criadas via chat (futuro: webhook). Domain dedicado `followup/` separado de bulk pra evolução independente. Schema próprio: `followup_sequences` (lifecycle + spam/approval/source modular), `followup_messages` (claim_token pro runner), `followup_events` (audit). Core service `createFollowupRequest(input, ghlClient?)` aceita source=chat/proactive_rule/webhook — modular pra triggers externos futuros. Pipeline: resolve contato (disambig) → carrega settings → resolve contexto (busca conversa GHL + Haiku summarize) → spam score híbrido (regras determinísticas score 0-100; medium chama Haiku refine com sentimento) → safety checks (channel/opt-out/duplicate) → generate sequence (Sonnet, 1-3 msgs, anti-spam estrito) → decideFlow(risk×approval_mode). Approval flow: adaptive (low=auto, medium=approval, high=block sugere internal_reminder), configurável via agent_configs.followup_approval_mode. Pause-on-reply imediato via hook no webhook-handler.ts:processInbound (não espera próximo runner tick). Runner separado (`followup-runner.ts`, cron */1min) faz claim atomico, recheck sequence.status + inbound desde started_at, send via /conversations/messages com fallback WhatsApp→SMS, marca completed quando todas msgs terminal. Notifier proativo: completed (✅ X/Y enviados) ou paused-by-reply (📩 contato respondeu). 8 tools chat: create_followup_request (entry, retorna needs_user_decision se faltar context), approve/cancel/pause/resume/edit, list_my_followups, get_followup_progress. Dashboard tab Follow-ups: funnel 30d (total/aprovados/respondidos/bloqueados), risk breakdown, sequences ativas com progress bar, recent completed, events 7d. Smoke test 16/16 PASS. | plano `_planning/followup-feature.md` |
| **H32.6** | múltiplos arquivos do H32 | 2026-05-16 | **Bulk Platform code review fixes**. Code review agent identificou 5 críticos + 10 high + 15 med + 10 low. Fixados: (C1) `bulk-runner-rep-notifier` merge JSONB profile completo pra não sobreescrever preferences/aliases. (C2) `countRecipientsLast24h` + `countRecipientsLast7Days` excluem `failed` (não só cancelled/skipped) — recipients que nunca vão sair não inflam cap. (C3) `spread_days` cap math: soma remaining REAL de cada dia (não assume cap cheio em dias 2..N) — bug pseudo-Gustavo em multi-day fixado. (C4) Runner paused→pending revert loop removido (priority queue F4.1 já filtra paused upstream — branch nunca deveria bater). (C5) Rollback usa `cancelled_reason` + `status='failed'` (não coluna inexistente `error`). (H1) Timezone DST-correct via `Intl.DateTimeFormat` em `toEtDayString` helper — substitui offset hardcoded -4h em 4 lugares (count, getEffectiveDailyCap, bulk-management cap_status, request_cap_override). (H2) Jaccard tokens ≥2 chars (não >2) + normaliza accents + remove placeholders {} — anti-dup PT-BR funciona. (H3) `bulk_reschedule_job` batch paralelo (chunks 50) em vez de O(N) serial. (H4) `bulk_dashboard` 2N→2 queries via batch aggregate. (H5) Anti-dup checa CADA segment (não só primeiro) + dedup por job_id. (H7) Heartbeat tracking explícito (`heartbeatOk`). (H8) `effectiveSendDate` usa `adjustedStartAt` pré-computado (quiet-hours consistent). (H9) Remove "(em breve)" das msgs de trim — F2.7 já implementou. (M2) V1 pause/resume/cancel + reschedule/edit checam `location_id` — RBAC multi-tenant. (M5) `delivery_strategy.interval_seconds` tem prioridade sobre top-level. (M7+M10) Cap math docs clarificados. (M9) Processor silence-gap query filtra `active_location_id`. (M12) Reschedule/edit valida hex prefix antes ILIKE — anti-SQL-injection. (M13) Trim reverse documentado + prompt orienta segments por prioridade DESC. (M14) Default 100→300 commented com nota operacional. (M15) `list_bulk_jobs` + `bulk_dashboard` autoRegister robusto. (L1) `void` cleanup (3 imports unused removidos). (L6) COMMENT ON colunas via SQL prod. (L10) Texto rep notifier suavizado. Smoke 49/49 re-validated. | code review independente 2026-05-16 |
| **H32.5** | `account-assistant/conversational/turn-context.ts` (loop detection + bulk state) + `conversational/silence-recovery.ts` (novo módulo) + `proactive/bulk-runner-rep-notifier.ts` (novo) + `processor.ts` (silence detection query) + V1 deprecation + prompt-builder | 2026-05-16 | **Bulk Platform Fase 5 — Conversational extensions + rep alerts**. (4.1) Loop detection: `repeated_questions: Record<string,number>` em TurnContextState; helpers `recordQuestion(cat)` + `questionCount(cat)`; render bloco "⚠️ ALERTAS DE LOOP" quando ≥2; prompt instrui bot a NÃO repetir e oferecer alternativas (assumir escolha segura, reformular diferente, reconhecer confusão). Caso Gustavo: 2x tela cap idêntica em 90s evitada. (4.2) Bulk-specific turn-context: `bulk_session_state` registra cap_choice/warm_status/delivery_choice_id/scheduled_at_chosen/accepted_disclaimers/last_preview_job_id/last_preview_total_contacts; `autoRegisterFromToolResult` extrai automaticamente de preview_bulk_message_v2 + schedule_bulk_message_v2; próximas tools reusam sem re-perguntar; helper `recordBulkChoice(state, key, value)`. (4.3) Silence recovery: novo módulo `silence-recovery.ts` com `detectSilenceGap(messages, 30min)` + `renderSilenceRecoveryForPrompt`; processor faz query rápida nas últimas 6 sparkbot_messages com created_at; se gap >30min E última do bot, injeta bloco "# ⏰ SILENCE GAP DETECTADO" no system prompt orientando bot a reconhecer e oferecer retomar de onde parou. Caso Gustavo 5h15min silêncio fixado. (V1 deprecation) `preview_bulk_message` + `schedule_bulk_message` descriptions marcadas ⚠️ DEPRECATED orientando LLM a usar V2; tools ficam funcionais como compat mas LLM evita. (Rep alerts) `bulk-runner-health-check.ts` agora além de signal admin também invoca `bulk-runner-rep-notifier.ts` que envia WhatsApp pros reps com jobs travados; dedup 30min via `rep.profile.bulk_stall_notified_at` evita spam; mensagem oferece comandos rápidos ("meus disparos" / "pausa todos"). | plano `_planning/bulk-management-platform.md` Section 4 + open questions |
| **H32.4** | `account-assistant/tools/bulk-messages.ts` (findSimilarActiveJobs Jaccard) + `proactive/bulk-message-runner.ts` (priority queue + cooldown record) + `bulk-messages-v2.ts` (priority/label/similar_jobs no preview/schedule) + migration 00066 + prompt-builder | 2026-05-16 | **Bulk Management Platform Fases 3+4** — smart cap + priority/labels. (F3.1) Default cap diário 100 → 300 em `DEFAULT_DAILY_BULK_CAP`; sub-accounts com cap explicit no DB não afetadas. (F3.2) Per-contact cooldown WARN-ONLY em `bulk_contact_cooldown` table; runner faz UPSERT após cada send, preview consulta últimos 24h e expõe `cooldown_warnings[]` + `cooldown_warning_summary` (NÃO bloqueia, Pedro escolheu). (F3.4) Weekly cap secundário opcional em `agent_configs.weekly_bulk_message_cap`; schedule_v2 BLOQUEIA hard se exceder rolling 7d (sem override — proteção contra abuso). Helpers `getWeeklyCap` + `countRecipientsLast7Days`. (F4.1) Priority queue: `bulk_message_jobs.priority` 1-100 default 50; runner pega top MAX_PER_TICK×4 candidatos por scheduled_at ASC, ordena client-side por priority DESC + scheduled_at ASC, dá update atomico em MAX_PER_TICK. (F4.2) Job labels: `bulk_message_jobs.label` opcional human-readable; dashboard mostra label se existir senão segments+template; preview/schedule aceita arg `label`. (F4.3) Anti-duplicação via Jaccard similarity sobre tokens >2 chars do template (threshold 0.7); preview retorna `similar_active_jobs[]` + `similar_jobs_warning`; bot pergunta merge vs novo antes de schedule. Runner registra cooldown async/silent após cada send bem-sucedido. Dashboard exibe badge 🔥urgente (priority>=70) ou 🐌background (priority<=30). | plano `_planning/bulk-management-platform.md` Fases 3+4 |
| **H32.2** | `account-assistant/tools/bulk-management.ts` (7 tools) + `bulk-messages.ts:getEffectiveDailyCap` + migration 00065 + prompt-builder | 2026-05-16 | **Bulk Management Platform Fase 2** — 7 tools novas pra rep gerenciar múltiplos disparos via WhatsApp sem precisar abrir admin panel: (1) `bulk_dashboard` (safe) — visão consolidada com active_jobs/recent_completed/alerts/cap_status/runner_health + dashboard_summary formatado pronto; (2) `bulk_pause_all` (medium) — pausa todos running em 1 call; (3) `bulk_resume_all` (medium) — retoma todos paused; (4) `bulk_cancel_all` (high) — cancela todos ativos com audit reason; (5) `bulk_reschedule_job` (medium) — move job pra outra data, recalcula scheduled_at de todos pending mantendo espaçamento; (6) `bulk_edit_pending_job` (high) — edita template/variation/interval/jitter de job ativo, re-interpola personalized_message dos pending; (7) `bulk_request_cap_override` (high) — eleva cap diário com audit em `bulk_cap_overrides` table, HARD CEILING 3x do base (default 100 → max 300). `getEffectiveDailyCap` soma overrides ativos no cap base por dia; V2 schedule usa automaticamente. Migration 00065: bulk_cap_overrides table + cols paused_at/cancelled_reason/cap_override_id em bulk_message_jobs. Suporta job_id prefix 8 chars em todas as ops individuais. | plano `_planning/bulk-management-platform.md` Fase 2 |
| **H32** | `account-assistant/tools/bulk-messages.ts:countRecipientsLast24h` + `bulk-messages-v2.ts` (cap + trim msg + coexist warning) + `filter-engine/disclaimers.ts:formatDisclaimersChecklist` ativado + `proactive/bulk-message-runner.ts` heartbeat + `proactive/bulk-runner-health-check.ts` + migration 00064 + prompt-builder | 2026-05-16 | **Bulk Management Platform Fase 1** — 6 fixes pós caso Gustavo (14 turns em loop por bug de cap futuro). (F1.1) `countRecipientsLast24h(loc, windowDate?)` conta por DIA DE ENVIO (scheduled_at), não por created_at — antes 63 recipients agendados pra terça 19/05 contavam contra cap do dia 16/05, truncando M3 de 6 → 2 silenciosamente. Validado SQL: dia 16 antes=63, depois=0. (F1.2) V2 usa `formatDisclaimersChecklist` quando 2+ disclaimers (1 turn `tudo ok` em vez de N). Bug template literal `${disclaimers.length}` fixado. (F1.3) Prompt-builder removeu pergunta "é quente?" SEPARADA — inferir do contexto (rep com interação prévia = warm) ou cair no checklist único. (F1.4) `cap_trim_info` + `cap_trim_message` no response do schedule — bot não inventa mais "pode ser stage no CRM" quando trim é por cap. (F1.5) `bulk_runner_health` singleton com `last_tick_at` + `consecutive_errors` + `bulk_runner_stale_v` view; runner faz heartbeat upfront e atualiza counters; `bulk-runner-health-check.ts` cria signal admin quando >5min stale OU jobs running com pending overdue há >10min sem sent_count mover há 30min. (F1.6) Coexistência NÃO bloqueia mais schedule — só retorna `coexistence_warning` informativo no response (Pedro: "fazer vários ao mesmo tempo"). | plano `_planning/bulk-management-platform.md` |

## Críticos novos da ULTRA-REVIEW 2026-05-05 (`C5-C13`)

| Code | File:line | Data | Sumário | Ref |
|------|-----------|------|---------|-----|
| **C5** | `account-assistant/terms.ts:parseTermsResponse` | 2026-05-05 | Falso positivo "não tá ok" → ACCEPT por causa do `.includes(' ' + k)` em ACCEPT_KEYWORDS. Fix: NEGATION_PATTERN check ANTES de ACCEPT, normaliza acentos via NFD. LGPD risk corrigido. | ULTRA-REVIEW Track 1 C2 |
| **C6** | `account-assistant/processor.ts:99` + `identity.ts:rejectTerms` + migration 00052 | 2026-05-05 | Rejeição de termos não persistia → loop infinito reenviando termos. Adicionado `terms_rejected_at` na rep_identities + gate em processor que silencia bot daqui em diante. | ULTRA-REVIEW Track 1 C1 |
| **C7** | `account-assistant/identity.ts:identifyRep` | 2026-05-05 | Race rep_identity 23505 não capturado. 2 webhooks Stevo+GHL <100ms ambos passavam dedup, ambos tentavam INSERT, segundo falhava com error code 23505 — bot retornava null → "rep não cadastrado". Fix: capture 23505 + re-fetch row criada pelo competidor. | ULTRA-REVIEW Track 1 C3 |
| **C8** | `account-assistant/tools/reminders.ts:cancel_reminder` | 2026-05-05 | validateGhlId rejeitava UUIDs (regex `/^[A-Za-z0-9]+$/` não aceita hífens). 100% dos cancels falhavam em prod. Substituído por UUID v4 regex validation. | ULTRA-REVIEW Track 4 CRIT-1 |
| **C9** | `account-assistant/tools/identity.ts:switch_active_location` | 2026-05-05 | switch_active_location não recriava ctx.ghlClient após mutar locationId. Próximas tools no mesmo turn usavam token da location ANTIGA → cross-tenant leak risk (body.locationId NEW + Auth OLD). Agora reinstancia via dynamic import. | ULTRA-REVIEW Track 4 CRIT-2 |
| **C10** | `account-assistant/tools/calendar.ts:block_calendar_slot` | 2026-05-05 | Body inválido per spec Spark Leads: enviava `calendarId + assignedUserId` juntos (spec diz "either, not both") + campo `notes` que não existe. Tool 100% quebrada desde criação. Fix: só assignedUserId + sem notes. | ULTRA-REVIEW Track 4 CRIT-3 |
| **C11** | DB UPDATE `assistant_proactive_rules` | 2026-05-05 | 3 reactive rules `enabled=true` mas STUBADAS no código (Lead esfriando, Tarefa atrasada, Task vencendo). UI enganava rep mostrando ON. Disabled em prod até implementação. Apenas post_meeting é real. | ULTRA-REVIEW Track 6 C1 |
| **C12** | migration 00053_cron_guards_advisory_lock | 2026-05-05 | Cron pg_cron rodava 30s/30s independente de haver trabalho (pós-00041 removeu WHERE EXISTS guard) = 2880 calls/dia desnecessárias + sem advisory lock = double-execution risk. Recriado com pg_try_advisory_xact_lock(8675309) + WHERE EXISTS triplo (scheduled_tasks + proactive_rules + bulk_message_recipients). **⚠️ Correção 2026-06-10 (ver NB-7):** a parte "advisory lock previne double-execution" está ERRADA — o lock é xact-scoped e o `net.http_post` (pg_net) é assíncrono (solta no commit do tick, ANTES do POST sair), então NÃO serializa os lambdas/execuções do endpoint; só impede co-enfileiramento de 2 transações de disparo no mesmo instante. Anti double-execution real = claims atômicos CAS por linha nos runners (reminder `pending→running`, bulk `pending→sending` via `claim_bulk_recipients` FOR UPDATE SKIP LOCKED). O WHERE EXISTS triplo (anti calls vazias) segue válido; o lock fica só como guard barato. | ULTRA-REVIEW Track 6 H3 + Track 12 C1 |
| **C13** | migration 00056_usage_records_schema_drift_recovery | 2026-05-05 | Schema drift catastrófico: charge.ts inseria 8 colunas (cached_tokens, audio_seconds, image_count, claim_token, claimed_at, charged_at, cache_creation_tokens, audio_model) que NÃO existiam na tabela DB real (criada via SETUP.sql pré-00040). Supabase silently dropava → Whisper/Vision/cache billing quebrado em prod. ALTER TABLE retroativa. | ULTRA-REVIEW re-validation 2026-05-05 |
| **C14** | `account-assistant/tools/calendar.ts:calendarHasOpenHoursAt` | 2026-05-05 | Função usava `getUTCDay/getUTCHours` mas openHours/daysOfTheWeek estão em LOCAL time. Pra rep em EDT (UTC-4), slot 14:00 EDT = 18:00 UTC → função comparava 18 com closeHour=18 → fora de BH → INTERSECT-conservador virava no-op silencioso. Caso Marcos podia reaparecer sem detecção. Fix: Intl.DateTimeFormat com timeZone do rep pra extrair local weekday/hour/minute corretos. 8 unit tests passam. | calendar bug-proof re-review 2026-05-05 |
| **C15** | `account-assistant/tools/calendar.ts:listMyFreeSlots` | 2026-05-05 | Tool USER-CENTRIC (`list_my_free_slots`) criada separada de CALENDAR-CENTRIC (`get_free_slots`). Bug histórico: bot misturava semânticas, calculava livre via `list_appointments` + reasoning manual → perdia Google Calendar blocks (cliente Marcos perdeu credibilidade). Fix arquitetural: 2 tools dedicadas — UNION de /free-slots dos rep's calendars + subtract events cross-calendar (filter client-side por assignedUserId, não passa userId que filtra por createdBy) + INTERSECT-conservador best-effort pra detectar Google blocks via gap entre calendars com BH coverage. | bug observado em prod Marcos 2026-05-05 |
| **C16** | `account-assistant/tools/calendar.ts:listMyFreeSlots` + types `ToolResult` | 2026-05-05 | Quando TODOS os event lookups falhavam, tool retornava status:ok com slots — bot apresentava como livres sem ter detectado conflicts. Adicionado novo status `degraded` no `ToolResult` union + warning crítico no payload + prompt instrui LLM a SEMPRE pedir confirmação verbal antes de marcar appointment a partir de slot degraded. computeWindowInTz também ganhou fallback "America/New_York" pra tz inválido (RangeError defense). | calendar bug-proof re-review 2026-05-05 |
| **C17** | `account-assistant/tools/calendar.ts:startOfDayInTz` | 2026-05-05 | BUG GRAVE descoberto via test direto contra GHL real (script `scripts/test-marcos-free-slots.ts`): algoritmo antigo `utcMidnight - h*60min` funcionava só pra timezones com offset POSITIVO (Asia/Europe/Pacific). Pra negative offsets (Americas), calculava midnight do dia ANTERIOR no tz. ROOT CAUSE provável do caso Marcos original — bot retornava window do dia errado pra TODOS reps US. Fix: calcula offset real do tz comparando "what tz sees" vs UTC com Date.UTC(), funciona pra qualquer offset. | test direto Marcos 2026-05-05 |
| **C18** | `account-assistant/tools/calendar.ts:listMyFreeSlots INTERSECT-conservador` | 2026-05-05 | Bug observado via screenshot agenda visual Marcos: heurística era too eager — qualquer 1 calendar missing virava "suspect block", removendo slots GENUINAMENTE LIVRES. Caso real: Marcos tem 7 calendars, mas só 6 usam Work Hours schedule + 1 (Calendário-Agência) é admin-only (nunca retorna slot público). INTERSECT antigo via "Agência missing + BH OK" e removia slots → 0 livres em dia com 4h livres. Fix: (a) silent calendars (zero slots em todo range) filtrados do baseline, (b) threshold 50%+ missing (não 1+), (c) min 3 calendars-com-BH pra ter sample size confiável. | screenshot validation 2026-05-05 |
| **C19** | `lib/ghl/auth.ts:getLocationToken` | 2026-05-05 | Token mutex em getLocationToken — antes, list_my_free_slots disparava 37 requests paralelas que se token expirado batiam todas em /oauth/locationToken simultaneamente (rate limit risk + token invalidation race). Fix: inFlightTokenRefresh Map coalesce concurrent refreshes — só 1 fetch real, restantes aguardam mesma promise. Afeta TODO o sistema (não só calendar). | bug-proof audit 2026-05-05 HIGH-1 |
| **C20** | `account-assistant/tools/calendar.ts:listMyFreeSlots events handling` | 2026-05-05 | Distinguir eventsFailed (transient: 5xx/network) de eventsMissingField (200 OK sem events array — silent GHL corruption) de eventsNotFound (404 calendar deletado). Antes, payload corrompido contava como sucesso "0 events" e bot apresentava livre com falsa confiança; 404 inflava warning_partial desnecessariamente. | bug-proof audit 2026-05-05 CRIT-2 + CRIT-5 |
| **C21** | `account-assistant/tools/calendar.ts:listMyFreeSlots conflict check` | 2026-05-05 | Per-source duration tracking. Antes Math.max usava maior duration → calendar A 30min livre 14h era bloqueado por conflict 14:30 porque calendar B 60min conflitava. Agora slot só removido se TODAS as sources conflitam (mais permissivo, evita esconder livre legítimo). + dedup conflicts por event.id (mesmo event 2x se rep é assignee em 2 calendars). | bug-proof audit 2026-05-05 HIGH-4 + MED-3 |
| **C22** | `account-assistant/tools/calendar.ts:calendarHasOpenHoursAt` | 2026-05-05 | Suporte a overnight calendars (open 22:00 → close 02:00). Antes closeMin < openMin → no-op silencioso, calendars noturnos tratados como NUNCA abertos. Agora detecta wrap-around: `slotMin >= openMin OR slotMin < closeMin`. | bug-proof audit 2026-05-05 MED-1 |
| **C23** | `account-assistant/tools/calendar.ts` (defesa em profundidade) | 2026-05-05 | Múltiplos hardenings: (a) encodeURIComponent em URL paths com IDs (defesa contra path injection), (b) slotDuration validation (rejeita 0/null/negative), (c) endTime <= startTime → ignora event corrupto (antes virava "ocupado dia todo"), (d) cancel statuses inverter pra positive list (antifragil contra GHL adicionar status novo), (e) parsing defensivo slots (string corrupta vira [], date-shape validation pra keys), (f) listAppointments tz-aware (antes setHours UTC servidor). | bug-proof audit 2026-05-05 MED-2/4/5, HIGH-6, LOW-1/3/4 |
| **C24** | `lib/ai/prompt-builder.ts:buildResponseJsonSchema (book_appointment)` | 2026-05-05 | OpenAI strict mode (response_format=json_schema) exige TODAS keys de `properties` em `required`. Variant `book_appointment` tinha `title` em properties mas faltava em required → 400 "Missing 'title'". Sales/recruitment test mode bot persistia user msgs mas NUNCA respondia. Fix: required inclui title + title vira `["string", "null"]` nullable. Outras 5 variants já estavam corretas. | bug observado em prod test mode 2026-05-05 |
| **C25** | `lib/ai/action-executor.ts:executeActions` | 2026-05-05 | testMode polui conversation_state real. Antes, /test com execActions=true + contact_id real corrompia state de prod (last_ai_response_at, message_count, status). Bot real ficava com follow-ups cancelados, summary gerado antecipadamente. Fix: skip updateConversationState quando ctx.testMode=true. | deep review 2026-05-05 CRIT-1 |
| **C26** | `lib/queue/processor.ts:processGroup` + `lib/ai/openai-client.ts` | 2026-05-05 | Empty content em user msgs causava Claude 400. (a) processor.ts: aggregatedBody trim vazio → fallback "[contato enviou conteúdo não processável]". (b) openai-client.ts: turns no histórico com content="" → substitui por "[mensagem vazia]" antes do push (em ambos paths OpenAI e Claude). Pre-existing rule "nunca persistir vazio" só protegia INSERT, não a leitura. | deep review 2026-05-05 CRIT-2 + CRIT-3 |
| **C27** | `lib/ai/prompt-builder.ts:buildSystemPrompt (override path)` | 2026-05-05 | system_prompt_override SHORT-CIRCUITAVA, pulando recruitment guard/KB/identity/booking. Recruitment com override virava vendedor silenciosamente, agente com KB grande perdia toda KB. Fix: override agora COMPÕE com sections críticas (mantém anti-vendas + KB + identity + booking format) — admin customiza voz mas não contorna regras de produto. | deep review 2026-05-05 HIGH-7 |
| **C28** | `lib/ghl/operations.ts:isBookingConflictError` | 2026-05-05 | Keyword "calendar"/"calendario" era genérica demais — erro de CONFIG ("Calendario nao configurado") batia como conflict. Action-executor mandava "tenta outro horário" ao lead em loop infinito. Fix: keywords específicas de CONFLICT (slot/conflict/busy/422) + BOOKING_CONFIG_KEYWORDS exclude list (não configurado/missing). | deep review 2026-05-05 HIGH-11 |
| **C29** | `app/api/webhooks/inbound-message/route.ts:nextWorkingHourStart` | 2026-05-05 | Working hours dropava msgs SILENCIOSAMENTE. Lead fora-hora ficava sem resposta jamais. Fix: novo helper calcula próximo expediente (ate 7 dias), enfileira com `process_after`. Cron pega quando volta. | deep review 2026-05-05 HIGH-13 |
| **C30** | `lib/ai/openai-client.ts:isClaude` | 2026-05-05 | Hardcoded list `CLAUDE_MODELS = ["claude-sonnet-4-6", "claude-haiku-4-5", "claude-opus-4-6"]`. Quando Claude lançasse versão 4-7+, caía em OpenAI client → erro modelo desconhecido. Fix: prefix-based `model.startsWith("claude-")`. | deep review 2026-05-05 MED-7 |

## Priority (`P<n>`)

| Code | File:line | Data | Sumário | Ref |
|------|-----------|------|---------|-----|
| **P0** | `lib/billing/charge.ts:26` | 2026-04-28 | `usage_records` referenciada no código mas tabela não existia em prod. Migration 00040 criou. Drift recovery: `chargeUnbilledRecords()` cobra retroativamente. | `_planning/_review-2026-04-28/code-review/billing.md` |
| **P0** (audio) | `lib/ai/history-compressor.ts:39` | 2026-04-28 | Cobrança opcional de audio_seconds via `audioMetaSink` — antes Whisper rodava free. | review 04-28 |
| **P1** | `lib/billing/charge.ts:198` | 2026-04-28 | Claim atômico via `UPDATE ... RETURNING` pra evitar double-charge em retries concorrentes. | review 04-28 |

## New Bugs from validation (`NB-<n>`)

| Code | File:line | Data | Sumário |
|------|-----------|------|---------|
| **NB-1** | (validation 2026-05-02) | 2026-05-02 | Cleanup duplo de `releaseInFlight` em path de dedup SELECT — cosmético, `Map.delete` é safe no-op. |
| **NB-2** | webhook-handler.ts mutex | 2026-05-02 | `inFlightMessages` Map é per-lambda. Documentado nos comments — race cross-lambda fica pra UNIQUE constraint pegar. |
| **NB-3** | webhook-handler.ts:30-39 | 2026-05-02 | GC entries expiradas só roda em entry de `tryClaimInFlight`. Bound: traffic × 60s. Acceptable. |
| **NB-6** | `webhook-handler.ts:410` | 2026-05-02 | Sticky tabular cache extendido pra `kind === "audio"` — rep manda CSV → confirma via voice memo. Antes só `kind === "text"`. |
| **NB-7** | `proactive/runner-health.ts:79` + migration `00100_runner_health_atomic_increment.sql` | 2026-06-10 | `trackRunner` incrementava `consecutive_errors` via read-modify-write (SELECT → +1 em JS → UPSERT) com comment afirmando "single-worker (cron tick)" — FALSO. O pg_cron `sparkbot-proactive` (00053) dispara a cada 30s, `maxDuration=60`, e o `pg_try_advisory_xact_lock(8675309)` é _xact_-scoped (solta no commit do tick que só enfileira o `net.http_post`) → NÃO serializa os lambdas Vercel. Ticks sobrepostos liam o mesmo counter e gravam o mesmo +1 = lost update, subcontando a streak e atrasando o admin_signal de `>= 3`. Fix: RPC `increment_runner_error` (INSERT .. ON CONFLICT DO UPDATE SET `consecutive_errors = runner_health.consecutive_errors + 1` RETURNING); TS usa o valor pós-incremento pro check. Severity baixa (counter interno, self-healing + path redundante `checkBulkRunnerStaleAndAlert`). |
| **NB-8** | `lib/queue/summary-note-generator.ts:256` (success-path save) | 2026-06-10 | Mesma classe do NB-7 (lost-update por write sem guard). O success-path do summary-note gravava `summary_note_id = noteId` filtrando só por `agent_id + contact_id`, enquanto o reset do catch-path logo abaixo já guardava com `.eq("summary_note_id","generating")` — assimetria = risco latente: um segment-reset concorrente (`action-executor.updateConversationState`: `summary_note_id→null` + `segment_number+1` + `ai_paused_at=null`) poderia ser clobberado de volta pro noteId antigo. **NÃO é bug vivo** — o lock atômico (`null→"generating"`, L47) + o reset só disparar em noteId REAL (nunca `"generating"`) impedem o cenário hoje; é defesa-em-profundidade. Fix: success-path ganha `.eq("summary_note_id","generating")` + `.select().maybeSingle()` — grava o noteId só se ESTE processo ainda detém o lock. Se casar 0 linhas (reset concorrente já moveu a row), a nota no GHL JÁ foi criada (side-effect preservado) → só loga (`state_written:false` no execution_log) e NÃO reescreve. Espelha o guard do catch-path. | hardening 2026-06-10 |
| **NB-9** | `account-assistant/filter-engine/resolvers.ts` (`resolveCustomFieldRef`, ex-`looksLikeGhlUuid`) + teste `scripts/test-resolver-uuid.ts` | 2026-06-10 | **Heurístico de shape classificava slug como id → busca silenciosa de zero em prod.** `looksLikeGhlUuid` (`/^[A-Za-z0-9]{18,}$/`) decidia "isto já é id?" ANTES de tentar o slug, chamado nos refs de `customField.`/`opportunity.customField.`. Qualquer fieldKey/slug SEM separador com 18+ chars (`averageannualpremiumrange`, `clientpolicyanniversary`, `policyanniversarydate`) batia o regex → resolver pulado → slug cru mandado downstream. Efeito silencioso (ZERO erro): contact CF + op server-side (`eq`) virava `customFieldId=<slug>` no contacts_search_v2 (GHL devolve 0 sem erro); opportunity CF / ops client-side caíam em `extractFieldValue` (`cfs.find(c => c.id === ref)` = undefined em toda linha). GHL gera fieldKey com `_` (espaços→underscore), então multi-palavra escapava; campos de 1 palavra longa ou key manual/importada caíam. Fix: a lista de CFs é a fonte da verdade (re-fetch em cache stale) — resolve por slug/fieldKey/name PRIMEIRO, só trata como id literal se bater num `cf.id` real, senão `ALIAS_NOT_FOUND` (erro útil, não zero silencioso). Elimina falso-positivo (slug≥18→id) E falso-negativo (id curto→ALIAS_NOT_FOUND espúrio). Zero heurístico de shape. Teste 7/7. | review 2026-06-10 |
| **NB-10** | `supabase/migrations/00106_dispatch_claim_cooldown0_race.sql` (reescreve `try_claim_dispatch_slot` da 00033) + teste `scripts/test-dispatch-claim-race.ts` | 2026-06-10 | **Claim atômico de dispatch proativo NÃO serializava `cooldown_minutes <= 0` → double dispatch latente.** A branch `IF p_cooldown_minutes <= 0` fazia `INSERT .. ON CONFLICT DO UPDATE` SEM `WHERE` e SEMPRE `RETURNING id` — duas chamadas concorrentes de `dispatchRule` pro MESMO (rep_id, rule_id, target_id) ganhavam AMBAS um id não-nulo e seguiam pra LLM+envio. O `WHERE last_fired_at < cutoff` que serializa só cobria `cooldown > 0`. Regras afetadas (`account-assistant/proactive/system-rules.ts`): "Deal fechado"/`deal_won` e "Novo lead atribuído"/`contact_assigned_to_rep` (ambas `cooldown_minutes: 0`). **LATENTE, não vivo:** nenhum path de prod wireia esses eventos pro `dispatchRule` — `event-router.ts` manda `OPPORTUNITY*`/`CONTACT*` pra "Etapa 4 (só log)", o cron `processReactivePolling` só implementa `post_meeting`, e o caminho de teste (`simulate-rule`) usa `forceFire=true` (branch upsert separado no dispatcher, não passa pela função). Vira REAL quando deal_won/novo-lead forem ligados ao dispatchRule (TODO da Etapa 4): msg proativa duplicada pro rep + double-charge de tokens LLM, blast radius 1 (rep,rule,target), rep-facing, sem vazamento de dado. Mesma classe do NB-7/NB-8 (escrita concorrente sem guard) — mas aqui o guard simplesmente NÃO existia pra cooldown 0. Fix: unifica as duas branches; `cooldown <= 0` passa a usar um PISO anti-race de 2s (`cutoff = now() - 2s` em vez de "sempre permite") — a 2ª chamada vê o `last_fired_at` recém-gravado da 1ª, o WHERE falha, RETURNING vazio → NULL. Targets DISTINTOS furam o piso (cada deal comemorado 1x); não é cooldown de produto, só anti-duplicata do MESMO target em <2s. Prova (PG14 local, tx sobrepostas): OLD = 2 winners (bug confirmado), FIXED = 1 winner; 6/6 cenários (core paralelo, piso 2s, por-target, regressão cooldown>0, piso expira). Bônus: função trazida à postura SECURITY DEFINER + search_path fixo + EXECUTE travado em service_role (00088/00100). | review 2026-06-10 |
| **NB-11** | `supabase/migrations/00105_claim_bulk_recipients_priority.sql` (RPC `claim_bulk_recipients`) + `proactive/bulk-message-runner.ts` (`claimBulkRecipients`, `selectClaimBatch`, fallback legado) + teste `scripts/test-bulk-priority-claim.ts` | 2026-06-10 | **Priority queue (F4.1) do bulk-runner NÃO furava fila sob backlog — o único cenário onde priority importa.** O claim atômico de `fireBulkRecipients` fazia 2 passos: (1) SELECT recipients pending vencidos JOIN jobs `ORDER BY scheduled_at ASC LIMIT MAX_PER_TICK*4 (=20)` (buffer); (2) reordena CLIENT-SIDE por `jobs.priority DESC` e fatia 5. A ordenação por priority só acontecia no passo 2, sobre o buffer de 20 já escolhido por scheduled_at. Quando ≥20 recipients de jobs de prioridade BAIXA já estão vencidos com timestamps antigos (backlog drenando após quiet_hours/working_hours ou gap de deploy), o buffer de 20 é 100% consumido por eles e um job de prioridade ALTA com scheduled_at MAIS NOVO nunca entra na janela → o "fura fila" (priority 70-90, documentado pro LLM em prompt-builder/bulk-messages-v2) falha justo quando importa. **P3:** self-healing (drena ~10/min: MAX_PER_TICK=5 a cada 30s), zero perda de dado, mas derrota silenciosamente uma feature paga. **Por que não `.order(referencedTable)` no PostgREST:** ordenar o top-level por coluna de um embed to-one (M2O) é NO-OP — `.order(col,{referencedTable:'bulk_message_jobs'})` só ordena DENTRO de um embed to-many (array). Verificado empiricamente contra o PostgREST de prod (probe read-only): ordenar por `created_at` do embed em ASC vs DESC devolvia a MESMA ordem top-level (cláusula ignorada). Logo a ordenação TEM que ser SQL. Fix: RPC `claim_bulk_recipients(p_limit, p_claim_token)` (00105) faz o claim num passo — `ORDER BY j.priority DESC, r.scheduled_at ASC` ANTES do LIMIT + `FOR UPDATE SKIP LOCKED` (fecha de quebra a race select→update que o passo-2 só mitigava com `.eq('status','pending')`); carimba claim_token+claimed_at (H37); `RETURNS SETOF bulk_message_recipients`. O runner mantém o sort client-side como tiebreaker (UPDATE..RETURNING não garante ordem) e cai num caminho LEGADO (buffer maior + sort) se a RPC ainda não existir (gap de deploy: código no Vercel + migration não aplicada via MCP → detecta PGRST202). Postura SECURITY DEFINER + search_path + EXECUTE service_role (00088/00100). Reusa o index `idx_bulk_recipients_due`. Teste 7/7 (backlog 22 baixos + 5 altos → altos reivindicados primeiro; RPC + fallback + propagação de erro). | review 2026-06-10 |

## Sem código mas relevante (decisões de produto)

| Tema | Data | Decisão |
|------|------|---------|
| **Multi-hub Sparkbot** | 2026-05-02 | Aceita qualquer location com agent ativo `account_assistant`. Antes era single-hub via `ASSISTANT_HUB_LOCATION_ID`. |
| **GHL multi-provider dedup** | 2026-05-03 | Stevo (Evolution) + WhatsApp Business API ambos plugados. Cada msg física gera 2 webhooks com `messageId` diferentes. Stack de 7 camadas de dedup. |
| **OpenAI quota alert** | 2026-05-03 | Quando Whisper retorna 429, msg específica ao rep + log destacado. Sem isso, falha aparecia como "Não consigo processar áudio". |
| **Claude rejeita user msg vazio** | 2026-05-03 | Filter `content=""` antes de mandar histórico ao LLM + nunca persistir vazio. Cleanup retroativo de 4 rows. |
| **Outbound channel routing** | 2026-05-02 | `ASSISTANT_OUTBOUND_CHANNEL` env (`SMS` default agora; `auto` futuro com window 24h check). |
| **xlsx CVE — risco aceito** | 2026-05-27 | `xlsx@0.18.5` tem CVEs high sem fix no npm (proto pollution GHSA-4r6h-8v6p-xvw6 + ReDoS GHSA-5pgg-2g8v-p4x9; lib abandonada no npm). MANTIDO: parse só roda em upload de rep/admin **autenticado** (anexo SparkBot / base de conhecimento) com limite de tamanho — não exposto a lead externo → exploitabilidade real baixa. Fix futuro = tarball oficial SheetJS (vira build-dep do `cdn.sheetjs.com`). Comentário em `file-processor.ts`. (ultra-review 2026-05-26, Pedro escolheu "aceitar + documentar".) |

---
| **H89** | `lib/queue/deactivation.ts` (novo) + `api/webhooks/inbound-message/route.ts` + `queue-processor.ts` + `follow-up-scheduler.ts` + teste `scripts/test-deactivation.ts` | 2026-09-03 | **"Regras de desligamento" só valiam no webhook — a IA "desligada" seguia mandando follow-up.** Caso Márcia (queixa de 02/09: "mesmo com a ia desativada, ela continuou mandando mensagem"): a conta desliga a IA por lead com o picklist **"AI Status: Inactive"** e mantém o campo com TRÊS workflows ativos. Medido: **42 dos 104 contatos** respondidos em 7 dias estavam Inactive (233 msgs indevidas). Dois buracos: (a) a regra por tag que a conta tinha (`ai qualification inactive`) era morta — o workflow adiciona a tag, seta o campo e REMOVE a tag no mesmo passo, então o estado que fica é o CAMPO; (b) `checkDeactivationRules` rodava só no webhook (pré-enqueue): turno já na fila passava, e o runner de follow-up nunca olhava — os toques agendados saíam. **Fix**: decisão pura em `regraQueDesliga(contato, regras)` (match exato por id/fieldKey/valor; tag sem caixa; aceita `customFields` e `customField`), aplicada nos 3 pontos sobre o contato que cada um JÁ busca (zero GET extra) e ANTES de histórico/F37/F52/LLM; no processor e no runner o skip também **cancela a sequência pendente**. Config da Márcia ganhou `custom_field_equals` pro campo. ⚠️ A 1ª versão (mesmo dia, `083c784`) criou um gate PARALELO casando fieldKey por **sufixo** na frota inteira — o code-review derrubou: mecanismo duplicado, invisível na UI, `endsWith("ai_status")` casaria `openai_status`; e a `deactivation_rules` já existia (Alves Cury usa `custom_field_equals` pro "AI = Off"). Lição repetida (F27/H73): **toggle que o cliente vê precisa de gate determinístico atrás — e se o gate já existe, é ele que se completa, não um segundo**. `entry_by_automation` é a mesma classe: coluna de 24/07, `true` no banco, zero código lê; quem resolve a duplicação de entrada é o `suppress_ad_context_turn` (H61), ligado na conta. |
| **H91** | `proactive/silence-gate.ts` + `proactive/dispatcher.ts` + `api/webhooks/spark-zap/delivery/route.ts` + `api/cron/signals-alert/route.ts` + `lib/ai/audio-transcriber.ts` + `webhook/stevo-handler.ts` + porta `spark-os:/api/ingest/wa/session-status` + testes `test-silence-gate.ts` / `test-audio-ext.ts` / `test-inbound-silence-alarm.ts` | 2026-09-09 | **"Milton não estava conseguindo usar o SparkBot" → 5 defeitos, 2 com diagnóstico que mudou no meio.** (1) **Briefing contava como silêncio**: o Milton usou o bot pesado em 02-03/09 (2 reuniões + recrutamento), depois não respondeu a 2 briefings e 1 "como foi a reunião?" → pausa automática no dia 08. Ninguém responde "ok" pro bom-dia. Kind novo `broadcast`: entrega, não conta, não ameaça, mas RESPEITA a pausa (anti-ban intacto). Classificado por `rule.rule_type` (scheduled=broadcast, reactive=nudge) e **NÃO por nome da regra** — o H69 já registra que comparar `rule.name` literal desliga o briefing calado. (2) **Rep vivo não é pausado**: janela de 7 dias sobre `last_inbound_at` — quem escreveu na semana está demonstravelmente vivo e a razão da pausa (não queimar o número com quem sumiu) não se aplica; segura o contador no teto. Liberou 3 reps ativos presos (Milton, Marina Couto, Sieder). (3) **O desconto de silêncio fantasma era CÓDIGO MORTO**: diagnostiquei "falta o mecanismo" e estava errado — ele existe inteiro e está ligado (cron 5min no OS, tokens conferidos, `sparkbot_delivery_failures` com as 17 falhas do apagão de 31/08). Nunca rodou por um índice: `chave.split(":")[2]` supunha `proactive:<fonte>:<repId>` mas as chaves são `proactive:rule:<ID_DA_REGRA>:...` e `proactive:reminder:<ID_DA_TAREFA>:...` — o SELECT em rep_identities por uuid de regra não achava nada. Agora resolve pelo TELEFONE, que vem no payload. (4) **Alarme "inbound MUDO" gritava lobo**: 9.440 disparos inferindo "canal caiu" de "ninguém escreveu há X min"; no apagão REAL de 31/08 (~20h fora) estava no meio de milhares de falsos e ninguém olhou. Agora pergunta a saúde da sessão ao engine (porta nova `/api/ingest/wa/session-status` no OS, bearer por fonte). ⚠️ A alternativa óbvia — `metadata.delivery_failed` das mensagens — foi TESTADA E DESCARTADA: 204 falhas notificadas pelo OS × 2 mensagens marcadas aqui (a resolução do alvo no callback erra ~99%), e o replay contra o apagão real deixou o alarme MUDO. Indeterminado (OS fora) alarma — enviesado a não calar. (5) **Áudio sumia**, 2 bugs: `audio/mp4` → extensão "mp4" fazia o Whisper recusar (ele valida contêiner × extensão; `audio/mp4` É m4a, o que o WhatsApp manda), e falha de transcrição virava `return null` + `return` do caller = **descarte total e silencioso** (sem resposta, sem sinal, sem histórico). Ficou 3 dias assim com a chave da OpenAI sem crédito (06/09 15:12 →) e quem fala por áudio achou que o bot tinha morrido. Agora vira texto honesto + signal. Suíte 20/20 verde. |
| **H90** | `lib/queue/entry-by-automation.ts` (novo) + `queue-processor.ts` + teste `scripts/test-entry-by-automation.ts` + `scripts/validate-marcia-entrada.ts` | 2026-09-03 | **Entrada pela automação: a IA cala na 1ª mensagem do lead e assume na resposta.** Decisão do Pedro pra conta da Márcia: o workflow "Incoming Lead > Message - v81" abre (saudação + áudio + bloco dos 4 dados) e adiciona a tag `ai qualification active`; a IA continua a partir da resposta do lead. A coluna `agent_configs.entry_by_automation` existia desde 24/07 pra ISSO e nenhum código lia (7ª config salva-e-ignorada desta conta). **Por que gate e não ordem de nós**: se a tag entra no 1º nó do workflow, o turno do clique já passa no targeting e a IA falaria junto da saudação — o gate independe do que alguém editar no painel. Decisão pura `deveSilenciarEntrada`: flag ligada + nenhum inbound anterior do contato na `message_queue` + não proativo + não `ai_resumed_at` + não `entry_suppressed_at` + conversa não ativa. Roda depois do targeting/membership e ANTES de áudio/fetch/LLM (1ª mensagem não custa nada). ⚠️ Consequências aceitas: (a) pergunta digitada no anúncio só é respondida quando o lead escrever de novo (a IA vê o histórico); (b) lead que nunca responde à automação não recebe follow-up DA IA (não houve turno) — o follow-up de quem não respondeu é do workflow; (c) se o workflow for despublicado, ninguém abre — monitor de alerta armado. **Três configs mudaram juntas na conta** (`apply-marcia-entrada-pela-automacao.ts`): targeting só por tag (a frase do anúncio ativava a IA no clique), sai a automação `abertura-audio` (o workflow já manda o áudio), prompt de entrada reescrito (nunca se apresentar / repetir os 4 dados / prometer áudio). Validação com o modelo real: `validate-marcia-entrada.ts`. **Incidente 04/09 01:15 (1º lead real, 2 leads atingidos)**: a tag que o workflow adiciona também casava o gatilho reativo `tag_added → IA age` (H82), que enfileirou um abridor PROATIVO: a IA se apresentou e pediu os dados em paralelo com a saudação do workflow, e o turno do clique (atrasado pelo lock do contato) achou a conversa ativa e respondeu de novo: 9 mensagens. **Com `entry_by_automation`, a tag LIGA o targeting, não dispara abridor**: guarda no `reactive-trigger.ts` (nem enfileira, `reactive_trigger_skipped`) + descarte no processor (`proactive_dropped_entry_by_automation`, cinto). O check diário trata disparo anterior ao fix como aviso. |

## Como adicionar entry

1. Escolha categoria: `H` (high), `C` (critical), `P0/P1`, `NB-` (validation findings)
2. Pegue próximo número disponível: maior `H` atual é H97, próximo é H98
3. Add linha na tabela acima
4. Add comment no código: `// H13 (review YYYY-MM-DD): <sumário curto>`
5. Commit com referência: `fix(scope): <ação> (H13)`

## H93 (2026-09-20) — Apagão de auth do Spark Leads virou "não achei o contato"

**Incidente.** O company token do GHL venceu em **2026-09-19 06:00 UTC (02:00 ET)** e o
refresh parou de funcionar. A integração ficou **totalmente fora por 35h**: última cobrança
OK às 01:21 ET de 19/09, depois `0` em 78 registros de uso; 44 tentativas de `send_message`
lead-facing, **todas com `success=false`**; `create_note`/`create_task`/`sync_*` com
`Invalid JWT` ou `Token nao encontrado`.

**Como apareceu pro cliente.** O Gustavo pediu pra agendar mensagem de aniversário pra
"Thais Chamon". O bot respondeu **"Não achei ninguém com esse número no Spark Leads"** e
ofereceu **CRIAR** o contato — que existia. Ele corrigiu duas vezes ("esse contato já
existe") e o bot repetiu a mesma coisa.

### Três defeitos, em camadas

1. **`resolveContact` engolia a exceção da API.** `ghlGet` tinha `catch { return [] }`, e
   lista vazia é indistinguível de "não tem ninguém". Agora devolve `{contatos, erro}`, e
   quando **todas** as variantes falham o resultado vem `indisponivel: true` — o
   `search_contacts` responde `status: "error"` mandando explicitamente **não afirmar que o
   contato não existe e não oferecer criar**. Falha PARCIAL (1 variante de 3) segue normal.
   ⚠️ Regra geral: **toda busca que engole erro de rede mente com confiança.** O caro não é
   o erro, é a afirmação falsa em cima dele — aqui quase virou contato duplicado.

2. **Nenhum sinal era emitido.** 6 buscas morreram em silêncio. Agora `indisponivel` dispara
   `reportError` (`contact-resolver`, high) pro `/hub/admin/health`.

3. **O próprio volume derrubou o banco de tokens.** `getCompanyToken` não tinha cache: toda
   geração de location token lê o Supabase "GHL Token". Com o cache de location durando
   20min **por lambda**, isso virou **291.731 leituras em 24h pra ler UMA linha** (pico de
   45k/h). O projeto saturou — queries triviais em 11-14s, `could not accept SSL
   connection`, `current transaction is aborted`, janelas de minutos sem responder. E o
   ciclo se realimenta: com o token vencido, cada chamada lê 3-5x em vez de 1.
   Fix: `ghl/company-token-cache.ts`, TTL 5min, **e a trava que o torna seguro** — só serve
   do cache token que está a >3h de vencer. Token vencido/vencendo sempre relê o banco,
   então self-heal e recuperação cross-lambda não atrasam. Invalidado no upsert do refresh.

### Por que o refresh_token morreu

`upsertCompanyTokens` grava o par rotacionado DEPOIS do POST ao GHL. O refresh_token do GHL
é **de uso único**: se o GHL rotaciona e o UPSERT falha (banco saturado), o token novo se
perde e a tabela fica com um **morto**. `invalid_grant — This refresh token is invalid`
confirmado no 20/09. É a mesma armadilha do apagão de 2026-06-13, agora disparada pela
saturação que a gente mesmo causou.

⚠️ **Recuperação exige RE-AUTORIZAR o app** (`scripts/reauth-ghl-company-token.ts exchange
<code> <redirect_uri>`) — nenhum retry resolve refresh_token revogado.

### O alarme existia e não chegou em ninguém

`Cron refresh-ghl-token: 0 tokens renovados` (critical) e `falha ao renovar token de empresa`
(critical, 55k ocorrências) estavam no `admin_signals` desde o primeiro minuto. Sinal
crítico que só mora numa tabela não é alarme — é registro. O que apurou o caso foi a
reclamação de um corretor, 35h depois.

Teste: `scripts/test-resolver-indisponivel.ts` (21/21).

## H94 (2026-09-21) — Review da conta da Marina Couto: a fila devolve o que não vai dar tempo

Reclamação no grupo: "a IA não está sendo ativada, não está continuando o
atendimento". Nenhuma das duas frases descrevia a causa, e as três causas reais
eram diferentes entre si.

**Funil real da semana (13→21/09):** 308 leads escreveram · 165 atendidos ·
27 agendados. ~15 reuniões perdidas, nenhuma por qualidade de conversa.

### 1. A cauda da fila (a maior, e a que ninguém via)

O claim pega **até 100 mensagens da frota inteira**, mas um turno custa ~6s
(p90 8,4s / p99 19,2s) e a lambda tem 35s. Claimávamos dezenas de grupos
sabendo que só dava pra atender uns 4 — o resto ficava preso em `processing`
até o reaper, **5 min depois**, e o ciclo se repetia. Medido: **567 mensagens
órfãs em 3 dias** e leads esperando **3 a 5 horas** numa conta cuja mediana é
0,3 min. De 08 a 14/09 não houve UMA mensagem acima de 10 min; de 16/09 em
diante, 6 a 15 por dia acima de 1h.

⚠️ **O H92 não resolveu isso, e é importante entender por quê:** o
`withDeadline` do `process-batch` só CORRE contra o relógio — rejeita a promise
e o laço lá dentro continua rodando, com as linhas presas. Teto de fora não
interrompe trabalho de dentro. O H92 deu o INSTRUMENTO (`queue_orphans_reaped`)
que permitiu medir; a correção é outra.

Agora o orçamento vai **por dentro**: antes de cada grupo o processador
pergunta se ainda cabe um turno (reserva 12s) e, se não cabe, devolve o resto
pra `pending` já elegível — 5 min viram os 10s do próximo tick. Não é claimar
menos (quebraria o FIFO entre contas), é **devolver na hora**.

⚠️ **Trava anti-livelock, aprendida na primeira hora em produção:** o primeiro
`queue_lote_devolvido` real veio com `processados: 0` — o orçamento nasceu
estourado e o lote inteiro voltou. Com 0 processados isso é um laço infinito: o
tick seguinte reclama as mesmas mensagens e devolve de novo. **Todo mecanismo
de "desistir e devolver" precisa garantir progresso mínimo** — aqui, um turno
por lote sempre.

### 2. A porta de entrada — a regra casava com o ANÚNCIO, não com o lead

A ativação exigia "carreira" ou "entender melhor" no texto do lead. Isso é o
que o anúncio do Instagram **pré-preenche** ("Olá Marina, queria entender
melhor sobre essa carreira"). Quem vinha da mesma campanha e digitava a própria
frase — "gostaria de saber mais", "acabei de receber meu work permit" — era
barrado: **135 contatos em 14 dias, ~22 leads reais**.

Afrouxar o texto seria pior: **43 dos 135 eram "Parabéns"** de amigos no
aniversário da Marina (15/09), e a regra acertava em barrar. A separação que
funciona não é o texto, é a **origem** (H74): medido contra os contatos reais,
**17 de 20 leads perdidos vieram de `Paid Social` e 35 de 35 parabéns de
`Social media`**. Folha `attribution` como 3º grupo; simulado contra os 135
contatos ANTES de aplicar — 20 leads recuperados, 0 parabéns liberados.

### 3. O parêntese que cegava o guard de data

`fixWeekdayDatePairs` (H85) exige espaço entre o dia e a data, então
**"segunda (22/09)" passava batido** — e é exatamente a forma que a Manu usa
pra oferecer slot. Três datas erradas chegaram ao lead em 9 dias, **as três
batendo com o calendário de 2025** (15/09/2025 = segunda, 18/09 = quinta,
22/09 = segunda): assinatura limpa do H68. Uma letra de regex (`\(?`).

### Vigia de conta (`/api/cron/vigia-conta`, job 21, 13:00 UTC)

Seis detectores determinísticos por conta: entrega, cauda da fila, porta de
entrada, par dia/data no texto ENTREGUE, "fechado" sem agendamento real, e
volume. **Todos foram rodados contra as conversas reais de 13→21/09 antes de
entrar** (lição do H85) — cada um reencontrou os defeitos achados na mão, e o
de data achou 2 que a leitura manual tinha perdido.

### Lições que valem fora deste caso

- **Dump truncado mente com confiança.** O PostgREST corta em 1000 linhas
  independente do `.limit()` que se peça; como a ordem é crescente, o que se
  perde é o FIM da janela. Três auditorias concluíram "a IA parou em 16/09" —
  era o dump, não a IA. **Sempre paginar, e conferir se o último evento bate
  com o relógio.**
- **A mediana esconde a cauda.** 0,3 min de mediana com 15 leads/dia esperando
  mais de 1h é uma conta que "parece saudável" em qualquer métrica de volume.
- **Erro do CRM traduzido em afirmação factual.** `resolvePipelineStage` faz
  `catch → return null` e o chamador diz *"funil/etapa não existe na location"*.
  Durante o apagão de token isso apareceu 15×, afirmando algo falso sobre o CRM
  do cliente. Mesma classe do H93 — **falha de leitura não é ausência de dado**.

### H93, dia 2 (2026-09-21) — o espelho não pode andar pra trás

O apagão voltou de manhã com OUTRA assinatura: `Token nao encontrado para
companyId` em vez de `Invalid JWT`. Não era token vencido — era a **leitura** do
projeto "GHL Token" estourando timeout. O Postgres de lá morreu de vez
(`PGRST002 Could not query the database for the schema cache`), o cron das 02:00
nem conseguiu ler a tabela pra renovar, e o cache do dia 1 — que derrubou as
leituras de **45.000/h para ~50-3.500/h** — não salvou: o projeto segue doente
com 90% menos carga. Conclusão: ele sai do caminho crítico.

**`ghl_company_tokens`** (banco principal) vira a fonte do caminho quente.
Leitura: espelho primeiro, tabela antiga só como fallback com backfill. Escrita:
**espelho primeiro** — quando o código chega no upsert o GHL JÁ rotacionou, e o
par novo só existe naquela variável.

#### O acidente que a correção causou (e o que ele ensina)

Uma sessão irmã renovou o token às 16:50Z e gravou o par novo no espelho. Às
17:27Z **o meu capturador copiou a linha da tabela antiga por cima**. O
`access_token` velho ainda era válido, então prod continuou de pé e todo teste
de fumaça deu verde — mas o `refresh_token` que veio junto já tinha sido
CONSUMIDO na rotação (uso único), e o estrago só apareceria na renovação
seguinte, 8h depois, de madrugada. Confirmado pelo `uniqueId` do refresh: o do
espelho era exatamente o que a outra sessão queimou.

⚠️ **Credencial de uso único falha em SILÊNCIO quando é sobrescrita.** A pergunta
"está funcionando?" responde verde durante toda a janela de validade do token
velho. Não use disponibilidade como prova de que uma escrita de credencial deu
certo.

#### Três camadas de guarda, e por que as duas primeiras não bastam

1. **`somenteSeMaisNovo` em `gravarTokenEspelho`** — usado só no BACKFILL. A
   escrita da rotação é incondicional de propósito: recusá-la destruiria a
   única cópia de uma credencial de uso único.
2. **O critério é o `iat` do access_token**, não o `updated_at` da linha. Os
   escritores carimbam essa coluna com semânticas DIFERENTES (uns a hora da
   execução, outros o carimbo da origem), então comparar a coluna faz par novo
   parecer velho. O `iat` é assinado pelo GHL e descreve o PAR, não a escrita.
   Sintoma de diagnóstico: `updated_at` mais VELHO que `created_at` = a linha
   veio de cópia, não de rotação.
3. **Trigger `trg_ghl_espelho_nao_regride`** (migration 20260921180000).
   As duas guardas acima moram em `src/lib/ghl/*` — e **três scripts escreviam
   direto na tabela**, incluindo um não versionado que checava só expiração
   (expiração não ORDENA: par mais velho e ainda válido passava). Guarda na
   aplicação protege quem passa pela porta; o que não passa pela porta é
   justamente o script de emergência escrito às pressas durante um apagão — é
   quando a trava mais importa que ela é mais fácil de contornar. Por isso a
   regra desceu pro banco. Token ilegível NÃO bloqueia: a trava existe pra
   impedir regressão comprovada, não pra atrapalhar escrita legítima.

#### A frase negada também vaza

A mensagem de indisponibilidade dizia *"NÃO afirme que o contato não existe"*.
A expressão está ali, ainda que negada, e o texto entra no contexto do modelo —
basta ele pescar a frase pra repetir a conclusão errada. Agora descreve só o que
se sabe (a LEITURA falhou), sem nenhuma forma de "não existe"/"não achei", em
constante exportada e coberta por assert no teste. Mesmo achado que a sessão
irmã aplicou no `resolvePipelineStage`, que mentia pro LOG dizendo que um funil
existente não existia — pior de rastrear, porque manda quem investiga procurar
erro de cadastro no CRM do cliente.

Testes: `test-espelho-token.ts` (12/12, com o cenário real dos dois carimbos
discordando do `iat`) e `test-resolver-indisponivel.ts` (29/29).

### H93, causa raiz (2026-09-22) — o `client_id` do ambiente estava obsoleto

> 🔴 **Correção (2026-12-19, H141): esta leitura estava errada.** Nenhuma chave foi regenerada. O
> app tem **várias chaves válidas ao mesmo tempo**, cada uma com o seu par ID e segredo.
> `mpaiivo9` não estava obsoleta: funciona até hoje com o segredo dela. Ao trocar só o ID para
> `m83kvp75` e manter o segredo, a produção passou a usar **ID de uma chave com segredo de outra**.
> A GHL aceitou o par trocado por 3 meses e deixou de aceitar em 18/12, e foi isso que derrubou
> tudo em 19/12. Regra que fica: trocar `GHL_CLIENT_ID` e `GHL_CLIENT_SECRET` sempre juntos,
> copiados da mesma linha da tela de chaves.

Três dias de apuração e a origem era uma linha de env. O app do Marketplace
(**N8n App**, `67cf4ed48fa066a72e313796`) teve as **chaves regeneradas** em
algum momento; o GHL troca o SUFIXO do client_id nisso, e o nosso ambiente ficou
com o antigo:

```
env (obsoleto) ... 67cf4ed48fa066a72e313796-mpaiivo9
app (atual) ...... 67cf4ed48fa066a72e313796-m83kvp75
```

O `client_secret` **não** mudou — por isso o sintoma era tão enganoso.

Isso explica a cadeia inteira: o cron diário falhava com
`invalid_request / Invalid parameter: "client_id"` desde 2026-06-11 (18
ocorrências, sempre tratadas como ruído). Enquanto o refresh de emergência ainda
passava, o token se renovava e ninguém via. Quando a rotação finalmente se
perdeu (18/09), não havia mais recuperação automática: **todo refresh estava
condenado desde o começo**.

⚠️ **O GHL valida o CÓDIGO antes das credenciais.** Isso inverte a leitura do
erro e nos custou um dia:
- `Authorization code not found` → o code é inválido/expirado, e **nada se
  aprende sobre client_id/secret**;
- `Invalid client credentials!` → o code é VÁLIDO e a credencial é que está
  errada.

Corolário útil: tentativa com credencial errada **não consome** o code — dá pra
iterar. E o teste "bogus refresh_token + secret atual", que eu usei pra
"confirmar" que o secret estava bom, **não prova nada**: a resposta
`Invalid refresh token` vem antes da checagem de credencial.

⚠️ **Ao pedir re-autorização, gere o link a partir do "Install link" da tela do
app**, não do `GHL_CLIENT_ID` do env — se o env estiver obsoleto, o link herda o
erro e o code volta impossível de trocar. Confira também o `redirect_uri`
EXATO (aqui é `https://www.google.com/`, com `www` e barra final; qualquer
variação derruba o exchange).

Diagnóstico de 1 comando: o `sourceId` dentro do JWT do access_token é o
client_id que EMITIU aquele token. Se ele não bate com `GHL_CLIENT_ID` do env, o
refresh está condenado — mesmo com tudo funcionando naquele instante.

## H98 (2026-10-07) — O Spark Leads mudou onde guarda a sessão e o loader ficou cego

**Sintoma.** O ícone da IA (liga/desliga + 👍/👎) sumiu da tela de contato. O console
mostrava `[Sparkbot] tentativa N: {userId: null, companyId: null}` e nada do módulo de
controles — ele desistia CALADO no `if (!loc || !co || !usr) return false`.

**Causa.** Os dois módulos do loader liam a identidade de três chaves do localStorage
(`refreshedToken`, `token-id`, `ghl_user_token`). O Spark Leads parou de gravar a
principal: no bundle atual (`store._eu46I7V.js`, app 1962) a ÚNICA ocorrência de
`refreshedToken` é o `remove()` do logout. A sessão foi pro estado do app (Vuex):
`state.user.user.firebaseToken`, o custom token que eles passam pro
`signInWithCustomToken`. As claims viraram camelCase (`claims.userId`).

**Por que os logs do servidor enganavam.** Em 7 dias, 48 `/ui-auth` com 200 e
**nenhum** pelo token — todos `ERR_JWS_SIGNATURE_VERIFICATION_FAILED`. Eram sessões
antigas com um `refreshedToken` velho, assinado por chave que saiu de rotação. Usuário
de location entrava pelo fallback da API; **usuário de agência não tem fallback** e
ficava de fora. "200 no endpoint" escondia "o caminho principal morreu".

**Fix.**
- `GHL_IDENTITY_SOURCE` no loader: resolvedor único (`window.__sparkGhlIdentity`),
  Vuex primeiro, localStorage depois. Os dois módulos chamam ele antes do caminho antigo.
- `normalizeClaims` + `tokenMatchesRequest` em `ghl-idtoken.ts`: aceita snake e camel;
  exige o usuário sempre e, da conta, company OU location listada no token.
- Teste: `scripts/test-ghl-identity.ts` — inclui `node --check` do script EXATAMENTE
  como é servido.

⚠️ **O loader depende de detalhe interno do Spark Leads** (nome do módulo Vuex, forma
do token). Vai quebrar de novo. Pra diagnosticar em segundos, no console da página:
- `[spark-identity] fonte=...` aparece sozinho na carga: `vuex` (formato atual),
  `localStorage:<chave>` (sessão antiga) ou `none` (quebrou — o Spark Leads mudou de novo).
- `__sparkAgentDebug().identity` mostra fonte, o que foi achado e os NOMES das chaves do token.
- Pra achar o lugar novo: baixe o manifest (`production.app-manifest.leadconnectorhq.com/latest/manifest.json`
  → `mainAppVersion`) → `static.leadconnectorhq.com/<versão>/app.js` → o chunk `store.*.js`,
  e procure `firebaseToken` / `getIdToken` / `signInWithCustomToken`.

⚠️ **Nunca imprima o valor do token** em log ou console — o resolvedor loga só nomes de chave.

## H99 (2026-10-07) — O switch da IA com a conta desligada, e o "Desligar" que não gravava

**Caso Alves Cury.** A conta foi desligada porque a IA abordou a própria equipe, e o
time queria marcar "não fale com esta pessoa" ANTES de religar. O ícone só aparecia
com agente LIGADO — e, mesmo visível, o "Desligar (ninguém atende)" tinha dois furos:

1. só pausava agentes ativos (conta desligada → `ok` sem gravar nada);
2. só atualizava conversa que já existia — **contato que nunca falou com a IA ficava
   sem pausa**. Vale pra qualquer conta: era exatamente o contato que se quer proteger
   de antemão (alguém da equipe, um cliente).

**Fix.** `contact-agents` lista agentes ligados e desligados (`accountOff`,
`agentActive`); `contact-activate` cria a linha de pausa pra quem não tinha (upsert
`ignoreDuplicates`). A linha basta: o processador pula pelo `ai_paused_at` e o gatilho
reativo nem dispara (`hasConversation`). Escolher agente DESLIGADO só registra a
escolha — não dispara automação de ativação nem re-enfileira inbound. Ícone com a conta
desligada: vermelho = "não fala com este contato quando religar", cinza = IA desligada.

⚠️ Regra que vale pra qualquer controle de "desligar": **desligar tem que funcionar
antes da primeira conversa.** Um toggle que só pausa o que já existe protege o
contato errado — o que já está falando — e deixa de fora quem se queria proteger.
Teste: `scripts/test-switch-conta-desligada.ts`.

## H100 (2026-10-07) — A regra de ativação por FUNIL nunca funcionou

**Caso Vergus Finance (Cleybart):** "regra por tag e funil não funcionaram nos testes".
São dois problemas diferentes:

- **Funil — bug nosso, desde sempre.** A busca de oportunidades do `targeting.ts` ia em
  camelCase (`contactId`/`locationId`). A API responde **422** ("property contactId should
  not exist… location_id should not be empty") e o `.catch(() => null)` transformava isso
  em "contato sem oportunidade" → `targeting_skip`. Nenhum agente da frota usava a regra:
  quem tentou, desistiu. O mesmo erro estava no checador de exclusão do H97 (exclusão por
  funil nunca excluiu ninguém). Os outros pontos que buscam oportunidade já usavam
  snake_case. Teste: `scripts/test-targeting-funil.ts` (contatos reais da Vergus).
- **Tag — não era a regra.** A tag casou. O contato de teste tinha uma mensagem de um
  humano do time no histórico ("*Victor:* teste"); quando a IA ativou, o F52 leu isso como
  "humano já está atendendo" e se pausou, engolindo os testes seguintes. **Testar a IA num
  contato onde alguém do time já escreveu dá sempre esse falso negativo.**

⚠️ **Funil + `gate_ongoing` = "responde a 1ª e morre".** O `gate_ongoing` re-avalia a regra
todo turno; quando a IA agenda e o lead sai da etapa "Novo Lead", ela para de responder no
meio da conversa (H51). Quem ativa por funil deve usar `activation_mode: trigger_once` —
a etapa vira só a porta de entrada.

## H101 (2026-10-07) — Duas IAs no mesmo contato: o gatilho reativo só olhava o próprio agente

**Caso Alves Cury, contato de teste "Spark" (`1ajBkGersnYd9OWn9Ebh`), 07/10 18:07 UTC.** A
Bruna estava respondendo um "Olá" do lead; 23s depois um `ContactUpdate` casou a regra de
campo do Bruno e o gatilho reativo abriu o Bruno no mesmo contato. Duas IAs respondendo
com 21s de diferença. A guarda anti-reabertura (`hasConversation`) perguntava só "este
agente já conversa com ele?".

**Fix** (`reactive-trigger.ts`): antes de disparar, `outroAgenteNaConversa` pergunta por
QUALQUER outro agente da location, em duas fontes: `conversation_state` (já tem dono,
ativo, pausado ou entregue a humano) e `message_queue` pendente/processando (o inbound
está no debounce, antes de virar linha de conversa — é a janela do caso). Um evento abre
no máximo UM agente, e quem abre é o mais antigo (`order created_at`, mesma lição do
MC-10). Vale pra todo tipo de evento. Todo pulo vira `reactive_trigger_skipped` com o
motivo. Teste: `scripts/test-dois-agentes.ts` (o incidente real).

## H102 (2026-10-07) — Lead que nasce na etapa do funil (OpportunityCreate)

**Caso Vergus (Cleybart).** O lead do formulário do Facebook cai direto no "Novo Lead".
Isso gera `OpportunityCreate`, nunca `OpportunityStageUpdate` — e o router só tratava o
segundo. A regra de funil só funcionava pra lead MOVIDO de etapa. Os eventos chegam: 4
`OpportunityCreate` em 26h na Vergus (um com `source: "Facebook"`).

**O risco é a importação.** Importar planilha também cria oportunidade na etapa, uma por
linha. Sem trava, cada linha vira uma mensagem da IA, pelo número do cliente. O payload
não distingue formulário de importação (`source` vem vazio na maioria). O ritmo distingue:
a Vergus tem ~4 leads novos por dia; importação chega às dezenas por minuto.

**Fix:**
- `OPPORTUNITYCREATE` entra no router → `extractOpportunityCreateEvent` (só oportunidade
  `open`: importar histórico won/lost não aborda ninguém) → mesmo matcher e mesma chave de
  dedup da movimentação, com `origem: "opportunity_create"`.
- **Disjuntor** (`reservarVagaDeLeadNovo`): 5 aberturas por location a cada 10 min. A 6ª
  arma uma pausa de 6h pra lead novo daquela conta e sobe `admin_signal`. As vagas são
  linhas em `sparkbot_dedup_locks` (PK), não contagem: 30 eventos simultâneos de uma
  importação passam só 5 (testado). Falha de banco = não aborda. Pra liberar uma conta
  pausada por tráfego real: apagar `rajada-lead-novo:<locationId>` de `sparkbot_dedup_locks`.
- Nunca abre por cima de conversa que já existe com o agente (o lead do Instagram que
  depois preenche o formulário não ganha uma 2ª apresentação).
- **Respeita o `working_hours` do agente**, como o inbound. Sem isso o lead das 23h
  recebia a abertura na hora e esperava até a manhã pela 2ª mensagem. As funções de
  expediente saíram do route do webhook pra `src/lib/queue/working-hours.ts` (cópia fiel).
  Quando a abertura é adiada e o lead escreve antes, os dois caem no mesmo grupo do
  processor; aí a mensagem real dele ganha e o turno vira resposta normal.

⚠️ **Só vale pra lead novo.** Os gatilhos que já existiam (tag, campo, movimentação de
etapa) seguem imediatos e sem disjuntor. Eles têm a mesma exposição a ação em massa
(marcar 500 contatos com a tag de ativação dispara 500 aberturas), mas mudar isso altera
fluxo que está em produção. Fica registrado aqui pra decidir à parte.

Hoje nenhum agente da frota tem regra de funil, então o deploy não muda nada até alguém
configurar uma. Teste: `TZ=UTC npx tsx scripts/test-lead-novo-create.ts` (26/26, payload
real da Vergus, expediente da Bia, disjuntor contra o banco com location falsa).

## H103 (2026-10-09) — Remarcação depois que a equipe assume a conversa

**Caso Alves Cury, ticket #434 (aprovado pelo Marcos em 08/10).** "A pessoa agendou, passou pro
humano, aí ela manda que quer remarcar ou que não vai poder aparecer: o ideal seria a IA fazer
essa remarcação. Se tiver passado pra humana, ela não volta, né?" Não voltava: pausa da equipe
engole toda mensagem do lead (`ai_paused_skip`).

**Regra:** com a equipe no controle, a IA volta SÓ se o lead pedir pra remarcar ou desmarcar a
reunião; move a reunião na agenda e avisa a equipe na hora (nota interna no contato + SparkBot
pro dono). Fora disso continua quieta, e a pausa nunca é desfeita.

- **Opt-in por agente** (`agent_configs.reschedule_after_handoff`, default false; migration
  `20261009200000`). Kill-switch: `REMARCACAO_POS_HANDOFF_DISABLED=1`. Coluna própria, não
  dentro de `handoff_policy`: o PUT de config da UI valida com zod e estripa chave desconhecida
  de JSON.
- **Só pausa da equipe** abre a exceção (`auto_pause:human_message:*` e
  `post_booking:stop_and_handoff`). Switch manual, automação, opt-out e teto de mensagens não:
  desligar tem que valer (H99).
- **Duas travas.** A barata, no gate de pausa: pedido no texto (detector em
  `queue/remarcacao-pos-handoff.ts`) ou janela aberta. A segunda, depois do fetch do CRM:
  reunião FUTURA no calendário deste agente, e nenhum humano escrevendo dentro de
  `skip_if_human_replied_within_minutes` (padrão 60). Também cobre o F52, quando a pausa nasce
  no próprio turno.
- **Janela de 24h** (`conversation_state.reschedule_window_*`): a troca leva 2 turnos e o 2º
  ("pode ser terça") não tem a palavra remarcar. Fecha ao remarcar, quando o lead desiste, quando
  a reunião some ou quando um humano volta a escrever.
- **Só move a que existe.** `book_appointment` vira `reschedule_appointment` da reunião certa;
  qualquer outra ação é descartada e nada vai pro CRM. Desmarcar sem remarcar: a IA oferece
  remarcar 1 vez e, se o lead insistir, devolve pra equipe (`handed_off` + aviso). Ela NÃO cancela
  na agenda: o texto aprovado fala em tratar a remarcação.
- **O silêncio fecha a precisão.** No turno do modo, as regras 1 e 2 do formato trocam ("pode
  ficar quieto se não for sobre a reunião") e o vazio não vira "Pode me contar mais?". O detector
  erra pra mais de propósito.

⚠️ **Três armadilhas que o modo precisa contornar, e que valem pra qualquer turno futuro numa
conversa pausada:** (1) o re-check C4 do executor suprime o envio se a conversa estiver pausada,
então ele só pode suprimir pausa NOVA; (2) o `updateConversationState` abre segmento novo e ZERA
`ai_paused_at` quando a conversa tem nota de resumo (toda conversa agendada tem): religaria a IA;
(3) o histórico entra pro modelo sem rótulo de quem é da equipe.

**Medição:** detector rodado contra as 30.020 mensagens de lead da frota: casa 329 (1,1%). Os falsos
que a primeira versão pegou ("não posso falar agora", cancelar o seguro, "não consigo entrar,
endereço inválido", lembrete citado na resposta) viraram casos negativos do teste. Testes:
`scripts/test-remarcacao-pos-handoff.ts` (106/106, sem rede) e `scripts/test-remarcacao-llm.ts`
(40/40 no Sonnet com a config real da Bruna e do Bruno: oferece 2 horários, move no escolhido,
silêncio pra preço e formato, desmarcar devolve pra equipe).

## H104 (2026-10-13) — O "Salvar" do painel do agente travava ou apagava config

**Sintoma:** "Não consegui salvar. custom_instructions: Too big: expected string to have
<=8000 characters; deactivation_rules.0.id: Invalid input: expected string, received undefined".

Simulando o "Salvar" de todos os 34 agentes reais (config do banco → `makeSeed` →
`buildConfigPayload` → zod do PUT), **7 não salvavam e 1 perdia config**:
- **Teto desalinhado.** O runtime subiu `custom_instructions` pra 16000 em 31/08 (caso Alves
  Cury), o zod do PUT ficou em 8000 e o textarea do painel em 10000. Quem passou de 8000
  (Bruna, Bruno, Jussara, Raíssa, Maria) não salvava, e acima de 10000 nem digitava.
- **Regra de desligamento sem `id`.** Criada por script/SQL, não tem id; o zod exigia → 4 agentes
  travados. O painel também edita e remove por id, então dois itens sem id viravam o "mesmo".
- **`create_opportunity` fora do enum.** O `reaction-engine` executa, o zod não aceitava →
  5 automações travavam o save. E `opportunity_name` seria estripado (o nome voltaria pro
  default "Novo lead").
- **H85 apagado no save.** O `makeSeed` reconstrói `handoff_policy` campo a campo e não
  carregava `notify_rep_on_llm_handoff` → salvar o "Pós-Atendimento Marina" desligava o aviso
  em silêncio. Mesma classe do H72/H83.

**Fix:** tetos num lugar só (`src/lib/ai/prompt-caps.ts`) lido por runtime, zod e textarea;
`id` opcional e gerado (zod `comIdGerado` + `comId` no painel) em automações, regras de
desligamento e mensagens de handoff; `create_opportunity` + `opportunity_name` no zod; H85
carregado quando existe (sem inventar o campo). A montagem do payload saiu do componente pra
`src/app/hub/agents/[agentId]/config-payload.ts` (puro, sem mudança de lógica) pra ser testável.

⚠️ **Mexeu no painel do agente, no `makeSeed` ou no `updateAgentConfigSchema`? Rode
`npx tsx scripts/test-salvar-config-agentes.ts`.** Ele faz o "Salvar" de cada agente real sem
gravar nada e acusa save bloqueado e campo que sumiria do banco. Campo novo no `agent_configs`
precisa entrar nos DOIS lugares (`makeSeed` e zod); faltar em um deles é perda silenciosa.

## H105 (2026-10-16) — A equipe assumiu e a IA não viu (ticket #445, Jussara)

**Caso Thiago (`vaGTKuibHHf4gnurDXv0`, agente `a297dadc`).** Lead antigo (importado do Kommo)
mandou a frase do anúncio em 15/10 22:48 UTC. A IA respondeu às 22:49; às 22:50 a Thamires
ligou, às 22:52 mandou a ficha e às 22:53 marcou a reunião (sexta 12pm). A IA voltou às 23:03
como se nada tivesse acontecido, respondeu por cima de "pode desconsiderar essas mensagens,
elas estão sendo mandadas pelo robô" às 00:11, e o follow-up saiu às 12:02 e 15:02 do dia
seguinte ("posso te mandar uma cotação hoje?", "ficou de segunda pra gente conversar"). A
conta já tinha pedido, mais de uma vez, que a IA só atendesse o lead do patrocinado e saísse
quando a equipe interagisse.

**Furos, todos medidos no histórico real:**
1. **Só a ÚLTIMA saída era classificada.** A reunião marcada dispara o fluxo de confirmação
   (`source: "workflow"`), que virava a última saída e escondia a ficha da Thamires. O lembrete
   do Zoom fez o mesmo com o "não sei por que o robô te mandou essa mensagem" das 13:10.
   **Fix:** `saidaQueDecide` pula automação (fluxo/campanha, merge field quebrado, mídia nossa)
   e classifica a saída de chat mais recente que sobra.
2. **O guarda de eco (≤120s depois de um envio nosso) engolia a equipe corrigindo o robô.**
   "Até amanhã" saiu 38s depois da IA e "Boa viagem!!" 79s depois; os dois passaram por eco.
   **Fix:** `pareceEcoDoEnvio` só presume eco quando não dá pra saber pelo id: com texto e com
   os `message_ids` do nosso último envio no log, id diferente é outra pessoa. Sem texto (mídia)
   ou sem ids, o guarda segue como era. Medido: 136/137 mensagens da IA no histórico da Jussara
   têm o id no log (frota: 1276/1301).
3. **A equipe responde pelo celular.** O Spark OS espelha a mensagem do aparelho no Spark Leads
   como saída `api` SEM `userId` (`postOutbound` em `spark-os/src/lib/wa/ghl.ts`). O webhook F51
   descarta toda saída `api`, então a pausa em tempo real nunca vê o celular. **Não mexido**:
   o F52 do turno e o gate do follow-up leem o histórico antes de qualquer envio e cobrem.

**Follow-up com reunião futura:** quando a IA agenda, o status `booked` cancela a sequência;
quando é a EQUIPE que marca, nada avisava. Agora o runner consulta `findExistingAppointment`
antes de gerar o toque e, se há reunião futura, cancela a sequência (`followup_skipped`,
`reason: "upcoming_appointment"`). Fail-open. Vale pra frota.

**Modo estrito (`agent_configs.skip_if_team_contacted`, opt-in, default false):** qualquer
contato da equipe no histórico visível tira a IA da conversa. Mais duro que o F52 de propósito:
vale ANTES de a IA falar (o F52 não pausa quando a IA nunca falou, pra não confundir boas-vindas
de automação com humano), não tem prazo (o F52 ignora humano com mais de 72h) e conta ligação
feita por usuário da equipe. Pausa com `auto_pause:human_message:team_contact` (o H103 e a aba
"Pausadas" já reconhecem o prefixo), cancela a sequência de follow-up (`reason: "team_contact"`)
e o pill conclui igual. **Não avisa a dona** (o aviso do F52 existe pra pausa por engano; aqui a
pausa é o combinado e quem dispara é a própria equipe). Retomada manual depois do contato da
equipe continua valendo (GU-6). Ligado só na Jussara.

**Medição antes de ligar:** replay das conversas ativas (`scripts/_replay-h105.ts`). Frota, 14
dias, 256 conversas: o F52 corrigido pausa 34 (hoje 23), +11 e nenhuma a menos; 10 das 11 são
equipe de verdade da Jussara e 1 é um lembrete com `source: app` sem usuário no agente de teste
da Marina, classe que o F52 antigo já tratava como humano. Jussara, 30 dias, 86 conversas: o
modo estrito acha contato da equipe em 73, todos conferidos à mão (áudio e vídeo do celular, a
ficha digitada, "aqui quem fala é Thamires", mensagens-modelo com erro de digitação, ligações);
nenhuma mensagem da IA classificada como equipe.

⚠️ **Mensagem da equipe pelo celular é `api` sem `userId`, a da IA é `api` COM o `userId` do
dono do contato.** Não use `source === "api"` como sinônimo de "foi a IA": o que prova que foi
a IA é o id no `execution_log`. E não classifique só a última saída: automação dispara em
cascata depois de toda ação humana (reunião marcada, etiqueta), então ela quase sempre é a
última.

Testes: `scripts/test-equipe-assumiu.ts` (47/47, linha do tempo real do Thiago com a regra
antiga lado a lado), `test-human-takeover` 44/44, `test-activity-not-human` 27/27,
`test-remarcacao-pos-handoff` 106/106, `test-lead-awareness` 36/36, `test-salvar-config-agentes`
(34 salvam limpo).

## H107 (2026-10-26): o 3º toque da Márcia era vetado pelo próprio roteiro dela (chamado #455)

**Sintoma.** Agente de Vendas da Horizon (`7c0a72b7`, location `jA6uzx6tONyTeocxw4Cj`), desde 01/09:
68 primeiros toques enviados, 43 segundos e **zero terceiros**. Em agosto saíam 55, 9 e 22 terceiros
por semana; a curva zera exatamente na semana de 31/08, a do H88. A cliente pediu em 22/10 pra
retomar "os follow-ups que ficaram para trás".

**Causa.** O follow-up da conta é `manual` com texto do admin nos 3 passos. O passo 3 ("...Ninguém
quer descobrir na hora do aperto quem paga as contas, só me diz quando podemos conversar.") tem o
token "hora", que o `isRepeatedAsk` põe na família `horario`; o passo 2 ("Vamos marcar um horário pra
eu te explicar como se proteger disso?") é da mesma família. O guarda lia o passo 3 como repetição do
passo 2, regenerava com a proibição de pedir horário e, como a regeneração voltava a falar em conversa
e horário (ou devolvia `[[NAO_ENVIAR]]`), cancelava o toque. O prompt do follow-up manda copiar o
texto do admin palavra por palavra, então isso acontecia em todo lead que chegava ao 3º toque: 36 dos
37 pulos `repeated_question` da 3ª tentativa casaram exatamente o texto do passo 2.

**Fix.** `isRepeatedAsk` ganha `textoDoAdmin` (o `custom_message` da linha de `scheduled_followups`).
Pedido do candidato que vem do texto que o admin escreveu PRA ESTE TOQUE (mesma família de dado, ou
Dice de pelo menos 0,55 com 1 token em comum) não conta como repetição: o roteiro é do admin, e o guarda
existe pra segurar o MODELO quando ele repete pergunta ignorada. Pedido que o modelo acrescenta por
conta própria segue julgado contra o histórico como antes. Sem texto do admin (modo `ai_auto`, ou
manual sem mensagem) o caminho é idêntico ao anterior; hoje só esse agente da frota tem texto do admin
nos passos.

**Medição.** Replay (`scripts/_replay-h107.ts`) dos 42 pulos reais `repeated_question` desde 31/08,
refazendo as 10 últimas mensagens que o runner leu em cada um: o literal do passo era vetado em 42 e
passa a ser vetado em 0. Teste `scripts/test-followup-repeat-guard.ts` 34/34, com 10 casos novos sobre
os textos reais, inclusive o pedido de estado acrescentado pelo modelo, que segue barrado.

**O que não é bug (medido junto).** Os outros cancelamentos da 3ª tentativa são o produto funcionando:
52 dos 79 cancelados antes da hora tiveram resposta do lead antes; os 7 `another_owner_active` da 3ª
tentativa foram conferidos no histórico do Spark Leads e são a equipe falando com o lead ("Estamos
aguardando seus dados", "te liguei para passar a cotação", áudio pelo celular).

**Fica pra depois.** A diretiva de regeneração do H88 cita "conversa rápida de ~30 min no Zoom com
especialista", que é a oferta da Alves Cury, e vale pra frota inteira.

## H108 (2026-10-26): Cadastro e agendamento pelo SparkBot (caso Ana Gusmão, #456)

**Caso.** Ana Gusmão (Vergus Finance, `lUSGtKw9OWla97QEqtrh`) pediu por áudio às 9:24 ET:
"marcar pra terça, amanhã, às cinco e meia da tarde, com o Filipe Sonoplasta". A busca voltou 3
candidatos com confiança baixa; ela respondeu com o telefone dele. Às 9:24:55 o bot chamou
`create_contact` com o telefone do 1º candidato (outra pessoa) e `assigned_to: "self"` (404).
Depois criou o contato certo, pediu confirmação duas vezes, passou o NOME do calendário como id,
mandou 30 min num calendário que só aceita 60 e, às 9:28, voltou a dar 404 no cadastro. A
reunião foi marcada pela operação (`Jx1H2Hj71shMTqTheyeg`, 27/10 17:30 a 18:30 ET).

**Causas, todas provadas com dado de produção:**
1. **404 do cadastro.** `create_contact` e `update_contact` repassavam `assigned_to` cru. O Spark
   Leads procura um usuário chamado "self" (`GET /users/self` = 404 "The user does not exist") e
   o `POST /contacts/` volta 404 "Request failed with status code 404". A/B com o corpo exato das
   9:28: "self" = 404; id real da Ana = passa da validação (cai na recusa de duplicata, a resposta
   certa); sem o campo = duplicata. Quando nome e telefone batem EXATAMENTE com um contato existente
   a recusa de duplicata vem antes e o 404 some, por isso o sinal parecia intermitente (estava
   `wontfix` como "fóssil"). 7 de 7 chamadas com "self" em 30 dias deram 404. **Fix:** os dois
   passam pelo `resolveAssignedUserId`, o mesmo do `create_appointment`.
2. **Telefone de outra pessoa.** O bloco "PESSOA EM JOGO AGORA" do H59 (`pending-subject.ts`)
   procurava o telefone também no PREVIEW do resultado da busca. Em busca de confiança baixa o
   preview traz os candidatos, que são outras pessoas, e o 1º telefone virava "o telefone de quem
   o rep apresentou". O contexto das 9:24:55 dizia "Filipe Sonoplasta (+19548189811)", número do
   outro Filipe, e o bot seguiu isso em vez do que a Ana tinha digitado. Medido: 192 de 213
   assuntos com telefone em 60 dias saíram do preview, 17 reps (um deles com uma DATA no lugar do
   telefone). **Fix:** telefone só do termo buscado; tentativa de criação recusada pelo item 3 não
   leva o telefone adiante.
3. **Defesa no próprio cadastro** (`conferirDadoDigitado`): o telefone ou e-mail que o rep
   DIGITOU vence o que já pertence a outro contato. Recusa (retryable, código
   `data_from_other_contact`) só quando valem juntas: o rep digitou telefone nas últimas falas, o
   da tool não é nenhum deles, e o da tool já é de OUTRO contato (`GET /contacts/search/duplicate`).
   Replay com o código real, 60 dias: 53 cadastros com telefone, 41 com telefone digitado, 2
   chegariam a consultar o CRM e os 2 recusariam com razão (Ana 26/10; Sam Newell 12/10, em que o
   rep compartilhou o cartão do "Sammy" e o bot usou o número do "Sam").
   ⚠️ **Decidir pelo NOME foi testado e derrubado no replay:** nas duplicatas reais o contato
   existente quase sempre é a MESMA pessoa com outro nome no CRM ("Maria" e "Maria Luz", "Tony" e
   "EZ Flooring & Remodel", "Samuel" e "Sammy"). Uma regra por nome bloquearia o caso legítimo. O
   que separa é a ORIGEM do dado.
4. **Calendário pelo nome.** `create_appointment` agora resolve nome, slug e "default" pro id
   (`resolverCalendarioId`): chave sem acento, caixa e pontuação contra nome e slug; "default" =
   padrão salvo do rep ou o único calendário utilizável. Placeholder inventado
   ("your_calendar_id") continua erro, agora com a lista de calendários e IDs. Medido: 41 de 196
   `create_appointment` em 60 dias morreram com "calendar_id inválido" (nomes como "Consulta
   Inicial" e "2 - Reuniao com Cliente", "default", slugs). A dica de id inválido deixou de mandar
   usar `search_contacts` pra calendário.
5. **Duração.** O fim da reunião passa a ser início + a duração que o calendário ACEITA
   (`durationOptions`, padrão primeiro), e o retorno traz `duration_min` e, quando ajustou,
   `duration_adjusted` + `note` pro bot avisar o rep. Calendário sem `durationOptions` fica como o
   modelo mandou. A leitura do calendário é a mesma usada na resolução de assignee (uma só).

**Não feito (pendências):** (a) pedir confirmação de novo depois do "Confirmo" (o modelo re-chamou
com `confirmed_by_rep: false`): corrigir de forma determinística mexe na trava H8 e precisa de
discussão; medido 1 caso em 60 dias. (b) Quando o horário não cabe, oferecer as opções do dia no
próprio erro (hoje a mensagem manda usar `get_free_slots`). (c) Lote (`create_appointments_batch`),
reagendamento e `get_free_slots` ainda não resolvem nome nem ajustam duração (0, 0 e 1 falha em 60
dias). (d) O `buscaVazia` do H59 trata `"tags":[]` como busca vazia: 65 buscas com confiança HIGH
viraram "não está no Spark Leads" em 60 dias. Muda quando o bloco aparece, então precisa de replay
de comportamento antes.

Teste: `scripts/test-sparkbot-contato-agenda-h108.ts` (58/58).

## H109 (2026-10-26): vigia diário da Alves Cury, por uma semana (revisar em 02/11)

O Pedro prometeu à Alves Cury, em 22/10, uma análise diária das conversas por alguns dias. O
`vigia-conta` (H94) já existia e roda pelo pg_cron (`vigia-conta-diario`, 13:00 UTC), mas sem `?loc=`
ele usa o padrão (`VIGIA_CONTAS`, que não existe em produção, então as 2 contas da Marina). Agendado
no `vercel.json`: `/api/cron/vigia-conta?loc=YuR0LCZomFzrfkDK2ezo,siRf2qA6jkuWNYZXSgay` às 14:00 UTC.

- **Auth:** a rota usa `isAuthorizedCron`, que aceita o `Authorization: Bearer <CRON_SECRET>` que a
  Vercel manda (a env existe em produção) e o header `x-vercel-cron` do pg_cron. Conferido em
  26/10 às 13:00 UTC: o cron da Vercel em `vigia-contas-mudas` (mesmo Bearer) e o `vigia-conta` do
  pg_cron responderam 200.
- **`siRf2qA6jkuWNYZXSgay`** não tem agente nem mensagem no banco do AI platform: o vigia roda e
  devolve tudo "ok". Ficou porque foi pedido assim.
- **Temporário: uma semana. Revisar em 02/11/2026** e tirar a linha do `vercel.json` se o
  acompanhamento acabar (ou mover a conta pro `VIGIA_CONTAS`, que alimenta o job do pg_cron).
- Achado "alto" ou "critico" vira sinal de admin com título estável; o retrato completo de cada dia
  fica em `execution_log` (`action_type = 'vigia_conta_diario'`, `location_id` da conta).

## H111 (2026-11-03): entrada pela automação por etiqueta e {contact.id} (Alves Cury, landing de carreira)

O lead do formulário de carreira da Alves Cury passa a receber a saudação pela automação do Spark
Leads, com o link da landing que mede o vídeo (`?cid={{contact.id}}`). O Bruno entra só na resposta do
lead e agenda só depois de 70% do vídeo (etiqueta `lp carreira - 70%`, que o endpoint de landing do OS
põe). Desenho do Pedro: "a saudação sai da automação, a pessoa responde e aí que o Bruno entra".

- **Por que não o `entry_by_automation` puro (H90):** na Márcia todo lead novo passa pela saudação. No
  Bruno não. Medido nos 30 dias até 03/11: 24 conversas, a maioria do formulário, mas também anúncio
  direto no WhatsApp ("A profissão que ninguém fala"), Messenger e um lote ligado à mão pelo campo
  "AI". Com a flag pura, a 1ª mensagem desses leads seria engolida sem ninguém saudar.
- **`agent_configs.entry_by_automation_tag`** (migration `20261103210000`): preenchida, o silêncio da
  1ª mensagem e o descarte do turno proativo valem SÓ pro contato com a etiqueta. O workflow põe a
  etiqueta antes de ligar o campo "AI". As etiquetas são lidas do contato na hora do turno
  (`entradaValeAqui` no processor), uma vez, só quando um gate ia agir. Falha de leitura = a IA atende.
  O reactive-trigger não descarta mais quando há etiqueta configurada (o evento do campo não traz
  etiqueta): enfileira e o processor decide. Auditoria: `entry_not_by_automation` no execution_log.
- **`{contact.id}` nas instruções do admin** (mesmo padrão de `{contact.name}`): a IA reenvia o link da
  landing com o id do contato. Sem id vira vazio, nunca o literal (a landing ignora cid vazio).
- **Teste (`/api/agents/test`)** passa a carregar o histórico do lead como a produção (etiquetas
  incluídas). Sem isso a regra dos 70% não tinha como ser testada no laboratório.
- Campo fora do painel de propósito, como o `entry_by_automation`: a rota de config grava só as colunas
  do formulário, então coluna que o painel não conhece não é apagada no Salvar.
- Testes: `scripts/test-entry-by-automation.ts` (18/18).

## H112 (2026-11-03): agenda travada por etiqueta (Bruno só agenda com 70% do vídeo)

Regra do Pedro para a Alves Cury: o Bruno só marca o Zoom com a Taciana depois que o lead assistiu
pelo menos 70% do vídeo da landing. A landing (endpoint do OS) põe `lp carreira - 70%`, e quem vai até o
fim ganha também `lp carreira - video completo`.

- **Por que mecânico:** no laboratório de produção (03/11), com a regra só no prompt (v6.3), o lead
  que dizia "já assisti o vídeo todo" recebia horário em 3 de 3 rodadas. O modelo acredita no lead.
- **`agent_configs.booking_tag_gate`** (`{requires_any, except_any}`, migration `20261103230000`):
  - sem etiqueta de `requires_any` nem de `except_any`, o processor tira os horários do turno, e o modelo
    não tem o que oferecer;
  - a lista `offeredSlotsIso` vai vazia, então o slot-guard do H58 recusa qualquer `book_appointment`;
  - o runtime troca os horários pelo aviso "AGENDA AINDA NÃO LIBERADA";
  - cada turno travado vira `booking_gate_blocked` no execution_log.
- **Exceção:** `interesse-seguro` (virada para cliente, que não tem a ver com o vídeo de carreira).
- **Leitura das etiquetas:** usa o mesmo GET do contato que o processor já faz, sem chamada extra. Se
  falhar, libera (fail-open, a regra continua no prompt). O laboratório (`/api/agents/test`) aplica igual.
- **Escopo:** sem config, nada muda para a frota.
- **Testes:** `scripts/test-booking-tag-gate.ts` (17/17); paridades 5/5, 10/10 e 7/7; salvar-config 36 limpos.

## H113 (2026-11-04): gatilho e 1ª mensagem do lead no mesmo lote (entrada pela automação)

Bug observado em prod 2026-11-04 01:12 UTC, no 1º lead real do fluxo da landing da Alves Cury. O formulário
do Facebook cria o contato e a mensagem automática do WhatsApp chega 2 s depois. O gatilho do campo "AI" e
essa mensagem caíram no MESMO lote (debounce de 15 s), e o descarte do turno proativo (H90) engoliu o lote
inteiro. Com isso a entrada não foi registrada (`entry_suppressed_at`) e os follow-ups da entrada (H110)
não nasceram. O lead ainda seria atendido na resposta (já havia inbound anterior na fila e o campo casa),
mas quem não respondesse à saudação ficava sem toque. No teste de ponta a ponta o problema não aparecia,
porque as duas coisas chegaram com 18 s de diferença, em lotes separados.

- **Regra** (`loteTemMensagemDoLead`): se o lote do gatilho também traz mensagem do lead (texto que não
  é o corpo sintético, áudio ou anexo), o gatilho sai e o lote segue como a 1ª mensagem do lead.
- **Resultado:** o lote passa pelo bloco da entrada pela automação, que silencia, registra a entrada e
  abre os follow-ups. É o mesmo princípio do H102: o gatilho não pode engolir o que o lead disse.
- **Auditoria:** `proactive_dropped_entry_by_automation` com `lote_com_mensagem_do_lead: true`.
- **Testes:** `test-entry-by-automation` 23/23.

## H114 (2026-11-04): o gatilho espera a 1ª mensagem do lead (Alves Cury: Ronaldo, Izolismaria, Sergio, Âna)

Bug observado em prod 03-04/11. O formulário do Facebook liga o campo "AI" e, 6 a 25 s depois, chega a
mensagem do formulário. Como o gatilho entrava na fila com `process_after = agora`, rodava em uns 5 s e a
mensagem do formulário virava OUTRO turno. O lead recebia a mesma pergunta duas vezes no mesmo minuto
(Ronaldo, Izolismaria). A 1ª resposta saía pelo canal padrão SMS, que na Alves Cury é o provedor custom
que espelha no WhatsApp, daí o par `CUSTOM_SMS` + `WHATSAPP` no CRM. E abria sem saber o tema do lead: lead
de aposentadoria ouviu "proteção financeira" (Âna, Sergio). Quando os dois caíam no MESMO lote, o F27.D
trocava o corpo pela instrução proativa e engolia a mensagem do lead (só o H102 e o H113 tratavam isso).

- **Espera:** `GATILHO_ESPERA_MS = 45 s` em todo gatilho reativo. Se o lead escreve na espera, o debounce
  do webhook puxa as duas linhas para o mesmo lote. Inbound que já estava na fila é alinhado com o gatilho.
- **Lote misto vira turno normal:** para agente sem entrada pela automação, `trigger_merged_with_lead_message`.
  Com entrada pela automação, segue o H113.
- **Canal e conversa do lead:** `agruparMensagensDaFila` pega a conversa e o canal da mensagem real do lead.
- **Formulário no contexto:** `lead-form.ts` monta o nome do formulário, a campanha e as respostas (campos
  cujo nome é a pergunta), e o histórico do lead mostra isso mesmo quando ele nunca escreveu.
- **Testes:** `test-h114-h115-alves`.

## H115 (2026-11-04): horário oferecido conferido com a agenda e fuso do lead (Alves Cury: Izolismaria)

Bug observado em prod 03/11 20:38 ET.
- A IA quis oferecer "quarta 04/11 3 PM" e "quinta 05/11 8 PM", os dois livres, mas escreveu as datas com
  um dia a mais.
- O `outbound_day_guard` conserta o NOME do dia pela DATA, e a mensagem saiu como "quinta 05/11 3 PM" e
  "sexta 06/11 8 PM", que não existiam.
- A lead disse "sexta 2 PM DE AUSTIN" (central) e a IA agendou 2 PM ET. As instruções mandavam "nunca
  converta, diga horário do leste", e o slot-guard deixou passar porque 14:00 ET também estava livre.
- O dono: "o fuso o robô não arruma, né?".

**Oferta** (`slot-offer-guard.ts` + `agenda-guard.ts`): cada "dia + hora" em frase de oferta ou
confirmação tem que existir na agenda do turno.
- Data errada com o dia da semana certo: corrige a DATA.
- Horário inventado: refaz 1x com a lista. Se insistir, a bolha vira a oferta determinística, ou a frase
  sai quando o turno não tem horário (agenda travada).
- Negação ("não está disponível") não conta.

**Fuso** (`lead-timezone.ts`):
- O fuso do lead vem do estado (entende "Texas (Austin)", "Flórida", siglas e cidades) ou do que ele
  citou no turno. Só com `timezone_config.auto_detect_from_state`.
- A lista sai com o horário dele entre parênteses ("2:00 PM ET (1:00 PM CT)"), e o runtime ganha a seção
  FUSO DO LEAD.
- O agendamento é conferido: hora que bate com o número do lead lido no fuso da LISTA e não no DELE refaz
  1x. Se insistir, NÃO agenda e pergunta confirmando os dois fusos.
- O recap aceita "2 da tarde no seu horário (3 PM ET)".

**Modelo:** `claudeAceitaTemperatura`. Sonnet 5, 5.5, Opus 4.7+ e Fable recusam `temperature`, e todo
turno de agente em claude-sonnet-5 caía no Haiku (Raquel e Sofia). O log `ai_processing` passa a gravar o
modelo que DE FATO respondeu (`model_used`).

**Laboratório:** `/api/agents/test` com as mesmas guardas e o mesmo filtro de expediente (paridade).

**Testes:** `test-slot-offer-guard` e `test-h114-h115-alves`.

## H116 (2026-11-04): reuniões no contexto e gatilho em contato com história (Alves Cury: Ricardo, lote de 02/11)

A ativação em lote de 02/11 (campo AI trocado para "Venda" em leads que a equipe já tinha aberto) fez a IA
abordar como 1º contato quem já conversava com a equipe:
- reperguntou estado já respondido (Jorginho, Selis e Walter);
- se reapresentou (Silvio);
- perguntou ao Ricardo "conseguiu participar?" 4 h ANTES do Zoom dele.

A IA não recebia as reuniões do contato.

- **Histórico:** `loadLeadHistory` lê `/contacts/{id}/appointments`. O prompt mostra cada reunião com dia
  e hora no fuso da conta e "FUTURA, daqui a N horas" ou "PASSADA, há N horas", calculados pelo código.
- **Gatilho com reunião futura (até 21 dias):** o turno proativo é descartado
  (`proactive_skipped_future_appointment`).
- **Gatilho em contato com conversa anterior:** o turno vira RETOMADA. Não se apresenta, não repergunta e
  continua da última mensagem.
- **Testes:** `test-h116-reunioes`.

## H117 (2026-11-04): pausa falsa por espelho e por eco da própria IA (Alves Cury: Ma, Antonio, Adriel)

- **Espelho:** na Alves Cury o canal "SMS" é um provedor custom que entrega pelo WhatsApp e registra uma
  cópia (WHATSAPP, source "app", sem user) com o mesmo texto.
  - Quando o original é a confirmação automática do CRM, a cópia passava por "a equipe escreveu", e a IA
    se pausava logo depois de agendar (Ma, Antonio).
  - Regra: saída com o mesmo texto de uma saída de automação ou da API até 3 min antes é espelho
    (`ehEspelhoDeEnvio`). Vale no F52 e no modo estrito.
- **Eco com turno em andamento:** a resposta da IA pelo WhatsApp volta no webhook como "app + dono do
  lead" antes de o `send_message` ser gravado.
  - Com turno da IA em andamento para o contato (`message_queue` em processing), o F51 não pausa.
  - Era a pausa do Adriel, que ficou 12 h sem resposta.
- **Testes:** `test-h117-espelho`. Também passaram `test-human-takeover` 44/44, `test-equipe-assumiu` 47/47
  e `test-activity-not-human` 27/27.

## H118 (2026-11-04): lead escreveu durante o turno; link repetido (Alves Cury: Antonio, Bruno/vídeo)

- **Turno desiste uma vez:** se chega inbound novo enquanto o turno pensa, o turno não executa nem envia.
  - As mensagens dele voltam para a fila no horário da nova (`turn_superseded`) e o próximo turno
    responde tudo junto.
  - Não desiste 2 vezes em 3 min.
  - Antes, o Antonio recebeu 4 turnos e 7 balões em 77 s, com duas ofertas diferentes.
- **Link repetido:** link que a IA mandou em uma das 2 últimas respostas sai, a frase inteira com ele,
  salvo se o lead pediu o link de novo (`link_repeat_removed`).
- **Testes:** `test-h118-link`.

**Laboratório (`/api/agents/test`):** `config_override` de texto (instruções, exemplos, saudação). Vale só
na chamada, nunca é persistido, e só para o laboratório da conta ou admin. Serve para testar instrução
nova antes de gravar.

## H119 (2026-11-04): eco no começo, teto de bolhas por agente e apresentação no "é robô?" (Alves Cury)

Achados da bateria de laboratório e da revisão adversarial (NAT-20, NAT-08, NEG-15).

- **Eco:** "Florida, perfeito!" saiu em 14 de 14 conversas, e o próprio prompt ensinava com "Orlando,
  ótimo!". `tirarEcoDoInicio` tira o prefixo "<palavra do lead>, <interjeição>" da 1ª bolha quando a
  mensagem do lead é curta (até 4 palavras). Reação com conteúdo fica. Auditoria: `echo_removed`.
- **Teto de bolhas por agente:** `personality.max_bubbles` (jsonb, sem migração). O excedente é fundido
  na última bolha (H52, sem perda). Na Alves Cury o teto é 2, regra do dono. O divisor sozinho criava a
  3ª bolha.
- **"É robô?":** o sanitizador cortava a reapresentação em todo turno depois do 1º, e a resposta certa
  ("aqui é a Bruna, do time da Alves Cury, pode ficar tranquila") virava "Alves Cury, pode ficar
  tranquilo". Quando o lead pergunta se é robô ou quem está falando (`leadPerguntouIdentidade`), a
  apresentação não é cortada.
- **Testes:** `test-h119-eco` 10/10 e `test-message-splitter` 28/28.

## H120 (2026-11-04): meta-linguagem fora do texto do lead (Alves Cury, laboratório)

"O sistema ainda não registrou a visualização do vídeo" saiu no laboratório e "o sistema não registrou"
já tinha saído em produção. O próprio texto de runtime da agenda travada (H112) dizia "a agenda só abre
quando o sistema registra", e o modelo copiava.

- **Runtime:** o texto foi reescrito sem "sistema" nem "registro", com o exemplo do que dizer.
- **Trava:** `tirarMetaLinguagem` tira a FRASE que fala da engrenagem ("o sistema... registrou",
  "não registrou", "do meu lado", "etiqueta", "tag"). Os padrões são estreitos: "registrada como
  auxiliar" e "sistema de saúde" ficam. Auditoria: `meta_language_removed`.
- **Testes:** `test-h120-meta` 6/6 e `test-booking-tag-gate` 17/17.

## H121 (2026-11-04): "tarde ou noite" no relógio do lead (laboratório, lead da Califórnia)

A preferência do agente (`preferred_time_slot = afternoon_evening`) era seguida no fuso da LISTA (ET). Para
lead do Pacífico, "2 PM ET" é 11 da manhã. Agora a guarda de agenda olha os horários válidos oferecidos
(`validas` do slot-offer-guard) no fuso do lead. Se o lead não pediu manhã e o turno não agenda, oferta de
manhã no horário dele faz o turno ser refeito 1x pedindo tarde ou noite no horário DELE. Testes:
`test-h114-h115-alves` 39/39.

## H122 (2026-11-04): nota interna fora do chat e guarda do follow-up enxergando tudo (Alves Cury, SIS-15/SIS-21)

- **Nota interna (TYPE_INTERNAL_COMMENT) não é mensagem de chat.** Entrava no histórico como fala da IA e
  contava como "humano escreveu": o `stale_human_outbound_ignored` da Izolismaria apontava para a nota "não
  tem interesse, clicou por engano".
- **A guarda de repetição do follow-up enxerga as falas inteiras.** Uma resposta de 2 bolhas chega como
  "AGENTE: bolha1\n\nbolha2", e só a 1ª linha contava. A pergunta ignorada da 2ª bolha ("você está em qual
  estado?") era repetida no toque (Âna).
- **Toque de follow-up com dia e hora específicos é refeito.** O roteiro proíbe, e a guarda não pegava
  oferta sem a palavra "horário" (Lorena).
- **Testes:**
  - `test-h122-followup` 7/7.
  - `test-followup-repeat-guard` 34/34.
  - Também passaram `test-human-takeover`, `test-equipe-assumiu`, `test-activity-not-human` e
    `test-lead-awareness`.

## H123 (2026-11-04): follow-up no relógio do lead, SMS depois da janela e Messenger com canal próprio (Alves Cury, SIS-16/17/18)

- **Janela de envio do follow-up no fuso do lead.** O fuso sai do estado em `conversation_state.collected_data`
  (`fusoDoEstado`). A Simone, da Califórnia, recebeu um toque às 5 da manhã porque o adiamento noturno usava
  o fuso da conta.
- **`follow_up_config.fallback_sms_after_window` (opt-in, preservado no Salvar).** Com a janela de 24 h do
  WhatsApp fechada, o toque sai pelo SMS da conta em vez de cancelar a sequência. Na Alves Cury o SMS é um
  provedor que entrega no WhatsApp sem a janela. O cancelamento da janela agora vai para o `execution_log`
  (`followup_skipped`, `janela_24h_fechada`); antes ficava só no console.
- **Messenger do Facebook = canal "Facebook" (reply `FB`), não mais "Instagram".** A resposta ao Romi falhava
  com "Contact has no Instagram id". `canalHabilitado` mantém o Messenger atendido por quem tem Instagram
  habilitado. A janela de 24 h vale para o Messenger.
- **Testes:**
  - `test-channel-map` 20/20.
  - `test-salvar-config-agentes`: 36 agentes, nenhum perde config.
  - Também passaram `test-h114-h115-alves`, `test-h122-followup` e `test-followup-repeat-guard`.

## H124 (2026-11-24): evento "sem resposta aos follow-ups" para nutrir sem atingir quem pediu para parar (Márcia, Five Star Ricos)

- **O caso.** A Márcia quer que quem chega e não responde receba o vídeo novo de depoimento.
  - O vídeo mora no workflow do GHL "Follow-up Prospects (Português)", que começa quando o lead entra na
    etapa "Follow-up" do funil "1- Prospects" e manda 3 vídeos 1, 5 e 10 dias depois.
  - Medido: os 6 leads movidos à mão em 20/10 receberam nesses dias e horários.
  - Ninguém movia o lead para essa etapa, então o vídeo novo (trocado em 19/11) nunca saiu.
  - O follow-up da IA (1 h, 24 h e 3 dias) é só texto.
- **Por que um evento novo e não "disqualified".** O evento "disqualified" também dispara quando o turno da
  IA fecha com esse status ("não quero" duas vezes, "para de mandar"), porque o queue-processor dispara a
  automação cujo evento é igual ao status final. Mover para a etapa do vídeo nesse evento nutriria justamente
  quem pediu para parar.
  - `no_reply_after_followups` só sai do `disqualifyAfterFinalFollowUp`, no toque terminal sem resposta.
  - O status do turno nunca tem esse valor.
  - O "disqualified" continua disparando ali também (compatível).
- **`follow_up_config.disqualify_after_final` entrou no zod e no `makeSeed`.** Estava só no tipo e no runner;
  o primeiro Salvar do painel apagava a chave em silêncio, como foi com `start_on_entry` (H110).
- **Painel:** o evento aparece como "Sem resposta aos follow-ups" nas automações.
- **Trava de etapa de origem (`only_from_stage_ids`, PR seguinte).** Vale para `move_pipeline` e
  `create_opportunity`.
  - A automação só mexe na oportunidade que está numa das etapas listadas do funil alvo.
  - Sem oportunidade, o `create_opportunity` cria.
  - Oportunidade de outro funil não é puxada.
  - Sem a lista, nada muda.
  - Motivo: 1 dos 43 leads que receberam o 3º toque estava em "Qualified" e voltaria para "Follow-up".
  - `findContactOpportunity` devolve a etapa atual; o `findContactOpportunityId` virou um atalho dele.
- **Testes:**
  - `test-h124-sem-resposta` 19/19, com 7 casos da trava.
  - `test-salvar-config-agentes`: 38 agentes, nenhum perde config.
  - `test-h122-followup` 7/7.

## H125 (2026-11-24): a etiqueta que chega depois da 1ª mensagem abre a entrada (Márcia, Five Star Ricos)

- **A corrida.**
  - O lead manda a mensagem do anúncio e a IA espera o debounce (20 s).
  - O targeting é avaliado antes de o workflow pôr a etiqueta de ativação ("ai qualification active"): `targeting_skip`.
  - A etiqueta chega segundos ou minutos depois, e o turno dela era descartado (H90, quem abre é o workflow).
  - A entrada nunca era registrada, e os follow-ups da entrada (H110) não nasciam para quem não respondia à
    boas-vindas.
  - Medido em 30 dias: 27 de 31 leads de anúncio pulados ficaram sem resposta da IA e sem follow-up (21 a
    equipe pegou à mão, 6 ninguém).
- **O conserto.** No descarte do turno da etiqueta, a entrada é registrada (`entry_suppressed_at`) e os
  follow-ups abrem, sem a IA falar. Só vale quando:
  - a entrada ainda não passou pelo gate;
  - o agente tem `start_on_entry` (`etiquetaAbreEntrada`).
  - Sem o opt-in, nada muda.
  - O registro virou `registrarEntradaSilenciada(via)`, usado pelos dois caminhos; o da 1ª mensagem ficou igual.
- **Na Márcia.** `entry_by_automation_tag = "ai qualification active"`, para o evento da etiqueta entrar na
  fila (H111) em vez de ser descartado no reactive-trigger.
  - A regra de ativação "mensagem contém 'Veio de anúncio (instagram)'" virou a etiqueta `anuncio`, que o
    motor do WhatsApp põe em 100% dos leads de anúncio, com a exclusão `divulgação matheus`.
  - A folha `message` só vale no 1º contato. Na entrada pela automação, o turno da IA é a resposta do lead à
    boas-vindas, que nunca tem a frase do anúncio. E os leads do Facebook chegam com "(facebook)".
- **Testes:**
  - `test-h125-entrada-etiqueta` 6/6;
  - `test-entry-by-automation` 23/23;
  - `test-h124-sem-resposta` 19/19;
  - `test-h122-followup` 7/7;
  - `test-salvar-config-agentes`: 38 agentes limpos.

## H126 (2026-11-24): mensagem de automação entra no log como envio nosso, e o link da mídia vale 7 dias (Márcia)

- **O caso.** A Márcia quer que o vídeo novo de depoimento (Natal) saia para quem não respondeu aos 3
  follow-ups. Isso passa pela automação "Sem resposta aos follow-ups" com `send_media`, que nunca tinha sido
  usada em produção. Tinha dois furos:
  - **`send_media` e `send_text_fixed` não gravavam `send_message` com `message_ids`.** O WhatsApp custom
    devolve o eco carimbado "app + dono do lead" (H117). Sem o registro, o anti-eco (F52/H56) não reconhece a
    mensagem como nossa, e a IA se pausa achando que um humano assumiu. É o mesmo furo do ultra-review de
    03/08 nos envios de erro de agendamento.
  - **O link assinado da mídia valia 10 min.** O motor do WhatsApp baixa o arquivo na hora do envio, e com
    fila o link vencia antes. Agora vale 7 dias (`MEDIA_URL_TTL_SECONDS`).
- **Registro:** `registrarEnvioDaAutomacao`, mesmo shape do envio da IA e do follow-up, com
  `source: "automation"`.
- **Testes:**
  - `test-h126-midia-automacao` 8/8;
  - `test-h124-sem-resposta` 19/19;
  - `test-h125-entrada-etiqueta` 6/6;
  - `test-entry-by-automation` 23/23;
  - `test-salvar-config-agentes`: 38 limpos.

## H127 (2026-11-25): data por extenso no texto do lead (Alves Cury, chamado 492)

- **O caso (06/11).** "Coloca o mês primeiro e o dia depois, porque aqui é ao contrário." O lead nos EUA lê
  "terça, 10/11" como 11 de outubro. Com barra, DD/MM e MM/DD são a mesma coisa sempre que os dois números
  vão até 12.
- **Decisão: por extenso, escrito pelo código.** "terça, 10 de novembro" não tem como ser lido errado, e não
  depende de escolher entre os dois formatos. `datas-lead.ts` troca a barra na saída (turno, follow-up e
  laboratório). As instruções de cada agente podem continuar pedindo DD/MM.
- **Os leitores entendem os dois formatos**, porque o modelo copia a própria fala do histórico: dia relativo,
  par dia/data (`corrigirDiaPelaData`), confirmação do agendamento e conferência da oferta.
- **Fica como está:** data com ano (nascimento, que o lead pode ter digitado em MM/DD), fração, "24/7", hora
  ("às 7/8"), link e texto em inglês. Em espanhol o mês sai em espanhol. O SparkBot não muda: o
  `fixWeekdayDatePairs` continua igual.
- **Sem auditoria a cada troca.** Formatar a data muda o texto (`changed`) sem virar nota. O
  `outbound_day_guard` continua só para correção.
- **Medido:** 3.536 envios reais com data desde 01/08. 3.552 de 3.596 bolhas com barra passam a extenso; as
  44 que ficam são nascimentos ou data já passada. Contra a guarda anterior, 8.508 bolhas iguais a menos do
  formato e 11 diferentes, 10 delas data em MM/DD que a guarda antiga lia como DD/MM.
- **Testes:** `test-h127-data-por-extenso` 50/50. 13 expectativas de formato em `test-lead-day-guard`,
  `test-slot-offer-guard` e `test-h114-h115-alves` passaram de DD/MM para extenso.

## H128 (2026-11-25): dia em que o lead disse que está fora não é oferecido (Alves Cury, chamado 492)

- **O caso (06/11).** "Esses dias não estarei disponíveis, irei viajar na segunda à noite e retorno no
  sábado." A IA ofereceu terça 10 e quinta 12 ("algum desses funciona depois que você voltar?"). A guarda de
  oferta só pergunta se o horário existe na agenda.
- **Onde:** na entrada, como o expediente do H58. `ausencia-lead.ts` (puro) lê as falas do lead com a data de
  cada uma, e os horários do período saem da lista antes de o modelo ver. A mesma lista alimenta a conferência
  da oferta e o slot-guard, então oferecer ou agendar dentro da ausência deixa de ser possível.
- **O que lê:** ida e volta ("viajo segunda e volto sábado"), até, depois de, a partir de, "só volto",
  "só consigo quinta", "essa semana não", dia ou turno recusado, e "esses dias não" (os que acabamos de
  oferecer). Pede data ou período. "Estou viajando" sem data só vira aviso no runtime.
- **O que não é ausência:** condicional ("se não for quarta, só semana que vem": a quarta fica), a exceção da
  recusa ("essa semana não, só na quarta"), pergunta sobre a nossa agenda ("só terça e quinta, né?"), recusa só
  da hora, viagem de outra pessoa. "Essa semana estou ocupada" e "tenho compromisso na quinta" também ficam de
  fora: em 20 mensagens reais assim, a IA só ofereceu dentro do período em 1.
- **O que devolve:** dia que o lead cita como possível, aceite de um dia oferecido depois, viagem cancelada,
  "já voltei". O dia da volta ainda é de viagem.
- **A janela cresce.** Com menos de 2 dias sobrando, uma 2ª busca de horários começa na volta do lead (até 60
  dias). Com a janela fixa de 7 dias a IA não teria o que oferecer.
- **Falha = segue como antes.** Auditoria: `lead_absence` (período, regra, trecho, horários retirados).
- **Achado junto: a correção de data do H115 desfazia a vontade do lead.** Caso real de 21/11 (Jussara): a
  lead disse "segunda 30th" e "essa semana não posso"; o modelo ofereceu "segunda, 30/11" (par certo, fora da
  janela) e a guarda "corrigiu" para 23/11, a semana recusada. As 4 notas de correção em produção até hoje
  eram essa lead. Agora só corrige quando a data não cai no dia dito.
- **Medido:** 139 de 32.719 mensagens de lead têm ausência com data, conferidas uma a uma. Nas conversas com
  ausência, 16 mensagens da IA em 13 conversas ofereceram dia dentro dela. Nos 1.055 agendamentos reais desde
  20/07, 1 seria barrado, com razão: o lead disse "só no sábado" e "esse horário tô no trabalho", a IA insistiu
  e agendou na terça com um "Ok".
- **O custo, medido:** 2 desses 1.055 nasceram de um dia que a guarda não ofereceria (Marina, agenda de poucos
  dias): lead de férias no Brasil que topou a reunião online e um "só na quarta" que cedeu depois. Com a guarda
  a oferta começa na volta; o dia entra de novo se o lead citar.
- **Testes:** `test-h128-ausencia` 172/172.

## H129 (2026-11-25): reunião marcada só se move quando o lead escolheu (Alves Cury, chamado 527)

- **O caso (19/11, 11:20 ET).** Com reunião às 17h: "infelizmente não poderei participar do nosso encontro,
  obrigado e desculpe". A IA chamou `reschedule_appointment` para sexta 14h e disse "Fechado".
- **Causa.** A instrução de reagendamento mandava usar a action "se o lead pedir para mudar horário", e os
  guardas só perguntavam se o horário existe. Nenhum perguntava quem escolheu.
- **Regra.** Se a ação (`book` ou `reschedule`) mudaria uma reunião FUTURA, o horário novo tem que ter saído do
  lead (`escolha-de-horario.ts`): hora dita fora de frase de recusa e no dia certo, aceite de uma oferta nossa,
  o dia que só tem aquele horário, "no mesmo horário", ou resposta citando a oferta. Sem isso a ação sai.
- **O texto.** Se já pergunta ou só cita a reunião que existe, fica (em 9 dos 14 casos reais o texto estava
  certo e só a ação errava). Se afirma a mudança, refaz 1 vez; se insistir, a afirmação vira pergunta.
- **Por que não o detector de "não vou" (H103).** Das 10 falas reais de quem não ia e teve a reunião movida, ele
  pega 7 ("não terei como parar", "tenho um compromisso às 5" e "pode me ligar amanhã ou sábado" escapam). A
  escolha é um fato do texto e tem bem menos formas.
- **Não passa por aqui:** primeiro agendamento, repetição do mesmo horário (offset errado incluso), turno
  proativo. A reunião vem do histórico do lead; o CRM só é consultado se o histórico não basta. CRM fora do ar
  = comportamento de antes.
- **Medido:** 53 mudanças reais de reunião (26/06 a 25/11). As 34 que o lead escolheu passam. Das 19 barradas,
  14 eram a IA mudando sozinha e 5 custariam uma pergunta a mais. A leitura da escolha reconhece 324 dos 333
  primeiros agendamentos da Márcia.
- **Auditoria:** `agenda_guard.movimento_retirado` (reunião e o que o modelo tentou).
- **Testes:** `test-h129-mover-reuniao` 92/92.

## H130 (2026-11-25): conversão de fuso da oferta conferida pelo código (Alves Cury, chamado 548)

- **O caso (23/11).** Lead de Utah: "às 9h30 da manhã ou às 2 da tarde no seu horário (10:30 AM ET ou 3 PM
  ET)". 1 h de diferença em vez de 2. A confirmação, conferida com o slot (H115), saiu certa.
- **Causa.** Texto livre. A guarda de oferta só olha frase com dia e hora juntos (aqui o dia estava na frase
  anterior), e as duas leituras existiam na agenda. O log não guardava o fuso usado; agora o `ai_processing`
  grava `fuso_lead`.
- **Regra (`conversao-fuso-guard.ts`).** Cada par "X no seu horário (Y ET)" é conferido com a diferença real do
  DIA da reunião. Não bateu: vale a hora da conta (a da lista, a que é agendada) e a do lead é recalculada, sem
  refazer o turno. Só se a da conta não existe na agenda e a do lead existe é que a da conta muda.
- **Na dúvida não se afirma.** Sem fuso do lead, ou com o cadastro dizendo um estado e o lead citando outro,
  fica só a hora da conta com o nome do fuso.
- **"CT" do lead é Connecticut.** `detectarFusoNoTexto` lia "Moramos em CT" como fuso central, e o lead de
  Connecticut recebia "8:00 AM no seu horário (9:00 AM ET)" (16 e 17/11, Márcia). Nas 93 mensagens de lead com
  sigla, todo "CT" solto é o estado; fuso vem colado na hora ("5pm PT"). `fusoNaFalaDoLead` só lê sigla assim.
- **Medido:** de 04 a 25/11, 17 mensagens com as duas horas, 5 com a conta errada (Utah 2, Havaí 1, Connecticut
  2). Todas corrigidas; as certas não mudam.
- **Testes:** `test-h130-conversao-fuso` 71/71.

## H131 (2026-11-30): releitura de mensagem antiga não dispara a IA (Alves Cury, Diego)

- **O caso (20/11 10:51 ET).** A Taciana abriu a conversa do Diego para ligar. O CRM reenviou o InboundMessage
  do formulário de 15/11 com `status: "read"`, e a Bruna respondeu 5 dias depois, no meio da ligação. O dono:
  "o robô tava desligado; fui ligar pro cliente e o robô disparou as msgs".
- **Medido** em `inbound_webhook_samples` (16 a 27/11, frota): 965 reenvios "read", 609 com mais de 10 min (até
  911 h). Todo "delivered" chegou com menos de 2 min. O dedup por `ghl_message_id` só segura se a original já
  entrou na fila; no Diego não tinha entrado (a IA não atendia o contato em 15/11).
- **Na Alves Cury, novembro:** 11 entradas da fila eram mensagem de 30 a 221 h antes, em 7 contatos. Viraram 3
  respostas da IA a leads (17/11, Diego em 20/11, 24/11 às 20h31 ET) e abriram a sequência de follow-up em 2
  contatos antigos (H125).
- **O conserto** (`releitura-webhook.ts`): inbound "read" com mais de 30 min entre `dateAdded` e o webhook não
  entra na fila (`stale_read_replay`). Entrega atrasada de verdade chega "delivered" e segue. O corte é folgado:
  "read" de 2 a 10 min pode ser a única cópia de uma mensagem cujo "delivered" se perdeu.
- **Testes:** `test-h131-h134-alves`.

## H132 (2026-11-30): a equipe conversando com o lead conta como humano mesmo onde a IA nunca falou (Alves Cury, Maicon)

- **O caso (20/11, 09:28 a 09:35 ET).** A equipe conversava com o Maicon pelo app do Instagram (saídas "app"
  sem user). Ele mandou a data de nascimento e a Bruna entrou no meio oferecendo Zoom. A regra "IA nunca falou
  → saída sem user é automação" (Marcela Lana, boas-vindas do anúncio) leu a equipe como automação.
- **O conserto** (`dialogoDaEquipe`): com a IA sem ter falado, 2 ou mais respostas a mensagens do lead nas
  últimas 24 h (saída de chat que não é automação, espelho nem envio nosso, 15 s ou mais depois de uma entrada,
  fonte diferente de "api") é a equipe conduzindo: o F52 pausa. Robô de "espera a resposta" responde em
  segundos e integração de terceiro sai como "api"; nenhum dos dois conta. A boas-vindas do anúncio (1 resposta, mesmo em várias bolhas) segue sem pausar.
  Paridade na pílula (`contact-controls`).
- **Nota do mesmo dia:** no Maicon e no Diego, a pílula estava em "Vendas" (Bruna) desde 16/11, escolhida à
  mão; o "Desligado" não tinha sido marcado. O ícone vermelho que o dono viu às 09h36 era o "humano conduzindo"
  da pílula, depois da resposta da IA.
- **Testes:** `test-h131-h134-alves`, `test-human-takeover`, `test-equipe-assumiu`.

## H133 (2026-11-30): o follow-up espera o horário que o lead disse que fica livre (Alves Cury, Vivi)

- **O caso (19/11 10:19 ET).** "Eu saio daqui umas 9 da noite". O Bruno respondeu "quando você sair, assiste o
  vídeo", e o toque de 2 h saiu às 12h19 perguntando "assistiu o vídeo?"; o de 24 h repetiu o convite.
- **O conserto** (`horario-do-lead.ts` + `scheduleFollowUps({ naoAntesDe })`): hora dita com pista de
  disponibilidade ("saio", "chego", "depois das", "só consigo", "assisto", "vejo") ou "à noite" (19h), hoje, no
  fuso do lead e ainda no futuro, empurra a sequência inteira para o 1º toque sair 1 h depois. Duração ("daqui a 2
  horas") e fala sobre amanhã não contam. Se o lead escrever de novo e a IA responder, a sequência é refeita do
  zero (como sempre). A janela noturna
  (H123) leva para a manhã seguinte, quando a pergunta "conseguiu assistir?" já faz sentido.
- **Testes:** `test-h131-h134-alves`.

## H134 (2026-11-30): data mês/dia e "hoje"/"amanhã" por agente (Alves Cury, chamado #492)

- **O pedido (06/11).** "Colocar hoje às 2pm" no lugar de "sexta 06/11", e "coloca o mês primeiro e o dia
  depois, porque aqui é ao contrário". O H127 escreve a data por extenso para a frota; o Pedro pediu o formato
  dos EUA para a Alves Cury (respostas 1 e 2 do PR #38).
- **O conserto** (`data-americana.ts`, opt-in `personality.date_format = "us"`, no zod e no `makeSeed`, sem
  migração): o extenso vira mês/dia ("sexta, 11/06") e a data de hoje e de amanhã vira "hoje, 11/06" e
  "amanhã, 11/07", calculadas no fuso do lead e só quando o dia da semana dito bate. É a última troca antes de
  enviar (turno, follow-up, laboratório e prévia de follow-up), então o log do envio é o texto que saiu. O
  runtime avisa o modelo que o histórico mostra mês/dia. Auditoria: `date_format_us`.
- **Prompt (#548):** o exemplo do FUSO DO LEAD usa a diferença real do lead (o fixo ensinava 1 h), e sem FUSO DO
  LEAD a regra diz para não escrever "no seu horário" nem converter pelo DDD.
- **Laboratório pós-deploy (30/11):** o modelo escreve "hoje, segunda, 30 de novembro" e saía "hoje, hoje,
  11/30". Quando "hoje"/"amanhã" já vem logo antes, fica só a data; no começo de frase ou de linha, "Hoje".
- **Testes:** `test-h131-h134-alves` (inclui o Salvar do painel preservando o campo).

## H135 (2026-12-08): a IA espera o roteiro de boas-vindas e não responde o "ok" do meio dele (Márcia, Five Star Ricos)

- **O defeito (05/12, relato da Márcia).** "O funil de boas-vindas foi enviado e no mesmo segundo outras
  mensagens se explicando e pedindo os dados de novo." Conferido no Spark Leads e no `execution_log`:
  - lead f3B3ey7m: 21:07:17 anúncio; 21:07:52 saudação do workflow ("vou mandar um áudio, tá bom?");
    21:08:17 o lead responde "Ok"; 21:08:53 áudio; 21:09:06 pedido dos dados; **21:09:15 a IA** explica o
    produto e pede os dados de novo, 9 s depois do workflow;
  - lead TZ0D8Pgg: "Okay! Thx!" no meio do roteiro; 15:38:53 pedido do workflow; 15:39:31 a IA pede de novo.
- **A causa.** A entrada pela automação (H90) só cala a 1ª mensagem do lead. A 2ª, mandada no meio do roteiro,
  era tratada como resposta: com o debounce de 40 s, o turno rodava enquanto o workflow ainda mandava o áudio
  e o pedido. E o override de 1º turno do MC-9 obriga a IA a falar no 1º turno, então um "ok" virava sempre o
  pedido de dados repetido.
- **O conserto** (`boas-vindas.ts`, opt-in `agent_configs.welcome_flow`, migração `20261208150000`):
  - **Espera** (`hold_tag`): o workflow põe a etiqueta no começo do roteiro e tira no fim. Com a etiqueta, o
    turno do lead volta pra fila (`welcome_hold`, reavaliado a cada 15 s) e roda com o roteiro inteiro no
    histórico. Teto `hold_max_seconds` (240 s): workflow quebrado não deixa o lead mudo
    (`welcome_hold_released`). Etiqueta ilegível = a IA atende. A espera só vale com a entrada registrada e
    nos 15 min seguintes a ela: etiqueta esquecida por um workflow quebrado não atrasa as respostas seguintes
    (`etiqueta_velha`, `sem_entrada`).
  - **Confirmação** (`silence_ack_after_welcome`): no 1º turno da IA depois da entrada pela automação, lote só
    de confirmação ("ok", "tá bom", "sim", "👍", "tudo bem e vc?") nos 20 min seguintes à entrada não é
    respondido (`welcome_ack_silenced`), e a sequência de follow-up recomeça dali. Sem recriar, o inbound
    cancelava a sequência da entrada (H110) e quem disse "ok" e sumiu ficava sem toque e sem o vídeo do H124.
    Vale UMA vez por contato. Número, pergunta ("E o áudio?", "Mando aqui?", "Oi?"), emoji de dúvida, palavra
    fora da lista, áudio ou foto = a IA atende; a única pergunta tratada como confirmação é o cumprimento de
    volta ("tudo bem e vc?").
  - **Lote da entrada com resposta** (mesmo opt-in): o debounce reinicia a cada mensagem, então quem responde
    ao roteiro em intervalos curtos fica com tudo no lote da 1ª mensagem, e o H90 engolia até os dados. Agora,
    se o lote da entrada traz algo além do anúncio que não seja confirmação, a entrada é registrada e o turno
    segue (a espera segura até o roteiro acabar).
- **Revisão independente (08/12)** achou os 4 furos acima (pergunta como confirmação, silêncio repetido,
  follow-up preso ao `start_on_entry`, espera sem entrada). Ficou de fora: `welcome_ack_silenced` não entra na
  lista de silêncios com motivo do `medir_latencia_resposta`, igual ao `entry_suppressed` seguido de follow-up
  hoje (o toque de 1 h conta como resposta lenta).
- **Na Márcia:** `welcome_flow = {hold_tag: "boas-vindas em andamento", hold_max_seconds: 240,
  silence_ack_after_welcome: true}`, debounce 60 s, `max_bubbles` 1, e o prompt pedido em 26/11 (sem explicar
  o produto, dados completos vão direto para os 2 horários). O workflow "Incoming Lead > Message - v81" ganhou
  o roteiro de 02/12 com os tempos dela e a etiqueta de espera.
- **Testes:** `test-h135-boas-vindas` 112/112; `test-entry-by-automation` 23/23; `test-h125-entrada-etiqueta`
  6/6; `test-h124-sem-resposta` 19/19; `test-h126-midia-automacao` 8/8; `test-h122-followup` 7/7.

## H136 (2026-12-08): troca do segredo dos crons sem derrubar nada

**Por quê:** em 08/12 um `select *` na `cron_config` exibiu o `proactive_secret` num log
local. Esse valor é o `CRON_SECRET` da Vercel e autentica todo cron da plataforma.

**O que a troca achou (medido em produção em 08/12):**
- `process-message-queue`, `sparkbot-proactive` e `followup-runner` tinham o segredo
  ESCRITO no comando do pg_cron (os três iguais ao da `cron_config`). Trocar só a
  `cron_config`, como o RUNBOOK sugeria, derrubaria a fila da IA, o proativo e o follow-up.
- `refresh-ghl-token-6h`, `signals-alert-5min`, `vigia-fila-3min`, `vigia-latencia-diario`
  e `vigia-conta-diario` se autenticavam só com o header `x-vercel-cron: 1`. O app aceita
  esse header sem segredo, e a Vercel não o remove de quem chama de fora: qualquer um
  aciona essas rotas (e o `process-batch`, o `synthetic-test` e todo `isAuthorizedCron`)
  mandando o header. Prova: os 5 jobs davam 200 só com ele.
- 5 rotas (`followup-runner`, `marina-daily-appointments`, `refresh-ghl-token`,
  `vigia-contas-mudas`, `vigia-fila`) tinham cópia própria da checagem e recusariam o
  segredo anterior durante a troca.
- Quem chama os crons (7 dias de log da Vercel): só `pg_net` (Supabase) e `vercel-cron/1.0`.
  Zero 401, zero chamador externo.

**O que mudou:**
- `src/lib/utils/cron-auth.ts`: aceita `CRON_SECRET` e, durante a troca,
  `CRON_SECRET_PREVIOUS`; quem entra pelo anterior fica no log
  (`[cron-auth] segredo ANTERIOR aceito`), e é assim que se sabe que a troca terminou.
  O `x-vercel-cron` sem Bearer ainda passa, mas cada uso fica no log
  (`x-vercel-cron SEM Bearer válido`) para a remoção.
- As 5 rotas com cópia própria usam o `isAuthorizedCron`.
- Migration `20261208160000_cron_jobs_segredo_da_cron_config.sql` (aplicada em produção
  antes do merge, com EXPLAIN de cada comando antes de alterar): os 8 jobs leem o Bearer da
  `cron_config`. Nenhum job tem mais o valor no comando nem depende do `x-vercel-cron`.
  Jobs verdes logo depois (fila a cada 10 s, proativo e follow-up a cada 30 s).
- RUNBOOK: passo a passo novo (o antigo mandava `vercel --prod` e citava um GUC que
  nunca existiu).
- Teste: `scripts/test-cron-auth-troca.ts` (18/18), inclusive a trava "nenhuma route.ts
  lê CRON_SECRET direto".

**A troca, feita em 08/12 (impressões sha256: antigo `342e75b03e`, novo `e6ee483a66`; os
valores nunca apareceram em tela, log ou arquivo):**
1. PR #42 no ar (aceita atual e anterior). 2. Vercel: `CRON_SECRET_PREVIOUS` = antigo,
`CRON_SECRET` = novo, `vercel redeploy`. 3. Prova: novo 200, antigo 200, qualquer outro 401.
4. `cron_config` atualizada às 14h32min33s UTC. 5. Conferência: todos os jobs do pg_cron
verdes, zero 401 em rota de cron, zero uso do anterior depois do UPDATE (o único foi o
`curl` de prova), e `vercel crons run /api/cron/vigia-contas-mudas` deu 200.
6. `CRON_SECRET_PREVIOUS` apagado e PR #43 no ar no mesmo deploy (1300eaa).

**x-vercel-cron fechado no mesmo dia (PR #43):** com os 8 jobs no Bearer e o Vercel Cron
provado com Bearer (`vercel crons run` deu 200 sem log de header sozinho), o header sozinho
passou a dar 401. Prova no deploy final: novo 200, só `x-vercel-cron` 401, sem nada 401;
pg_cron e Vercel Cron seguem 200.

## H137 (2026-12-08): causa do apagão de 26/11 a 02/12 (a IA de todas as contas surda por 5,5 dias)

**O que aconteceu, com prova (logs de requisição da Vercel, retenção de 30 dias, e a fila):**
- Última entrega do GHL na rota `/api/webhooks/inbound-message`: **26/11 às 20h00min40s ET**
  (27/11 01:00:40 UTC). Última linha na `message_queue`: 19h59min55s ET. Última linha do
  `execution_log`: 20h00min17s ET.
- De 27/11 01:00:41 UTC a 02/12 18:22 UTC: **zero** POST na rota (varrido em janelas de 12 h).
  O GHL não tentou entregar nada. Não foi a nossa rota recusando.
- Primeira entrega de volta: **02/12 às 13h23min14s ET**, no minuto em que os eventos foram
  religados no portal de desenvolvedor (Chrome do Pedro). Primeira linha na fila: 13h23min48s.
- Nas 24 h antes do corte: **zero 4xx e zero 5xx** na rota; as últimas entregas antes do
  corte deram 200 em menos de 0,5 s (p99 411 ms). Em 08/11 (12 h antes do corte, o que a
  retenção alcança) também: zero erro, última entrega 01:06:45 UTC com 200. Ou seja, o
  desligamento NÃO foi o GHL reagindo a falha nossa.
- No portal (02/12): URL intacta e os interruptores de evento dos dois apps
  (`6a28d06d2e0faa3facc8ccd6` e `68fd5ac9c40741a9f0177379` v2.1.3) todos desligados.
  Mesmo quadro de 08/11. O Spark Tracker 2 desta vez não foi afetado.
- Os dois cortes foram no início da noite de Nova York em dia de folga: 08/11 (domingo)
  20h06 ET e 26/11 (Ação de Graças) 20h00 ET.
- **Pista de quem:** 20 s e 54 s depois do último evento de 26/11, a URL do webhook recebeu
  as únicas duas visitas de navegador do mês: um Chrome 124 Linux na AWS e um Chrome 155 no
  Windows por VPN (rede M247 Europe, país US). Nenhum dos dois é nosso (o nosso GET de 02/12
  foi `curl` de rede brasileira). Alguém estava com a URL na mão no minuto do corte. Em
  08/11 não houve visita.

**Causa:** os eventos dos dois apps do Marketplace foram desligados no portal de
desenvolvedor do GHL. Quem desligou (pessoa com acesso à conta de desenvolvedor ou o
próprio GHL) não dá para provar do nosso lado: o portal não estava logado nesta sessão e
o histórico de alterações só o GHL tem.

**O que se previne e foi feito:**
- O apagão não se repete por 5 dias: o alarme de entrada (H138) avisa Pedro e Victor em até
  2 h de horário ativo, por WhatsApp e e-mail.
- **Pendente (👤 Pedro):** (1) no portal, conferir quem tem acesso à conta de desenvolvedor
  (membros/colaboradores), trocar a senha e ligar 2FA; (2) abrir chamado no suporte de
  desenvolvedor do GHL pedindo o registro de quem desligou os eventos em 09/11 01:06:45 UTC e
  27/11 01:00:40 UTC, com os ids dos apps acima.
- Efeito colateral já conhecido depois da volta: quem escreveu pela 1ª vez durante a queda
  tem a próxima mensagem calada pela regra de entrada (P09).

## H138 (2026-12-08): alarme de entrada da IA, por frota e por conta, com linha de base

**Onde mora:** no Spark OS (`src/lib/ia-lead/vigia-entrada.ts`, cron `vigia-ia-lead` a cada 5
min), lendo a `message_queue` daqui pela service key. Fica FORA da plataforma de propósito:
se a plataforma cair, o vigia segue vivo. Runbook: `spark-os/_planning/VIGIA_IA_LEAD.md`.

**Modelo:** perfil de ocupação por meia hora das últimas 4 semanas (dia útil separado de fim
de semana e feriado dos EUA), surpresa do silêncio = soma de -ln(1-p) só entre 8h e 21h de
Nova York. Limiares: frota 8 (dia útil) e 12 (fim de semana); conta 10 e 14. Conta só soma
as meias horas em que a frota recebeu algo (o apagão é da frota). Ocupação, não contagem:
a fila chega em rajada.

**Prova na fila real (31/08 a 08/12, 20.974 mensagens, `spark-os/scripts/vigia-ia-backtest.ts`):**
zero alarme falso da frota; pega os apagões de 08/11 e 26/11 e a queda do WhatsApp de 26/10;
apagão simulado em cada hora de 02/11 a 06/12 vira alarme em no máximo 1h55 de horário ativo
em dia útil (mediana 1h22) e 3h30 no fim de semana. Por conta, só a Horizon teria alarmado
(28/09, 13/10, 19/11).

**Por conta é mais lento, de propósito:** uma conta parada com o resto recebendo (simulado
em 03, 04 e 07/12): Jussara alarma em mediana 2,7 h de horário ativo (máx. 3,1 h), Horizon
8,5 h, Alves Cury cerca de 30 h; Vergus e Fabiana (4 a 5 mensagens por dia) não se separam de
um dia fraco em menos de 2 a 3 dias. Limiar mais baixo daria alarme falso (silêncios normais
chegaram a S = 9 nessas contas). O "menos de 2 h" é para o apagão da frota, o caso de 08/11 e
26/11.

**Achados da revisão independente e da prova em produção (corrigidos antes de dar como pronto):**
- Na volta de um apagão longo, toda conta ainda sem mensagem carregaria o apagão inteiro e
  alarmaria "é desta conta" em rajada. Conta agora só soma as meias horas em que a frota
  recebeu algo; duas contas ou mais na mesma rodada viram um aviso só.
- A produção lê só 29 dias, e a janela começava no meio do apagão de 09/11 a 16/11: sem a
  mensagem de antes do buraco, 6 dias vazios entravam no perfil e o alarme passava de 2 h. O
  começo da leitura agora conta como borda de apagão (PR #275 do spark-os).
- Paginação para na página vazia; falha ao ler os agentes não cala a frota; conta que sai do
  vigia fecha sem "Resolvido".

**Prova em produção (08/12, 15h30 UTC, modo TESTE):** fila cortada às 9h ET; o alarme da frota
abre às 10h45 ET (107 min, S = 8,29, "1 em 3.983"). Aviso TESTE mandado só ao Pedro: WhatsApp
aceito (número final 7077) e e-mail aceito pelo Resend (remetente `alertas@spark-crm.com`, o
único domínio verificado). Com a fila real, frota e todas as contas em "ok".

**Aviso:** Pedro e Victor (lane `ambos`), WhatsApp pelo número de suporte, e-mail pelo Resend
(canal novo do OS, para quando o WhatsApp estiver fora) e Discord; avisa a volta também.

**Observação do dia:** depois das 13h UTC os timeouts de 5 s do pg_net subiram de ~6% para ~13%.
Do lado da Vercel tudo deu 200; o `process-batch` passou de mediana 1,1 s (07/12) para 7,4 s
(08/12) no mesmo horário. É o lote de IA demorando mais, não a autenticação. Vale olhar.

## H139 (2026-12-16): escolher o horário oferecido não é ausência, e a data americana do histórico

**Caso (Alves Cury, 15/12, 22h12 ET, print do Marcos):** a IA ofereceu "segunda, 12/21, às 2 da
tarde ET ou terça, 12/22, às 7 da noite ET". O lead respondeu "Segunda, 12/21, às 2 da tarde
porque estarei de férias". O `lead_absence` leu as férias como viagem no dia
(`viagem_no_dia`) e tirou os 18 horários da segunda. A escolha virou oferta inválida no
`agenda_guard`, que refez, insistiu e trocou pela oferta determinística. Resultado: a IA não
marcou e mandou duas ofertas seguidas, a determinística e a do modelo.

**Três defeitos, três correções:**
1. **Escolha:** dia que a gente acabou de oferecer, dito com a hora logo depois ("às 2",
   "2pm") e sem negação, é a escolha do lead (`COM_HORA` em `ausencia-lead.ts`). Ele não vira
   ausência nem pergunta de volta da viagem. As férias explicam por que ele pode.
   - Recusa com viagem continua valendo: "segunda não dá porque vou viajar" e "não consigo
     segunda às 2 porque estarei viajando".
   - Dia não oferecido com viagem também continua valendo.
2. **Data americana:** as mensagens enviadas com `date_format_us` voltam no histórico como
   mês/dia. O `lerDias` lia "12/22" como dia 12 do mês 22, descartava a data e ficava só com
   "terça", que caía no dia de HOJE. Agora lê mês/dia quando não há ambiguidade (segundo
   número maior que 12). Com os dois números até 12, a leitura segue dia/mês.
3. **Duas ofertas:** se, depois de refazer, a oferta inválida persiste e outra bolha do turno
   já oferece dia e hora, a frase inválida sai e a determinística não entra por cima. Sem outra
   oferta no turno, a determinística segue entrando como antes.

**Testes:** 14 casos novos em `test-h128-ausencia.ts`, `test-slot-offer-guard.ts` e
`test-h114-h115-alves.ts`. Os 6 scripts das guardas de agenda passam (472 conferências). Sem
a correção, 6 dos novos falham.

## H140 (2026-12-17): reunião o quanto antes, com 2 horas de antecedência, e o fuso do lead no contato

**Pedido (Pedro, 17/12, para as duas IAs da Alves Cury):** "ela dá preferência para horários o
quanto antes na agenda dele. Pode botar um buffer de 2 horas e para ela começar a oferecer
reuniões depois de 2 horas e também, depois de perguntar o estado, atualizar o time zone para a
mensagem ir correto".

**Medido antes:**
- Com horário livre no mesmo dia, a IA oferecia de 1 a 6 dias à frente: o prompt pedia só "2
  opções ESPAÇADAS". As poucas ofertas do mesmo dia saíam com 1h12 a 1h29, porque o calendário
  do cliente aceita agendamento a partir de 1 hora.
- A confirmação e os lembretes são do workflow do cliente, que escreve a hora no fuso gravado no
  CONTATO. Contato sem fuso recebe a hora de ET; com fuso, o mesmo workflow já escreve "no seu
  fuso horário!". A IA sabia o estado e não gravava o fuso.

**Decisões (tudo por agente, desligado por padrão):**
1. **`slot_min_notice_minutes`**: o turno não enxerga horário antes de agora + N minutos. Mora no
   agente e não no calendário, que também é a página pública e a tela de quem marca à mão. O
   horário que já oferecemos continua valendo (`horariosJaOferecidos`): "hoje às 2" oferecido às
   11h50 e aceito às 12h10 não pode ser recusado por nós.
   - A oferta é relida do que saiu, e às vezes o dia está numa frase e as horas em outra (4 das 111
     ofertas em 75 dias): hora sem dia fica com o último dia dito antes dela ou, sem ele, com o
     primeiro de depois. Na dúvida, conta como oferecido.
2. **`preferred_time_slot = "soonest"`**: quem escolhe as 2 opções é o código
   (`opcoesMaisProximas`): a primeira é a mais próxima; a segunda é a mais próxima do outro turno
   do dia (de dia e à noite, divisa às 18h), para servir a quem trabalha. O modelo recebe as duas
   prontas e só sai delas quando o lead disse um dia, um período ou um limite. Sem folga
   configurada, vale a de 2 horas.
   - As mais próximas mudam a cada meia hora, então a **última oferta** vai junto no prompt: quem
     responde "a primeira" escolheu a que leu, não a primeira de agora.
   - Nunca antes das 9h no relógio do LEAD (9h em ET é 6h na Califórnia), a não ser que ele peça
     cedo, diga a hora ("sexta às 8") ou a hora já estivesse na mesa.
   - Deixa de valer o "só tarde ou noite": manhã entra quando é a mais próxima.
3. **`timezone_config.sync_contact_timezone`**: conhecido o estado, o fuso vai para o contato
   (`PUT /contacts {timezone}`) ANTES do agendamento, porque a confirmação nasce dele. O contato
   fica com o fuso em que a IA fala com o lead, e para esse agente a ordem é: estado dito na
   conversa, lugar citado na mensagem de agora, estado do cadastro, rótulo de hora ("5 PM PT").
   - Só o que o lead disse grava na hora. O estado que está só no cadastro e o lugar citado de
     passagem esperam o turno que agenda.
   - Estado de dois fusos (Flórida, Texas, Tennessee...): o fuso que já está no contato desempata
     (Pensacola é CT), menos quando é eco de um estado que já conhecíamos: quem disse Texas e se
     corrigiu para Flórida ficaria em CT, com o fuso que nós mesmos gravamos.
   - "AL", "MT" e "MS" do formulário são de estado do Brasil e não decidem; ditas pelo lead, valem.
   - Se a equipe trocar o fuso depois da IA, a troca fica. Falha na gravação não derruba o turno
     (`execution_log.contact_timezone_synced`), e CRM mudo não o prende: desiste em 5 segundos.

**Junto:** El Paso passou para o fuso da montanha (era CT para todos os agentes), e o laboratório
guarda o texto que mostrou: em produção o histórico que a IA relê é o que saiu ("hoje, 12/17").

**Testes:** `scripts/test-h140-quanto-antes.ts` (108) e `scripts/test-h140-turno-completo.ts` (43:
turnos inteiros do processor e do laboratório com serviços falsos, a conversa do "oi" ao
agendamento, a ordem fuso antes do agendamento e a mesma agenda nos dois). 33 quebras de propósito
no código, todas pegas. Frota: 36 agentes com prompt e guarda idênticos, 660 turnos inteiros sem
diferença. O `config_override` do laboratório aceita as 3 chaves, para medir antes de ligar.

## H141 (2026-12-19): com o CRM fora do ar, o lead espera na fila em vez de sumir

**O que aconteceu.** A chave de agência da GHL venceu às 03:00 ET de 19/12 e nada conseguiu renovar
até 17:17 (causa: o par trocado da correção do H93, acima). Foram 14 horas sem CRM em todas as
contas, e o código tratou cada falha como se fosse uma resposta:
- `checkContactMatchesTargeting` engolia o erro da busca (`.catch(() => null)`), "não consegui ler
  o contato" virava "o contato não casa a regra", e o lead saía da fila como **concluído**
  (`targeting_skip`), sem repetição.
- No webhook, a mesma falha dava `no_agent_matched_targeting` e a mensagem **nem entrava na fila**.
- Agente sem regra seguia às cegas, gastava IA e falhava no envio.
- O toque de follow-up virava `failed` e a sequência perdia um passo.

**A pergunta que faltava: quem disse "não", o contato ou o CRM que não respondeu?** Mora em
`lib/ghl/crm-fora.ts` (`ehCrmForaDoAr`). É queda: 401, 429 e 5xx da GHL, chave de agência ausente,
rede e tempo esgotado. **Não** é queda: conta inativa, contato apagado, campo inválido, rota sem
permissão (inclusive o 401 de "IAM" e de escopo). Refazer esses daria o mesmo erro, e o lead
ficaria preso à toa.

**Durante a queda**
1. A fila confere a chave da conta **uma vez por conta e por lote**, antes de gastar qualquer coisa.
   É a chave que o turno usaria de todo jeito e fica em memória: no dia a dia não há chamada nova.
   Cada conta responde por si. Chegou a existir um atalho ("recusa em duas contas vale para todas") e
   ele saiu: duas contas com problema próprio paravam a frota inteira.
2. O lead volta para `pending`: a cada 60 s nos primeiros 10 minutos, depois a cada 5. Não gasta as
   3 repetições. Um registro (`crm_fora_adiado`) quando a espera começa e outro a cada mudança do que
   está fora, tudo ou só o histórico (`so_historico`).
3. Teto de 48 h contadas **do primeiro adiamento** (quem esperava o expediente de segunda já chega
   "velho"), e a conta recomeça se o CRM respondeu no meio. Depois disso sai com `crm_fora_desistiu`
   e sinal alto, nunca em silêncio.
4. No webhook, entra na fila pelo primeiro agente do canal cuja regra não deu para avaliar; a fila
   reavalia e passa para o agente certo (`tentarReRotearTargeting`).
5. O follow-up volta em 15 minutos, dentro da janela de envio no relógio do lead, por até 30 dias. Se
   o próximo toque da sequência já está chegando (menos de 1 h), este dá lugar a ele: sem isso, três
   toques vencidos numa queda de 9 horas sairiam juntos na volta.
6. **CRM travado também é CRM fora.** Um pedido sem resposta tentava 3 vezes de 20 s, a função morria
   aos 60 s e, no webhook, a mensagem do lead morria junto. Toda leitura que vem antes da IA espera no
   máximo 10 s (`LIMITE_DA_LEITURA_MS`; em 114 turnos reais a pior levou 4 s). Histórico ou contato
   travado devolve o lead para a fila; agenda, oportunidades e memória do lead seguem como quando
   falhavam. A renovação da chave da agência fica **sem** limite de propósito: ela troca a chave de
   renovação, e abandonar o pedido no meio pode perder a nova.
7. **Um pedido só que não volta não é queda.** Com o limite de 10 s, a segunda tentativa do cliente (que
   só vinha aos 20 s) deixou de existir, e várias regras liberam a IA quando não conseguem ler: ela
   falava com o cliente que tem etiqueta de exclusão, com negócio já fechado e na entrada que é da
   automação. Passados 4 s sem resposta, sai um segundo pedido e vale o que **der certo** primeiro
   (`COM_O_LEAD_ESPERANDO`). O primeiro **não** é cancelado: um CRM lento, de 6 s por leitura, continua
   atendendo. Falha só conta quando não há outro pedido no ar: valendo a primeira resposta, o segundo
   recusado na hora (429, 502) derrubava o primeiro, que ia responder. Só em leitura; envio nunca é
   repetido.
8. **Só o histórico não vem.** Espera 5 minutos por ele, contados de quando só ele falta, e segue sem,
   como antes. Se no meio o CRM inteiro cai de novo, a conta recomeça na volta: sem isso os 5 minutos já
   tinham vencido e a IA falava por cima da equipe. Quem já vinha de uma queda espera mesmo que ele falhe na hora: é no histórico que se vê
   se a equipe atendeu. O áudio já transcrito não é transcrito nem cobrado de novo a cada volta.

**Quando o CRM volta.** Responder atrasado tem riscos próprios:
1. **Hora.** Atraso menor que 30 minutos sai na hora. Maior, só entre 8h e 21h **no relógio do lead**
   (estado que ele disse, estado do cadastro, fuso do contato, e só então o da conta) **e** dentro do
   expediente do agente, quando ele tem um. Três agentes têm expediente de 24 horas (Raíssa, Nayane e
   Bruno): sem a janela, mandariam resposta atrasada às 3 da manhã. Cada contato sai num minuto
   próprio dos 15 primeiros, para a fila não receber todo mundo às 8h em ponto.
2. **Equipe.** Nessas horas a equipe atende na mão. Se alguém da conta respondeu depois da **primeira**
   mensagem que ficou esperando, a IA cala **este turno** (`ai_paused_skip`, motivo
   `crm_fora_equipe_respondeu`). Nunca pausa a conversa: isso continua sendo a regra de todo dia. Só
   vale depois de 10 minutos de espera, e quem religou a IA na mão depois disso tem a última palavra. A
   auto-resposta do WhatsApp não conta como equipe: é a que sai em menos de 15 s da **primeira** mensagem
   ou repete o mesmo texto. Quem responde em 9 s a um "alguém aí?" é gente.
3. **Resposta em dobro.** (a) Conta com mais de uma IA: a mensagem da queda fica guardada para as 8h na
   fila de uma, às 23h o lead escreve de novo e a outra responde. Se uma mensagem **mais nova** dele já
   foi respondida, o turno atrasado sai sem falar (motivo `crm_fora_ja_respondido`). Comparar só a hora
   do envio erraria: o turno anterior pode terminar de falar depois que a pergunta nova chegou.
   (b) O lead escreve enquanto o turno dele está sendo devolvido: as duas mensagens ficam com a mesma
   hora e viram um turno só.
4. **Entrada pela automação** (Jussara, Bruno). A 1ª mensagem é calada porque o workflow saúda. Com o
   CRM fora ela espera na fila enquanto o lead já responde ao workflow, e o lote traz as duas coisas:
   a entrada é registrada e a IA responde o que ele mandou. Vale também para duas mensagens em poucos
   segundos: a nova puxa a que esperava, e o lote sai antes de completar um minuto.
5. **Uma chance só.** A repetição dos turnos que falham olhava as últimas 2 h **desde que a mensagem
   chegou**. Quem esperou mais que isso (CRM fora, ou o expediente) tinha uma tentativa e acabava ali.
   Agora conta **da falha**, com teto de 7 dias para não acordar mensagem antiga.

**Junto: a cobrança do uso parou por 4 dias** (15 a 19/12) porque `GHL_MARKETPLACE_APP_ID` e
`GHL_BILLING_METER_ID` foram salvos com uma quebra de linha no fim ("The token does not belong to
this app"). `lib/utils/env.ts` passa a limpar os três identificadores da GHL no boot. As variáveis
de liga e desliga ficam de fora de propósito: limpar uma salva como `"1\n"` mudaria o comportamento.

**Limites conhecidos**
- Numa conta que misture agente **com** regra e agente **sem** regra, o lead novo que chega durante a
  queda continua indo para o agente sem regra, como em qualquer falha de leitura. Em 19/12 nenhuma
  das 9 contas com IA de lead ativa está nessa situação.
- Se o CRM cair **só na hora do envio**, depois de a IA já ter escrito, o turno termina como antes do
  H141. Refazer dali poderia mandar a mesma mensagem duas vezes.
- Áudio mandado pela equipe através de um workflow aparece sem texto e sem autor, e pode calar um turno
  atrasado. O mesmo vale para uma mensagem de ausência que só aparece na segunda mensagem do lead.
- Pelo celular, uma resposta da equipe em menos de 15 s à **primeira** mensagem do lead é lida como
  auto-resposta.
- Se o histórico continuar fora por mais de 5 minutos depois que o resto voltou, a IA responde sem saber
  se a equipe atendeu.
- Se **toda** leitura do contato passar de 10 s, com o resto do CRM normal, o lead espera até ela
  melhorar (teto de 48 h). Seguir sem o contato pularia as regras de público e de desligamento. Em 114
  turnos reais a pior leitura levou 4 s.
- Pedido preso continua tentando sozinho depois que o turno acabou, até a função terminar. É só carga a
  mais, e só com o CRM travado.

**Como acompanhar:** `execution_log.action_type in ('crm_fora_adiado', 'crm_fora_guardado',
'crm_fora_desistiu')` e `action_payload->>'reason' in ('crm_fora_equipe_respondeu',
'crm_fora_ja_respondido')`. Para saber quantos esperaram, conte contatos, e não linhas. Quem avisa que a chave parou de renovar é o OS
(`/api/cron/vigia-chave-crm`), cerca de 17 horas antes de ela vencer num caso como este.

**Testes:** `scripts/test-h141-crm-fora.ts` (166 cenas, com banco e CRM simulados e relógio parado).
Desligando cada conserto, um por vez, o teste reclama nos 40. Os riscos da volta vieram de três revisões
independentes antes de publicar: 8 defeitos reais na primeira versão, 4 na segunda e 2 na terceira
(quatro deles criados pelos próprios consertos), todos com cena própria hoje. O banco simulado de
`test-h140-turno-completo` e de `test-targeting-exclusao-ativa` ganhou a chave de agência, porque a fila
agora confere a chave antes do turno. Suíte inteira nos dois códigos: nenhuma diferença.

## H142 (2026-12-19): qual é "a primeira" e qual é "a segunda" da oferta que o lead leu

**O que aconteceu.** Em 18/12 a opção "O quanto antes" (H140) foi ligada pelo painel na Bruna (Alves
Cury). No sábado as duas opções mais próximas caem na segunda-feira, e a IA lia "a segunda" como o dia
da semana: marcava às 11 da manhã quando o lead escolhia as 6 da noite, em todas as repetições. E quando
a oferta já não era o par mais próximo de agora (o lead respondeu mais tarde, ou um horário saiu),
"a primeira" marcava um horário que ninguém tinha oferecido.

**Decisão: o código diz a ordem da NOSSA última mensagem; se o lead escolheu, e qual, continua com o
modelo.** O prompt do turno ganha, antes das 2 opções de agora:

> SUA ÚLTIMA MENSAGEM ofereceu dois horários, e os dois ainda estão livres. Na ordem em que o lead leu:
> - "a primeira" = segunda-feira, 21 de dezembro, às 11 da manhã ET, start_time 2026-12-21T11:00:00-05:00
> - "a segunda" = segunda-feira, 21 de dezembro, às 6 da noite ET, start_time 2026-12-21T18:00:00-05:00

1. **Na dúvida, silêncio** (`ordemDaOferta`, em `slot-offer-guard.ts`). Só conta a oferta sem nada a
   interpretar: dois horários ligados por "ou", nenhuma outra hora na mensagem, nenhum dia que não seja o
   de uma das duas ("às 7 ou às 8, ou prefere segunda?" são três opções), manhã ou noite ditas e, se o lead
   está em outro fuso, o horário da conta escrito em cada um. "Da semana que vem" sem data e "antes das 5"
   também calam. Fora disso fica o lembrete do H140.
2. **Horário que já saiu** aparece como "já não está livre", na posição dele: quem escolhe o outro sai
   marcado, quem escolhe esse ouve que já não dá.
3. **Segunda-feira.** Com as duas na segunda, "segunda está bom" é só o dia e a IA pergunta a hora. Se só a
   1ª cai na segunda, "a segunda" pode ser as duas coisas: a IA pergunta qual.
4. **Dado obrigatório que falta** é dito pelo nome na mesma frase, com o limite que o prompt já tinha:
   perguntou duas vezes e o lead ignorou, agenda sem ele. Sem esse limite a IA perguntava o estado pela
   terceira vez, a guarda de repetição (H88) apagava a pergunta e sobrava só "Perfeito, segunda às 6!", com
   nada marcado. O recrutamento agenda mesmo sem os campos (regra de ouro), dia ou hora da reunião não
   contam como dado que falta (é o que o lead está escolhendo), nem o estado que já veio do cadastro.
5. **Só o que ele leu conta:** oferta que saiu depois da mensagem dele fica de fora, e reunião que a equipe
   marcou na mão tira a ordem e as 2 opções (a IA dizia "esse já não dá" sobre o horário do próprio lead).
   Duas mensagens nossas em dias seguidos, sem resposta no meio, viram uma fala só, e o "amanhã" de cada uma
   conta do dia em que ela saiu.
6. **"8 e meia"** passa a ser lido como 8:30 na nossa fala e na do lead. Antes virava 8:00, e a correção de
   fuso escrevia "8:30 da manhã e meia da manhã".

**Por que não ler a resposta do lead no código.** Foi a primeira versão: um módulo reconhecia a escolha e
forçava o agendamento. Uma revisão independente achou 8 defeitos, todos da mesma origem: interpretar o
lead. "A primeira, mas só mês que vem" saía marcada, "a primeira opção" respondendo "Zoom ou ligação?"
também, e a guarda de repetição perdia o limite para todos os agentes. Dizer ao modelo um fato sobre o
nosso próprio texto resolveu com menos código.

**Medido no laboratório, no lugar exato do prompt** (`config_override.como_propor`), com as instruções da
Bruna e do Bruno que entraram no ar na mesma noite (as 2 opções mais próximas, mesmo no mesmo dia):

| | antes | depois |
|---|---|---|
| Bruna, 46 respostas diferentes, 2 vezes cada | 41 de 92 | 84 de 92 |
| Bruno, com a opção ligada, 10 respostas, 3 vezes cada | 14 de 30 | 30 de 30 |

Nenhuma das 46 piorou, e no código publicado a bateria deu os mesmos 84 de 92. As 8 que sobraram são 4
casos que falham igual sem esta mudança: os três dos limites abaixo e "Segunda está ótimo" quando só uma das
duas cai na segunda, em que ela confirma a hora em vez de marcar. A mesma linha colada no fim das instruções,
ou depois das opções, dava outro resultado: redação de prompt se mede no lugar em que ela vai ficar.

**O conserto da mesma noite: cada opção leva o start_time.** A conversa inteira, do "oi" ao agendamento,
mostrou o que a bateria não cobria: para a lead da Califórnia, que ouviu "10 da manhã ou 6 da noite", "a
primeira opção" marcava as 8 da manhã em 8 de 8. Às 11 da conta são 8 da manhã lá, cedo demais para oferecer,
mas é o primeiro horário da lista, e o modelo voltava à lista para copiar a hora. Nos casos de antes a
primeira oferecida era também a primeira da lista, e o erro não tinha como aparecer. Com o start_time junto
de cada opção a bateria deu 21 de 21 na Califórnia (eram 14 de 21) e nenhum dos outros casos piorou (97 de
106 na Bruna, 26 de 26 no Bruno). Caso de teste em que o certo e o padrão dão a mesma resposta não prova nada.

> 🔴 **Correção (2026-12-20, H145): não bastou.** As 21 repetições saíram no mesmo minuto, e o prompt leva a
> hora: foi uma medida só, repetida 21 vezes. Espalhada por sete minutos, a mesma resposta ainda marcava as 8
> da manhã em 10 de 21.

**Leitura das nossas ofertas:** das 826 mensagens reais com 2 horas ou mais (90 dias), 672 têm ordem e
nenhuma saiu errada, nem tirando da agenda um horário de cada vez. As outras ficam com o texto de antes.

**Segunda revisão independente, antes de publicar:** 9 defeitos, todos com cena própria hoje. O pior era o
do item 4; os outros eram ofertas fora do padrão lidas com segurança demais, e dois do "e meia", que valia
para todos os agentes ("entre meio-dia e meia-noite" virava 12:30).

**Limites conhecidos**
- Oferta com três horários ou mais fica com o texto de antes (menos de 1% das reais).
- Se a nossa última mensagem não é a oferta ("É por Zoom. Prefere vídeo ou ligação?", ou duas opções de
  seguro), não há ordem, e "a primeira opção" ainda pode virar o primeiro horário, como antes.

**Testes:** `scripts/test-h142-ordem-da-oferta.ts` (85) e `scripts/test-h140-turno-completo.ts` (55, com a
citação de mensagem, a reunião marcada pela equipe e a paridade entre produção e laboratório). 57 travas
desligadas, uma por vez, todas pegas. Prompts e guardas idênticos nos 36 agentes, e 1.934 mensagens reais com
horário passam pelas guardas sem diferença.

## H143 (2026-12-19): a renovação da chave do CRM não troca sem ter onde gravar

**O que aconteceu.** Às 21:00:04 de Nova York de 19/12, na primeira renovação agendada depois do
conserto da manhã, o CRM aceitou a troca e emitiu o par novo. No mesmo segundo o banco principal
recusou a conexão (`upstream connect error ... connection timeout`). A gravação era tentada **uma
vez só**, e a cópia no projeto GHL Token, que estava de pé, só vinha **depois** dela. O par novo
sumiu com a função e o guardado passou a responder `400 invalid_grant: This refresh token is
invalid`. É o mesmo desfecho de 21/09 (H93) com os papéis trocados: lá o banco doente era o outro.
Só resolve autorizando o app de novo, à mão. O `/oauth/reconnect` do CRM, que dispensaria o clique,
foi removido (`API endpoint has been removed`).

**Por que o banco recusou.** Máquina de 1 GB com 786 MB em swap. Foram cinco janelas em 8 dias em que
nem tarefa agendada conseguia abrir conexão (`job startup timeout`): 16/12 11:13, 18/12 12:29 a
12:49, 18/12 15:16 e 19/12 20:58 a 21:05 (ET). 4,6 dos 5,2 GB do banco são `cron.job_run_details`,
o registro de execuções do pg_cron desde abril, nunca limpo.

**A regra nova** (`renovarSemPerder`, em `token-refresher.ts`), para a renovação agendada e para a de
emergência:
1. Lê os dois bancos e parte do par **mais novo** (pelo `iat`). Se só a cópia gravou da última vez, é
   dela que se parte. Par com menos de 1 min é de outra instância que acabou de renovar: usa o dela.
2. **Ensaia a gravação** no banco principal: regrava o carimbo da linha com o próprio valor. Não leu
   ou não gravou em 15 s? **Não troca.** A chave atual vale até 24 h e há cinco renovações por dia.
   Com cliente esperando e a chave atual ainda valendo, o ensaio desiste em 2,5 s e o turno segue com ela.
3. **Troca, repetindo se a resposta não vier.** A tentativa seguinte sai quando a anterior falha ou
   passa de 10 s calada, nenhuma é abandonada, e a primeira que trouxer o par encerra a espera na
   hora. Com cliente esperando são três; a agendada insiste por 25 s enquanto a conexão cair.
   Se a espera acabar antes da resposta, o par que chegar tarde ainda é gravado por trás.
4. **Recusado, relê os dois bancos e tenta o outro par** antes de dar a autorização por perdida. O
   `iat` tem resolução de segundo: duas renovações no mesmo segundo empatam, e o "mais novo" pode ser
   o que já morreu. Com a cópia calada, isso não é "autorização perdida": adia e tenta de novo em 60 s.
5. Grava nos dois **ao mesmo tempo**, insistindo por até 60 s, 8 s por tentativa (banco travado não
   devolve nem erro). Um que confirme já salva. Na de emergência o cliente é liberado 5 s depois
   disso, com a chave nova já na memória, e o outro banco continua sendo tentado por trás.

Com a chave do principal vencida, `getCompanyToken` olha a cópia: é lá que está a nova quando o
principal recusou a gravação. Se ela não ajudar, aquela instância fica 30 s sem perguntar de novo.

Se os dois recusarem até o fim, o erro diz `PAR NOVO PERDIDO ... invalid_grant`, que é a palavra que
o vigia do OS traduz para "a autorização do app se perdeu". A autorização nova (`exchangeAuthCode`)
grava pelo mesmo caminho.

**Por que repetir a troca é seguro.** O refresh_token usado ainda é aceito por 30 s, e nesse prazo o CRM
devolve **o mesmo par**. Medido em 19/12 com a chave da conta da própria Spark: par igual aos 9 s,
aceito aos 28, recusado aos 35, 50, 65 e 100, com o par novo sempre valendo. Se a conexão cai depois
de o CRM trocar, a segunda tentativa recupera o par. Duas trocas no mesmo instante fazem uma delas
ouvir `invalid_grant` à toa, e por isso a recusa também se repete. Com a chave da agência não deu para
medir (a autorização estava perdida); se lá o prazo não existir, repetir não piora: reusar a chave
nunca cancelou o par novo.

**Autorização perdida não fica batendo no CRM.** Depois de um `invalid_grant` a renovação de
emergência espera 5 min naquela instância (era 10 s). Perto do vencimento cada pedido de chave de
conta disparava uma tentativa.

**Limites conhecidos.** Se a função morrer entre a resposta do CRM e a gravação, o par se perde: a rota
agendada foi de 60 para 300 s, acima da soma dos prazos, e a de emergência avisa a Vercel com
`waitUntil`. Se os dois bancos gravarem mas demorarem mais de 8 s para responder, o alarme diz que o par
se perdeu quando não se perdeu: a renovação seguinte acerta sozinha. Com a chave já vencida e o CRM
calado, um turno espera 43 s antes de desistir (antes a função morria aos 60).

**Conferido.** `scripts/test-h143-renovacao.ts` (99 verificações, num mundo falso com uso único de
verdade) reproduz no código anterior o erro de 19/12 palavra por palavra, e 70 proteções desligadas
uma a uma são percebidas. O ensaio foi provado no banco real, com a linha de teste do
`test-espelho-token.ts`. Revisão independente em duas passadas, com simulação em relógio virtual: doze
defeitos achados antes de publicar, todos consertados. Nas tempestades dela (bancos recusando, travando e
respondendo tarde, seis instâncias ao mesmo tempo), o código anterior perdia a chave em 2.551 de 6.000
rodadas; o final, em nenhuma de 2.800. Nas manadas (cinco ou dez instâncias em até 3 s, com os bancos
saudáveis, lentos ou recusando 5% dos pedidos, e com a chave já vencida), o anterior perdia 428 de 6.000
com as recusas; o final, nenhuma de 7.500, e sempre com uma troca só.

## H144 (2026-12-20): reserva de chaves de conta, para a IA não parar junto com a chave da agência

**Por que.** Toda chave de conta é emitida com a chave da agência. Quando a da agência morre, param todas as
contas de uma vez: 36 h em 21/09 e 14 h em 19/12/2026. Desde o H141 o lead espera na fila, mas continua sem
resposta, e só um administrador da agência resolve.

**O que muda.** Cada chave de conta traz a **sua própria renovação**, que não passa pela da agência (provado em
19/12 na conta da Spark, com a autorização da agência já perdida: renova, convive com outras chaves da mesma
conta e mantém as permissões). A tabela `ghl_reserva_de_conta` guarda uma por conta.

1. **Quem cuida é a rotina agendada** (`cuidarDaReserva`, em `reserva-de-conta.ts`), a cada passagem, **tenha a
   renovação da agência dado certo ou não**. Conta com menos de 19 h de chave pela frente ganha uma nova:
   - enquanto a chave da agência emite, com ela, sem gastar nada;
   - quando ela vence ou é recusada, com a renovação da própria conta. É de uso único: ensaia a gravação
     antes de trocar e insiste nela depois, como no H143. Três trocas seguidas sem resposta do CRM param a
     passagem: ele pode ter trocado, e cada conta tentada a mais seria uma a ficar sem chave.

   Vão primeiro as que vencem antes: com o CRM lento, quem fica para a próxima passagem é quem pode esperar.

   A rotina passa a cada 6 h no máximo, então a chave guardada tem sempre 18 h pela frente, e cada conta tem
   três chances de se renovar antes de ficar sem.
2. **Quem atende só lê.** Quando a emissão normal falha por queda (`ehCrmForaDoAr`), `getLocationToken`, o ponto
   por onde passa todo pedido ao CRM, devolve a guardada. Nunca troca chave com cliente esperando. Conta
   inativa ou sem o app continua recebendo o erro dela.
3. **Todas as contas da agência**, e não só as em uso: são 182, e o CRM emite para 123 (as outras estão
   inativas). Assim quem tem mais de uma conta é atendido em todas, e gente nova no SparkBot é reconhecida.
   São 5 pedidos por segundo, 37 s no total, metade do limite do CRM (100 a cada 10 s).
4. **Avisos.** Cada uso deixa um sinal no painel (um a cada 5 min): a chave da agência continua precisando de
   conserto. Outro sinal se mais de 10% das contas falharem ao encher (as que não deu tempo de ver contam), ou
   se uma só falhar já tendo perdido duas passagens. Esse vai também para o Sentry: se a causa for o banco, o
   sinal gravado nele se perde.

**O que não cobre:** o OS e o sync do Five Rings, que leem a chave da agência direto do projeto GHL Token, e o
que usa a chave da agência sem passar por conta.

**Segurança.** A tabela tem RLS sem nenhuma política: só o servidor lê. A chave da agência, que abre todas as
contas, já mora no mesmo banco.

**A primeira versão estava errada, e a revisão independente pegou antes de publicar.** Ela só enchia depois de
uma renovação que desse certo: com a autorização perdida, que é quando a reserva serve, não guardava nada.
Trocava a chave a cada 20 h, então no pior momento todas já estavam vencidas. E renovava na hora do pedido: um
CRM calado prendia o cliente por 53 s, e uma chave morta era tentada de novo a cada chamada.

**Conferido:** `scripts/test-h144-reserva.ts` (52 verificações, mundo falso) e 57 proteções desligadas uma a uma,
todas percebidas. Uma segunda revisão simulou três dias com os horários reais e a autorização perdida: 123 de 123
contas atendidas em todas as horas. Medido no CRM de verdade em 20/12, com chaves avulsas e sem gravar nada: 182
pedidos, 123 chaves com renovação própria e 24 h de validade; e as 123 se renovando por conta própria, no mesmo
ritmo, em 25 s: 122 conseguiram (a que falhou é uma conta que o CRM emite e diz que não está ativa).

**Como ler a rotina com a autorização perdida:** ela responde 500 em toda passagem, porque a renovação da agência
falha. O estado da reserva está em `reserva[0]` na resposta e no log (`contas, novas, semAcesso, falhas, vencendo`).

## H145 (2026-12-20): a IA do quanto antes só marca o horário que o lead leu ou pediu

**O que aconteceu.** Com o H142 no ar, a lead da Califórnia que lê "às 10 da manhã no seu horário (1 PM ET) ou
às 6 da noite" e responde "a primeira opção" ainda saía marcada às 8 da manhã dela, em 10 de 21 tentativas. É a
primeira linha da lista da agenda, cedo demais para oferecer, e ela nunca leu esse horário. O modelo juntava
"a primeira" do nosso lembrete com a primeira da lista.

**Duas mudanças.**
1. **O texto dá nome às opções.** `1ª opção ("a primeira") = …` no lugar de `"a primeira" = …`, e o prompt avisa
   quando a 1ª opção não é o primeiro horário da lista. Quando só a 1ª cai na segunda-feira, nenhuma das duas
   leva apelido: com ele só na 1ª, "a segunda opção" deixava de marcar.
2. **A guarda de agenda não deixa marcar um terceiro horário** (`marcarSemCombinar`, em `agenda-guard.ts`).
   Depois de oferecer dois, marcar outro só vale se o lead pediu: disse a hora, ou disse um dia que só tem
   aquele horário livre, ou em que a gente já tinha oferecido aquele (`leadPediuOutroHorario`). Senão a IA
   refaz uma vez, com as duas opções na frente; se insistir, nada é marcado e o lead recebe "Só para eu marcar
   certinho: qual fica melhor, A ou B?". Se ele responder e a IA ainda quiser o mesmo terceiro horário, a
   pergunta passa a ser "posso confirmar C?", para um "sim" resolver e ninguém ficar em volta da mesma
   pergunta. Com reunião já marcada, quem decide é a guarda do H129.

**Por que uma guarda, se o H142 recusou ler a resposta do lead.** Lá o código escolhia por ele e agendava.
Aqui ele só confere o horário que o modelo quer gravar, e na dúvida pergunta: o pior caso é uma pergunta a
mais, com os dois horários.

**Só vale com "O quanto antes" ligado**, porque a ordem da oferta só existe nesse modo. Hoje são dois agentes,
Bruna e Bruno da Alves Cury.

**Medido com o texto novo e o do ar lado a lado, no mesmo minuto**, porque a hora do prompt muda a resposta mais
do que a redação:

| | no ar | texto novo |
|---|---|---|
| A conversa da Califórnia, 7 minutos diferentes, 3 respostas em cada | 11 de 21 | 21 de 21 |
| 57 respostas diferentes, 3 rodadas | 156 de 171 | 159 de 171 |
| dessas, os 11 casos da Califórnia | 30 de 33 | 33 de 33 |

As 12 que sobram no texto novo são 4 casos que erram igual no texto do ar: três horários na mesma oferta,
"Segunda está ótimo" quando só uma das duas cai na segunda (a IA confirma a hora em vez de marcar), e "a
primeira" respondendo a outra pergunta (vídeo ou ligação, dois tipos de seguro). O pedido para refazer, sozinho,
acertou 20 de 20 com o modelo de verdade. Trocar a numeração da lista de agora por traços não mudou nenhum dos
quatro e fez a IA oferecer cinco horários de uma vez num quinto caso: ficou com números.

**A guarda em agendamentos reais** (150 dias, a frota toda, 1.202 com a conversa completa): 348 vieram depois
de uma oferta de dois horários. 323 marcaram um dos dois, 18 foram pedidos pelo lead, e a guarda pararia 7: em 6
o horário estava mesmo errado, e 1 era "pode ser qualquer horário". Cinco dos seis são de outros agentes, que
não usam "O quanto antes": estender a guarda à frota é mudança à parte.

**A revisão independente barrou a primeira versão da guarda.** O que ela achou, tudo com teste:
- a hora de uma das opções valia mesmo quando o lead dizia outro dia ("hoje tá corrido, amanhã às 2 pode ser?"),
  e o dia era procurado na fala toda. Agora vale o dia da oração em que está a hora;
- "a 1", "1, por favor" e "a 1ª" contavam como 1 hora, e data de nascimento contava como dia e hora;
- o horário era julgado como o modelo escreveu, e não como o executor vai gravar (o offset errado do H66);
- o fuso que o lead acabou de dizer ("3 da tarde, horário de Nova York") perdia para o da conversa;
- refeito sem a ação, mas com "fechado para as 10", o texto seguia para o lead sem nada marcado;
- a pergunta saía igual para sempre quando a IA insistia.

**Limites conhecidos.** "Apto 4" e "tenho 1 dúvida" ainda são lidos como hora (só faz a guarda deixar passar).
"Hora do Brasil" não é reconhecida como fuso. "Só consigo depois das 5" recebe as duas opções mais uma vez
antes de seguir. O lead da Califórnia que diz "amanhã às 2" num dia que ninguém ofereceu ainda pode sair
marcado às 2 da conta. O que ele escreveu antes de uma resposta com citação, no mesmo lote, se perde antes
de chegar aqui (`separarTextoDoLead`).

**Testes:** `scripts/test-h145-so-marca-o-combinado.ts` (120) e as cenas da H145 em
`scripts/test-h140-turno-completo.ts`. Tirar do código, uma a uma, 145 proteções derruba algum teste em todas.

## H146 (2026-12-20): com o lead combinando, oferecer um horário novo não é repetir pergunta

**O que aconteceu.** Na conversa inteira do laboratório, com a oferta já feita duas vezes, o lead disse "Hoje
não consigo" e leu só "Sem problema!". A IA tinha oferecido outro dia, e a guarda de repetição (H88) apagou a
oferta, porque era a terceira. Com "O quanto antes" (H140) isso ficou frequente, mas o defeito é antigo e de toda
a frota. Casos reais:

- "Só depois das 6 pm" lia "Qual funciona melhor pra você?", sem horário nenhum.
- "12:00 pm / Sim" lia "Sem problema! Qual fica melhor pra vocês?".
- "Nenhum dos dois" lia só "Sem problema!".

**Decisão.** A conta da H88 continua decidindo: na terceira vez o turno é refeito e, se a IA insiste, a frase é
cortada. Com o lead combinando, a regra nova só libera (`turnRepeatVerdict`, opções `lead` e `falas`):

1. **Está combinando** (`leadCombinaHorario`): falou de tempo ("depois das 6", "sábado", "de folga") ou
   respondeu, em até 6 palavras, à oferta da nossa última fala ("sim", "a primeira", "nenhum dos dois"). Vale o
   que ele escreveu, sem o trecho nosso que ele cita, a linha de formulário e a data de nascimento. **Quem adia,
   recusa ou já marcou não está** ("vou pensar e te falo amanhã", "pode cancelar", "já marcamos").
2. **A mensagem traz dia ou hora que ele não leu** nas nossas 5 últimas falas (`trazHorarioNovo`): é avanço, sai.
   Na dúvida não é novidade: "segunda" e "amanhã" podem ser o mesmo dia.
3. **Não traz**: refaz 1 vez, com um recado próprio, porque ele já escolheu ou já recusou aqueles.
4. **A IA insistiu**: a mensagem sai inteira, até ele ter lido aqueles horários em 3 falas nossas. "Sem problema!"
   sozinho deixa o lead sem saída.
5. **Só a frase de horário é liberada** (`ehDeHorario`). Estado, nome, telefone, e-mail, idade e endereço seguem
   com duas perguntas no máximo, mesmo com o dia na frase ("pra confirmar terça às 8, me passa teu email?").
6. **O fecho sai junto com a oferta.** Quando a guarda corta a oferta de quem está em outro assunto, o "Qual fica
   melhor?" logo depois dela não pergunta nada e também sai.

**Por que só liberar.** Duas versões foram barradas na revisão independente. A primeira liberava toda frase de
horário: quem dizia "vou pensar e te falo amanhã" lia 8 ofertas em vez de 4. A segunda comparava só com a última
fala e tinha um teto próprio: a oferta antiga voltava, e quem escolhia depois da quinta oferta lia só "Perfeito!".
Nesta, a guarda nunca barra o que a H88 deixava passar, e a única coisa a mais que ela corta é o fecho sem a oferta
(um teste sorteia 20 mil conversas para provar). Isso vale para a guarda, não para a conversa inteira: ver os limites.

**O recado do turno refeito.** O primeiro texto dizia "o lead acabou de responder... se ele escolheu um". Para
quem respondia só "pode ser", a IA devolvia o raciocínio no lugar da mensagem ("O lead disse "pode ser" sem
especificar qual dos dois horários. Preciso perguntar...") em 4 de 20, e o recado da H88 em 1 de 20. O texto final
não chama a pessoa de lead e diz o que fazer na dúvida: 0 de 120. Como trava, turno refeito que fala "o lead" é
descartado (`falaSobreOLead`).

**Registro.** Todo turno em que a guarda age grava um só evento, com o rascunho: `turn_repeat_regenerated`,
`turn_repeat_stripped` ou `turn_repeat_kept` (saiu inteira). `mesma_oferta` diz qual recado foi. Quando a H88
barraria e a regra nova soltou, o evento é `turn_repeat_released`: é por ele que se vê se ela solta o que não devia.

**Conferido em conversas reais.** Em 75 dias a guarda agiu em 183 turnos. Em 44 a regra vê o lead combinando (5 por
engano: três com outro robô, um anúncio transcrito, um lead que dizia o fuso dos contatos que indicou), e em 33 a
frase barrada era de horário: 17 desses leads leram a mensagem cortada. Nos outros 139, lidos um a um, ninguém
combinava horário. O rascunho não ficava guardado, então não dá para dizer quantos dos 33 trariam horário novo.

**Limites conhecidos.** Nos três primeiros o lead pode ler uma oferta que a H88 seguraria, quando a IA erra o rascunho:

- **Ele já escolheu** ("pode ser a segunda") e o rascunho oferece outro dia: é dia novo, então sai, e nada é marcado.
  Em 75 dias seriam no máximo 3 leads, contra os 17 acima.
- **A hora que ele mesmo propôs** conta como nova na nossa resposta ("Às 8 não tenho. Tem segunda às 10...").
- **Número que não é horário:** "dura 1h" na nossa fala conta como hora nova; "em quantos dias sai?" na fala dele
  conta como combinação.
- Duas respostas citadas no mesmo lote, formulário sem "?:" e texto de PDF podem contar como fala do lead; "não"
  sozinho fica na conta de antes; um adiamento fora da lista ("hoje não, obrigada") conta como combinação.

**Testes.** `scripts/test-h146-combinar-horario.ts` (163), os 34 de `test-followup-repeat-guard.ts` e 17 situações
de turno inteiro em `test-h140-turno-completo.ts`, na produção e no laboratório. Tirar do código, um a um, 299
pedaços da regra derruba algum teste em todos.

## H147 (2026-12-20): a IA mandou para o lead o raciocínio dela no lugar da mensagem

**O que aconteceu.** Em 03/12 um lead leu: "Mas o lead disse "sábado dia 12" sem especificar o horário. Vou
perguntar qual horário prefere nesse dia antes de agendar." Em 28/07 outro leu: "O lead digitou "1" respondendo
a pergunta do nome 😄 vou perguntar de novo de forma natural". São 2 em 19.316 mensagens de 5 meses. É raro, mas
quem recebe entende que fala com um robô que comenta sobre ela.

**Decisão.** Em `processWithAI` (vale para a fila, o follow-up, o laboratório e as prévias): se a mensagem fala "o
lead" ou "a lead", o pedido é refeito 1 vez com um recado. Se a segunda vier quebrada ou a IA cair, sai a primeira:
turno mudo é pior.

- **Pedido de silêncio com o motivo escrito** ("[[NAO_ENVIAR]] O lead já disse que não quer", ou o mesmo texto com
  `should_send_message: false`) não é refeito, porque poderia virar mensagem para quem recusou. Fica só o marcador.
  Antes o motivo escapava: o follow-up só olha o marcador, e o turno de quem não ligou `allow_silent_turns` tira o
  marcador e manda o resto.
- **No rascunho da Marina quem lê é a equipe** (`leitorInterno`): "Segura esse: o lead está pedindo reembolso" é a
  resposta certa e fica como veio.
- **O recado diz o que fazer na dúvida**, porque é na dúvida que ela pensa alto. Medido no laboratório, 3 minutos
  por versão, nos dois agentes: sem essa frase, "Pode ser" (duas opções na mesa) marcava a primeira em 5 de 6; com
  "Se ficou em dúvida, pergunte a ela", perguntou qual em 12 de 12 respostas ambíguas e marcou em 12 de 12 claras.

## H148 (2026-12-20): dois follow-ups colados às 8h

**O que aconteceu.** A Hilda (Alves Cury) recebeu dois follow-ups às 08:00:39 e 08:00:53 de 20/12. A sequência
da Bruna nasceu em 19/12 às 17:52:30 (ET); o toque 2 caía às 22:07:30 e o 3 às 07:45:30, os dois fora da janela de
envio (8h às 21h no relógio do lead), e cada toque era empurrado sozinho para as 8h. Em 30 dias, 27 de 287 toques
enviados saíram menos de 10 minutos depois do anterior, em 21 leads de 5 agentes.

**Decisão.** `espacarNaJanela` (`janela-de-envio.ts`) leva a sequência inteira para a janela de uma vez: o toque que
colaria no anterior sai 4 horas depois dele, ou com a distância que tinha antes, se era menor, e volta para dentro
da janela. Vale para os dois modos (curva da IA e passos manuais), no fuso do lead e com o deslocamento do H133.

- **Só adia, e só o que colaria.** Nenhum toque sai antes do que sairia, e a sequência sem toque colado sai idêntica.
  O teste reproduz as 7 linhas reais de 5 leads e sorteia 4.000 sequências em 8 fusos, com troca de horário.
- **Por que 4 horas e não a distância original inteira.** Manter as 9h38 entre os toques 2 e 3 da Hilda levava o 3
  para 17:38 e arrastava o resto da semana para o fim da tarde (13:12, 20:29, 16:55). Com o teto, só o toque 3
  muda (12:00) e os outros saem como antes.
- **A regra é "colaria", não "o empurrado é maior".** Comparar o horário novo com o antigo mexia em toque que não
  colava nos fusos de meia hora, onde o ajuste da janela não cai na hora cheia.
- **Passos fora de ordem** (o banco aceita) saem como sempre saíram.
- **Fica de fora:** o adiamento do H141 (CRM fora do ar), que já dá lugar ao próximo toque quando ele chega em menos
  de 1 hora; e as sequências já gravadas, que não são recalculadas. A única pendente colada em 20/12, da Deysia
  (Bruna, toques 2 e 3 às 8h de 21/12), foi espaçada à mão para 8h e 12h.

## H149 (2026-12-23): entrega assinada pelo CRM não passa pelo limite por IP

**O que aconteceu.** Todas as IAs de lead ficaram surdas quatro vezes (09/11, 27/11, 12/12 e 21/12, sempre perto de
01:00 UTC). O CRM confere cada endereço a cada 3 dias: com mais de 10 mil entregas e menos de 90% de sucesso, avisa
na primeira vez e pausa a entrega na segunda. Quem derrubava a taxa era o nosso limite de 50 chamadas por minuto por
IP (F20): o CRM manda a frota inteira por poucos IPs. De 18 a 21/12 foram 114.989 entregas e 11.645 recusas, todas
429, nenhuma de outro tipo: 89,9%. Cada recusa ainda volta em até 12 novas tentativas, que passam pelo mesmo limite.

**Decisão.** `conferirAssinaturaDoCrm` (`webhooks/assinatura-crm.ts`) confere a assinatura Ed25519 que vem em toda
entrega (`X-GHL-Signature` sobre o corpo cru) e a entrega assinada nunca é recusada nem conta no limite. Quem chega
sem assinatura válida segue no limite de sempre.

- **Só libera, nunca recusa.** Se a conferência falhar (chave trocada, API de chaves fora), vale a regra antiga.
- **A chave troca, e trocou dois dias antes** (21/12/2026, 07:30 UTC). A atual está no código, e um kid desconhecido
  é buscado na API pública de chaves e fica na memória. A próxima troca não exige publicar nada.
- **A busca tem freio:** 1,5 s de prazo, 5 por minuto por instância e espera de 10 min para kid que não existe. O kid
  vem de fora: sem isso, chamada forjada viraria pedido de rede. O limite que sobra: logo depois de uma troca, alguém
  mandando 5 kids forjados por minuto a cada instância seguraria a chave nova, e a entrega voltaria ao limite por IP.
- **Conta no teto de gasto responde 200** (`skipped: cost_cap_reached`), não 402. O 402 não apareceu nas 114.989
  entregas, mas uma conta no teto com volume alto derrubaria a entrega de todas as outras. O preço: o 402 voltava em
  até 12 tentativas, e aumentar o teto a tempo recuperava a mensagem; agora ela não volta. Em 23/12 a conta que mais
  gastou no mês estava em 12% do teto.
- **Repetição não é barrada aqui.** A assinatura prova quem mandou, não que é a primeira vez. Mensagem repetida
  continua caindo no índice único de `ghl_message_id`.
- **`GHL_WEBHOOK_SECRET` saiu.** O CRM não assina com segredo compartilhado: configurar a variável, como a tela de
  saúde pedia, recusaria 100% das entregas. `WEBHOOK_REQUIRE_SIGNATURE=true` continua existindo e agora quer dizer
  "só entra o que o CRM assinou"; segue desligada, porque a ação Webhook de uma automação também pode chamar esta rota,
  e ela não assina.
- **De brinde,** cada entrega deixa de fazer de 2 a 3 idas ao banco.

**Testes:** `scripts/test-h149-webhook-assinado.ts` (62; no código anterior, 31 falham). Como medir a taxa e religar a
entrega: RUNBOOK, "IA de lead surda".

## H151 (2026-12-24): aviso atrasado de mensagem da própria IA não é "a equipe assumiu"

**O que aconteceu.** A IA do Alves Cury marcou a reunião da Ellen e, 18 minutos depois, se pausou sozinha. O CRM avisa a
mesma saída mais de uma vez (sent, delivered), e dois avisos da resposta da IA chegaram 19 min depois dela, com o "app +
dono do lead" que todo envio pelo WhatsApp dessa conta tem. O webhook (F51) só comparava com os envios dos últimos 90 s:
passado esse tempo, a mensagem da própria IA virava "a equipe escreveu". Em 45 dias, 52 pausas por esse caminho, todas
nessa conta: 43 certas, 3 em contatos nossos de teste e 6 leads calados por engano.

**Decisão.** Antes de pausar, o webhook pergunta se a mensagem já é conhecida (`saidaJaConhecida`, em
`queue/human-takeover.ts`):

- **É da IA** quando o id está entre os últimos 30 envios registrados. Sem id no registro (2ª bolha de um follow-up, cópia
  que o SMS da conta faz no WhatsApp), vale o texto, só contra envio registrado em volta da hora em que a mensagem entrou
  no CRM. A hora do aviso não conta: quem copia o texto da IA mais tarde continua pausando.
- **É de antes de alguém religar a IA** (GU-6): o aviso atrasado da equipe não desfaz a escolha. O F52 já fazia assim.
- **Na dúvida, pausa,** como antes: registro fora do ar, aviso sem id e sem data, áudio da equipe.
- **A lista de 90 s não cresceu.** Seria o conserto mais curto, e errado: com ela cheia, a cópia da confirmação automática
  (app, sem usuário) passaria por gente e a IA se pausaria logo depois de agendar.
- **Custo:** uma leitura a mais, só quando ia pausar.

**Fica de fora:** a mesma cópia da confirmação automática ainda conta como resposta de gente no `should-respond` (até 60
min de silêncio depois de agendar). Consertar faz a IA falar mais depois do agendamento, e isso pede teste próprio.

**Testes:** `scripts/test-h151-eco-atrasado.ts` (32, com os avisos reais da Ellen; no código anterior, 5 falham).

## H154 (2026-12-27): a IA não entra na conversa que a equipe já leva, e a pausa pode passar sozinha

**O que aconteceu.** Duas queixas opostas sobre a mesma regra (F52: a equipe escreveu, a IA para).

- **A IA entrou por cima.** Alves Cury, 26/12: a equipe falava com a Josy desde 21/12 e tinha escrito 12 min antes. A IA,
  que nunca tinha falado com ela, mandou "Vamos agendar logo então" e perguntou o estado. Onde a IA nunca falou, a regra
  pedia 2 respostas da equipe nas últimas 24 h (H132), lia só as 20 últimas mensagens e ignorava a saída "api", que é como
  o celular da equipe aparece nas contas do nosso motor. Em 60 dias, das 616 primeiras entradas da IA, 10 foram por cima
  da equipe: 7 respondendo o lead e 3 por gatilho nosso.
- **A IA parou e não voltou.** Vergus: um áudio do celular da equipe pausava a conversa para sempre, e o cliente pediu para
  isso acabar. Desligar a regra seria pior: dos 86 turnos calados desde 15/11, em 70 alguém da equipe tinha escrito na
  última hora. Só nos outros 16 a equipe já não estava na conversa.

**Decisão.**

- **No turno do lead, a conversa da equipe vale por 30 dias e conta a saída "api"** (`DIALOGO_NO_TURNO_DO_LEAD`). Continua
  pedindo 2 respostas, cada uma 15 s ou mais depois do lead, e a última há no máximo 72 h (MC-7). Turno proativo segue com
  a leitura curta: ali alguém pediu a IA pela etiqueta ou pela etapa.
- **Busca maior só quando muda a decisão** (`precisaDeMaisHistorico`): página cheia, a IA nunca falou e a conversa da equipe
  não aparece. Seriam 12 buscas em 60 dias na frota. Se falhar, decide com as 20.
- **Pausa que passa sozinha** (`handoff_policy.resume_after_human_silence`, opt-in, ausente em todos os agentes): a IA espera
  os minutos de `skip_if_human_replied_within_minutes` depois da última mensagem da equipe e volta a responder. Não grava
  pausa e não avisa ninguém, porque não há o que religar; o outro silêncio de 60 min (`human_replied_recently`) também para
  de avisar. O aviso de "o lead pediu uma pessoa" continua. No log é `should_respond_skip` com `equipe_conversando:Nmin`. As
  "mensagens que pausam o bot" continuam pausando de vez.
- **O que o lead escreve durante a espera não é respondido depois dela.** Nos 27 turnos de lead assim, a equipe voltou em
  25, e nos outros 2 não havia pergunta. Responder uma hora depois seria, quase sempre, responder um "Ok".
- **O botão da conversa lê igual ao turno.** E deixou de mostrar DESLIGADO quando a equipe não escreve há mais de 72 h: a IA
  já voltava a responder ali (MC-7), e quem olhava o botão achava que não.

**Fica de fora:** a entrada por gatilho nosso em cima da equipe; o modo estrito (H105), que continua definitivo; e a chave na
tela, que hoje é gravada direto na configuração (salvar o agente a preserva). A IA também não ouve o áudio que a equipe manda:
depois da espera, ela continua só pelo que está escrito. E o e-mail automático do calendário, que sai com o usuário da conta,
segue contando como a equipe: em 60 dias decidiu 1 das 106 pausas pelo histórico, e ali a equipe tinha marcado a reunião à mão.

**Testes:** `scripts/test-h154-equipe-na-conversa.ts` (71), com as 7 conversas reais sem o texto. Tirar do código, um a um, 37
pedaços: os testes pegam os 37. A regra nova rodada sobre as 616 entradas reais não calou ninguém que devia ser atendido.

## H157 (2026-12-28): quem já vinha conversando responde, não chega

**O que aconteceu.** A IA da Márcia ficou desligada de 10 a 24/12, a pedido dela. Quem chegou nesses dias foi saudado
pela automação e conversou, mas nada entrou na fila da IA. Na volta, a resposta dessas pessoas era a "1ª mensagem" para
a entrada pela automação (H90), que só olhava a fila: a IA calou e abriu os follow-ups de quem acabou de chegar. Em
28/12 o lead de final 6883 mandou os cinco dados e ia receber, 3 horas depois, o pedido dos mesmos dados; o de final
0142 respondeu "Ok" e entrou na mesma fila. Não é só do recesso: em 09/10 a de final 5830 mandou os dados 5 dias depois
da saudação e ficou 17 dias sem resposta.

**Decisão.** Antes de calar, a IA lê a conversa no CRM (`ultimaFalaNaConversa`, em `queue/conversa-anterior.ts`). Se o
lead já tinha escrito nos últimos 30 dias, o turno segue pelas regras de sempre: a IA responde, ou se pausa porque a
equipe já escreveu à mão. Fica em `execution_log` como `entry_is_reply`.

- **Opt-in por agente:** `agent_configs.welcome_flow.reply_is_not_entry = true`. Sem migração, e tirar a chave desliga.
- **Por que não para todos.** Na Jussara, em 196 das 215 entradas caladas que não são clique de anúncio a conta já tinha
  escrito para a pessoa: campanha ou conversa que a equipe dela tocava (li uma amostra de 60). Cerca de 100 passariam a
  ter resposta da IA. Pode ser bom ou ruim para ela, e essa escolha não é nossa.
- **Medido nas 634 entradas caladas da Márcia desde 05/09:** 600 continuam chegada e 32 viram resposta, todas de quem
  tinha escrito antes (27 pela mensagem; as 5 da etiqueta, H125, não passam por aqui). Duas não deram para ler.
- **A hora que conta é a da mensagem, não a do aviso** (que chega até 20 min depois), e os 3 min anteriores são a mesma
  chegada: o clique e o "oi" de logo depois.
- **Depois de 30 dias é chegada nova:** quem volta por outro anúncio meses depois.
- **CRM fora do ar: vale a fila,** ou seja, cala como antes. Quase sempre é chegada de verdade, e falar por cima da
  saudação é o defeito que o H90 consertou.

**Testes:** `scripts/test-h157-resposta-nao-e-entrada.ts` (24).

## H158 (2026-12-28): a hora que o lead aceitou é a que ele leu

**O que aconteceu.** A lead da Califórnia (final 1772, Márcia) leu "às 9:00 AM no seu horário (12:00 PM ET) ou às 11:00
AM no seu horário (2:00 PM ET)", respondeu "Pode ser amanhã às 9:00" e a IA marcou 9 da manhã de Nova York, 6 da manhã
dela. A equipe viu e corrigiu na manhã seguinte.

**Decisão.** A conferência do H145 (depois de oferecer dois horários, só marca um terceiro se o lead pediu) existia, mas
só no agente do quanto antes. Agora vale para todo agente quando o relógio do lead é outro (`leadEmOutroFuso`): o turno é
refeito uma vez com as duas opções e o horário de cada uma; se o modelo insistir, não marca e pergunta.

- **Só entra quando a nossa última fala tem duas opções claras,** com o horário da conta escrito em cada uma. No mesmo
  fuso, com reunião já marcada ou em turno sem agendamento, nada muda.
- **Medido nas 53 marcações com lead de estado fora do horário do leste desde 15/09:** pararia uma, a dela. As outras
  oito com duas opções claras passam, e as demais não são avaliadas. Li uma a uma as 15 em que a hora dita bate com o
  relógio da conta: desde o H115 (03/11), só esta estava errada.
- **Custo:** uma chamada a mais ao modelo, só quando ia marcar errado.

**Testes:** `scripts/test-h158-hora-que-o-lead-leu.ts` (20, com a oferta e a resposta reais).

## H160 (2026-12-28): a mensagem da equipe conta mesmo antes de a IA falar

**O que aconteceu.** Em 28/12, entre 8:20 e 8:36, a equipe da Márcia mandou à mão o lembrete para 11 leads que chegaram com
a IA desligada. Às 11:36 a IA mandou quase o mesmo texto para a de final 0142, e a cliente avisou do risco de bloqueio do
número. A trava "1 dono por conversa" do follow-up (F52) não segurou: onde a IA nunca falou, a última saída é lida como
automação de entrada, porque o celular da equipe chega ao CRM como "api" sem usuário, igual a uma integração.

**Decisão.** Opt-in `agent_configs.welcome_flow.team_before_ai = true`, para a conta em que a boas-vindas é um workflow do
CRM: ali ela vem marcada como "workflow", e o que sobra é a equipe (`equipeAntesDaIa`).

- **No lembrete:** a equipe escreveu desde o dia da chegada, a sequência é encerrada (`followup_skipped`, `team_before_ai`).
- **No turno do lead:** se ele só confirmou ("Ok"), a IA não entra (`team_ack_silenced`), uma vez só, como no H135. Sem
  isto o H157 trocaria o lembrete repetido de 3 horas depois por um pedido repetido 1 minuto depois.
- **Dado ou pergunta a IA responde,** mesmo com a equipe por perto. O de final 6883 mandou os cinco dados 2 min depois da
  equipe e ficou horas sem ninguém oferecer horário. Por isso não usei a espera de 60 min do handoff.
- **Conversa velha não conta:** só a partir de 24 h antes da chegada. Auto-resposta em menos de 15 s também não.
- **Medido nos 120 primeiros lembretes da Márcia que saíram sem a IA ter falado, desde 29/10:** seguraria 4, os dois de
  28/12 e dois em que a equipe tinha mandado áudio 27 e 39 min antes. Os outros 116 saem como hoje.

**Fica de fora:** Bruno (Alves Cury), que também abre pela automação mas com cópias do SMS no WhatsApp; e a Jussara, que já
usa o modo estrito (H105). Sem migração; tirar a chave desliga.

**Testes:** `scripts/test-h160-equipe-antes-da-ia.ts`.
