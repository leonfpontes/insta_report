#!/usr/bin/env node
/**
 * Renova os tokens do Instagram (vencem em 60 dias; a Meta deixa renovar a partir de 24 h de
 * idade). Roda toda segunda em .github/workflows/renovar-token.yml. Para cada conta "proprio" da
 * agenda, chama refresh_access_token e:
 * - se a Meta devolver o mesmo token, só estende a validade e pronto;
 * - se devolver um token novo, grava no segredo IG_TOKEN_<CONTA> com o gh CLI (precisa de
 *   GH_TOKEN com permissão de secrets); sem isso, falha e manda e-mail para trocar à mão.
 *
 * Menos chamadas (card hLMaEM8a, 20/12/2026): conta com "status" diferente de "ativa" em
 * agenda.json não recebe chamada (o token dela não é renovado e vence em 60 dias; ao reativar,
 * pode ser preciso gerar um token novo). Conta desconectada (erro 190 em qualquer script, com o
 * mesmo token) também não: vira um lembrete no e-mail. A chamada passa por scripts/meta.mjs, que
 * conta e grava a rodada em instagram/chamadas/renovar-token.json.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tokenEnv } from "./publicar.mjs";
import { enviarAlerta } from "./alerta.mjs";
import { contaAtiva, criarRegistro } from "./meta.mjs";

const REFRESH = "https://graph.instagram.com/refresh_access_token";

function gravarComGh(nome, valor) {
  execFileSync("gh", ["secret", "set", nome, "--body", valor], { stdio: ["ignore", "inherit", "inherit"] });
}

/**
 * Uma rodada de renovação. `registro` é o de scripts/meta.mjs (toda chamada passa por ele);
 * `gravarSegredo` grava o token novo (nos testes, uma função falsa). Devolve os problemas.
 */
export async function renovar({ agenda, env = process.env, registro, gravarSegredo = gravarComGh } = {}) {
  if (!registro) throw new Error("renovar: falta o registro de chamadas");
  const problemas = [];
  for (const [conta, cfg] of Object.entries(agenda?.contas ?? {})) {
    if (cfg.publicador !== "proprio") continue;
    if (!contaAtiva(agenda, conta)) {
      console.log(`${conta}: conta pausada em agenda.json, sem chamada à API (o token não é renovado).`);
      continue;
    }
    const nome = tokenEnv(conta);
    const token = env[nome];
    const titulo = `Token de ${cfg.usuario ?? conta}`;
    if (!token) { problemas.push({ conta, titulo, erro: `falta o segredo ${nome}` }); continue; }
    registro.usar(conta, token);
    const marca = registro.desconexao(conta, token);
    if (marca) {
      problemas.push({
        conta, titulo, erro: `conta desconectada desde ${marca.desde} (código ${marca.codigo}); nenhuma chamada até chegar um token novo`,
        motivo: "A Meta recusou este token. Os scripts não chamam mais a API por esta conta até o segredo mudar.",
        fazer: `Gere um token novo no app da Meta (API com login do Instagram) e troque o segredo ${nome} no GitHub.`,
      });
      continue;
    }
    const url = new URL(REFRESH);
    url.search = new URLSearchParams({ grant_type: "ig_refresh_token", access_token: token });
    let resposta;
    let json = {};
    try {
      resposta = await registro.fetch(url, { signal: AbortSignal.timeout(30_000) });
      json = await resposta.json().catch(() => ({}));
    } catch (error) {
      problemas.push({ conta, titulo, erro: error.message, motivo: "A renovação não chegou à Meta ou não teve resposta." });
      continue;
    }
    if (!resposta.ok || !json.access_token) {
      problemas.push({
        conta, titulo, erro: json.error?.message ?? `HTTP ${resposta.status}`,
        motivo: "A Meta não renovou o token desta conta. Sem token válido, os posts dela param de sair.",
        fazer: `Gere um token novo no app da Meta (API com login do Instagram) e troque o segredo ${nome} no GitHub.`,
      });
      continue;
    }
    const dias = Math.round((json.expires_in ?? 0) / 86400);
    if (json.access_token === token) { console.log(`${conta}: token renovado, vale mais ${dias} dias.`); continue; }
    try {
      gravarSegredo(nome, json.access_token);
      console.log(`${conta}: token novo gravado em ${nome}, vale ${dias} dias.`);
    } catch {
      problemas.push({
        conta, titulo,
        motivo: `A Meta devolveu um token novo, mas não consegui gravar no segredo ${nome}. Falta o GH_SECRETS_TOKEN ou ele não tem permissão.`,
        fazer: `Gere um token novo no app da Meta e troque o segredo ${nome}. Para isso acontecer sozinho, crie o segredo GH_SECRETS_TOKEN com "Secrets: Read and write" neste repositório.`,
      });
    }
  }
  return { problemas };
}

/** Rodada completa: lê a agenda, renova, grava o relatório de chamadas e avisa por e-mail. */
export async function main({
  arquivoAgenda = process.env.AGENDA_ARQUIVO ?? "instagram/agenda.json",
  env = process.env,
  pasta,
  gravarSegredo = gravarComGh,
  alertar = enviarAlerta,
} = {}) {
  const agenda = JSON.parse(fs.readFileSync(arquivoAgenda, "utf8"));
  const registro = criarRegistro({ script: "renovar-token", agenda, ...(pasta ? { pasta } : {}) });
  let problemas = [];
  try {
    ({ problemas } = await renovar({ agenda, env, registro, gravarSegredo }));
  } finally {
    for (const linha of registro.linhas()) console.log(linha);
    registro.gravar();
  }
  if (problemas.length) {
    console.error(problemas.map((p) => `${p.conta}: ${p.erro ?? p.motivo}`).join("\n"));
    await alertar({
      assunto: "Instagram: token precisa de atenção",
      titulo: problemas.length === 1 ? "Um token precisa de atenção" : `${problemas.length} tokens precisam de atenção`,
      resumo: "A renovação semanal dos tokens do Instagram não terminou bem. Os tokens vencem em 60 dias.",
      itens: problemas,
      tipo: "aviso",
    });
    process.exitCode = 1;
  }
  return { problemas, chamadas: registro.chamadas() };
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  await main();
}
