import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth/sso";
import { createAdminClient } from "@/lib/supabase/admin";
import { religarIaNaConversa } from "@/lib/agents/retomar-ia";

// H62: o resume roda as automações de ativação em série (webhook da regra pode
// segurar até 8s) — garante folga pra rota responder.
export const maxDuration = 30;

/**
 * Retoma a IA de uma conversa de lead pausada: limpa ai_paused_at/
 * ai_paused_reason e volta status pra 'active' (inverso do auto-pause do
 * webhook). Ação iniciada pelo admin, reversível. Usado pela aba "Pausadas"
 * do /hub (feedback Pedro 1c). O SparkBot faz o mesmo por `resume_lead_ai` (H153).
 *
 * Anti-IDOR: confere que o agente pertence à location da sessão antes de mexer.
 */
export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Nao autenticado" }, { status: 401 });
  }

  const body = await request.json().catch(() => ({}));
  const agentId = String(body.agent_id || "");
  const contactId = String(body.contact_id || "");
  if (!agentId || !contactId) {
    return NextResponse.json({ error: "agent_id e contact_id obrigatórios" }, { status: 400 });
  }

  const supabase = createAdminClient();
  const { data: agent } = await supabase
    .from("agents")
    .select("id, location_id")
    .eq("id", agentId)
    .maybeSingle();
  if (!agent || agent.location_id !== session.locationId) {
    return NextResponse.json({ error: "Agente não encontrado ou sem acesso" }, { status: 403 });
  }

  const r = await religarIaNaConversa(supabase, { agentId, locationId: session.locationId, contactId });
  if (!r.ok) {
    return NextResponse.json({ error: r.erro }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
