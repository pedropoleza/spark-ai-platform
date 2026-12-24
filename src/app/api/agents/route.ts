import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/sso";
import { createServerClient } from "@/lib/supabase/server";
import { DEFAULT_PERSONALITY, DEFAULT_SALES_DATA_FIELDS, DEFAULT_RECRUITMENT_DATA_FIELDS } from "@/types/agent";
import { createAgentSchema, validateBody } from "@/lib/utils/validation";
import { errorResponse, unauthorized } from "@/lib/utils/api";
import { checkAgentEntitlement } from "@/lib/agent-platform/entitlements";
import { reportError } from "@/lib/admin-signals/report-error";

// GET /api/agents - Listar agentes da location
export async function GET() {
  const session = await getSession();
  if (!session) return unauthorized();

  const supabase = createServerClient();
  const { data: agents, error } = await supabase
    .from("agents")
    .select("*")
    .eq("location_id", session.locationId)
    .order("created_at");

  if (error) return errorResponse(error.message, 500, "db_error");

  return NextResponse.json({ agents });
}

// POST /api/agents - Criar agente
export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return unauthorized();

  const body = await request.json();
  const { data: validated, error: validationError } = validateBody(createAgentSchema, body);
  if (validationError || !validated) {
    return errorResponse(validationError || "Dados inválidos", 400, "invalid_body");
  }
  const { type } = validated;

  // Plataforma Modular (Fase 0): gate de entitlement. SparkBot é incluso;
  // lead-facing (venda/recrut/custom) exige entitlement ativo OU admin.
  // Flag-gated (AGENT_ENTITLEMENTS_ENFORCED) — com flag OFF só loga, não bloqueia.
  const entitlement = await checkAgentEntitlement({
    locationId: session.locationId,
    agentType: type,
    isAdmin: session.isAdmin,
  });
  if (!entitlement.allowed) {
    return errorResponse(
      "Esse agente é um módulo adicional e ainda não está liberado pra esta conta. " +
        "Fale com o suporte pra ativar.",
      403,
      "entitlement_required",
    );
  }

  const supabase = createServerClient();

  // Criar agente
  const { data: agent, error: agentError } = await supabase
    .from("agents")
    .insert({
      location_id: session.locationId,
      type,
      status: "active",
      name: type === "sales_agent" ? "Agente de Vendas" : type === "recruitment_agent" ? "Agente de Recrutamento" : "Assistente de Conta",
    })
    .select()
    .single();

  if (agentError) {
    if (agentError.code === "23505") {
      return errorResponse("Já existe um agente deste tipo para esta location", 409, "duplicate_agent");
    }
    return errorResponse(agentError.message, 500, "db_error");
  }

  // Criar config padrao — data_fields ESPECÍFICOS do tipo.
  const defaultDataFields = type === "recruitment_agent"
    ? DEFAULT_RECRUITMENT_DATA_FIELDS
    : DEFAULT_SALES_DATA_FIELDS;

  const defaultConfigPayload: Record<string, unknown> = {
    agent_id: agent.id,
    personality: DEFAULT_PERSONALITY,
    data_fields: defaultDataFields,
  };

  // Recrutamento: preferência de horário tarde/noite + papel default
  if (type === "recruitment_agent") {
    defaultConfigPayload.preferred_time_slot = "afternoon_evening";
    defaultConfigPayload.specialist_role = "especialista";
  }

  const { error: configError } = await supabase
    .from("agent_configs")
    .insert(defaultConfigPayload);

  if (configError) {
    console.error("Erro ao criar config padrao:", configError);
    // F49 (review 2026-06-05): config insert falhou MAS o agente já foi criado →
    // agente sem config = quebrado. Surface pro admin (era silencioso).
    reportError({
      title: "Agente criado SEM config (insert agent_configs falhou)",
      feature: "agents-create",
      severity: "high",
      error: configError,
    });
  }

  return NextResponse.json({ agent }, { status: 201 });
}
