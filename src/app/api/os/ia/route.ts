/**
 * POST /api/os/ia — chamada de IA feita pelo Spark OS, cobrada na carteira da
 * conta pelo MESMO pipeline do SparkBot (trackAndCharge: usage_records, cap
 * mensal, markup, wallet block, retry).
 *
 * Por que aqui e não no OS: a chave da IA e o app/medidor do Marketplace
 * vivem nesta plataforma. O OS manda o pedido pronto (modelo, ferramentas,
 * mensagens) e recebe a resposta da Anthropic como veio; o uso é cobrado da
 * location que pediu. Primeiro uso: leitura do PDF da aplicação (app Aplicação
 * do OS, 2026-12-15).
 *
 * AUTH: bearer `SPARKZAP_INBOUND_TOKEN` (o mesmo segredo da ponte OS → SparkZap,
 * que o OS já tem como SPARKBOT_INBOUND_TOKEN), comparado em tempo constante.
 * FAIL-CLOSED: sem a env, recusa tudo.
 *
 * Body: { location_id, action_type, request: { model, max_tokens, messages,
 *         tools?, tool_choice?, system? } }
 * Resposta: { ok: true, message: <Anthropic Message>, charge: {...} }
 */
import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { createAdminClient } from "@/lib/supabase/admin";
import { trackAndCharge } from "@/lib/billing/charge";
import { reportError } from "@/lib/admin-signals/report-error";
import { resolvePrimaryHub } from "@/lib/account-assistant/hub-resolver";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const LOCATION = /^[A-Za-z0-9]{10,40}$/;
const ACAO = /^[a-z_]{3,40}$/;
const MAX_TOKENS = 16_000;

function timingSafeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

function bearerOf(req: NextRequest): string {
  const m = /^Bearer\s+(.+)$/i.exec((req.headers.get("authorization") || "").trim());
  return m ? m[1].trim() : "";
}

/** Agente a quem o uso fica atribuído: o SparkBot da location, senão o hub. */
async function agenteDaCobranca(locationId: string): Promise<string | null> {
  const db = createAdminClient();
  const { data } = await db.from("agents").select("id,type").eq("location_id", locationId).limit(10);
  const proprio = (data ?? []).find((a) => a.type === "account_assistant") ?? (data ?? [])[0];
  if (proprio?.id) return proprio.id as string;
  return (await resolvePrimaryHub())?.agentId ?? null;
}

export async function POST(req: NextRequest) {
  const expected = process.env.SPARKZAP_INBOUND_TOKEN?.trim();
  if (!expected) return NextResponse.json({ ok: false, error: "misconfigured" }, { status: 503 });
  if (!timingSafeEq(bearerOf(req), expected)) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });

  let body: { location_id?: unknown; action_type?: unknown; request?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }
  const locationId = typeof body.location_id === "string" ? body.location_id.trim() : "";
  const actionType = typeof body.action_type === "string" ? body.action_type.trim() : "";
  const pedido = body.request;
  if (!LOCATION.test(locationId) || !ACAO.test(actionType) || !pedido || typeof pedido !== "object") {
    return NextResponse.json({ ok: false, error: "invalid_request" }, { status: 400 });
  }
  const model = typeof pedido.model === "string" ? pedido.model : "";
  if (!/^claude-/.test(model)) return NextResponse.json({ ok: false, error: "invalid_model" }, { status: 400 });

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return NextResponse.json({ ok: false, error: "ai_not_configured" }, { status: 503 });

  // A location precisa estar nesta plataforma: usage_records tem FK pra ela, e
  // é dela que sai o company_id da cobrança.
  const db = createAdminClient();
  const { data: loc } = await db.from("locations").select("location_id,company_id").eq("location_id", locationId).maybeSingle();
  const companyId = (loc?.company_id as string | undefined) ?? process.env.GHL_COMPANY_ID ?? "";

  let message: Anthropic.Message;
  try {
    const cliente = new Anthropic({ apiKey, maxRetries: 2 });
    message = await cliente.messages.create({
      ...(pedido as unknown as Anthropic.MessageCreateParamsNonStreaming),
      model,
      max_tokens: Math.min(MAX_TOKENS, Number(pedido.max_tokens) || 4000),
      stream: false,
    });
  } catch (e) {
    const status = e instanceof Anthropic.APIError ? (e.status ?? 502) : 502;
    console.error("[os-ia] anthropic", actionType, locationId, status, e instanceof Error ? e.message.slice(0, 300) : e);
    return NextResponse.json({ ok: false, error: "ai_failed", status, detail: e instanceof Error ? e.message.slice(0, 200) : "" }, { status: status === 400 ? 400 : 502 });
  }

  // Cobra pelo pipeline do SparkBot. Não bloqueia a resposta se falhar.
  let charge: { charged: boolean; reason?: string } = { charged: false };
  try {
    const agentId = loc ? await agenteDaCobranca(locationId) : null;
    if (!loc) charge = { charged: false, reason: "location_not_registered" };
    else if (!agentId) charge = { charged: false, reason: "no_agent" };
    else {
      const u = message.usage;
      const cached = u.cache_read_input_tokens ?? 0;
      const created = u.cache_creation_input_tokens ?? 0;
      await trackAndCharge({
        locationId,
        companyId,
        agentId,
        actionType,
        model,
        // prompt_tokens inclui o cache (convenção do llm-client.ts).
        promptTokens: u.input_tokens + cached + created,
        completionTokens: u.output_tokens,
        cachedTokens: cached,
        cacheCreationTokens: created,
        usesCustomKey: false,
      });
      charge = { charged: true };
    }
    if (!charge.charged) {
      reportError({ title: `OS IA sem cobrança: ${charge.reason}`, feature: "os-ia", severity: "medium", error: new Error(charge.reason), metadata: { location_id: locationId, action_type: actionType } });
    }
  } catch (e) {
    console.warn("[os-ia] billing falhou (não-bloqueante):", e instanceof Error ? e.message : e);
    reportError({ title: "OS IA: billing falhou", feature: "os-ia", severity: "medium", error: e });
    charge = { charged: false, reason: "billing_error" };
  }

  console.info("[os-ia]", actionType, locationId, model, message.usage.input_tokens, message.usage.output_tokens, charge.charged ? "cobrado" : charge.reason);
  return NextResponse.json({ ok: true, message, charge });
}
