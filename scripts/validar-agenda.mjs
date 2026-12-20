/**
 * Confere a agenda antes de o publicador tentar: roda sozinho no GitHub (PR, push e todo dia),
 * para não depender de o bot lembrar da regra. Problemas que já derrubaram posts:
 * caminho com "instagram/" duplicado (URL 404, container ERROR, 05 a 07/12/2026).
 *
 * Uso: node scripts/validar-agenda.mjs [caminho da agenda]  → código 0 (ok) ou 1 (problemas).
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const FORMATOS = new Set(["post", "carrossel", "story", "story-video", "reel"]);
const STATUS = new Set(["agendado", "publicado", "falhou"]);
/** Status da conta (card hLMaEM8a): só "ativa" recebe chamada à API; sem status, ela fica parada. */
const STATUS_CONTA = new Set(["ativa", "pausada"]);
const IMAGEM = /\.(jpe?g)$/i; // a API do Instagram só aceita JPEG em image_url
const VIDEO = /\.(mp4|mov)$/i;

/** Devolve a lista de problemas da agenda `d`; `existe(caminho)` diz se um arquivo de instagram/ existe. */
export function validar(d, existe) {
  const erros = [];
  const contas = new Set(Object.keys(d?.contas ?? {}));
  if (!Array.isArray(d?.posts)) return ["agenda sem a lista posts"];
  for (const [conta, cfg] of Object.entries(d?.contas ?? {})) {
    if (!STATUS_CONTA.has(cfg?.status)) erros.push(`conta ${conta}: status "${cfg?.status}" (use "ativa" ou "pausada"; fora disso, a conta não recebe chamada à API)`);
  }
  const ids = new Set();
  for (const p of d.posts) {
    const e = (msg) => erros.push(`${p?.id ?? "(sem id)"}: ${msg}`);
    if (!p?.id) { e("post sem id"); continue; }
    if (ids.has(p.id)) e("id repetido");
    ids.add(p.id);
    if (!STATUS.has(p.status)) e(`status desconhecido "${p.status}"`);
    if (p.status === "publicado") continue; // o que já saiu não volta para o publicador
    if (!contas.has(p.conta)) e(`conta desconhecida "${p.conta}" (use ${[...contas].join(", ")})`);
    if (!FORMATOS.has(p.formato)) e(`formato desconhecido "${p.formato}"`);
    if (!/[+-]\d{2}:\d{2}$|Z$/.test(p.quando ?? "") || Number.isNaN(Date.parse(p.quando))) e(`quando inválido "${p.quando}" (ex.: 2026-12-09T19:00:00-03:00)`);
    const midia = Array.isArray(p.midia) ? p.midia : [];
    if (!midia.length) e("sem mídia");
    const arquivos = [...midia.map((m) => ["midia", m]), ...(p.capa ? [["capa", p.capa]] : [])];
    for (const [campo, m] of arquivos) {
      if (typeof m !== "string" || !m) { e(`${campo} vazia`); continue; }
      if (/^(instagram\/|\/)/.test(m) || m.includes("..")) e(`${campo} "${m}": o caminho começa em "midia/…", sem "instagram/" nem "/"`);
      else if (!existe(m)) e(`${campo} "${m}" não existe em instagram/`);
      if (campo === "capa" ? !IMAGEM.test(m) : !(IMAGEM.test(m) || VIDEO.test(m))) e(`${campo} "${m}": use .jpg${campo === "capa" ? "" : " ou .mp4"}`);
    }
    const n = midia.length;
    const videos = midia.filter((m) => VIDEO.test(m)).length;
    if (["story", "story-video", "reel", "post"].includes(p.formato) && n > 1) e(`${p.formato} leva 1 arquivo, tem ${n}`);
    if ((p.formato === "reel" || p.formato === "story-video") && n && !videos) e(`${p.formato} precisa de vídeo`);
    if ((p.formato === "post" || p.formato === "story") && videos) e(`${p.formato} com vídeo: use ${p.formato === "story" ? "story-video" : "reel"}`);
    if (p.formato === "carrossel" && (n < 2 || n > 20)) e(`carrossel com ${n} itens (de 2 a 20)`);
    if (["post", "carrossel", "reel"].includes(p.formato) && !p.legenda?.trim()) e("sem legenda");
  }
  return erros;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const raiz = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const arquivo = process.argv[2] ?? join(raiz, "instagram", "agenda.json");
  const base = dirname(resolve(arquivo));
  let d;
  try { d = JSON.parse(readFileSync(arquivo, "utf8")); }
  catch (err) { console.error(`::error::agenda.json não é um JSON válido: ${err.message}`); process.exit(1); }
  const erros = validar(d, (m) => existsSync(join(base, m)));
  const pend = d.posts.filter((p) => p.status !== "publicado").length;
  if (erros.length) {
    for (const x of erros) console.error(`::error file=instagram/agenda.json::${x}`);
    console.error(`\n${erros.length} problema(s) em ${pend} post(s) ainda não publicados.`);
    process.exit(1);
  }
  console.log(`agenda ok: ${pend} post(s) ainda não publicados conferidos.`);
}
