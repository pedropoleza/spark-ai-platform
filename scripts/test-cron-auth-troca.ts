/**
 * Testes da troca do segredo dos crons sem derrubar nada (H136, 2026-12-08).
 *
 * O que se protege aqui: durante a troca o app aceita o segredo ATUAL e o
 * ANTERIOR; fora dela, só o atual. O valor queimado em 2026-04 segue recusado.
 * As 5 rotas que tinham cópia própria da checagem agora usam o helper central
 * (sem isso elas recusariam o segredo anterior e o pg_cron delas pararia na troca).
 *
 * Rodar: npx tsx -r tsconfig-paths/register scripts/test-cron-auth-troca.ts
 */
import fs from "node:fs";
import path from "node:path";
import { isAuthorizedCron, segredoQueBate } from "../src/lib/utils/cron-auth";

let pass = 0,
  fail = 0;
function ok(nome: string, cond: boolean, detalhe?: string) {
  if (cond) {
    pass++;
    console.log(`  ✅ ${nome}`);
  } else {
    fail++;
    console.error(`  ❌ ${nome}${detalhe ? ` (${detalhe})` : ""}`);
  }
}

const NOVO = "n".repeat(64);
const VELHO = "v".repeat(64);
const req = (headers: Record<string, string>) =>
  new Request("https://spark-ai-platform.vercel.app/api/cron/teste", { headers });

// Silencia os warns esperados.
const warn = console.warn;
const errs = console.error;
const avisos: string[] = [];
console.warn = (...a: unknown[]) => avisos.push(a.join(" "));
console.error = (...a: unknown[]) => avisos.push(a.join(" "));

process.env.CRON_SECRET = NOVO;
delete process.env.CRON_SECRET_PREVIOUS;
console.log("Fora da troca (só CRON_SECRET):");
ok("Bearer atual passa", isAuthorizedCron(req({ authorization: `Bearer ${NOVO}` })));
ok("Bearer antigo NÃO passa", !isAuthorizedCron(req({ authorization: `Bearer ${VELHO}` })));
ok("sem header NÃO passa", !isAuthorizedCron(req({})));
ok("Bearer vazio NÃO passa", !isAuthorizedCron(req({ authorization: "Bearer " })));
ok("Bearer com espaço sobrando passa (trim, como antes)", isAuthorizedCron(req({ authorization: `Bearer ${NOVO}  ` })));

process.env.CRON_SECRET_PREVIOUS = VELHO;
console.log("Durante a troca (CRON_SECRET + CRON_SECRET_PREVIOUS):");
avisos.length = 0;
ok("Bearer novo passa", isAuthorizedCron(req({ authorization: `Bearer ${NOVO}` })));
ok("Bearer novo não gera aviso", avisos.length === 0);
ok("Bearer antigo passa", isAuthorizedCron(req({ authorization: `Bearer ${VELHO}`, "user-agent": "pg_net/0.20.0" })));
ok(
  "Bearer antigo deixa rastro no log (é assim que se sabe que a troca terminou)",
  avisos.some((a) => a.includes("segredo ANTERIOR") && a.includes("path=/api/cron/teste") && a.includes("pg_net")),
);
ok("Bearer qualquer NÃO passa", !isAuthorizedCron(req({ authorization: `Bearer ${"x".repeat(64)}` })));
ok("segredoQueBate distingue atual/anterior/nenhum", segredoQueBate(NOVO) === "atual" && segredoQueBate(VELHO) === "anterior" && segredoQueBate("abc") === null);
ok("valor queimado de 2026-04 segue recusado", !isAuthorizedCron(req({ authorization: "Bearer spark-cron-secret-2026" })));

process.env.CRON_SECRET_PREVIOUS = NOVO;
ok("PREVIOUS igual ao atual não vira 'anterior'", segredoQueBate(NOVO) === "atual");

delete process.env.CRON_SECRET_PREVIOUS;
console.log("x-vercel-cron (fechado em 2026-12-08):");
avisos.length = 0;
ok("x-vercel-cron sem Bearer NÃO passa (qualquer um manda esse header)", !isAuthorizedCron(req({ "x-vercel-cron": "1" })));
ok("e fica registrado no log", avisos.some((a) => a.includes("x-vercel-cron SEM Bearer")));
ok("x-vercel-cron com Bearer errado NÃO passa", !isAuthorizedCron(req({ "x-vercel-cron": "1", authorization: "Bearer errado" })));
avisos.length = 0;
ok("x-vercel-cron COM Bearer válido passa sem aviso", isAuthorizedCron(req({ "x-vercel-cron": "1", authorization: `Bearer ${NOVO}` })) && avisos.length === 0);

process.env.CRON_SECRET = "";
ok("sem CRON_SECRET configurado recusa Bearer", !isAuthorizedCron(req({ authorization: "Bearer " + NOVO })));

console.log("Nenhuma rota de cron com checagem própria:");
const raiz = path.join(__dirname, "..", "src", "app", "api");
const comCopia: string[] = [];
const andar = (d: string) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) andar(p);
    else if (e.name === "route.ts") {
      const src = fs.readFileSync(p, "utf8");
      if (/process\.env\.CRON_SECRET/.test(src)) comCopia.push(path.relative(raiz, p));
    }
  }
};
andar(raiz);
ok("nenhuma route.ts lê CRON_SECRET direto (todas passam pelo isAuthorizedCron)", comCopia.length === 0, comCopia.join(", "));

console.warn = warn;
console.error = errs;
console.log(`\n${pass}/${pass + fail} ok`);
if (fail) process.exit(1);
