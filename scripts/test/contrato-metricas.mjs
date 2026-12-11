/**
 * Contrato do instagram/metricas.json (doc/metricas-contrato.md).
 *
 * Regra: só acrescentar. O formato de antes (scripts/test/fixtures/metricas-formato-v1.json) não
 * perde campo, não troca nome e não troca tipo. Os campos novos (esquema 2) têm tipo, teto e ordem
 * fixos aqui. `conferir(doc, {bytes})` devolve a lista de problemas (vazia = ok).
 *
 * Uso: node scripts/test/contrato-metricas.mjs [arquivo]   (padrão: instagram/metricas.json)
 */
import fs from "node:fs";
import path from "node:path";

/** Teto do arquivo inteiro (indentação 1, como o coletor grava). */
export const TETO_BYTES = 5_000_000;
/** Contas que não recebem nada da coleta completa. */
export const CONTAS_SEM_NOVIDADE = ["leopontesrp"];
/** Campos novos no nível da conta (esquema 2). */
export const NOVOS_DA_CONTA = ["postsAnteriores", "diarioHistorico", "resumoAnterior", "resumoHistorico", "online_followers", "limitesApi", "coleta"];
export const TETOS = { posts: 50, diario: 31, historico: 400, diarioHistorico: 1100, resumoHistorico: 400, serieDias: 60, storiesDias: 30, mensagem: 300 };
const TIPOS_LIMITE = new Set(["FEED", "REELS", "STORY", "CONTA"]);

export const V1 = JSON.parse(fs.readFileSync(new URL("./fixtures/metricas-formato-v1.json", import.meta.url), "utf8")).campos;

const resumoV2 = (base) => ({
  [base]: "object",
  [`${base}.7d`]: "object|erro",
  [`${base}.7d.*`]: "number|null",
  [`${base}.7d.erro`]: "string",
  [`${base}.28d`]: "object|erro",
  [`${base}.28d.*`]: "number|null",
  [`${base}.28d.erro`]: "string",
});
const diarioV2 = (m) => ({
  [`contas.*.diarioHistorico.${m}`]: "array!",
  [`contas.*.diarioHistorico.${m}[]`]: "object",
  [`contas.*.diarioHistorico.${m}[].dia`]: "string!",
  [`contas.*.diarioHistorico.${m}[].valor`]: "number|null!",
});

/** Campos do esquema 2, na mesma notação do formato congelado. Todos opcionais no nível da conta. */
export const V2 = {
  esquema: "number",
  "contas.*.posts[].insightsEm": "string",
  "contas.*.postsAnteriores": "array",
  "contas.*.postsAnteriores[]": "object",
  "contas.*.postsAnteriores[].id": "string!",
  "contas.*.postsAnteriores[].tipo": "string!",
  "contas.*.postsAnteriores[].produto": "string!",
  "contas.*.postsAnteriores[].quando": "string!",
  "contas.*.postsAnteriores[].link": "string!",
  "contas.*.postsAnteriores[].legenda": "string!",
  "contas.*.postsAnteriores[].curtidas": "number|null!",
  "contas.*.postsAnteriores[].comentarios": "number|null!",
  "contas.*.postsAnteriores[].itens": "number|null!",
  "contas.*.postsAnteriores[].insights": "object",
  "contas.*.postsAnteriores[].insights.*": "number|null",
  "contas.*.postsAnteriores[].erroInsights": "string",
  "contas.*.postsAnteriores[].insightsEm": "string",
  "contas.*.diarioHistorico": "object",
  ...diarioV2("reach"),
  ...diarioV2("follower_count"),
  ...resumoV2("contas.*.resumoAnterior"),
  "contas.*.resumoAnterior.7d": "object|erro!",
  "contas.*.resumoAnterior.28d": "object|erro!",
  "contas.*.resumoHistorico": "array",
  "contas.*.resumoHistorico[]": "object",
  "contas.*.resumoHistorico[].data": "string!",
  "contas.*.resumoHistorico[].7d": "object",
  "contas.*.resumoHistorico[].7d.*": "number|null",
  "contas.*.resumoHistorico[].28d": "object",
  "contas.*.resumoHistorico[].28d.*": "number|null",
  "contas.*.online_followers": "object|erro",
  "contas.*.online_followers.erro": "string",
  "contas.*.online_followers.dia": "string|null",
  "contas.*.online_followers.porHora": "object",
  "contas.*.online_followers.porHora.*": "number",
  "contas.*.limitesApi": "array",
  "contas.*.limitesApi[]": "object",
  "contas.*.limitesApi[].metrica": "string!",
  "contas.*.limitesApi[].tipo": "string!",
  "contas.*.limitesApi[].mensagem": "string!",
  "contas.*.limitesApi[].desde": "string!",
  "contas.*.limitesApi[].data": "string!",
  "contas.*.coleta": "object",
  "contas.*.coleta.chamadas": "number!",
  "contas.*.coleta.duracaoMs": "number!",
  "contas.*.coleta.paginas": "number!",
  "contas.*.coleta.insightsLidos": "number!",
  "contas.*.coleta.usoApiPct": "number|null",
  "contas.*.coleta.limiteAtingido": "boolean",
};

function regras(mapa) {
  const porCaminho = new Map();
  const obrigatorios = new Map(); // pai -> [chave]
  for (const [cam, spec] of Object.entries(mapa)) {
    const sempre = spec.endsWith("!");
    porCaminho.set(cam, { tipos: new Set(spec.replace(/!$/, "").split("|")), sempre });
    const m = cam.match(/^(.*)\.([^.[\]]+)$/) ?? ["", "", cam];
    const [, pai, chave] = m;
    if (sempre && chave !== "*") obrigatorios.set(pai, [...(obrigatorios.get(pai) ?? []), chave]);
  }
  return { porCaminho, obrigatorios };
}
const R = regras({ ...V1, ...V2 });

const ehErro = (v) => v && typeof v === "object" && !Array.isArray(v) && typeof v.erro === "string";
const tipoDe = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
function tipoOk(v, tipos) {
  if (tipos.has(tipoDe(v))) return tipoDe(v) !== "number" || Number.isFinite(v);
  return tipos.has("erro") && ehErro(v);
}

/** Tipos e campos obrigatórios, do formato congelado e do esquema 2. */
function andar(v, cam, real, out, semColeta) {
  const juntar = (a, b) => (a ? `${a}.${b}` : b);
  if (Array.isArray(v)) {
    const filho = `${cam}[]`;
    const r = R.porCaminho.get(filho);
    if (!r) return;
    v.forEach((x, i) => {
      if (!tipoOk(x, r.tipos)) out.push(`${real}[${i}]: tipo ${tipoDe(x)}, esperado ${[...r.tipos].join("|")}`);
      else andar(x, filho, `${real}[${i}]`, out, semColeta);
    });
    return;
  }
  if (!v || typeof v !== "object") return;
  for (const [k, x] of Object.entries(v)) {
    const exato = juntar(cam, k);
    const camFilho = R.porCaminho.has(exato) ? exato : R.porCaminho.has(juntar(cam, "*")) ? juntar(cam, "*") : null;
    if (!camFilho) continue; // campo que o contrato não conhece: acréscimo, permitido
    const r = R.porCaminho.get(camFilho);
    if (!tipoOk(x, r.tipos)) out.push(`${juntar(real, k)}: tipo ${tipoDe(x)}, esperado ${[...r.tipos].join("|")}`);
    else andar(x, camFilho, juntar(real, k), out, camFilho === "contas.*" ? !x.coletadoEm : semColeta);
  }
  // Pai com {erro} não tem os campos de sucesso; conta nunca coletada só tem erro e conexao.
  if (ehErro(v)) return;
  if (semColeta && !cam.startsWith("contas.*.conexao")) return;
  for (const k of R.obrigatorios.get(cam) ?? []) {
    if (!(k in v)) out.push(`${juntar(real, k)}: falta (campo obrigatório)`);
  }
}

const DIA_RE = /^\d{4}-\d{2}-\d{2}$/;
const T_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/;
const ms = (s) => Date.parse(typeof s === "string" ? s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2") : NaN);
const DIA = 86400_000;

function crescente(lista, chave, real, out, { re = DIA_RE, teto } = {}) {
  if (!Array.isArray(lista)) return;
  if (teto && lista.length > teto) out.push(`${real}: ${lista.length} itens, teto ${teto}`);
  lista.forEach((x, i) => {
    if (typeof x?.[chave] !== "string" || !re.test(x[chave])) out.push(`${real}[${i}].${chave}: formato inválido (${JSON.stringify(x?.[chave])})`);
    else if (i > 0 && typeof lista[i - 1]?.[chave] === "string" && !(lista[i - 1][chave] < x[chave])) out.push(`${real}[${i}].${chave}: fora de ordem ou repetido`);
  });
}

function maisNovoPrimeiro(lista, real, out) {
  if (!Array.isArray(lista)) return;
  const ids = new Set();
  lista.forEach((p, i) => {
    if (Number.isNaN(ms(p?.quando))) out.push(`${real}[${i}].quando: data inválida`);
    if (ids.has(p?.id)) out.push(`${real}[${i}].id: repetido (${p?.id})`);
    ids.add(p?.id);
    if (i > 0 && ms(lista[i - 1]?.quando) < ms(p?.quando)) out.push(`${real}[${i}]: fora de ordem (o mais novo vem primeiro)`);
  });
}

/** Significado do formato de antes: tetos, ordem e janelas que o painel e os leitores assumem. */
function significadoV1(nome, c, out, tetoPosts) {
  const base = `contas.${nome}`;
  const ref = ms(c.coletadoEm);
  if (Array.isArray(c.posts)) {
    if (c.posts.length > tetoPosts) out.push(`${base}.posts: ${c.posts.length} posts, teto ${tetoPosts}`);
    maisNovoPrimeiro(c.posts, `${base}.posts`, out);
    c.posts.forEach((p, i) => {
      crescente(p?.serie, "t", `${base}.posts[${i}].serie`, out, { re: T_RE });
      for (const [j, s] of (Array.isArray(p?.serie) ? p.serie : []).entries()) {
        const t = ms(s?.t);
        if (ref && (t < ref - (TETOS.serieDias + 1) * DIA || t > ref + 3600_000)) out.push(`${base}.posts[${i}].serie[${j}].t: fora da janela de ${TETOS.serieDias} dias`);
      }
    });
  }
  if (Array.isArray(c.storiesRecentes)) {
    maisNovoPrimeiro(c.storiesRecentes, `${base}.storiesRecentes`, out);
    c.storiesRecentes.forEach((s, i) => {
      if (ref && ms(s?.quando) < ref - (TETOS.storiesDias + 1) * DIA) out.push(`${base}.storiesRecentes[${i}]: mais velho que ${TETOS.storiesDias} dias`);
    });
  }
  for (const m of ["reach", "follower_count"]) crescente(c.diario?.[m], "dia", `${base}.diario.${m}`, out, { teto: TETOS.diario });
  crescente(c.historico, "data", `${base}.historico`, out, { teto: TETOS.historico });
}

/** Significado dos campos do esquema 2. */
function significadoV2(nome, c, out, tetoPosts) {
  const base = `contas.${nome}`;
  if (CONTAS_SEM_NOVIDADE.includes(nome)) {
    for (const k of NOVOS_DA_CONTA) if (k in c) out.push(`${base}.${k}: campo novo numa conta que não recebe novidade`);
    (c.posts ?? []).forEach((p, i) => "insightsEm" in (p ?? {}) && out.push(`${base}.posts[${i}].insightsEm: campo novo numa conta que não recebe novidade`));
  }
  for (const [i, p] of (Array.isArray(c.posts) ? c.posts : []).entries()) {
    if ("insightsEm" in (p ?? {}) && Number.isNaN(ms(p.insightsEm))) out.push(`${base}.posts[${i}].insightsEm: data inválida`);
  }
  const ant = c.postsAnteriores;
  if (Array.isArray(ant)) {
    maisNovoPrimeiro(ant, `${base}.postsAnteriores`, out);
    const ids = new Set((c.posts ?? []).map((p) => p?.id));
    ant.forEach((p, i) => {
      if (ids.has(p?.id)) out.push(`${base}.postsAnteriores[${i}].id: também está em posts (${p?.id})`);
      for (const k of ["imagem", "filhos", "serie"]) if (k in (p ?? {})) out.push(`${base}.postsAnteriores[${i}].${k}: não vai em postsAnteriores`);
      if ("insightsEm" in (p ?? {}) && Number.isNaN(ms(p.insightsEm))) out.push(`${base}.postsAnteriores[${i}].insightsEm: data inválida`);
    });
    if (ant.length && (c.posts ?? []).length !== tetoPosts) out.push(`${base}.postsAnteriores: só existe com posts cheio (${tetoPosts}); posts tem ${(c.posts ?? []).length}`);
    const ultimo = c.posts?.[c.posts.length - 1];
    if (ant.length && ultimo && ms(ultimo.quando) < ms(ant[0]?.quando)) out.push(`${base}.postsAnteriores[0]: mais novo que o último de posts`);
  }
  for (const m of ["reach", "follower_count"]) crescente(c.diarioHistorico?.[m], "dia", `${base}.diarioHistorico.${m}`, out, { teto: TETOS.diarioHistorico });
  if (Array.isArray(c.resumoHistorico)) {
    crescente(c.resumoHistorico, "data", `${base}.resumoHistorico`, out, { teto: TETOS.resumoHistorico });
    c.resumoHistorico.forEach((h, i) => {
      if (!h?.["7d"] && !h?.["28d"]) out.push(`${base}.resumoHistorico[${i}]: sem 7d nem 28d`);
      for (const j of ["7d", "28d"]) if (h?.[j] && "erro" in h[j]) out.push(`${base}.resumoHistorico[${i}].${j}: janela com erro não entra no histórico`);
    });
  }
  const of = c.online_followers;
  if (of && !ehErro(of)) {
    if (!of.porHora) out.push(`${base}.online_followers: sem porHora nem erro`);
    for (const h of Object.keys(of.porHora ?? {})) if (!/^(\d|1\d|2[0-3])$/.test(h)) out.push(`${base}.online_followers.porHora.${h}: hora fora de 0 a 23`);
    if (of.dia != null && !DIA_RE.test(of.dia)) out.push(`${base}.online_followers.dia: formato inválido`);
  }
  if (Array.isArray(c.limitesApi)) {
    const vistos = new Set();
    c.limitesApi.forEach((l, i) => {
      const r = `${base}.limitesApi[${i}]`;
      if (!TIPOS_LIMITE.has(l?.tipo)) out.push(`${r}.tipo: ${JSON.stringify(l?.tipo)} fora de FEED|REELS|STORY|CONTA`);
      const chave = `${l?.tipo}:${l?.metrica}`;
      if (vistos.has(chave)) out.push(`${r}: repetido (${chave})`);
      vistos.add(chave);
      for (const k of ["desde", "data"]) if (!DIA_RE.test(l?.[k] ?? "")) out.push(`${r}.${k}: formato inválido`);
      if (l?.desde > l?.data) out.push(`${r}: desde depois de data`);
      if (String(l?.mensagem ?? "").length > TETOS.mensagem) out.push(`${r}.mensagem: mais de ${TETOS.mensagem} caracteres`);
    });
  }
  if (c.coleta) {
    for (const k of ["chamadas", "duracaoMs", "paginas", "insightsLidos"]) {
      if (k in c.coleta && !(Number.isInteger(c.coleta[k]) && c.coleta[k] >= 0)) out.push(`${base}.coleta.${k}: esperado inteiro >= 0`);
    }
  }
}

/**
 * Confere um metricas.json já lido. `bytes`: tamanho do arquivo, para o teto. `tetoPosts`: só o
 * exemplo curto da documentação usa (mostra 2 posts no lugar de 50).
 */
export function conferir(doc, { bytes, tetoPosts = TETOS.posts } = {}) {
  const out = [];
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return ["raiz: esperado objeto"];
  andar(doc, "", "", out, false);
  if ("esquema" in doc && !(Number.isInteger(doc.esquema) && doc.esquema >= 2)) out.push(`esquema: esperado inteiro >= 2`);
  for (const [nome, c] of Object.entries(doc.contas ?? {})) {
    if (!c || typeof c !== "object") continue;
    significadoV1(nome, c, out, tetoPosts);
    significadoV2(nome, c, out, tetoPosts);
  }
  if (bytes != null && bytes > TETO_BYTES) out.push(`arquivo: ${bytes} bytes, teto ${TETO_BYTES}`);
  return out;
}

if (path.resolve(process.argv[1] ?? "") === path.resolve(new URL(import.meta.url).pathname)) {
  const arquivo = process.argv[2] ?? "instagram/metricas.json";
  const texto = fs.readFileSync(arquivo, "utf8");
  const doc = JSON.parse(texto);
  const problemas = conferir(doc, { bytes: Buffer.byteLength(texto) });
  const porConta = Object.entries(doc.contas ?? {}).map(([k, c]) => `${k} ${Buffer.byteLength(JSON.stringify(c, null, 1))} B`).join(", ");
  console.log(`${arquivo}: ${Buffer.byteLength(texto)} bytes (teto ${TETO_BYTES}); ${porConta}`);
  if (problemas.length) {
    console.log(`${problemas.length} problema(s) de contrato:`);
    for (const p of problemas.slice(0, 50)) console.log(`- ${p}`);
    process.exit(1);
  }
  console.log("contrato ok");
}
