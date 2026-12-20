// Menos chamadas à API da Meta (card hLMaEM8a): conta pausada não recebe chamada em nenhum script,
// erro 190 desconecta a conta até chegar um token novo, o publicador só chama a API com post
// vencido de conta ativa, e o relatório conta o que saiu. Tudo contra uma API falsa: nenhuma
// chamada sai para a rede e nenhum segredo é gravado (renovar-token recebe um gravarSegredo falso).
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  criarRegistro, impressao, rotaDe, lerUso, semSegredo, contaAtiva, DIAS_RODADAS, MAX_RODADAS,
} from "../meta.mjs";
import { main as metricas, medicao, COLETAS_POR_DIA } from "../metricas.mjs";
import { main as publicar, esperaDoContainer, ESPERA_MAXIMA_CONTAINER, devidos } from "../publicar.mjs";
import { main as renovarToken } from "../renovar-token.mjs";
import { main as conversas } from "../conversas.mjs";
import { resumirChamadas, diaSP } from "../chamadas.mjs";

const DIA = 86400_000;
const TOKENS = { pontes_brain: "tk-brain", GiraHub: "tk-gira", leopontesrp: "tk-leo" };
const VARS = { pontes_brain: "IG_TOKEN_PONTES_BRAIN", GiraHub: "IG_TOKEN_GIRAHUB", leopontesrp: "IG_TOKEN_LEOPONTESRP" };
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "+0000");

let dir;
let envAntes;
let fetchAntes;
let logs;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "chamadas-"));
  envAntes = { ...process.env };
  fetchAntes = globalThis.fetch;
  for (const [conta, v] of Object.entries(VARS)) process.env[v] = TOKENS[conta];
  delete process.env.CONVERSAS_SAL;
  logs = [];
  const guardar = (...a) => logs.push(a.join(" "));
  console.log = guardar;
  console.error = guardar;
  Object.assign(medicao, { chamadas: 0, usoPct: null, limite: false });
});
const logOriginal = console.log;
const errorOriginal = console.error;
afterEach(() => {
  console.log = logOriginal;
  console.error = errorOriginal;
  process.env = envAntes;
  globalThis.fetch = fetchAntes;
  process.exitCode = 0;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Agenda com o status de cada conta e os posts dados. */
function agenda(status, posts = []) {
  const contas = {};
  for (const [conta, s] of Object.entries(status)) {
    contas[conta] = { usuario: "@" + conta, publicador: "proprio", ...(s === undefined ? {} : { status: s }) };
  }
  const arquivo = path.join(dir, "agenda.json");
  fs.writeFileSync(arquivo, JSON.stringify({ contas, posts }, null, 1) + "\n");
  return arquivo;
}
const TODAS_PAUSADAS = { pontes_brain: "pausada", GiraHub: "pausada", leopontesrp: "pausada" };
const SO_GIRAHUB = { pontes_brain: "pausada", GiraHub: "ativa", leopontesrp: "pausada" };

/**
 * API falsa. Guarda cada chamada (método, rota sem versão, token) e responde como a Meta.
 * `trocar(c)` devolve {status, body, headers} para mudar a resposta padrão.
 */
function apiFalsa({ trocar = () => undefined, posts = 0 } = {}) {
  const chamadas = [];
  const midias = Array.from({ length: posts }, (_, i) => ({
    id: `m${i}`, caption: `post ${i}`, media_type: "IMAGE", media_product_type: "FEED",
    permalink: `https://www.instagram.com/p/${i}/`, timestamp: iso(Date.now() - (i + 0.5) * DIA), like_count: 1, comments_count: 0,
  }));
  globalThis.fetch = async (endereco, opts = {}) => {
    const url = new URL(endereco);
    const metodo = String(opts.method ?? "GET").toUpperCase();
    const corpo = opts.body instanceof URLSearchParams ? opts.body : new URLSearchParams();
    const token = url.searchParams.get("access_token") ?? corpo.get("access_token");
    const rota = url.pathname.replace(/^\/v[\d.]+/, "");
    const c = { metodo, rota, token, q: Object.fromEntries(url.searchParams), corpo: Object.fromEntries(corpo) };
    chamadas.push(c);
    const r = trocar(c) ?? padrao(c);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: r.headers ?? {} });
  };
  function padrao({ metodo, rota, token }) {
    if (rota === "/refresh_access_token") return { body: { access_token: token, token_type: "bearer", expires_in: 60 * 86400 } };
    if (rota === "/me" && metodo === "GET") return { body: { id: "900", user_id: "u1", username: "conta", account_type: "BUSINESS", followers_count: 45, follows_count: 1, media_count: posts } };
    if (rota === "/me/media" && metodo === "GET") return { body: { data: midias } };
    if (rota === "/me/media" && metodo === "POST") return { body: { id: "c1" } };
    if (rota === "/c1") return { body: { status_code: "FINISHED" } };
    if (rota === "/me/media_publish") return { body: { id: "p1" } };
    if (rota === "/p1") return { body: { permalink: "https://www.instagram.com/p/novo/" } };
    if (/\/insights$/.test(rota) && rota.startsWith("/m")) return { body: { data: [{ name: "reach", values: [{ value: 3 }] }] } };
    return { body: { data: [] } };
  }
  return chamadas;
}

const erro = (code, message, status = 400) => ({ status, body: { error: { code, message, type: "OAuthException" } } });
const lerJson = (arquivo) => JSON.parse(fs.readFileSync(arquivo, "utf8"));
const pasta = () => path.join(dir, "chamadas");

// ---------- scripts/meta.mjs ----------

test("impressão do token: estável, muda com o token e não contém o token", () => {
  const a = impressao("EAAG-token-de-exemplo-bem-comprido-123456");
  assert.match(a, /^sha256:[0-9a-f]{12}$/);
  assert.equal(a, impressao("EAAG-token-de-exemplo-bem-comprido-123456"));
  assert.notEqual(a, impressao("EAAG-token-de-exemplo-bem-comprido-123457"));
  assert.ok(!a.includes("EAAG"));
});

test("rota sem versão e sem ids; uso dos cabeçalhos sem o id da conta", () => {
  assert.equal(rotaDe("https://graph.instagram.com/v23.0/17841400000000001/insights?metric=reach"), "/:id/insights");
  assert.equal(rotaDe("https://graph.instagram.com/v23.0/me/media"), "/me/media");
  assert.equal(rotaDe("https://graph.instagram.com/refresh_access_token"), "/refresh_access_token");
  const h = new Headers({
    "x-app-usage": JSON.stringify({ call_count: 12, total_cputime: 3, total_time: 40 }),
    "x-business-use-case-usage": JSON.stringify({ "17841400000000001": [{ type: "instagram", call_count: 55, total_cputime: 1, total_time: 2, estimated_time_to_regain_access: 0 }] }),
  });
  const uso = lerUso(h);
  assert.deepEqual(uso.app, { call_count: 12, total_cputime: 3, total_time: 40 });
  assert.equal(uso.maxPct, 55);
  assert.ok(!JSON.stringify(uso).includes("17841400000000001"));
  assert.deepEqual(lerUso(new Headers()), { app: null, buc: null, maxPct: null });
  assert.equal(semSegredo("Invalid OAuth access token - Cannot parse access token IGQWRabcdefghijklmnopqrstuvwxyz0123456789ABCD"), "Invalid OAuth access token - Cannot parse access token […]");
});

test("status: só \"ativa\" vale; qualquer outro valor ou nenhum é pausada", () => {
  const a = { contas: { A: { status: "ativa" }, B: { status: "pausada" }, C: {}, D: { status: "Ativa" } } };
  assert.equal(contaAtiva(a, "A"), true);
  for (const c of ["B", "C", "D", "E"]) assert.equal(contaAtiva(a, c), false, c);
  assert.equal(contaAtiva(null, "A"), false);
});

test("registro fecha por padrão: token sem conta, conta pausada e sem registro não chegam ao fetch", async () => {
  const chamadas = apiFalsa();
  const reg = criarRegistro({ script: "teste", agenda: { contas: { GiraHub: { status: "ativa" }, pontes_brain: { status: "pausada" } } }, pasta: pasta() });
  await assert.rejects(reg.fetch("https://graph.instagram.com/v23.0/me?access_token=desconhecido"), { semChamada: true });
  reg.usar("pontes_brain", "tk-brain");
  await assert.rejects(reg.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-brain"), (e) => e.semChamada && /pausada/.test(e.message));
  assert.equal(chamadas.length, 0);
  assert.equal(reg.gravar(), null, "sem chamada e sem mudança, nada é gravado");
  assert.equal(fs.existsSync(path.join(pasta(), "teste.json")), false);
});

test("relatório: conta as chamadas iguais às da API, guarda os cabeçalhos e corta rodadas velhas", async () => {
  const chamadas = apiFalsa({
    trocar: () => ({ body: { data: [] }, headers: { "x-app-usage": JSON.stringify({ call_count: 7, total_cputime: 1, total_time: 2 }) } }),
  });
  fs.mkdirSync(pasta());
  const velha = { script: "teste", inicio: new Date(Date.now() - (DIAS_RODADAS + 1) * DIA).toISOString(), chamadas: 1, contas: {} };
  const recente = { script: "teste", inicio: new Date(Date.now() - DIA).toISOString(), chamadas: 1, contas: {} };
  fs.writeFileSync(path.join(pasta(), "teste.json"), JSON.stringify({ esquema: 1, desconectadas: {}, rodadas: [velha, recente] }));
  const reg = criarRegistro({ script: "teste", agenda: { contas: { GiraHub: { status: "ativa" } } }, pasta: pasta() });
  reg.usar("GiraHub", "tk-gira");
  for (const id of ["1784", "1785", "1786"]) await reg.fetch(`https://graph.instagram.com/v23.0/${id}/insights?access_token=tk-gira`);
  await reg.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-gira");
  reg.gravar();
  const d = lerJson(path.join(pasta(), "teste.json"));
  assert.equal(d.rodadas.length, 2, "a rodada de mais de 60 dias sai, a recente fica");
  const r = d.rodadas.at(-1);
  assert.equal(r.chamadas, chamadas.length);
  assert.equal(r.contas.GiraHub.chamadas, 4);
  assert.deepEqual(r.contas.GiraHub.rotas, { "GET /:id/insights": 3, "GET /me": 1 });
  assert.deepEqual(r.contas.GiraHub.xAppUsage, { call_count: 7, total_cputime: 1, total_time: 2 });
  assert.equal(r.contas.GiraHub.usoMaxPct, 7);
  const texto = fs.readFileSync(path.join(pasta(), "teste.json"), "utf8");
  for (const proibido of ["tk-gira", "1784", "access_token"]) assert.ok(!texto.includes(proibido), proibido);
  assert.ok(MAX_RODADAS >= 2 * 30 * 3, "cabem 60 dias de rodadas");
});

test("limite de chamadas: código 17 para só a conta; código 4 para todas, até o fim da rodada", async () => {
  const chamadas = apiFalsa({ trocar: ({ token, rota }) => (token === "tk-gira" && rota === "/me" ? erro(17, "User request limit reached") : undefined) });
  const ativas = { contas: { GiraHub: { status: "ativa" }, pontes_brain: { status: "ativa" } } };
  const reg = criarRegistro({ script: "teste", agenda: ativas, pasta: pasta() });
  reg.usar("GiraHub", "tk-gira");
  reg.usar("pontes_brain", "tk-brain");
  await reg.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-gira");
  await assert.rejects(reg.fetch("https://graph.instagram.com/v23.0/me/media?access_token=tk-gira"), (e) => e.semChamada && e.limite);
  await reg.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-brain");
  assert.equal(chamadas.length, 2, "a outra conta segue");

  const chamadas4 = apiFalsa({ trocar: ({ token }) => (token === "tk-gira" ? erro(4, "Application request limit reached") : undefined) });
  const reg4 = criarRegistro({ script: "teste4", agenda: ativas, pasta: pasta() });
  reg4.usar("GiraHub", "tk-gira");
  reg4.usar("pontes_brain", "tk-brain");
  await reg4.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-gira");
  await assert.rejects(reg4.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-brain"), (e) => e.semChamada && e.limite);
  assert.equal(chamadas4.length, 1);
});

for (const [nome, resposta] of [
  ["código 80002 (limite da conta do Instagram)", erro(80002, "There have been too many calls to this Instagram account")],
  ["HTTP 429 sem código", { status: 429, body: {} }],
  ["código 32", erro(32, "Page request limit reached")],
  ["código 613", erro(613, "Calls within one hour have exceeded the rate")],
]) {
  test(`limite por ${nome}: a conta para até o fim da rodada; a outra segue`, async () => {
    const chamadas = apiFalsa({ trocar: ({ token }) => (token === "tk-gira" ? resposta : undefined) });
    const reg = criarRegistro({ script: "teste", agenda: { contas: { GiraHub: { status: "ativa" }, pontes_brain: { status: "ativa" } } }, pasta: pasta() });
    reg.usar("GiraHub", "tk-gira");
    reg.usar("pontes_brain", "tk-brain");
    await reg.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-gira");
    await assert.rejects(reg.fetch("https://graph.instagram.com/v23.0/me/media?access_token=tk-gira"), (e) => e.semChamada && e.limite);
    await reg.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-brain");
    assert.equal(chamadas.length, 2);
  });
}

test("erro que não é limite nem token (código 100, HTTP 500, código 80001 de outro produto) não para a conta", async () => {
  for (const resposta of [erro(100, "(#100) Not enough users"), { status: 500, body: {} }, erro(80001, "Page rate limit")]) {
    const chamadas = apiFalsa({ trocar: ({ rota }) => (rota === "/me" ? resposta : undefined) });
    const reg = criarRegistro({ script: "teste", agenda: { contas: { GiraHub: { status: "ativa" } } }, pasta: pasta(), gravarACada: false });
    reg.usar("GiraHub", "tk-gira");
    await reg.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-gira");
    await reg.fetch("https://graph.instagram.com/v23.0/me/media?access_token=tk-gira");
    assert.equal(chamadas.length, 2, JSON.stringify(resposta.body));
  }
});

test("token recusado: 102 e 190 dentro de HTTP 200 também desconectam a conta", async () => {
  for (const [codigo, status] of [[102, 400], [190, 200]]) {
    fs.rmSync(pasta(), { recursive: true, force: true });
    const chamadas = apiFalsa({ trocar: () => erro(codigo, "Session has expired", status) });
    const reg = criarRegistro({ script: "teste", agenda: { contas: { GiraHub: { status: "ativa" } } }, pasta: pasta() });
    reg.usar("GiraHub", "tk-gira");
    await reg.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-gira");
    await assert.rejects(reg.fetch("https://graph.instagram.com/v23.0/me/media?access_token=tk-gira"), (e) => e.semChamada && e.codigo === codigo);
    assert.equal(chamadas.length, 1, `código ${codigo} em HTTP ${status}`);
    assert.equal(lerJson(path.join(pasta(), "teste.json")).desconectadas.GiraHub.codigo, codigo);
  }
});

test("gravação a cada chamada: processo morto depois do 190 deixa a chamada e a marca gravadas", async () => {
  const chamadas = apiFalsa({ trocar: () => erro(190, "Error validating access token") });
  const agendaAtiva = { contas: { GiraHub: { status: "ativa" } } };
  const reg = criarRegistro({ script: "metricas", agenda: agendaAtiva, pasta: pasta() });
  reg.usar("GiraHub", "tk-gira");
  await reg.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-gira");
  // Sem reg.gravar(): é o que fica no disco se o workflow matar o processo aqui.
  const d = lerJson(path.join(pasta(), "metricas.json"));
  assert.equal(d.desconectadas.GiraHub.codigo, 190);
  assert.equal(d.rodadas.length, 1);
  assert.equal(d.rodadas[0].contas.GiraHub.chamadas, 1);
  const depois = criarRegistro({ script: "publicar", agenda: agendaAtiva, pasta: pasta() });
  depois.usar("GiraHub", "tk-gira");
  await assert.rejects(depois.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-gira"), { semChamada: true });
  assert.equal(chamadas.length, 1, "o próximo script não chama com o token recusado");
  reg.gravar();
  reg.gravar();
  assert.equal(lerJson(path.join(pasta(), "metricas.json")).rodadas.length, 1, "gravar de novo não repete a rodada");

  // Desligada (conversas): nada no disco até gravar().
  const so = criarRegistro({ script: "conversas", agenda: agendaAtiva, pasta: path.join(dir, "outra"), gravarACada: false });
  so.usar("GiraHub", "tk-outro");
  await so.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-outro");
  assert.equal(fs.existsSync(path.join(dir, "outra", "conversas.json")), false);
  so.gravar();
  assert.equal(lerJson(path.join(dir, "outra", "conversas.json")).rodadas.length, 1);

  // Erro de rede: a chamada que saiu também fica gravada.
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  const rede = criarRegistro({ script: "publicar", agenda: agendaAtiva, pasta: path.join(dir, "rede") });
  rede.usar("GiraHub", "tk-novo");
  await assert.rejects(rede.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-novo"), /fetch failed/);
  assert.deepEqual(lerJson(path.join(dir, "rede", "publicar.json")).rodadas[0].contas.GiraHub.erros, { rede: 1 });
});

test("relatório de chamadas ilegível: nenhuma chamada sai; arquivo que falta vale como vazio", async () => {
  const chamadas = apiFalsa();
  const agendaAtiva = { contas: { GiraHub: { status: "ativa" } } };
  fs.mkdirSync(pasta());
  const outro = path.join(pasta(), "publicar.json");
  for (const quebrado of ['{"desconectadas": {"GiraHub": {}}\n<<<<<<< HEAD\n', "[]", "null"]) {
    fs.writeFileSync(outro, quebrado);
    assert.throws(() => criarRegistro({ script: "metricas", agenda: agendaAtiva, pasta: pasta() }), /publicar\.json/, `de outro script: ${quebrado}`);
    assert.throws(() => criarRegistro({ script: "publicar", agenda: agendaAtiva, pasta: pasta() }), /publicar\.json/, `o próprio: ${quebrado}`);
  }
  // A coleta inteira para antes da primeira chamada e não mexe no metricas.json.
  const arquivoAgenda = agenda(SO_GIRAHUB);
  const arquivoSaida = path.join(dir, "metricas.json");
  fs.writeFileSync(arquivoSaida, '{"contas":{}}\n');
  await assert.rejects(metricas({ arquivoAgenda, arquivoSaida, pasta: pasta() }), /publicar\.json/);
  assert.equal(chamadas.length, 0);
  assert.equal(fs.readFileSync(arquivoSaida, "utf8"), '{"contas":{}}\n');
  fs.rmSync(outro);
  // Pasta que não dá para ler (é um arquivo): também para; só a pasta que não existe vale como vazia.
  const arquivoNoLugar = path.join(dir, "nao-e-pasta");
  fs.writeFileSync(arquivoNoLugar, "x");
  assert.throws(() => criarRegistro({ script: "publicar", agenda: agendaAtiva, pasta: arquivoNoLugar, arquivo: path.join(dir, "p.json") }), { code: "ENOTDIR" });
  const reg = criarRegistro({ script: "publicar", agenda: agendaAtiva, pasta: pasta() });
  reg.usar("GiraHub", "tk-gira");
  await reg.fetch("https://graph.instagram.com/v23.0/me?access_token=tk-gira");
  assert.equal(chamadas.length, 1, "sem o arquivo, a chamada sai");
});

// ---------- critério 2: conta pausada recebe zero chamadas ----------

test("pausada: métricas, publicar (rodada, SOMENTE e VERIFICAR), renovar-token e conversas não chamam a API", async () => {
  const quando = new Date(Date.now() - 3600_000).toISOString();
  const posts = Object.keys(TOKENS).map((conta, i) => ({ id: `p${i}`, conta, formato: "post", status: "agendado", quando, midia: ["midia/a.jpg"], legenda: "oi" }));
  for (const status of [TODAS_PAUSADAS, { pontes_brain: undefined, GiraHub: "Ativa", leopontesrp: "pausado" }]) {
    const arquivoAgenda = agenda(status, posts);
    const chamadas = apiFalsa({ posts: 3 });
    const arquivoSaida = path.join(dir, "metricas.json");
    fs.writeFileSync(arquivoSaida, JSON.stringify({ contas: { GiraHub: { perfil: { username: "girahuboficial" }, posts: [{ id: "antigo" }] } } }));
    await metricas({ arquivoAgenda, arquivoSaida, pasta: pasta() });
    const m = lerJson(arquivoSaida);
    assert.equal(m.contas.GiraHub.conexao.tipo, "pausada");
    assert.deepEqual(m.contas.GiraHub.posts, [{ id: "antigo" }], "a conta pausada mantém o que já estava gravado");
    await publicar({ arquivoAgenda, pasta: pasta(), somente: "", simular: false, soVerificar: false, testar: false, now: new Date(), alertar: async () => true });
    await publicar({ arquivoAgenda, pasta: pasta(), somente: "p1", simular: false, soVerificar: false, testar: false, now: new Date(), alertar: async () => true });
    await publicar({ arquivoAgenda, pasta: pasta(), somente: "", simular: false, soVerificar: true, testar: false, now: new Date(), alertar: async () => true });
    const segredos = [];
    await renovarToken({ arquivoAgenda, pasta: pasta(), gravarSegredo: (...a) => segredos.push(a), alertar: async () => true });
    await conversas({ soVerificar: false, saida: path.join(dir, "fora", "conversas.json"), arquivoAgenda, pasta: pasta(), env: process.env });
    await conversas({ soVerificar: true, saida: path.join(dir, "fora", "conversas.json"), arquivoAgenda, pasta: pasta(), env: process.env });
    assert.deepEqual(chamadas, [], JSON.stringify(status));
    assert.deepEqual(segredos, []);
    assert.ok(lerJson(arquivoAgenda).posts.every((p) => p.status === "agendado" && p.tentativas === undefined), "post de conta pausada fica como estava");
    assert.equal(fs.existsSync(path.join(pasta(), "publicar.json")), false, "rodada sem chamada não grava relatório");
  }
});

test("só @girahuboficial ativa: todas as chamadas saem com o token dela", async () => {
  const quando = new Date(Date.now() - 3600_000).toISOString();
  const posts = Object.keys(TOKENS).map((conta, i) => ({ id: `p${i}`, conta, formato: "post", status: "agendado", quando, midia: ["midia/a.jpg"], legenda: "oi" }));
  const arquivoAgenda = agenda(SO_GIRAHUB, posts);
  const chamadas = apiFalsa({ posts: 3 });
  await metricas({ arquivoAgenda, arquivoSaida: path.join(dir, "metricas.json"), pasta: pasta() });
  await publicar({ arquivoAgenda, pasta: pasta(), somente: "", simular: false, soVerificar: false, testar: false, now: new Date(), alertar: async () => true, esperar: async () => {} });
  await renovarToken({ arquivoAgenda, pasta: pasta(), gravarSegredo: () => {}, alertar: async () => true });
  await conversas({ soVerificar: false, saida: path.join(dir, "fora", "conversas.json"), arquivoAgenda, pasta: pasta(), env: process.env });
  assert.ok(chamadas.length > 0);
  assert.deepEqual([...new Set(chamadas.map((c) => c.token))], ["tk-gira"]);
  const a = lerJson(arquivoAgenda);
  assert.equal(a.posts.find((p) => p.conta === "GiraHub").status, "publicado");
  assert.ok(a.posts.filter((p) => p.conta !== "GiraHub").every((p) => p.status === "agendado"));
});

test("conversas sem agenda legível não chamam a API", async () => {
  const chamadas = apiFalsa();
  await conversas({ soVerificar: false, saida: path.join(dir, "fora", "conversas.json"), arquivoAgenda: path.join(dir, "nao-existe.json"), pasta: pasta(), env: process.env });
  assert.deepEqual(chamadas, []);
  assert.equal(process.exitCode, 1);
});

// ---------- critério 3: erro 190 desconecta até chegar um token novo ----------

test("190: a conta fica desconectada em todos os scripts até o token mudar; token novo tenta uma vez e limpa a marca", async () => {
  const quando = new Date(Date.now() - 3600_000).toISOString();
  const post = { id: "g1", conta: "GiraHub", formato: "post", status: "agendado", quando, midia: ["midia/a.jpg"], legenda: "oi" };
  const arquivoAgenda = agenda(SO_GIRAHUB, [post]);
  const arquivoSaida = path.join(dir, "metricas.json");
  fs.writeFileSync(arquivoSaida, JSON.stringify({ contas: { GiraHub: { perfil: { username: "girahuboficial" }, posts: [{ id: "guardado" }] } } }));
  let recusado = "tk-gira";
  const chamadas = apiFalsa({ posts: 2, trocar: ({ token }) => (token === recusado ? erro(190, "Error validating access token: Session has expired") : undefined) });

  // Métricas: uma chamada, a Meta recusa, a conta fica desconectada e mantém o que havia.
  const r1 = await metricas({ arquivoAgenda, arquivoSaida, pasta: pasta() });
  assert.equal(r1.chamadas, 1);
  const marca = lerJson(path.join(pasta(), "metricas.json")).desconectadas.GiraHub;
  assert.equal(marca.codigo, 190);
  assert.equal(marca.token, impressao("tk-gira"));
  assert.ok(!fs.readFileSync(path.join(pasta(), "metricas.json"), "utf8").includes("tk-gira"));
  const m1 = lerJson(arquivoSaida);
  assert.equal(m1.contas.GiraHub.conexao.tipo, "token");
  assert.deepEqual(m1.contas.GiraHub.posts, [{ id: "guardado" }]);

  // Mesmo token: nenhuma chamada em nenhum script, nem na rodada seguinte.
  const antes = chamadas.length;
  const r2 = await metricas({ arquivoAgenda, arquivoSaida, pasta: pasta() });
  assert.equal(r2.chamadas, 0);
  const alertas = [];
  await publicar({ arquivoAgenda, pasta: pasta(), somente: "", simular: false, soVerificar: false, testar: false, now: new Date(), alertar: async (a) => alertas.push(a), esperar: async () => {} });
  await publicar({ arquivoAgenda, pasta: pasta(), somente: "", simular: false, soVerificar: true, testar: false, now: new Date(), alertar: async () => true });
  const renovacao = [];
  await renovarToken({ arquivoAgenda, pasta: pasta(), gravarSegredo: () => assert.fail("não grava segredo"), alertar: async (a) => renovacao.push(a) });
  await conversas({ soVerificar: false, saida: path.join(dir, "fora", "conversas.json"), arquivoAgenda, pasta: pasta(), env: process.env });
  assert.equal(chamadas.length, antes, "nenhuma chamada com o token recusado");
  const p = lerJson(arquivoAgenda).posts[0];
  assert.equal(p.status, "agendado");
  assert.equal(p.tentativas, undefined, "desconexão não conta tentativa");
  assert.match(renovacao[0]?.itens?.[0]?.erro ?? "", /desconectada/, "a renovação lembra que falta o token novo");

  // Token novo: a impressão muda, a conta tenta de novo e, aceita, a marca sai.
  recusado = null;
  process.env.IG_TOKEN_GIRAHUB = "tk-gira-novo";
  const r3 = await metricas({ arquivoAgenda, arquivoSaida, pasta: path.join(dir, "chamadas"), agora: new Date(Date.now() + DIA) });
  assert.ok(r3.chamadas > 0);
  assert.deepEqual(lerJson(path.join(pasta(), "metricas.json")).desconectadas, {});
  assert.equal(lerJson(arquivoSaida).contas.GiraHub.conexao.ok, true);
});

test("conversas --verificar dentro de um repositório git: chama, mas não grava o relatório de chamadas lá", async () => {
  const arquivoAgenda = agenda(SO_GIRAHUB);
  const repo = path.join(dir, "repo");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  const chamadas = apiFalsa();
  await conversas({ soVerificar: true, saida: path.join(repo, "instagram", "conversas.json"), arquivoAgenda, pasta: pasta(), env: process.env });
  assert.ok(chamadas.length > 0);
  assert.equal(fs.existsSync(path.join(repo, "instagram", "chamadas-conversas.json")), false);
});

test("190 no meio da rodada: nenhuma chamada sai depois dele (métricas e conversas)", async () => {
  const arquivoAgenda = agenda(SO_GIRAHUB);
  const arquivoSaida = path.join(dir, "metricas.json");
  fs.writeFileSync(arquivoSaida, JSON.stringify({ contas: { GiraHub: { perfil: { username: "girahuboficial" }, posts: [{ id: "guardado" }] } } }));
  // O perfil passa; o primeiro pedido de insights volta 190.
  const chamadas = apiFalsa({ posts: 5, trocar: ({ rota }) => (/\/insights$/.test(rota) ? erro(190, "Error validating access token") : undefined) });
  await metricas({ arquivoAgenda, arquivoSaida, pasta: pasta() });
  const primeiro = chamadas.findIndex((c) => /\/insights$/.test(c.rota));
  assert.ok(primeiro > 0);
  assert.equal(chamadas.length, primeiro + 1, chamadas.map((c) => c.rota).join(" "));
  assert.deepEqual(lerJson(arquivoSaida).contas.GiraHub.posts, [{ id: "guardado" }], "coleta pela metade não substitui a guardada");

  const conv = apiFalsa({ trocar: ({ rota }) => (rota === "/me/media" ? erro(190, "Error validating access token") : undefined) });
  const saidaConversas = path.join(dir, "fora2", "conversas.json");
  fs.mkdirSync(path.dirname(saidaConversas));
  fs.writeFileSync(saidaConversas, JSON.stringify({ contas: { GiraHub: { usuario: "@girahuboficial", comentarios: [{ id: "a_guardado" }], mensagens: [] } } }));
  await conversas({ soVerificar: false, saida: saidaConversas, arquivoAgenda, pasta: path.join(dir, "outra"), env: process.env });
  assert.deepEqual(conv.map((c) => c.rota), ["/me", "/me/media"]);
  const guardada = lerJson(saidaConversas).contas.GiraHub;
  assert.deepEqual(guardada.comentarios, [{ id: "a_guardado" }]);
  assert.match(guardada.erro ?? "", /recusou o token/, "fica o que havia, com o motivo");
});

test("190 ao publicar: o post fica agendado sem tentativa, o próximo post da conta não chama, e chega o alerta", async () => {
  const quando = new Date(Date.now() - 3600_000).toISOString();
  const posts = ["g1", "g2"].map((id) => ({ id, conta: "GiraHub", formato: "post", status: "agendado", quando, midia: ["midia/a.jpg"], legenda: `oi ${id}` }));
  const arquivoAgenda = agenda(SO_GIRAHUB, posts);
  const chamadas = apiFalsa({ trocar: ({ metodo, rota }) => (metodo === "POST" && rota === "/me/media" ? erro(190, "Error validating access token") : undefined) });
  const alertas = [];
  await publicar({ arquivoAgenda, pasta: pasta(), somente: "", simular: false, soVerificar: false, testar: false, now: new Date(), alertar: async (a) => alertas.push(a), esperar: async () => {} });
  // g1: confere o perfil (GET /me/media) e cria o container (recusado). g2: nada.
  assert.deepEqual(chamadas.map((c) => `${c.metodo} ${c.rota}`), ["GET /me/media", "POST /me/media"]);
  const a = lerJson(arquivoAgenda);
  assert.ok(a.posts.every((p) => p.status === "agendado" && p.tentativas === undefined));
  assert.match(a.posts[0].erro, /desconectada/);
  assert.equal(alertas.length, 1);
  assert.match(alertas[0].assunto, /desconectada/);
  assert.equal(lerJson(path.join(pasta(), "publicar.json")).desconectadas.GiraHub.codigo, 190);
});

test("erro comum ao publicar ainda conta tentativa (vizinho do 190)", async () => {
  const quando = new Date(Date.now() - 3600_000).toISOString();
  const arquivoAgenda = agenda(SO_GIRAHUB, [{ id: "g1", conta: "GiraHub", formato: "post", status: "agendado", quando, midia: ["midia/a.jpg"], legenda: "oi" }]);
  apiFalsa({ trocar: ({ metodo, rota }) => (metodo === "POST" && rota === "/me/media" ? erro(9004, "Media download has failed") : undefined) });
  await publicar({ arquivoAgenda, pasta: pasta(), somente: "", simular: false, soVerificar: false, testar: false, now: new Date(), alertar: async () => true, esperar: async () => {} });
  const p = lerJson(arquivoAgenda).posts[0];
  assert.equal(p.tentativas, 1);
  assert.deepEqual(lerJson(path.join(pasta(), "publicar.json")).desconectadas, {});
});

// ---------- critério 5: publicar só chama a API com post vencido de conta ativa ----------

test("publicar: sem post vencido, nenhuma chamada e nenhum arquivo gravado", async () => {
  const agora = Date.now();
  const posts = [
    { id: "futuro", conta: "GiraHub", formato: "post", status: "agendado", quando: new Date(agora + 60_000).toISOString(), midia: ["midia/a.jpg"], legenda: "oi" },
    { id: "feito", conta: "GiraHub", formato: "post", status: "publicado", quando: new Date(agora - DIA).toISOString(), midia: ["midia/a.jpg"], legenda: "oi" },
    { id: "manual", conta: "GiraHub", formato: "story", status: "manual", quando: new Date(agora - 3600_000).toISOString(), midia: ["midia/a.jpg"] },
    { id: "pausada", conta: "pontes_brain", formato: "post", status: "agendado", quando: new Date(agora - 3600_000).toISOString(), midia: ["midia/a.jpg"], legenda: "oi" },
  ];
  const arquivoAgenda = agenda(SO_GIRAHUB, posts);
  const texto = fs.readFileSync(arquivoAgenda, "utf8");
  const chamadas = apiFalsa();
  await publicar({ arquivoAgenda, pasta: pasta(), somente: "", simular: false, soVerificar: false, testar: false, now: new Date(agora), alertar: async () => assert.fail("sem alerta") });
  assert.deepEqual(chamadas, []);
  assert.equal(fs.readFileSync(arquivoAgenda, "utf8"), texto, "agenda intacta");
  assert.equal(fs.existsSync(pasta()), false);
  assert.deepEqual(devidos(lerJson(arquivoAgenda), new Date(agora), ""), []);
});

test("publicar: vencido há mais de 6 h vira falhou sem chamada; vencido há 1 h publica", async () => {
  const agora = Date.now();
  const posts = [
    { id: "velho", conta: "GiraHub", formato: "post", status: "agendado", quando: new Date(agora - 7 * 3600_000).toISOString(), midia: ["midia/a.jpg"], legenda: "velho" },
  ];
  const arquivoAgenda = agenda(SO_GIRAHUB, posts);
  const chamadas = apiFalsa();
  await publicar({ arquivoAgenda, pasta: pasta(), somente: "", simular: false, soVerificar: false, testar: false, now: new Date(agora), alertar: async () => true });
  assert.deepEqual(chamadas, []);
  assert.equal(lerJson(arquivoAgenda).posts[0].status, "falhou");

  const arquivo2 = agenda(SO_GIRAHUB, [{ ...posts[0], id: "novo", legenda: "novo", quando: new Date(agora - 3600_000).toISOString() }]);
  await publicar({ arquivoAgenda: arquivo2, pasta: pasta(), somente: "", simular: false, soVerificar: false, testar: false, now: new Date(agora), alertar: async () => true, esperar: async () => {} });
  assert.equal(lerJson(arquivo2).posts[0].status, "publicado");
  // Post simples: confere o perfil, cria, confere o container, publica e lê o link.
  assert.equal(chamadas.length, 5);
  const rodada = lerJson(path.join(pasta(), "publicar.json")).rodadas.at(-1);
  assert.equal(rodada.contas.GiraHub.chamadas, chamadas.length, "o relatório conta o mesmo que a API viu");
});

test("container de vídeo: no máximo 15 consultas em 12 minutos (antes eram 72)", async () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(esperaDoContainer), [10_000, 20_000, 30_000, 60_000, 60_000]);
  const quando = new Date(Date.now() - 3600_000).toISOString();
  const arquivoAgenda = agenda(SO_GIRAHUB, [{ id: "r1", conta: "GiraHub", formato: "reel", status: "agendado", quando, midia: ["midia/a.mp4"], legenda: "reel" }]);
  const chamadas = apiFalsa({ trocar: ({ rota }) => (rota === "/c1" ? { body: { status_code: "IN_PROGRESS" } } : undefined) });
  let esperado = 0;
  await publicar({ arquivoAgenda, pasta: pasta(), somente: "", simular: false, soVerificar: false, testar: false, now: new Date(), alertar: async () => true, esperar: async (ms) => { esperado += ms; } });
  const consultas = chamadas.filter((c) => c.rota === "/c1").length;
  assert.equal(consultas, 15);
  assert.equal(esperado, ESPERA_MAXIMA_CONTAINER);
  assert.equal(lerJson(arquivoAgenda).posts[0].tentativas, 1);
});

// ---------- critério 4: métricas no máximo 2 vezes por dia ----------

test("métricas: a terceira rodada do dia não chama a API nem grava nada", async () => {
  const arquivoAgenda = agenda(SO_GIRAHUB);
  const arquivoSaida = path.join(dir, "metricas.json");
  const chamadas = apiFalsa({ posts: 3 });
  const agora = new Date();
  for (let i = 0; i < COLETAS_POR_DIA; i++) await metricas({ arquivoAgenda, arquivoSaida, pasta: pasta(), agora });
  const n = chamadas.length;
  const texto = fs.readFileSync(arquivoSaida, "utf8");
  const relatorio = fs.readFileSync(path.join(pasta(), "metricas.json"), "utf8");
  const r = await metricas({ arquivoAgenda, arquivoSaida, pasta: pasta(), agora });
  assert.equal(r.pulou, true);
  assert.equal(chamadas.length, n);
  assert.equal(fs.readFileSync(arquivoSaida, "utf8"), texto);
  assert.equal(fs.readFileSync(path.join(pasta(), "metricas.json"), "utf8"), relatorio);
  // No dia seguinte volta a coletar.
  const amanha = await metricas({ arquivoAgenda, arquivoSaida, pasta: pasta(), agora: new Date(agora.getTime() + DIA) });
  assert.equal(amanha.pulou, false);
  assert.ok(chamadas.length > n);
});

// ---------- relatório por dia ----------

test("relatório: a marca de outro script sai quando uma rodada que começou depois dela teve chamada aceita", () => {
  fs.mkdirSync(pasta());
  const marcaEm = Date.now() - 2 * 3600_000;
  const marca = { desde: new Date(marcaEm).toISOString(), codigo: 190, erro: "x", token: impressao("tk-velho") };
  fs.writeFileSync(path.join(pasta(), "publicar.json"), JSON.stringify({ esquema: 1, desconectadas: { GiraHub: marca }, rodadas: [] }));
  const rodada = (inicioMs, conta) => ({ script: "metricas", inicio: new Date(inicioMs).toISOString(), chamadas: conta.chamadas, contas: { GiraHub: conta } });
  const casos = [
    ["rodada aceita depois da marca", rodada(marcaEm + 60_000, { chamadas: 3, erros: {} }), false],
    ["rodada aceita antes da marca", rodada(marcaEm - 60_000, { chamadas: 3, erros: {} }), true],
    ["rodada depois da marca só com erro", rodada(marcaEm + 60_000, { chamadas: 1, erros: { 190: 1 } }), true],
  ];
  for (const [nome, r, fica] of casos) {
    fs.writeFileSync(path.join(pasta(), "metricas.json"), JSON.stringify({ esquema: 1, desconectadas: {}, rodadas: [r] }));
    const arquivos = fs.readdirSync(pasta()).map((n) => path.join(pasta(), n));
    assert.equal("GiraHub" in resumirChamadas(arquivos).desconectadas, fica, nome);
  }
});

test("relatório por dia (Brasília), conta e script", () => {
  fs.mkdirSync(pasta());
  const r = (script, inicio, conta, chamadas, usoMaxPct = null) => ({ script, inicio, chamadas, contas: { [conta]: { chamadas, usoMaxPct } } });
  fs.writeFileSync(path.join(pasta(), "metricas.json"), JSON.stringify({ rodadas: [
    r("metricas", "2026-12-20T09:17:00.000Z", "GiraHub", 21, 3),
    r("metricas", "2026-12-20T21:17:00.000Z", "GiraHub", 16, 4),
    // 01:00 UTC do dia 21 ainda é dia 20 em Brasília.
    r("metricas", "2026-12-21T01:00:00.000Z", "GiraHub", 2),
  ], desconectadas: { pontes_brain: { desde: "2026-12-19T10:00:00.000Z", codigo: 190 } } }));
  fs.writeFileSync(path.join(pasta(), "publicar.json"), JSON.stringify({ rodadas: [r("publicar", "2026-12-20T15:02:00.000Z", "GiraHub", 5)] }));
  const arquivos = fs.readdirSync(pasta()).map((n) => path.join(pasta(), n));
  const s = resumirChamadas(arquivos, { dias: 7, agora: new Date("2026-12-21T12:00:00Z") });
  assert.deepEqual(s.dias, { "2026-12-20": { GiraHub: { metricas: 39, publicar: 5 } } });
  assert.equal(s.total.GiraHub, 44);
  assert.equal(s.ultimoUso.GiraHub.maxPct, 4);
  assert.equal(s.desconectadas.pontes_brain.codigo, 190);
  assert.equal(diaSP("2026-12-21T02:59:00Z"), "2026-12-20");
  assert.equal(diaSP("2026-12-21T03:00:00Z"), "2026-12-21");
});

// ---------- orçamento com o formato da @girahuboficial ----------

test("orçamento da @girahuboficial: 152 posts, 45 seguidores, 2 coletas por dia ficam abaixo de 60 chamadas", async () => {
  const arquivoAgenda = agenda(SO_GIRAHUB);
  const arquivoSaida = path.join(dir, "metricas.json");
  // 152 mídias, uma a cada 1,6 dia: 9 com até 14 dias.
  const midias = Array.from({ length: 152 }, (_, i) => ({
    id: `m${i}`, caption: `post ${i}`, media_type: "IMAGE", media_product_type: "FEED",
    permalink: `https://www.instagram.com/p/${i}/`, timestamp: iso(Date.now() - (i * 1.6 + 0.3) * DIA), like_count: 1, comments_count: 0,
  }));
  const chamadas = apiFalsa({
    trocar: ({ rota, q }) => {
      if (rota !== "/me/media") return undefined;
      const inicio = Number(q.after ?? 0);
      const fim = Math.min(inicio + Number(q.limit ?? 50), midias.length);
      const body = { data: midias.slice(inicio, fim) };
      if (fim < midias.length) body.paging = { cursors: { after: String(fim) }, next: "https://graph.instagram.com/next" };
      return { body };
    },
  });
  const agora = new Date();
  const r1 = await metricas({ arquivoAgenda, arquivoSaida, pasta: pasta(), agora });
  const r2 = await metricas({ arquivoAgenda, arquivoSaida, pasta: pasta(), agora });
  logOriginal(`orçamento GiraHub: diária ${r1.chamadas}, curta ${r2.chamadas}, dia ${r1.chamadas + r2.chamadas}`);
  assert.ok(r2.chamadas < r1.chamadas, "a segunda do dia é mais curta");
  assert.ok(r1.chamadas + r2.chamadas < 60, String(r1.chamadas + r2.chamadas));
  assert.equal(chamadas.filter((c) => /^\/m\d+\/insights$/.test(c.rota)).length, 2 * 9, "insights só dos 9 posts com até 14 dias");
  assert.ok(chamadas.every((c) => c.token === "tk-gira"));
});
