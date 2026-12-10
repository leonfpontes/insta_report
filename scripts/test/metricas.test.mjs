// Coletor de métricas (scripts/metricas.mjs) contra uma API falsa: paginação, teto de chamadas,
// acumulados, período anterior, online_followers e recusas. Nenhuma chamada sai para a rede.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  coletar, main, listarMidia, juntarDiario, online, escolherAntigos, usoDaCota, medicao,
  ANTIGOS_POR_RODADA, TETO_CHAMADAS, ESQUEMA,
} from "../metricas.mjs";

const fetchOriginal = globalThis.fetch;
after(() => {
  globalThis.fetch = fetchOriginal;
});

const DIA = 86400_000;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "+0000");
const hojeSP = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());

/** n posts, do mais novo para o mais velho, um a cada `passo` dias. */
function gerarPosts(n, { passo = 1, reels = [] } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    id: `m${String(i).padStart(4, "0")}`,
    caption: `post ${i}`,
    media_type: reels.includes(i) ? "VIDEO" : "IMAGE",
    media_product_type: reels.includes(i) ? "REELS" : "FEED",
    permalink: `https://www.instagram.com/p/${i}/`,
    timestamp: iso(Date.now() - (i * passo + 0.5) * DIA),
    like_count: i,
    comments_count: 0,
    media_url: `https://cdn.example/${i}.jpg`,
  }));
}

const erroApi = (status, code, message) => ({ status, body: { error: { code, message } } });

/**
 * API falsa. `posts`: mídias da conta. `recusaReels`: métricas que a API recusa em Reels.
 * `trocar(rota, q)` devolve uma resposta {status, body, headers} para mudar o padrão.
 */
function apiFalsa({ posts = [], recusaReels = [], trocar = () => undefined, pagina = 50 } = {}) {
  const chamadas = [];
  globalThis.fetch = async (endereco) => {
    const url = new URL(endereco);
    const q = Object.fromEntries(url.searchParams);
    assert.ok(q.access_token, "toda chamada leva o token");
    delete q.access_token;
    const rota = url.pathname.replace(/^\/v[\d.]+/, "");
    chamadas.push({ rota, q });
    const r = trocar(rota, q) ?? padrao(rota, q);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: r.headers ?? {} });
  };
  const porId = new Map(posts.map((p) => [p.id, p]));
  function padrao(rota, q) {
    if (rota === "/me") return { body: { user_id: "u1", username: "conta", followers_count: 50, follows_count: 9, media_count: posts.length } };
    if (rota === "/me/media") {
      const inicio = Number(q.after ?? 0);
      const fim = Math.min(inicio + Number(q.limit ?? pagina), posts.length);
      const body = { data: posts.slice(inicio, fim) };
      if (fim < posts.length) body.paging = { cursors: { after: String(fim) }, next: "https://graph.instagram.com/next" };
      return { body };
    }
    if (rota === "/me/stories") return { body: { data: [] } };
    const id = rota.split("/")[1];
    if (porId.has(id)) {
      const metricas = q.metric.split(",");
      if (porId.get(id).media_product_type === "REELS" && metricas.some((m) => recusaReels.includes(m))) {
        return erroApi(400, 100, "(#100) metric not supported for this media product type");
      }
      return { body: { data: metricas.map((name) => ({ name, values: [{ value: 7 }] })) } };
    }
    if (id === "u1") {
      if (q.metric === "online_followers") return erroApi(400, 100, "(#100) online_followers requires 100 followers");
      if (q.breakdown && q.breakdown !== "follow_type") return erroApi(400, 100, "(#100) Not enough users");
      if (q.metric_type === "total_value" && !q.breakdown) {
        return { body: { data: q.metric.split(",").map((name) => ({ name, total_value: { value: (Number(q.until) - Number(q.since)) / 86400 } })) } };
      }
      if (q.breakdown === "follow_type") return { body: { data: [] } };
      // Série diária: os 3 últimos dias.
      return { body: { data: [{ values: [3, 2, 1].map((d) => ({ end_time: iso(Date.now() - d * DIA).slice(0, 10) + "T08:00:00+0000", value: 10 * d })) }] } };
    }
    return erroApi(404, 803, "rota desconhecida no teste");
  }
  return chamadas;
}

beforeEach(() => {
  Object.assign(medicao, { chamadas: 0, usoPct: null, limite: false });
});

test("pagina todos os posts: 144 posts viram 50 em posts e 94 em postsAnteriores", async () => {
  const posts = gerarPosts(144, { passo: 0.5 });
  const chamadas = apiFalsa({ posts });
  const r = await coletar("GiraHub", "tk", undefined);
  assert.equal(chamadas.filter((c) => c.rota === "/me/media").length, 3);
  assert.equal(r.coleta.paginas, 3);
  assert.equal(r.posts.length, 50);
  assert.equal(r.postsAnteriores.length, 94);
  assert.deepEqual([...r.posts, ...r.postsAnteriores].map((p) => p.id), posts.map((p) => p.id), "mesma ordem, sem id repetido");
  for (const p of [...r.posts, ...r.postsAnteriores]) assert.ok(p.insights || p.erroInsights, `${p.id} tem insights ou erro`);
  for (const p of r.postsAnteriores) {
    assert.equal(p.imagem, undefined);
    assert.equal(p.filhos, undefined);
    assert.equal(p.serie, undefined);
  }
  assert.ok(r.posts.every((p) => Array.isArray(p.serie)));
});

test("leopontesrp segue a coleta de antes: uma página, sem campos novos", async () => {
  const chamadas = apiFalsa({ posts: gerarPosts(80) });
  const r = await coletar("leopontesrp", "tk", undefined);
  assert.equal(chamadas.filter((c) => c.rota === "/me/media").length, 1);
  assert.equal(r.posts.length, 50);
  for (const campo of ["postsAnteriores", "diarioHistorico", "resumoAnterior", "resumoHistorico", "online_followers", "limitesApi", "coleta"]) {
    assert.equal(r[campo], undefined, campo);
  }
  assert.ok(r.posts.every((p) => p.insightsEm === undefined));
  // Posts com mais de 90 dias continuam sem insights nessa conta.
  assert.ok(r.posts.filter((p) => Date.now() - new Date(p.quando) > 90 * DIA).every((p) => !p.insights));
  assert.ok(!chamadas.some((c) => c.q.metric === "online_followers"));
});

test("página do meio que falha: para ali e mantém os posts que já conhecia", async () => {
  const posts = gerarPosts(120);
  apiFalsa({ posts, trocar: (rota, q) => (rota === "/me/media" && q.after === "50" ? erroApi(500, 2, "falha temporária") : undefined) });
  const anterior = { posts: posts.slice(0, 50).map((p) => ({ id: p.id })), postsAnteriores: posts.slice(50).map((p) => ({ id: p.id, quando: p.timestamp, insights: { reach: 1 } })) };
  const r = await coletar("GiraHub", "tk", anterior);
  assert.equal(r.posts.length + r.postsAnteriores.length, 120);
  assert.equal(r.postsAnteriores[0].insights.reach, 1);
});

test("página do meio que falha com post recente apagado: o apagado não volta e a ordem se mantém", async () => {
  // Achado da Oráculo: 144 posts, falha em after=100 e m0005 apagado.
  const posts = gerarPosts(144, { passo: 0.5 });
  const conhecidos = posts.map((p) => ({ id: p.id, quando: p.timestamp, insights: { reach: 1 } }));
  const anterior = { posts: conhecidos.slice(0, 50), postsAnteriores: conhecidos.slice(50) };
  apiFalsa({
    posts: posts.filter((p) => p.id !== "m0005"),
    trocar: (rota, q) => (rota === "/me/media" && q.after === "100" ? erroApi(500, 2, "falha temporária") : undefined),
  });
  const r = await coletar("GiraHub", "tk", anterior);
  const ids = [...r.posts, ...r.postsAnteriores].map((p) => p.id);
  assert.deepEqual(ids, posts.map((p) => p.id).filter((id) => id !== "m0005"), "sem o apagado, na ordem, sem repetir");
  assert.equal(r.posts.length, 50);
});

test("listarMidia resiste a resposta estranha: data null, objeto, id faltando, cursor de outro tipo", async () => {
  for (const body of [{ data: null }, { data: {} }, {}, { data: [{ caption: "sem id" }, null, 3] }]) {
    apiFalsa({ trocar: (rota) => (rota === "/me/media" ? { body } : undefined) });
    const { midia } = await listarMidia("GiraHub", "tk", true);
    assert.deepEqual(midia, []);
  }
  apiFalsa({ trocar: (rota) => (rota === "/me/media" ? { body: { data: gerarPosts(2), paging: { next: "x", cursors: { after: 5 } } } } : undefined) });
  const { midia, paginas } = await listarMidia("GiraHub", "tk", true);
  assert.equal(midia.length, 2);
  assert.equal(paginas, 1, "cursor que não é texto não pagina");
});

test("paginação sem fim para no teto de páginas e não repete post", async () => {
  const chamadas = apiFalsa({ trocar: (rota) => (rota === "/me/media" ? { body: { data: gerarPosts(3), paging: { next: "x", cursors: { after: "igual" } } } } : undefined) });
  const { midia, paginas, incompleta } = await listarMidia("GiraHub", "tk", true);
  assert.equal(midia.length, 3);
  assert.equal(paginas, 40);
  assert.equal(incompleta, true);
  assert.equal(chamadas.length, 40);
});

test("token recusado numa página do meio derruba a conta (como hoje)", async () => {
  apiFalsa({ posts: gerarPosts(120), trocar: (rota, q) => (rota === "/me/media" && q.after ? erroApi(400, 190, "Error validating access token") : undefined) });
  await assert.rejects(coletar("GiraHub", "tk", undefined), /access token/);
});

test("posts antigos: no máximo ANTIGOS_POR_RODADA leituras por rodada; o resto entra na fila e sai na próxima", async () => {
  const posts = gerarPosts(130, { passo: 2 }); // 15 recentes (< 30 dias) e 115 antigos
  const recentes = posts.filter((p) => Date.now() - new Date(p.timestamp) < 30 * DIA).length;
  apiFalsa({ posts });
  const r1 = await coletar("GiraHub", "tk", undefined);
  const todos1 = [...r1.posts, ...r1.postsAnteriores];
  assert.equal(r1.coleta.insightsLidos, recentes + ANTIGOS_POR_RODADA);
  const fila = todos1.filter((p) => /ainda não lidos/.test(p.erroInsights ?? ""));
  assert.equal(fila.length, 130 - recentes - ANTIGOS_POR_RODADA);
  assert.ok(r1.coleta.chamadas <= TETO_CHAMADAS);
  // Próxima rodada: os que estavam na fila (nunca lidos) vêm primeiro; os lidos agora esperam 20 h.
  apiFalsa({ posts });
  const r2 = await coletar("GiraHub", "tk", r1);
  const lidosAgora = [...r2.posts, ...r2.postsAnteriores].filter((p) => p.insightsEm >= r2.coletadoEm && Date.now() - new Date(p.quando) >= 30 * DIA);
  assert.equal(lidosAgora.length, ANTIGOS_POR_RODADA);
  assert.ok(lidosAgora.every((p) => fila.some((f) => f.id === p.id)));
});

test("escolherAntigos: nunca lido primeiro, depois o lido há mais tempo; lido há menos de 20 h fica", () => {
  const agora = Date.now();
  const midia = [{ id: "a", timestamp: iso(agora - 40 * DIA) }, { id: "b", timestamp: iso(agora - 50 * DIA) }, { id: "c", timestamp: iso(agora - 60 * DIA) }, { id: "d", timestamp: iso(agora - 70 * DIA) }, { id: "novo", timestamp: iso(agora - DIA) }];
  const antes = new Map([
    ["a", { insights: {}, insightsEm: new Date(agora - 2 * DIA).toISOString() }],
    ["b", { insights: {}, insightsEm: new Date(agora - 5 * 3600_000).toISOString() }],
    ["c", { insights: {} }],
  ]);
  assert.deepEqual(escolherAntigos(midia, antes, agora), ["d", "c", "a"]);
});

test("limite de chamadas da API (código 4): para os posts antigos e mantém o número anterior", async () => {
  const posts = gerarPosts(60, { passo: 2 });
  let lidas = 0;
  apiFalsa({
    posts,
    trocar: (rota) => {
      if (/^\/m\d+\/insights$/.test(rota) && ++lidas > 20) return erroApi(400, 4, "Application request limit reached");
      return undefined;
    },
  });
  const anterior = { posts: posts.map((p) => ({ id: p.id, insights: { reach: 99 }, insightsEm: "2026-01-01T00:00:00.000Z" })) };
  const r = await coletar("GiraHub", "tk", anterior);
  assert.equal(r.coleta.limiteAtingido, true);
  const todos = [...r.posts, ...r.postsAnteriores];
  assert.ok(todos.every((p) => p.insights), "nenhum post perde os insights");
  assert.ok(todos.filter((p) => p.insights.reach === 99).length >= 39);
  assert.deepEqual(r.limitesApi.filter((l) => l.tipo !== "CONTA"), [], "limite de chamadas não vira recusa de métrica");
});

test("Reels: follows e profile_visits recusados vão para limitesApi e não são pedidos de novo no mesmo dia", async () => {
  const posts = gerarPosts(5, { reels: [0, 2] });
  apiFalsa({ posts, recusaReels: ["follows", "profile_visits"] });
  const r1 = await coletar("pontes_brain", "tk", undefined);
  const reels = r1.limitesApi.filter((l) => l.tipo === "REELS").map((l) => l.metrica).sort();
  assert.deepEqual(reels, ["follows", "profile_visits"]);
  for (const l of r1.limitesApi) {
    assert.equal(l.data, hojeSP());
    assert.equal(l.desde, hojeSP());
    assert.match(l.mensagem, /\S/);
  }
  assert.equal(r1.posts[0].insights.likes, 7, "as outras métricas do reel continuam");
  const chamadas = apiFalsa({ posts, recusaReels: ["follows", "profile_visits"] });
  const r2 = await coletar("pontes_brain", "tk", { ...r1, limitesApi: r1.limitesApi.map((l) => ({ ...l, desde: "2026-12-01" })) });
  assert.ok(!chamadas.some((c) => /follows/.test(c.q.metric ?? "") && c.rota.startsWith("/m0000")));
  const follows = r2.limitesApi.find((l) => l.tipo === "REELS" && l.metrica === "follows");
  assert.equal(follows.desde, "2026-12-01", "desde é a primeira data");
  assert.equal(follows.data, hojeSP());
  const chaves = r2.limitesApi.map((l) => `${l.tipo}:${l.metrica}`);
  assert.equal(new Set(chaves).size, chaves.length, "sem recusa repetida");
});

test("diarioHistorico: dias fora da janela ficam, sem repetir dia; um erro não apaga nada", async () => {
  apiFalsa();
  const velho = [{ dia: "2026-01-01", valor: 5 }, { dia: "2026-01-02", valor: 6 }];
  const r = await coletar("GiraHub", "tk", { diarioHistorico: { reach: velho, follower_count: velho } });
  assert.equal(r.diario.reach.length, 3, "diario continua só com a janela da API");
  assert.equal(r.diarioHistorico.reach.length, 5);
  assert.deepEqual(r.diarioHistorico.reach.slice(0, 2), velho);
  apiFalsa({ trocar: (rota, q) => (rota === "/u1/insights" && q.metric === "reach" && q.period === "day" && !q.metric_type ? erroApi(500, 1, "instável") : undefined) });
  const r2 = await coletar("GiraHub", "tk", r);
  assert.deepEqual(r2.diario.reach, { erro: "instável" });
  assert.deepEqual(r2.diarioHistorico.reach, r.diarioHistorico.reach);
});

test("juntarDiario: o novo vence, null não apaga número, dia inválido e tipo trocado saem, teto respeitado", () => {
  const antigo = [{ dia: "2026-12-01", valor: 1 }, { dia: "2026-12-02", valor: 2 }];
  const novo = [{ dia: "2026-12-02", valor: 3 }, { dia: "2026-12-01", valor: null }, { dia: "2026-12-03", valor: "4" }, { dia: "ontem", valor: 1 }, null, { valor: 9 }];
  assert.deepEqual(juntarDiario(antigo, novo), [{ dia: "2026-12-01", valor: 1 }, { dia: "2026-12-02", valor: 3 }, { dia: "2026-12-03", valor: null }]);
  assert.deepEqual(juntarDiario({ erro: "x" }, "nada"), []);
  const muitos = Array.from({ length: 1200 }, (_, i) => ({ dia: new Date(Date.UTC(2023, 0, 1) + i * DIA).toISOString().slice(0, 10), valor: i }));
  const out = juntarDiario(muitos, []);
  assert.equal(out.length, 1100);
  assert.equal(out.at(-1).valor, 1199, "o teto corta os mais velhos");
});

test("resumo traz o período imediatamente anterior, com as mesmas métricas", async () => {
  const chamadas = apiFalsa();
  const r = await coletar("GiraHub", "tk", undefined);
  assert.deepEqual(Object.keys(r.resumoAnterior), ["7d", "28d"]);
  assert.deepEqual(Object.keys(r.resumoAnterior["7d"]), Object.keys(r.resumo["7d"]));
  const totais = chamadas.filter((c) => c.rota === "/u1/insights" && c.q.metric_type === "total_value" && !c.q.breakdown);
  const atual7 = totais.find((c) => Number(c.q.until) - Number(c.q.since) === 7 * 86400 && Math.abs(Number(c.q.until) - Date.now() / 1000) < 60);
  const ant7 = totais.find((c) => Number(c.q.until) === Number(atual7.q.since));
  assert.ok(ant7, "o anterior de 7d termina onde o atual começa");
  assert.equal(Number(ant7.q.until) - Number(ant7.q.since), 7 * 86400);
  const ant28 = totais.filter((c) => Number(c.q.until) - Number(c.q.since) === 28 * 86400).sort((a, b) => a.q.until - b.q.until)[0];
  assert.ok(Math.abs(Number(ant28.q.until) - (Date.now() / 1000 - 28 * 86400)) < 60);
});

test("resumoAnterior com erro fica com o motivo; a coleta segue", async () => {
  apiFalsa({ trocar: (rota, q) => (rota === "/u1/insights" && q.metric_type === "total_value" && !q.breakdown && Number(q.until) < Date.now() / 1000 - 3600 ? erroApi(400, 100, "(#100) since too old") : undefined) });
  const r = await coletar("GiraHub", "tk", undefined);
  assert.deepEqual(r.resumoAnterior["28d"], { erro: "(#100) since too old" });
  assert.equal(typeof r.resumo["28d"].reach, "number");
  assert.ok(r.limitesApi.some((l) => l.metrica === "resumo 28d anterior"));
});

test("resumoHistorico: um por dia; janela com erro não entra nem apaga um valor bom do dia", async () => {
  apiFalsa();
  const r1 = await coletar("GiraHub", "tk", { resumoHistorico: [{ data: "2026-01-01", "7d": { reach: 1 } }, "lixo", { data: 3 }] });
  assert.equal(r1.resumoHistorico.length, 2);
  assert.equal(r1.resumoHistorico.at(-1).data, hojeSP());
  apiFalsa({ trocar: (rota, q) => (rota === "/u1/insights" && q.metric_type === "total_value" && !q.breakdown && Number(q.until) - Number(q.since) === 7 * 86400 ? erroApi(500, 1, "instável") : undefined) });
  const r2 = await coletar("GiraHub", "tk", r1);
  assert.equal(r2.resumoHistorico.length, 2, "mesmo dia não repete");
  assert.deepEqual(r2.resumoHistorico.at(-1)["7d"], r1.resumoHistorico.at(-1)["7d"], "erro não apaga o valor bom do dia");
  apiFalsa({ trocar: (rota, q) => (rota === "/u1/insights" && q.metric_type === "total_value" && !q.breakdown && Number(q.until) - Number(q.since) === 7 * 86400 ? erroApi(500, 1, "instável") : undefined) });
  const r3 = await coletar("GiraHub", "tk", undefined);
  assert.equal(r3.resumoHistorico.at(-1)["7d"], undefined, "janela com erro nunca entra");
  assert.equal(typeof r3.resumoHistorico.at(-1)["28d"].reach, "number");
});

test("online_followers: recusa vira erro e limitesApi; valores viram porHora", async () => {
  apiFalsa();
  const r = await coletar("GiraHub", "tk", undefined);
  assert.match(r.online_followers.erro, /100 followers/);
  assert.ok(r.limitesApi.some((l) => l.tipo === "CONTA" && l.metrica === "online_followers"));
  apiFalsa({ trocar: (rota, q) => (q.metric === "online_followers" ? { body: { data: [{ name: "online_followers", values: [{ end_time: "2026-12-09T08:00:00+0000", value: { 0: 3, 13: 8 } }, { end_time: "2026-12-10T08:00:00+0000", value: {} }] }] } } : undefined) });
  const r2 = await coletar("GiraHub", "tk", undefined);
  assert.deepEqual(r2.online_followers, { dia: "2026-12-09", porHora: { 0: 3, 13: 8 } });
  assert.ok(!r2.limitesApi.some((l) => l.metrica === "online_followers"));
});

test("online(): null, array, campo faltando e tipo trocado não quebram", () => {
  for (const json of [null, {}, { data: null }, { data: [{}] }, { data: [{ values: "x" }] }, { data: [{ values: [{ value: [1, 2] }] }] }, { data: [{ values: [{ value: { 0: "3", 99: 1 } }] }] }]) {
    assert.deepEqual(online(json), { erro: "a API não devolveu valores" });
  }
  assert.deepEqual(online({ data: [{ values: [{ value: { "07": 2 } }] }] }), { dia: null, porHora: { 7: 2 } });
});

test("usoDaCota lê só números dos cabeçalhos e ignora lixo", () => {
  const h = (o) => new Headers(o);
  assert.equal(usoDaCota(h({ "x-app-usage": JSON.stringify({ call_count: 12, total_time: 30, total_cputime: 4 }) })), 30);
  assert.equal(usoDaCota(h({ "x-business-use-case-usage": JSON.stringify({ 1789: [{ type: "instagram", call_count: 55, total_time: 2 }] }) })), 55);
  assert.equal(usoDaCota(h({ "x-app-usage": "não é json" })), null);
  assert.equal(usoDaCota(h({ "x-app-usage": JSON.stringify({ call_count: "90" }) })), null);
  assert.equal(usoDaCota(h({})), null);
  assert.equal(usoDaCota(undefined), null);
});

test("uso da cota acima de 80% para as leituras de posts antigos", async () => {
  const posts = gerarPosts(60, { passo: 2 });
  apiFalsa({ posts, trocar: (rota) => (rota === "/me" ? { body: { user_id: "u1", username: "c" }, headers: { "x-app-usage": JSON.stringify({ call_count: 85 }) } } : undefined) });
  const r = await coletar("GiraHub", "tk", undefined);
  assert.equal(r.coleta.usoApiPct, 85);
  const recentes = posts.filter((p) => Date.now() - new Date(p.timestamp) < 30 * DIA).length;
  assert.equal(r.coleta.insightsLidos, recentes, "só os recentes");
});

test("coleta registra a medição da rodada", async () => {
  const chamadas = apiFalsa({ posts: gerarPosts(3) });
  const r = await coletar("pontes_brain", "tk", undefined);
  assert.equal(r.coleta.chamadas, chamadas.length);
  assert.equal(typeof r.coleta.duracaoMs, "number");
  assert.equal(r.coleta.paginas, 1);
  assert.equal(r.coleta.limiteAtingido, false);
  assert.equal(ESQUEMA, 2);
});

test("limite de chamadas no meio das métricas extras de um reel não vira recusa da métrica", async () => {
  const posts = gerarPosts(1, { reels: [0] });
  apiFalsa({
    posts,
    recusaReels: ["follows"],
    trocar: (rota, q) => (rota === "/m0000/insights" && q.metric === "likes" ? erroApi(400, 4, "Application request limit reached") : undefined),
  });
  const r = await coletar("pontes_brain", "tk", undefined);
  assert.equal(r.coleta.limiteAtingido, true);
  assert.deepEqual(r.limitesApi.filter((l) => l.tipo === "REELS"), []);
  assert.equal(r.posts[0].insights.views, 7, "as métricas base ficam");
});

// O contrato é da Oráculo (scripts/test/contrato-metricas.mjs); enquanto ele não estiver no
// repositório, este teste fica pulado.
const CONTRATO = new URL("./contrato-metricas.mjs", import.meta.url);
test("a saída do coletor cumpre o contrato do metricas.json (duas rodadas, três contas)", { skip: !existsSync(CONTRATO) }, async () => {
  const { conferir } = await import(CONTRATO);
  const posts = gerarPosts(144, { passo: 0.5, reels: [0, 3, 60, 100] });
  apiFalsa({ posts, recusaReels: ["follows", "profile_visits"] });
  const g1 = await coletar("GiraHub", "tk", undefined);
  const g2 = await coletar("GiraHub", "tk", g1);
  const p = await coletar("pontes_brain", "tk", undefined);
  const l = await coletar("leopontesrp", "tk", undefined);
  // main() acrescenta a conexão de cada conta, como em scripts/metricas.mjs.
  for (const c of [g2, p, l]) c.conexao = { ok: true, verificadoEm: new Date().toISOString(), usuario: c.perfil.username ?? null };
  const doc = { geradoEm: new Date().toISOString(), esquema: ESQUEMA, contas: { GiraHub: g2, pontes_brain: p, leopontesrp: l } };
  const texto = JSON.stringify(doc, null, 1);
  assert.deepEqual(conferir(JSON.parse(texto), { bytes: Buffer.byteLength(texto) }), []);
  assert.ok(g2.postsAnteriores.length > 0 && g2.limitesApi.length > 0, "o teste cobre os campos novos");
});

// QA do Demolidor (bug FVVkkr3V): limite de chamadas não é recusa, nem tentativa de leitura.
const LIMITE = erroApi(400, 4, "Application request limit reached");

test("limite de chamadas na conta: nada vira 'a API não permite' e as recusas anteriores ficam", async () => {
  const posts = gerarPosts(3);
  apiFalsa({ posts, trocar: (rota) => (/\/insights$/.test(rota) ? LIMITE : undefined) });
  const antes = [
    { metrica: "follows", tipo: "REELS", mensagem: "não suportado", desde: "2026-12-01", data: "2026-12-09" },
    { metrica: "online_followers", tipo: "CONTA", mensagem: "vazio", desde: "2026-12-02", data: "2026-12-09" },
  ];
  const r = await coletar("GiraHub", "tk", { limitesApi: antes });
  assert.equal(r.coleta.limiteAtingido, true);
  assert.deepEqual(r.limitesApi, antes, "sem recusa nova e sem perder as de antes");
  assert.ok(r.diario.reach.erro && r.resumoAnterior["7d"].erro, "os erros ficam nos próprios campos");
});

test("post antigo barrado pelo limite não ganha insightsEm e segue na frente da fila", async () => {
  const posts = gerarPosts(40, { passo: 2 }); // 15 recentes, 25 antigos
  const antigo = (id) => Number(id.slice(1)) >= 15;
  apiFalsa({ posts, trocar: (rota) => (antigo(rota.split("/")[1] ?? "m0") && /\/insights$/.test(rota) ? LIMITE : undefined) });
  const lidoEm = "2026-11-01T00:00:00.000Z";
  const anterior = { posts: [{ id: "m0039", quando: posts[39].timestamp, insights: { reach: 5 }, insightsEm: lidoEm }] };
  const r = await coletar("GiraHub", "tk", anterior);
  const todos = [...r.posts, ...r.postsAnteriores];
  const antigos = todos.filter((p) => antigo(p.id));
  assert.ok(antigos.filter((p) => p.id !== "m0039").every((p) => p.insightsEm === undefined), "nenhum antigo nunca lido ganha insightsEm");
  assert.equal(todos.find((p) => p.id === "m0039").insightsEm, lidoEm);
  const fila = escolherAntigos(posts, new Map(todos.map((p) => [p.id, p])));
  assert.equal(fila.length, 25, "todos os antigos continuam na fila");
});

test("valores fixos: 40 leituras antigas por rodada, 20 h entre leituras, teto 150, esquema 2", () => {
  assert.equal(ANTIGOS_POR_RODADA, 40);
  assert.equal(TETO_CHAMADAS, 150);
  assert.equal(ESQUEMA, 2);
  const agora = Date.now();
  const midia = Array.from({ length: 45 }, (_, i) => ({ id: `x${i}`, timestamp: iso(agora - (40 + i) * DIA) }));
  midia.push({ id: "h19", timestamp: iso(agora - 100 * DIA) }, { id: "h21", timestamp: iso(agora - 101 * DIA) });
  const antes = new Map([
    ["h19", { insightsEm: new Date(agora - 19.5 * 3600_000).toISOString() }],
    ["h21", { insightsEm: new Date(agora - 20.5 * 3600_000).toISOString() }],
  ]);
  const fila = escolherAntigos(midia, antes, agora);
  assert.equal(fila.length, 40);
  assert.ok(!fila.includes("h19"), "lido há 19,5 h espera");
  assert.deepEqual(escolherAntigos(midia.slice(45), antes, agora), ["h21"], "lido há 20,5 h volta; há 19,5 h espera");
});

test("teto de 150 chamadas: com 160 posts recentes, os antigos ficam para a próxima rodada", async () => {
  const recentes = gerarPosts(160, { passo: 0.15 });
  const antigos = gerarPosts(10, { passo: 1 }).map((p, i) => ({ ...p, id: `a${i}`, timestamp: iso(Date.now() - (40 + i) * DIA) }));
  apiFalsa({ posts: [...recentes, ...antigos] });
  const r = await coletar("GiraHub", "tk", undefined);
  const todos = [...r.posts, ...r.postsAnteriores];
  assert.ok(r.coleta.chamadas >= 150);
  assert.ok(todos.filter((p) => p.id.startsWith("a")).every((p) => /ainda não lidos/.test(p.erroInsights) && !p.insightsEm));
  assert.equal(r.coleta.limiteAtingido, false);
});

test("main(): grava esquema 2 no topo, conexão por conta e lê a rodada anterior", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "metricas-main-"));
  const arquivoAgenda = path.join(dir, "agenda.json");
  const arquivoSaida = path.join(dir, "metricas.json");
  writeFileSync(arquivoAgenda, JSON.stringify({ contas: { GiraHub: {}, leopontesrp: {}, pontes_brain: {} } }));
  const env = { ...process.env };
  process.env.IG_TOKEN_GIRAHUB = "tk";
  process.env.IG_TOKEN_LEOPONTESRP = "tk";
  delete process.env.IG_TOKEN_PONTES_BRAIN;
  const log = console.log;
  console.log = () => {};
  try {
    apiFalsa({ posts: gerarPosts(70, { passo: 0.5 }) });
    await main({ arquivoAgenda, arquivoSaida });
    const d1 = JSON.parse(readFileSync(arquivoSaida, "utf8"));
    assert.deepEqual(Object.keys(d1).slice(0, 2), ["geradoEm", "esquema"]);
    assert.equal(d1.esquema, 2);
    assert.equal(d1.contas.GiraHub.conexao.ok, true);
    assert.equal(d1.contas.GiraHub.postsAnteriores.length, 20);
    assert.equal(d1.contas.leopontesrp.postsAnteriores, undefined);
    assert.equal(d1.contas.pontes_brain.conexao.ok, false, "sem token, a conta fica com o erro");
    await main({ arquivoAgenda, arquivoSaida });
    const d2 = JSON.parse(readFileSync(arquivoSaida, "utf8"));
    assert.equal(d2.contas.GiraHub.resumoHistorico.length, 1, "a segunda rodada junta à primeira, sem repetir o dia");
    if (existsSync(CONTRATO)) {
      const { conferir } = await import(CONTRATO);
      const texto = readFileSync(arquivoSaida, "utf8");
      assert.deepEqual(conferir(JSON.parse(texto), { bytes: Buffer.byteLength(texto) }), []);
    }
  } finally {
    console.log = log;
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("limite numa métrica extra de um reel não tira a métrica dos outros reels da rodada", async () => {
  const posts = gerarPosts(2, { reels: [0, 1] });
  let barrou = false;
  apiFalsa({
    posts,
    recusaReels: ["follows"],
    trocar: (rota, q) => (rota === "/m0000/insights" && q.metric === "likes" && !barrou ? ((barrou = true), LIMITE) : undefined),
  });
  const r = await coletar("pontes_brain", "tk", undefined);
  assert.equal(r.posts[1].insights.likes, 7);
});

test("página do meio que falha com o histórico fora de ordem: posts sai do mais novo para o mais velho", async () => {
  const posts = gerarPosts(120);
  apiFalsa({ posts, trocar: (rota, q) => (rota === "/me/media" && q.after === "50" ? erroApi(500, 2, "falha temporária") : undefined) });
  const conhecidos = posts.slice(50).map((p) => ({ id: p.id, quando: p.timestamp, insights: { reach: 1 } })).reverse();
  const r = await coletar("GiraHub", "tk", { postsAnteriores: conhecidos });
  assert.deepEqual([...r.posts, ...r.postsAnteriores].map((p) => p.id), posts.map((p) => p.id));
});

test("post antigo já lido e barrado pelo limite mantém o insightsEm e os insights de antes", async () => {
  const posts = gerarPosts(20, { passo: 2 }); // 15 recentes e 5 antigos, todos já lidos há 2 dias
  const lidoEm = new Date(Date.now() - 2 * DIA).toISOString();
  apiFalsa({ posts, trocar: (rota) => (Number(rota.split("/")[1]?.slice(1)) >= 15 && /\/insights$/.test(rota) ? LIMITE : undefined) });
  const anterior = { posts: posts.map((p) => ({ id: p.id, quando: p.timestamp, insights: { reach: 5 }, insightsEm: lidoEm })) };
  const r = await coletar("GiraHub", "tk", anterior);
  const antigos = r.posts.filter((p) => Number(p.id.slice(1)) >= 15);
  assert.equal(r.coleta.limiteAtingido, true);
  assert.equal(antigos.length, 5);
  for (const p of antigos) {
    assert.equal(p.insightsEm, lidoEm, `${p.id}: a leitura barrada não conta como tentativa`);
    assert.equal(p.insights.reach, 5);
  }
});

for (const [nome, resposta] of [
  ["HTTP 429", { status: 429, body: {} }],
  ["código 17", erroApi(400, 17, "User request limit reached")],
  ["código 32", erroApi(400, 32, "Page request limit reached")],
  ["código 613", erroApi(400, 613, "Calls within one hour have exceeded the rate")],
]) {
  test(`limite por ${nome}: conta como limite e nada vira recusa`, async () => {
    apiFalsa({ posts: gerarPosts(3), trocar: (rota) => (/\/insights$/.test(rota) ? resposta : undefined) });
    const r = await coletar("GiraHub", "tk", undefined);
    assert.equal(r.coleta.limiteAtingido, true);
    assert.deepEqual(r.limitesApi, []);
  });
}
