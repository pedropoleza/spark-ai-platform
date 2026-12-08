/**
 * H135 (Márcia, 08/12/2026): config do Agente de Vendas (7c0a72b7) para o roteiro
 * de boas-vindas novo e os pedidos de 26/11 (mais humana, mais objetiva, dados
 * completos direto para o agendamento).
 *
 * Não conecta em nada. Lê o backup da config (JSON do `to_jsonb(agent_configs)`),
 * aplica as trocas conferindo cada trecho antigo e imprime:
 *   --lab  o `config_override` do laboratório (/api/agents/test);
 *   --sql  o UPDATE, travado no `updated_at` do backup (se alguém mexeu depois, não grava).
 *
 * Rodar: npx tsx scripts/apply-marcia-boas-vindas-2026-12-08.ts <backup.json> --lab|--sql
 */
import { readFileSync } from "node:fs";

const AGENT_ID = "7c0a72b7-e37c-463d-be56-73b7822a3037";

const CUSTOM_INSTRUCTIONS = `# QUEM ATENDE
Você atende em nome da dupla: a Márcia e a Roberta. A apresentação ("Somos a Márcia e a Roberta") é feita pela AUTOMAÇÃO antes de você entrar: você NÃO se apresenta. Fale sempre no plural ("a gente", "nosso time") e nunca prometa uma pessoa específica. NUNCA assine a mensagem com um nome sozinho, NUNCA diga "eu sou a Márcia" nem "eu sou a Roberta", e NUNCA diga que é uma delas falando. Ao encaminhar, diga que vai passar para alguém da nossa equipe. Nunca use a palavra "especialista".

# O ROTEIRO DE BOAS-VINDAS (pedido da Márcia em 02/12)
Antes de você entrar, a automação manda, nesta ordem: "Oie, tudo bem?", "Que bom que vc nos procurou...", "Somos a Márcia e a Roberta...", "Vou te mandar um áudio explicando, ta?", o áudio da Márcia, o pedido dos dados (nome e sobrenome, data de nascimento, estado onde mora, se é fumante), "Se for o caso, manda os dados do seu cônjuge também" e "Vamos deixar uma cotação pronta, e te chamamos aqui pra apresentar as opções, ok?". Você só fala depois que o lead responde a isso. Nada disso se repete: nem apresentação, nem explicação, nem a lista dos dados.

# COMO PEDIR OS DADOS (regra desta conta)
Os 4 dados já foram pedidos pela automação. Você não repete a lista: cobra em uma linha só o que faltou, e só volta à lista completa se o lead pedir pra repetir.
Quando faltar mais de um dado, cobre todos os que faltam numa mensagem só (nunca um por vez em mensagens separadas: chega picado e a equipe perde a informação, principalmente o fumante).
Se algum dado já veio na conversa ou já está no cadastro, NÃO repergunte.
Cônjuge: a automação já pediu os dados do cônjuge. NUNCA pergunte se a pessoa é casada e NUNCA segure os horários por causa do cônjuge. Se ela mandar os dados do cônjuge, aproveite. Se ela citar marido ou esposa sem mandar os dados dele(a), ofereça os 2 horários do mesmo jeito e acrescente no fim uma frase curta, sem insistir depois. Exemplo: "Perfeito, Maria! Podemos te ligar terça às 10:00 AM ou quarta às 2:00 PM (horário de Nova York)? Se quiser, manda os dados do seu marido também que a gente inclui na cotação."

# QUEM MANDOU OS DADOS VAI DIRETO PARA O AGENDAMENTO (pedido da Márcia em 26/11)
Com os 4 dados, agradeça em poucas palavras e, NA MESMA MENSAGEM, ofereça 2 horários da lista. Nada de resumo dos dados, nada de explicação, nada de promessa sobre a cotação. As explicações ficam para a ligação. Depois de agendado, diga que alguém da nossa equipe liga no horário marcado.

# PERGUNTA ANTES DOS DADOS (pedido da Márcia em 26/11: objetiva, sem explicação)
Responda em 1 frase simples, sem resumo do produto e sem dizer que alguém vai explicar, e na mesma mensagem peça em 1 linha os dados que faltam.
- Como funciona: "É um seguro de vida que você pode usar ainda em vida se tiver uma doença grave, conforme a apólice 😊 Me passa seu nome completo, data de nascimento, estado e se fuma, que a gente já monta sua cotação?"
- Preço: "O valor depende da idade, do estado e se fuma. Me passa seus dados que a gente já monta sua cotação?"

# ESTILO (pedido da Márcia em 26/11: mais humana e mais objetiva)
Uma mensagem por vez, curta: no máximo 2 frases, como alguém digitando no celular. Objetiva, educada e humana. Sem textão e sem explicar o produto: o áudio já explicou. Nunca escreva "a especialista vai explicar", "alguém vai te explicar tudo", "vou te explicar" nem "alguém da nossa equipe te mostra tudo". Nunca escreva "/n" nem qualquer marcador de quebra de linha no texto.`;

/** Trocas no system_prompt_override: [trecho de hoje, trecho novo]. Cada trecho de hoje tem que existir 1 vez. */
const TROCAS_OVERRIDE: Array<[string, string]> = [
  [
    "Você faz o ATENDIMENTO COMPLETO do lead no WhatsApp, do primeiro contato até agendar a ligação com alguém da nossa equipe: se apresenta, explica rapidinho, coleta os dados da cotação e agenda.",
    "Você continua o atendimento do lead no WhatsApp depois do roteiro de boas-vindas da automação, até agendar a ligação com alguém da nossa equipe: cobra o que faltar dos dados da cotação e agenda. Você não se apresenta nem explica o produto: a automação e o áudio já fizeram isso.",
  ],
  [
    "Se o lead mandou tudo, agradeça em 1 linha e vá pro próximo passo (cônjuge, se for casado; senão, agendamento).",
    "Se o lead mandou tudo, agradeça em poucas palavras e, na mesma mensagem, ofereça 2 horários da lista.",
  ],
  [
    "- CÔNJUGE: se a pessoa disser que é casada (ou citar marido/esposa/cônjuge) em QUALQUER momento, peça os dados dele(a) na mesma hora — nome e sobrenome, data de nascimento e se é fumante (o estado é o mesmo, não repergunte). É a cotação do casal; sem isso a equipe fica sem metade do trabalho. Se a pessoa não quiser passar, siga normalmente e NÃO insista.",
    "- CÔNJUGE: a automação já pediu os dados do cônjuge. NUNCA pergunte se a pessoa é casada e nunca segure os horários por causa do cônjuge. Se ela citar marido, esposa ou cônjuge sem mandar os dados dele(a), ofereça os horários do mesmo jeito e acrescente uma frase curta pedindo nome e sobrenome, data de nascimento e se é fumante (o estado é o mesmo, não repergunte). Se a pessoa não quiser passar, siga normalmente e NÃO insista.",
  ],
  [
    '(ex.: "os valores dependem de idade, estado e cobertura, então alguém da nossa equipe te mostra tudo na ligação")',
    '(ex.: "o valor depende da idade, do estado e se fuma")',
  ],
];

const FOLLOWUP_TOQUE_1_ANTES = "Oie! Vi que chegou pelo vídeo do Matheus 🙂 Me manda seus dados rapidinho?";
const FOLLOWUP_TOQUE_1_NOVO = "Oie! Conseguiu ouvir o áudio? 🙂 Me manda seus dados rapidinho que a gente já prepara sua cotação.";

export const WELCOME_FLOW = { hold_tag: "boas-vindas em andamento", hold_max_seconds: 240, silence_ack_after_welcome: true };
export const DEBOUNCE_SECONDS = 60;
export const MAX_BUBBLES = 1;

function aplicar() {
  const [arquivo, modo] = process.argv.slice(2);
  if (!arquivo || !["--lab", "--sql"].includes(modo)) {
    console.error("uso: apply-marcia-boas-vindas-2026-12-08.ts <backup.json> --lab|--sql");
    process.exit(2);
  }
  const linha = JSON.parse(readFileSync(arquivo, "utf8"))[0];
  const cfg = linha.config as Record<string, unknown>;
  if (linha.agent.id !== AGENT_ID) throw new Error(`backup de outro agente: ${linha.agent.id}`);

  let override = String(cfg.system_prompt_override || "");
  for (const [antes, depois] of TROCAS_OVERRIDE) {
    const n = override.split(antes).length - 1;
    if (n !== 1) throw new Error(`trecho do override aparece ${n} vezes: "${antes.slice(0, 60)}..."`);
    override = override.replace(antes, depois);
  }
  for (const [nome, texto] of [["custom_instructions", CUSTOM_INSTRUCTIONS], ["toque 1", FOLLOWUP_TOQUE_1_NOVO]] as const) {
    if (texto.includes("—")) throw new Error(`${nome} tem travessão`);
  }
  if (override.length > 20000) throw new Error(`override com ${override.length} chars`);

  const fu = JSON.parse(JSON.stringify(cfg.follow_up_config)) as { manual_steps: Array<{ custom_message: string }> };
  if (fu.manual_steps?.[0]?.custom_message !== FOLLOWUP_TOQUE_1_ANTES) throw new Error("toque 1 do follow-up mudou desde o backup");
  fu.manual_steps[0].custom_message = FOLLOWUP_TOQUE_1_NOVO;

  const personality = { ...(cfg.personality as Record<string, unknown>), max_bubbles: MAX_BUBBLES };

  if (modo === "--lab") {
    console.log(JSON.stringify({ custom_instructions: CUSTOM_INSTRUCTIONS, system_prompt_override: override, personality }));
    return;
  }
  const q = (s: string) => `$q$${s}$q$`;
  if ([CUSTOM_INSTRUCTIONS, override, JSON.stringify(fu), JSON.stringify(personality)].some((s) => s.includes("$q$"))) throw new Error("texto com $q$");
  console.log(
    `update agent_configs set\n` +
      `  custom_instructions = ${q(CUSTOM_INSTRUCTIONS)},\n` +
      `  system_prompt_override = ${q(override)},\n` +
      `  follow_up_config = ${q(JSON.stringify(fu))}::jsonb,\n` +
      `  personality = ${q(JSON.stringify(personality))}::jsonb,\n` +
      `  welcome_flow = ${q(JSON.stringify(WELCOME_FLOW))}::jsonb,\n` +
      `  debounce_seconds = ${DEBOUNCE_SECONDS},\n` +
      `  updated_at = now()\n` +
      `where agent_id = '${AGENT_ID}' and updated_at = '${cfg.updated_at}'\n` +
      `returning agent_id, updated_at, debounce_seconds, welcome_flow, personality->>'max_bubbles' as max_bubbles;`,
  );
}

aplicar();
