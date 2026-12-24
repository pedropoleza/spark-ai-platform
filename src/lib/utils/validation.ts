import { z } from "zod";
import { CUSTOM_INSTRUCTIONS_CAP, CONVERSATION_EXAMPLES_CAP } from "@/lib/ai/prompt-caps";
import { ANTECEDENCIA_MAXIMA_MIN } from "@/lib/queue/quanto-antes";

// SSO
// company_id é OPCIONAL (Pedro 2026-06-02 — fix custom menu link tela branca):
// GHL Custom Menu Link só interpola {{user.id}} e {{location.id}}, não tem
// placeholder pra company_id. Quando vazio, o handler descobre via tabela
// locations (populada pelo install OAuth). Fail-closed se nem isso achar.
export const ssoSchema = z.object({
  user_id: z.string().min(1),
  company_id: z.string().min(1).optional().or(z.literal("")),
  location_id: z.string().min(1),
});

// Criar agente
export const createAgentSchema = z.object({
  type: z.enum(["sales_agent", "recruitment_agent", "account_assistant"]),
});

// Atualizar agente
export const updateAgentSchema = z.object({
  status: z.enum(["active", "inactive"]).optional(),
  name: z.string().min(1).max(255).optional(),
});

// Targeting rule
const targetingRuleSchema = z.object({
  id: z.string(),
  type: z.enum(["tag", "custom_field", "pipeline_stage", "message", "attribution"]),
  tag: z.string().optional(),
  custom_field_key: z.string().optional(),
  custom_field_value: z.string().optional(),
  pipeline_id: z.string().optional(),
  pipeline_stage_id: z.string().optional(),
  // type="message" (Pedro 2026-06-17): filtro por conteúdo da mensagem.
  message_operator: z
    .enum(["contains", "not_contains", "eq", "starts_with", "ends_with", "in", "matches_regex"])
    .optional(),
  message_value: z.string().optional(),
  message_values: z.array(z.string()).optional(),
  case_sensitive: z.boolean().optional(),
  // type="attribution" (Pedro 2026-08-11): filtro por ORIGEM do contato.
  // Precisa estar AQUI: z.object() estripa chave desconhecida e a rota persiste
  // o body VALIDADO — foi assim que o require_contact_before_booking sumia (H72).
  attribution_field: z
    .enum([
      "any", "sessionSource", "medium", "campaign", "campaignId", "adId",
      "adSetId", "utmCampaign", "utmMedium", "utmContent", "referrer", "url",
    ])
    .optional(),
  attribution_operator: z
    .enum([
      "contains", "not_contains", "eq", "starts_with", "ends_with", "in",
      "matches_regex", "is_set", "not_set",
    ])
    .optional(),
  attribution_value: z.string().optional(),
  attribution_values: z.array(z.string()).optional(),
  attribution_scope: z.enum(["first", "last"]).optional(),
  // H81 (2026-08-26): inverte a folha (exclusão). Precisa estar AQUI pelo mesmo
  // motivo do bloco acima — z.object() estripa chave desconhecida e a rota
  // persiste o body VALIDADO (foi assim que o require_contact_before_booking
  // sumia, H72). Sem esta linha, salvar pelo painel APAGA a trava de exclusão.
  negate: z.boolean().optional(),
});

// Composição E/OU v2 (Pedro 2026-06-17). targeting_rules aceita o array flat
// legado OU este set versionado — back-compat (ver normalizeTargeting).
const targetingRuleSetSchema = z.object({
  version: z.literal(2),
  match: z.enum(["all", "any"]),
  groups: z.array(
    z.object({
      id: z.string(),
      match: z.enum(["all", "any"]),
      rules: z.array(targetingRuleSchema),
    }),
  ),
});
const targetingRulesUnion = z.union([z.array(targetingRuleSchema), targetingRuleSetSchema]);

// Data field
const dataFieldSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  required: z.boolean(),
  type: z.enum(["text", "date", "boolean", "select"]),
  options: z.array(z.string()).optional(),
  sync_to_ghl: z.boolean().optional(),
  ghl_field_id: z.string().optional(),
  ghl_field_key: z.string().optional(),
  skip_if_filled: z.boolean().optional(),
});

// Follow-up step
const followUpStepSchema = z.object({
  delay_minutes: z.number().min(1),
  custom_message: z.string().optional(),
});

// Follow-up config
const followUpConfigSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(["ai_auto", "manual"]),
  intensity: z.number().min(1).max(10),
  max_attempts: z.number().min(1).max(20),
  min_delay_minutes: z.number().min(1).optional(),
  max_delay_minutes: z.number().min(1).optional(),
  custom_prompt: z.string().optional(),
  manual_steps: z.array(followUpStepSchema),
  // H110: follow-up abre na entrada pela automação (opt-in). Fora do zod, o PUT
  // descartava a chave no Salvar (achado do test-salvar-config-agentes em 03/11).
  start_on_entry: z.boolean().optional(),
  // H124: desqualifica e dispara as automações do toque terminal sem resposta
  // (opt-in). Fora do zod, o Salvar do painel apagava a chave em silêncio.
  disqualify_after_final: z.boolean().optional(),
  // H123: toque pelo SMS da conta depois da janela de 24 h do WhatsApp (opt-in).
  fallback_sms_after_window: z.boolean().optional(),
});

// Working hours
const workingHoursDaySchema = z.object({
  enabled: z.boolean(),
  start: z.string().regex(/^\d{2}:\d{2}$/),
  end: z.string().regex(/^\d{2}:\d{2}$/),
});

const workingHoursSchema = z
  .object({
    enabled: z.boolean(),
    timezone: z.string().min(1),
    mode: z.enum(["only_during", "only_outside"]),
    schedule: z.record(z.string(), workingHoursDaySchema),
  })
  // Início TEM que ser antes do fim (Pedro 2026-07-03, caso Fabiana: 23:00→22:00 =
  // janela impossível). "HH:MM" 24h zero-padded comparam como string. Gateado pelo
  // MÓDULO (wh.enabled): com o horário DESLIGADO, config LEGADA com dia inválido
  // ainda salva — espelha o guard client-side (agent-detail-view). Fix review de
  // deploy 2026-07-15: antes o .refine ficava no DIA e o server rejeitava o PUT
  // inteiro mesmo com o módulo OFF (conta legada não conseguia salvar NADA).
  .superRefine((wh, ctx) => {
    if (!wh.enabled) return;
    for (const [day, d] of Object.entries(wh.schedule)) {
      if (d.enabled && d.start >= d.end) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["schedule", day, "end"],
          message: "O horário de início tem que ser antes do fim.",
        });
      }
    }
  });

// Agent config update
// Limites de tamanho em campos free-text que vão parar no prompt da IA.
// Objetivo: prevenir prompt injection abusivo + cortar custo de tokens.
const personalitySchema = z.object({
  name: z.string().max(100),
  identity_mode: z.enum(["assistant", "human"]),
  greeting_style: z.string().max(500),
  farewell_style: z.string().max(500),
  language: z.string().max(50),
  persona_description: z.string().max(2000),
  // H119: teto de bolhas por agente (sem campo no painel; o Salvar preserva).
  max_bubbles: z.number().int().min(1).max(5).optional(),
  // H134: data mês/dia para lead nos EUA (sem campo no painel; o Salvar preserva).
  date_format: z.enum(["br", "us"]).optional(),
  // H150: cumprimenta na 1ª resposta (sem campo no painel; o Salvar preserva).
  greet_first_reply: z.boolean().optional(),
});

/**
 * Array de itens com `id` que pode faltar: aceita sem id e GERA um. Quem cria
 * regra/automação por script ou SQL não põe id, e o painel usa o id pra editar e
 * remover — sem ele, o save inteiro do agente caía com "expected string, received
 * undefined" (fix bug observado em prod 2026-10-13).
 */
function comIdGerado<T extends z.ZodRawShape>(item: z.ZodObject<T>) {
  return z.array(item).transform((itens) =>
    itens.map((it) => {
      const atual = (it as { id?: string }).id;
      return { ...it, id: atual && atual.trim() ? atual : Math.random().toString(36).slice(2, 10) };
    }),
  );
}

export const updateAgentConfigSchema = z.object({
  personality: personalitySchema.nullable().optional(),
  targeting_rules: targetingRulesUnion.nullable().optional(),
  enabled_channels: z.array(z.enum(["SMS", "WhatsApp", "Instagram", "Email"])).nullable().optional(),
  calendar_id: z.string().nullable().optional(),
  tone_creativity: z.number().min(0).max(100).nullable().optional(),
  tone_formality: z.number().min(0).max(100).nullable().optional(),
  tone_naturalness: z.number().min(0).max(100).nullable().optional(),
  tone_aggressiveness: z.number().min(0).max(100).nullable().optional(),
  objective: z.enum(["qualification_only", "qualification_and_booking", "booking_only"]).nullable().optional(),
  data_fields: z.array(dataFieldSchema).nullable().optional(),
  ai_model: z.string().min(1).max(100).nullable().optional(),
  // F31 (Pedro 2026-05-28): caps alinhados com o sales-prompt-builder. Fix bug
  // observado em prod 2026-10-13: o runtime subiu pra 16000 em 31/08 e este zod
  // ficou em 8000 — todo agente com instrução maior parou de salvar pelo painel.
  // Agora os três (UI, zod, runtime) leem de prompt-caps.ts.
  custom_instructions: z.string().max(CUSTOM_INSTRUCTIONS_CAP).nullable().optional(),
  conversation_examples: z.string().max(CONVERSATION_EXAMPLES_CAP).nullable().optional(),
  knowledge_base_instructions: z.string().max(10000).nullable().optional(),
  system_prompt_override: z.string().max(20000).nullable().optional(),
  debounce_seconds: z.number().min(5).max(60).nullable().optional(),
  // H80: janela de free-slots por agente (dias). Máx 31 = limite do free-slots do Spark Leads.
  slot_window_days: z.number().int().min(1).max(31).nullable().optional(),
  // H140: antecedência mínima dos horários oferecidos (minutos). NULL = sem corte.
  slot_min_notice_minutes: z.number().int().min(0).max(ANTECEDENCIA_MAXIMA_MIN).nullable().optional(),
  max_messages_per_conversation: z.number().min(10).max(200).nullable().optional(),
  working_hours: workingHoursSchema.nullable().optional(),
  follow_up_config: followUpConfigSchema.nullable().optional(),
  post_booking: z.object({
    // Defensivo: ainda que default seja sempre completo, fica .optional()
    // pra não quebrar se admin manda partial via PATCH-style.
    behavior: z.enum(["stop_and_handoff", "continue_until_appointment"]).optional(),
    handoff_message: z.string().optional(),
    allow_reschedule: z.boolean().optional(),
    // Fix bug observado em prod 2026-08-06 (caso Richify): faltava aqui, e o
    // z.object() STRIPA chave desconhecida. Como a rota persiste o body VALIDADO
    // e a UI manda `post_booking` inteiro, todo save do painel apagava o gate de
    // "pedir contato antes de agendar" (caso Marina) direto no banco.
    require_contact_before_booking: z.boolean().optional(),
  }).nullable().optional(),
  timezone_config: z.object({
    use_location_default: z.boolean().optional(),
    custom_timezone: z.string().optional(),
    // F33 (Pedro 2026-05-28): `confirm_before_booking` mantido tolerável no
    // zod (ignora se vier de config antigo) mas runtime NÃO usa. UI removida.
    // Se for re-introduzir, plumbar em sales-prompt-builder.buildBookingSection.
    confirm_before_booking: z.boolean().optional(),
    auto_detect_from_state: z.boolean().optional(),
    // H140: sem isto o z.object() tira a chave e um save do painel desligaria o fuso no contato.
    sync_contact_timezone: z.boolean().optional(),
  }).nullable().optional(),
  // F37 (Pedro 2026-05-29): Lead awareness + handoff inteligente.
  lead_history_config: z
    .object({
      enabled: z.boolean(),
      messages_count: z.number().int().min(5).max(50),
      include_notes: z.boolean(),
      include_opportunities: z.boolean(),
      include_tags: z.boolean(),
    })
    .nullable()
    .optional(),
  handoff_policy: z
    .object({
      enabled: z.boolean(),
      skip_if_human_replied_within_minutes: z.number().int().min(0).max(1440),
      skip_if_lead_requested_human: z.boolean(),
      notify_rep_via_sparkbot: z.boolean(),
      // H85: aviso quando o LLM fecha o turno em handed_off. Tem que estar AQUI —
      // z.object() estripa chave desconhecida e a rota persiste o body VALIDADO,
      // que foi como o require_contact_before_booking sumia (H72).
      notify_rep_on_llm_handoff: z.boolean().optional(),
      notify_on_opp_stage_closed: z.boolean(),
      custom_keywords_handoff: z.array(z.string().max(80)).max(30),
    })
    .nullable()
    .optional(),
  automations: comIdGerado(z.object({
    id: z.string().min(1).optional(),
    event: z.string().optional(),
    event_label: z.string().optional(),
    trigger: z
      .union([
        z.object({
          kind: z.literal("event"),
          event: z.string(),
          event_label: z.string().optional(),
        }),
        z.object({
          kind: z.literal("on_data_field_set"),
          field_key: z.string().min(1),
          operator: z.enum(["any_value", "equals", "contains", "matches_regex"]),
          value: z.string().optional(),
        }),
        // H62: trigger "agente ativado pro contato" (sem params).
        z.object({
          kind: z.literal("agent_activated"),
        }),
      ])
      .optional(),
    actions: z.array(
      z.object({
        type: z.enum([
          "add_tag",
          "remove_tag",
          "move_pipeline",
          // Fix bug observado em prod 2026-10-13: o reaction-engine executa
          // create_opportunity, mas o enum não tinha → 5 automações em uso
          // (Agente de Carreira da Márcia e outro agente) travavam o save do
          // painel inteiro.
          "create_opportunity",
          "update_field",
          "send_media",
          "send_text_fixed",
          "pause_ai",
          "webhook",
        ]),
        tag: z.string().optional(),
        pipeline_id: z.string().optional(),
        stage_id: z.string().optional(),
        // create_opportunity: sem esta linha o z.object() estriparia o nome e
        // salvar pelo painel trocaria "Lead Carreira" pelo default "Novo lead".
        opportunity_name: z.string().optional(),
        // H124: trava de etapa de origem (ids). Fora do zod, o Salvar apagava.
        only_from_stage_ids: z.array(z.string().min(1)).max(50).optional(),
        field_key: z.string().optional(),
        field_value: z.string().optional(),
        media_id: z.string().optional(),
        media_caption: z.string().optional(),
        text: z.string().optional(),
        pause_minutes: z.number().int().min(0).max(10080).optional(),
        webhook_url: z.string().url().optional(),
      })
    ),
  })).nullable().optional(),
  specialist_name: z.string().nullable().optional(),
  specialist_role: z.string().nullable().optional(),
  check_legal_docs: z.boolean().nullable().optional(),
  preferred_time_slot: z.string().nullable().optional(),
  // id opcional + gerado: regra criada fora do painel (script/SQL) não tem id, e
  // exigir travava o save do agente inteiro (caso Alves Cury/Márcia, 2026-10-13).
  deactivation_rules: comIdGerado(z.object({
    id: z.string().min(1).optional(),
    type: z.enum(["tag_added", "tag_removed", "custom_field_equals"]),
    tag: z.string().optional(),
    field_key: z.string().optional(),
    field_value: z.string().optional(),
  })).nullable().optional(),
  handoff_messages: comIdGerado(z.object({
    id: z.string().min(1).optional(),
    label: z.string().min(1).max(100),
    text: z.string().min(1).max(2000),
    auto_deactivate: z.boolean(),
  })).nullable().optional(),
  auto_pause_on_human_message: z.boolean().nullable().optional(),
  enable_audio_transcription: z.boolean().nullable().optional(),
  enable_image_analysis: z.boolean().nullable().optional(),
  enable_pdf_reading: z.boolean().nullable().optional(),
  enable_summary_notes: z.boolean().nullable().optional(),
  notifications: z.object({
    // Mesmo padrão do quiet_hours (fixed 2026-05-03): legacy DB pode ter
    // notifications: {} ou parcial. Sales/recruitment carregam SELECT *
    // e re-mandam tudo no PUT. Required interno = quebra save.
    on_qualified: z.boolean().optional(),
    on_booked: z.boolean().optional(),
    on_handed_off: z.boolean().optional(),
    on_error: z.boolean().optional(),
    notification_email: z.string().optional(),
    // H83 (2026-08-26): aviso por WhatsApp quando o atendimento TRAVA (turno
    // estourou, envio falhou, IA se pausou). Tem que estar AQUI — z.object()
    // estripa chave desconhecida e a rota persiste o body VALIDADO, que foi como
    // o require_contact_before_booking sumia (H72). Sem esta linha, salvar pelo
    // painel APAGARIA o destinatário do alerta em silêncio.
    alerta_whatsapp: z
      .object({
        enabled: z.boolean().optional(),
        phone: z.string().max(30).optional(),
        motivos: z
          .array(z.enum(["turno_falhou", "envio_falhou", "ia_pausada", "passou_pra_humano"]))
          .optional(),
      })
      .optional(),
  }).nullable().optional(),
  // Sparkbot-specific configs (added 2026-05-03 — Pedro Sprint 1)
  // IMPORTANTE: schemas precisam aceitar PARCIAIS — sales/recruitment salvam
  // a config inteira (loaded de SELECT *), incluindo `quiet_hours: {}`
  // legacy. Se exigirmos campos required dentro do objeto, save de
  // recruitment quebra com "expected boolean, received undefined".
  confirmation_mode: z.enum(["always", "medium_and_high", "high_only"]).nullable().optional(),
  no_response_threshold: z.number().int().min(1).max(20).nullable().optional(),
  quiet_hours: z.object({
    enabled: z.boolean().optional(),
    start: z.string().optional(),       // "HH:MM"
    end: z.string().optional(),         // "HH:MM"
    timezone: z.string().optional(),
    days: z.array(z.number().int().min(0).max(6)).optional(),
  }).nullable().optional(),
  allowed_ghl_users: z.array(z.object({
    ghl_user_id: z.string().optional(),
    name: z.string().optional(),
    phone: z.string().optional(),
  })).nullable().optional(),
  daily_proactive_limit: z.number().int().min(0).max(100).nullable().optional(),
  fallback_model: z.string().min(1).max(100).nullable().optional(),
  disabled_tools: z.array(z.string().min(1).max(80)).max(60).nullable().optional(),
  enabled_kbs: z.array(z.enum(["national_life_group", "agency_brazillionaires"])).nullable().optional(),
  // Prospecção (agente de lead inicia conversas) — review de lógica 2026-05-26.
  outreach_config: z.object({
    enabled: z.boolean().optional(),
    tag_filter: z.object({
      tags: z.array(z.string().max(80)).max(50).optional(),
      match: z.enum(["any", "all"]).optional(),
    }).nullable().optional(),
    rate_per_hour: z.number().min(1).max(500).optional(),
    daily_cap: z.number().min(1).max(5000).optional(),
    respect_working_hours: z.boolean().optional(),
    opening_message: z.string().max(2000).optional(),
  }).nullable().optional(),
});

// Feedback
export const createFeedbackSchema = z.object({
  agent_id: z.string().min(1),
  rating: z.enum(["positive", "negative"]),
  ai_message: z.string().min(1).max(10000),
  user_message: z.string().max(10000).nullable().optional(),
  suggestion: z.string().max(5000).nullable().optional(),
  context: z.string().max(20000).nullable().optional(),
});

export const updateFeedbackSchema = z.object({
  id: z.string().min(1),
  agent_id: z.string().min(1),
  rating: z.enum(["positive", "negative"]).optional(),
  suggestion: z.string().max(5000).nullable().optional(),
});

// Teste do agente
export const testAgentSchema = z.object({
  agent_id: z.string().min(1),
  message: z.string().min(1),
  conversation_history: z.string().optional(),
  collected_data: z.record(z.string(), z.string()).optional(),
  execute_actions: z.boolean().optional(),
  contact_id: z.string().optional(),
});

// Webhook inbound
export const webhookSchema = z.object({
  locationId: z.string().optional(),
  location_id: z.string().optional(),
  contactId: z.string().optional(),
  contact_id: z.string().optional(),
  body: z.string().optional(),
  message: z.string().optional(),
  direction: z.string().optional(),
}).passthrough();

/**
 * Valida body com schema Zod. Retorna parsed data ou erro.
 */
export function validateBody<T>(schema: z.ZodSchema<T>, body: unknown): { data: T; error: null } | { data: null; error: string } {
  const result = schema.safeParse(body);
  if (result.success) {
    return { data: result.data, error: null };
  }
  const messages = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
  return { data: null, error: messages };
}
