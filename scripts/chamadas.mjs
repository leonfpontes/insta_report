#!/usr/bin/env node
/**
 * Relatório das chamadas à API da Meta (card hLMaEM8a): soma, por dia (horário de Brasília), por
 * conta e por script, as rodadas gravadas em instagram/chamadas/*.json por scripts/meta.mjs, com o
 * último uso informado pela Meta nos cabeçalhos X-App-Usage e X-Business-Use-Case-Usage.
 *
 * Uso:
 *   node scripts/chamadas.mjs                    últimos 7 dias, em texto
 *   node scripts/chamadas.mjs --dias 30          outro período
 *   node scripts/chamadas.mjs --json             o mesmo resumo em JSON
 *   node scripts/chamadas.mjs --conversas <arq>  inclui as chamadas das conversas (arquivo local,
 *                                                padrão ~/.local/state/insta_report/chamadas-conversas.json)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FUSO = "America/Sao_Paulo";

/** Dia (AAAA-MM-DD) no horário de Brasília. */
export function diaSP(iso) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

function lerRodadas(arquivo) {
  try {
    const d = JSON.parse(fs.readFileSync(arquivo, "utf8"));
    return { rodadas: Array.isArray(d?.rodadas) ? d.rodadas : [], desconectadas: d?.desconectadas ?? {} };
  } catch {
    return { rodadas: [], desconectadas: {} };
  }
}

/**
 * Soma as rodadas dos arquivos. Devolve `dias` (dia → conta → script → chamadas), `total` por
 * conta, `ultimoUso` (conta → o uso mais recente informado) e `desconectadas` (conta → marca).
 * Cada script apaga só a própria marca: uma marca fica de fora quando outro script teve chamada
 * aceita para a conta numa rodada que começou depois dela (token novo).
 */
export function resumirChamadas(arquivos, { dias = 7, agora = new Date() } = {}) {
  const corte = agora.getTime() - dias * 86400_000;
  const porDia = {};
  const total = {};
  const ultimoUso = {};
  const desconectadas = {};
  const ultimaAceita = {};
  for (const arquivo of arquivos) {
    const { rodadas, desconectadas: marcas } = lerRodadas(arquivo);
    for (const [conta, m] of Object.entries(marcas)) {
      if (m && (!desconectadas[conta] || String(m.desde) > String(desconectadas[conta].desde))) {
        desconectadas[conta] = { desde: m.desde, codigo: m.codigo, script: path.basename(arquivo, ".json") };
      }
    }
    for (const r of rodadas) {
      const t = Date.parse(r?.inicio);
      for (const [conta, c] of Object.entries(r?.contas ?? {})) {
        const erros = Object.values(c?.erros ?? {}).reduce((s, n) => s + (Number(n) || 0), 0);
        if ((Number(c?.chamadas) || 0) > erros && Number.isFinite(t) && t > (ultimaAceita[conta] ?? -Infinity)) ultimaAceita[conta] = t;
      }
      if (!Number.isFinite(t) || t < corte) continue;
      const dia = diaSP(r.inicio);
      for (const [conta, c] of Object.entries(r.contas ?? {})) {
        const n = Number(c?.chamadas) || 0;
        porDia[dia] ??= {};
        porDia[dia][conta] ??= {};
        porDia[dia][conta][r.script] = (porDia[dia][conta][r.script] ?? 0) + n;
        total[conta] = (total[conta] ?? 0) + n;
        if (c?.usoMaxPct != null && (!ultimoUso[conta] || r.inicio > ultimoUso[conta].em)) {
          ultimoUso[conta] = { em: r.inicio, script: r.script, maxPct: c.usoMaxPct, xAppUsage: c.xAppUsage ?? null, xBusinessUseCaseUsage: c.xBusinessUseCaseUsage ?? null };
        }
      }
    }
  }
  for (const [conta, m] of Object.entries(desconectadas)) {
    if ((ultimaAceita[conta] ?? -Infinity) > Date.parse(m.desde)) delete desconectadas[conta];
  }
  const diasOrdenados = Object.fromEntries(Object.entries(porDia).sort(([a], [b]) => a.localeCompare(b)));
  return { dias: diasOrdenados, total, ultimoUso, desconectadas };
}

/** O resumo em linhas de texto, uma por dia e conta. */
export function texto(resumo) {
  const linhas = [];
  for (const [dia, contas] of Object.entries(resumo.dias)) {
    for (const [conta, scripts] of Object.entries(contas).sort(([a], [b]) => a.localeCompare(b))) {
      const soma = Object.values(scripts).reduce((s, n) => s + n, 0);
      const partes = Object.entries(scripts).sort(([a], [b]) => a.localeCompare(b)).map(([s, n]) => `${s} ${n}`).join(", ");
      linhas.push(`${dia}  ${conta.padEnd(14)} ${String(soma).padStart(5)}  (${partes})`);
    }
  }
  if (!linhas.length) linhas.push("Nenhuma chamada gravada no período.");
  for (const [conta, u] of Object.entries(resumo.ultimoUso)) linhas.push(`uso informado pela Meta · ${conta}: ${u.maxPct}% (${u.script}, ${u.em})`);
  for (const [conta, m] of Object.entries(resumo.desconectadas)) linhas.push(`desconectada · ${conta}: desde ${m.desde} (código ${m.codigo}, ${m.script})`);
  return linhas.join("\n");
}

function main(argv = process.argv.slice(2)) {
  const valor = (nome) => {
    const i = argv.indexOf(nome);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const dias = Number(valor("--dias") ?? 7);
  const pasta = process.env.CHAMADAS_PASTA ?? path.join(RAIZ, "instagram/chamadas");
  const arquivos = fs.existsSync(pasta) ? fs.readdirSync(pasta).filter((n) => n.endsWith(".json")).map((n) => path.join(pasta, n)) : [];
  if (argv.includes("--conversas")) {
    const proximo = valor("--conversas");
    arquivos.push(proximo && !proximo.startsWith("--") ? proximo : path.join(os.homedir(), ".local/state/insta_report/chamadas-conversas.json"));
  }
  const resumo = resumirChamadas(arquivos, { dias });
  console.log(argv.includes("--json") ? JSON.stringify(resumo, null, 2) : texto(resumo));
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) main();
