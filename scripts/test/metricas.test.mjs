// Coletor de métricas (scripts/metricas.mjs) contra uma API falsa: paginação, teto de chamadas,
// acumulados, período anterior, online_followers e recusas. Nenhuma chamada sai para a rede.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  coletar, main, listarMidia, juntarDiario, online, usoDaCota, medicao, recusaDeMetrica, postRecente, erroPassageiro,
  TETO_CHAMADAS, ESQUEMA, DIAS_INSIGHTS, COLETAS_POR_DIA, DIAS_RECUSA, SEGUIDORES_MINIMOS,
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
 * API falsa. `posts`: mídias da conta. `stories`: stories do dia. `recusaReels`: métricas que a API recusa em Reels.
 * `trocar(rota, q)` devolve uma resposta {status, body, headers} para mudar o padrão.
 */
function apiFalsa({ posts = [], stories = [], recusaReels = [], trocar = () => undefined, pagina = 50, seguidores = 150 } = {}) {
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
  const porId = new Map([...posts, ...stories].map((p) => [p.id, p]));
  function padrao(rota, q) {
    if (rota === "/me") return { body: { user_id: "u1", username: "conta", followers_count: seguidores, follows_count: 9, media_count: posts.length } };
    if (rota === "/me/media") {
      const inicio = Number(q.after ?? 0);
      const fim = Math.min(inicio + Number(q.limit ?? pagina), posts.length);
      const body = { data: posts.slice(inicio, fim) };
      if (fim < posts.length) body.paging = { cursors: { after: String(fim) }, next: "https://graph.instagram.com/next" };
      return { body };
    }
    if (rota === "/me/stories") return { body: { data: stories } };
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
  // Também só lê insights dos posts com até 14 dias (card hLMaEM8a): 14 posts, uma chamada cada.
  assert.ok(r.posts.filter((p) => Date.now() - new Date(p.quando) > DIAS_INSIGHTS * DIA).every((p) => !p.insights));
  assert.equal(chamadas.filter((c) => /^\/m\d+\/insights$/.test(c.rota)).length, 14);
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

test("insights só dos posts com até 14 dias: os mais velhos ficam com o guardado, sem chamada", async () => {
  const posts = gerarPosts(130, { passo: 2 }); // 7 com até 14 dias (0,5 a 12,5) e 123 mais velhos
  const lidoEm = "2026-11-01T00:00:00.000Z";
  const ponto = { t: new Date(Date.now() - 3 * DIA).toISOString().slice(0, 16) + "Z", reach: 99 };
  const anterior = { posts: posts.map((p) => ({ id: p.id, quando: p.timestamp, insights: { reach: 99 }, insightsEm: lidoEm, serie: [ponto] })) };
  const chamadas = apiFalsa({ posts });
  const r = await coletar("GiraHub", "tk", anterior);
  const lidos = chamadas.filter((c) => /^\/m\d+\/insights$/.test(c.rota)).map((c) => c.rota.split("/")[1]);
  assert.deepEqual(lidos, posts.slice(0, 7).map((p) => p.id), "uma chamada por post recente, nenhuma para os velhos");
  assert.equal(r.coleta.insightsLidos, 7);
  const todos = [...r.posts, ...r.postsAnteriores];
  for (const p of todos.filter((x) => Number(x.id.slice(1)) >= 7)) {
    assert.equal(p.insights.reach, 99, `${p.id} mantém o número guardado`);
    assert.equal(p.insightsEm, lidoEm, `${p.id} mantém a data da última leitura`);
  }
  for (const p of r.posts.filter((x) => Number(x.id.slice(1)) >= 7)) assert.deepEqual(p.serie, [ponto], `${p.id}: a série não ganha ponto`);
  for (const p of r.posts.slice(0, 7)) {
    assert.equal(p.insights.reach, 7);
    assert.equal(p.serie.length, 2, `${p.id}: a série ganha o ponto de agora`);
  }
});

test("14 dias, vizinhos: post de 13,9 dias lê insights; de 14,1 dias não", async () => {
  const posts = [13.9, 14.1].map((d, i) => ({ ...gerarPosts(1)[0], id: `m000${i}`, timestamp: iso(Date.now() - d * DIA) }));
  const chamadas = apiFalsa({ posts });
  const r = await coletar("GiraHub", "tk", undefined);
  assert.deepEqual(chamadas.filter((c) => /^\/m\d+\/insights$/.test(c.rota)).map((c) => c.rota), ["/m0000/insights"]);
  assert.equal(r.posts[0].insights.reach, 7);
  assert.equal(r.posts[1].insights, undefined);
  assert.match(r.posts[1].erroInsights, /só lê posts com até 14 dias/);
  assert.equal(postRecente(iso(Date.now() - 13.99 * DIA)), true);
  assert.equal(postRecente(iso(Date.now() - 14.01 * DIA)), false);
  const agora = Date.parse("2026-12-20T12:00:00Z");
  assert.equal(postRecente(new Date(agora - 14 * DIA).toISOString(), agora), false, "14 dias exatos já ficam de fora");
  assert.equal(postRecente(new Date(agora - 14 * DIA + 1).toISOString(), agora), true);
  assert.equal(postRecente("lixo"), false);
});

test("erro passageiro no pedido agrupado não abre os pedidos um a um (só a recusa de métrica abre)", async () => {
  const posts = gerarPosts(1, { reels: [0] });
  const chamadas = apiFalsa({ posts, trocar: (rota) => (rota === "/m0000/insights" ? erroApi(500, 2, "Service temporarily unavailable") : undefined) });
  const r = await coletar("GiraHub", "tk", { posts: [{ id: "m0000", insights: { reach: 4 } }] });
  assert.equal(chamadas.filter((c) => c.rota === "/m0000/insights").length, 1, "uma chamada, sem cascata");
  assert.equal(r.posts[0].insights.reach, 4, "fica o número guardado");
  assert.match(r.posts[0].erroInsights, /temporarily/);
  assert.deepEqual(r.limitesApi.filter((l) => l.tipo !== "CONTA"), [], "erro passageiro não vira recusa");
  assert.equal(recusaDeMetrica(Object.assign(new Error("(#100) metric not supported"), { codigo: 100 })), true);
  assert.equal(recusaDeMetrica(Object.assign(new Error("x"), { codigo: 2 })), false);
  assert.equal(recusaDeMetrica(Object.assign(new Error("Invalid metric"), { codigo: 190 })), false, "token nunca é recusa de métrica");
  assert.equal(recusaDeMetrica(Object.assign(new Error("metric"), { semChamada: true })), false);
  assert.equal(recusaDeMetrica(Object.assign(new Error("metric"), { limite: true })), false);
});

test("limite de chamadas da API (código 4): para os posts antigos e mantém o número anterior", async () => {
  const posts = gerarPosts(60, { passo: 2 });
  let lidas = 0;
  apiFalsa({
    posts,
    trocar: (rota) => {
      if (/^\/m\d+\/insights$/.test(rota) && ++lidas > 3) return erroApi(400, 4, "Application request limit reached");
      return undefined;
    },
  });
  const anterior = { posts: posts.map((p) => ({ id: p.id, insights: { reach: 99 }, insightsEm: "2026-01-01T00:00:00.000Z" })) };
  const r = await coletar("GiraHub", "tk", anterior);
  assert.equal(r.coleta.limiteAtingido, true);
  const todos = [...r.posts, ...r.postsAnteriores];
  assert.ok(todos.every((p) => p.insights), "nenhum post perde os insights");
  assert.ok(todos.filter((p) => p.insights.reach === 99).length >= 57, "só os 3 lidos antes do limite mudam");
  assert.deepEqual(r.limitesApi.filter((l) => l.tipo !== "CONTA"), [], "limite de chamadas não vira recusa de métrica");
});

test("Reels: métricas recusadas vão para limitesApi e não são pedidas de novo por 30 dias", async () => {
  const posts = gerarPosts(5, { reels: [0, 2] });
  const RECUSA = ["reels_skip_rate", "ig_reels_video_view_total_time"];
  apiFalsa({ posts, recusaReels: RECUSA });
  const r1 = await coletar("pontes_brain", "tk", undefined);
  const reels = r1.limitesApi.filter((l) => l.tipo === "REELS").map((l) => l.metrica).sort();
  assert.deepEqual(reels, ["ig_reels_video_view_total_time", "reels_skip_rate"]);
  for (const l of r1.limitesApi) {
    assert.equal(l.data, hojeSP());
    assert.equal(l.desde, hojeSP());
    assert.match(l.mensagem, /\S/);
  }
  assert.equal(r1.posts[0].insights.likes, 7, "as outras métricas do reel continuam");
  const chamadas = apiFalsa({ posts, recusaReels: RECUSA });
  const r2 = await coletar("pontes_brain", "tk", { ...r1, limitesApi: r1.limitesApi.map((l) => ({ ...l, desde: "2026-12-01" })) });
  assert.ok(!chamadas.some((c) => /reels_skip_rate/.test(c.q.metric ?? "") && c.rota.startsWith("/m0000")));
  const skip = r2.limitesApi.find((l) => l.tipo === "REELS" && l.metrica === "reels_skip_rate");
  assert.equal(skip.desde, "2026-12-01", "desde é a primeira data");
  assert.equal(skip.data, hojeSP());
  const chaves = r2.limitesApi.map((l) => `${l.tipo}:${l.metrica}`);
  assert.equal(new Set(chaves).size, chaves.length, "sem recusa repetida");
});

test("recusa de mídia, vizinhos de 30 dias: vista há 29 dias não é pedida; há 31 dias é pedida de novo", async () => {
  const posts = gerarPosts(1, { reels: [0] });
  const dia = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(Date.now() - d * DIA));
  for (const [dias, pede] of [[DIAS_RECUSA - 1, false], [DIAS_RECUSA + 1, true]]) {
    const chamadas = apiFalsa({ posts, recusaReels: ["reels_skip_rate"] });
    const r = await coletar("pontes_brain", "tk", { limitesApi: [{ metrica: "reels_skip_rate", tipo: "REELS", mensagem: "não suportado", desde: "2026-10-01", data: dia(dias) }] });
    assert.equal(chamadas.some((c) => c.rota === "/m0000/insights" && c.q.metric.split(",").includes("reels_skip_rate")), pede, `${dias} dias`);
    const skip = r.limitesApi.find((l) => l.tipo === "REELS" && l.metrica === "reels_skip_rate");
    assert.equal(skip.desde, "2026-10-01");
    assert.equal(skip.data, pede ? hojeSP() : dia(dias), "a data só anda quando a API recusa de novo");
  }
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
  assert.deepEqual(r2.diario.reach, r.diario.reach, "o erro não apaga a última leitura boa da janela");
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

test("menos de 100 seguidores: não pede seguidores por dia, demografia nem online_followers", async () => {
  const pedidosDeConta = (chamadas) => chamadas.filter((c) => c.rota === "/u1/insights").map((c) => `${c.q.metric}${c.q.breakdown ? ":" + c.q.breakdown : ""}`);
  for (const [seguidores, pede] of [[SEGUIDORES_MINIMOS - 1, false], [SEGUIDORES_MINIMOS, true], [null, false]]) {
    const chamadas = apiFalsa({ seguidores });
    const r = await coletar("GiraHub", "tk", { limitesApi: [{ metrica: "online_followers", tipo: "CONTA", mensagem: "vazio", desde: "2026-12-02", data: "2026-12-09" }] });
    const pedidos = pedidosDeConta(chamadas);
    assert.equal(pedidos.includes("follower_count"), pede, `follower_count com ${seguidores}`);
    assert.equal(pedidos.includes("online_followers"), pede, `online_followers com ${seguidores}`);
    assert.equal(pedidos.some((p) => p.startsWith("follower_demographics")), pede);
    assert.equal(pedidos.some((p) => p.startsWith("engaged_audience_demographics")), pede);
    assert.ok(pedidos.includes("reach"), "o alcance por dia continua");
    if (!pede) {
      assert.match(r.diario.follower_count.erro, /não pedido/);
      assert.match(r.online_followers.erro, /não pedido/);
      assert.match(r.publico.seguidores.erro, /não pedido/);
      assert.match(r.publico.engajados.erro, /não pedido/);
      assert.ok(r.limitesApi.some((l) => l.metrica === "online_followers" && l.data === "2026-12-09"), "a recusa antiga, não pedida agora, fica como estava");
    }
  }
});

test("coleta curta (a segunda do dia): uma página, sem série diária, público, período anterior nem online_followers", async () => {
  const posts = gerarPosts(144, { passo: 0.5 });
  apiFalsa({ posts });
  const r1 = await coletar("GiraHub", "tk", undefined);
  const chamadas = apiFalsa({ posts });
  const r2 = await coletar("GiraHub", "tk", r1, { diaria: false });
  assert.equal(chamadas.filter((c) => c.rota === "/me/media").length, 1, "só a primeira página");
  const deConta = chamadas.filter((c) => c.rota === "/u1/insights");
  assert.deepEqual(deConta.map((c) => Number(c.q.until) - Number(c.q.since)).sort((a, b) => a - b), [7 * 86400, 28 * 86400], "só o resumo de 7 e 28 dias");
  assert.ok(deConta.every((c) => Math.abs(Number(c.q.until) - Date.now() / 1000) < 60), "sem o período anterior");
  assert.deepEqual(r2.diario, r1.diario);
  assert.deepEqual(r2.publico, r1.publico);
  assert.deepEqual(r2.resumoAnterior, r1.resumoAnterior);
  assert.deepEqual(r2.online_followers, r1.online_followers);
  assert.equal(r2.posts.length + r2.postsAnteriores.length, 144, "os posts das outras páginas ficam");
  assert.equal(r2.coleta.diaria, false);
  assert.equal(r1.coleta.diaria, true);
  assert.ok(r2.coleta.chamadas < r1.coleta.chamadas, `${r2.coleta.chamadas} < ${r1.coleta.chamadas}`);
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

test("uso da cota acima de 80% para as leituras de insights", async () => {
  const posts = gerarPosts(60, { passo: 2 });
  apiFalsa({ posts, trocar: (rota) => (rota === "/me" ? { body: { user_id: "u1", username: "c" }, headers: { "x-app-usage": JSON.stringify({ call_count: 85 }) } } : undefined) });
  const r = await coletar("GiraHub", "tk", undefined);
  assert.equal(r.coleta.usoApiPct, 85);
  assert.equal(r.coleta.insightsLidos, 0, "com a cota perto do fim, nenhum post lê insights");
  assert.ok(r.posts.slice(0, 7).every((p) => /teto de chamadas/.test(p.erroInsights)));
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
    recusaReels: ["reels_skip_rate"],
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
  apiFalsa({ posts, recusaReels: ["reels_skip_rate"] });
  const g1 = await coletar("GiraHub", "tk", undefined);
  const g2 = await coletar("GiraHub", "tk", g1);
  const p = await coletar("pontes_brain", "tk", undefined);
  const l = await coletar("leopontesrp", "tk", undefined);
  // main() acrescenta a conexão de cada conta, como em scripts/metricas.mjs.
  for (const c of [g2, p, l]) c.conexao = { ok: true, verificadoEm: new Date().toISOString(), usuario: c.perfil.username ?? null };
  const doc = { geradoEm: new Date().toISOString(), esquema: ESQUEMA, contas: { GiraHub: g2, pontes_brain: p, leopontesrp: l } };
  const texto = JSON.stringify(doc, null, 1);
  assert.deepEqual(conferir(JSON.parse(texto), { bytes: Buffer.byteLength(texto) }), []);
  assert.ok(g2.postsAnteriores.length > 0 && g2.limitesApi.some((l) => l.tipo === "REELS"), "o teste cobre os campos novos");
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

test("post barrado pelo limite não ganha insightsEm", async () => {
  const posts = gerarPosts(40, { passo: 2 }); // 7 com até 14 dias
  const barrado = (id) => Number(id.slice(1)) >= 3;
  apiFalsa({ posts, trocar: (rota) => (barrado(rota.split("/")[1] ?? "m0") && /\/insights$/.test(rota) ? LIMITE : undefined) });
  const lidoEm = "2026-11-01T00:00:00.000Z";
  const anterior = { posts: [{ id: "m0005", quando: posts[5].timestamp, insights: { reach: 5 }, insightsEm: lidoEm }] };
  const r = await coletar("GiraHub", "tk", anterior);
  const todos = [...r.posts, ...r.postsAnteriores];
  assert.equal(r.coleta.limiteAtingido, true);
  assert.ok(todos.filter((p) => barrado(p.id) && p.id !== "m0005").every((p) => p.insightsEm === undefined), "nenhum barrado ganha insightsEm");
  assert.equal(todos.find((p) => p.id === "m0005").insightsEm, lidoEm);
  assert.equal(todos.find((p) => p.id === "m0005").insights.reach, 5);
  assert.ok(todos.filter((p) => !barrado(p.id)).every((p) => p.insightsEm), "os lidos antes do limite ganham");
});

test("valores fixos: insights até 14 dias, 2 coletas por dia, recusa vale 30 dias, 100 seguidores, teto 150, esquema 2", () => {
  assert.equal(DIAS_INSIGHTS, 14);
  assert.equal(COLETAS_POR_DIA, 2);
  assert.equal(DIAS_RECUSA, 30);
  assert.equal(SEGUIDORES_MINIMOS, 100);
  assert.equal(TETO_CHAMADAS, 150);
  assert.equal(ESQUEMA, 2);
});

test("teto de 150 chamadas: com 200 posts recentes, os que sobram ficam para a próxima rodada", async () => {
  const recentes = gerarPosts(200, { passo: 0.06 }); // todos com menos de 13 dias
  apiFalsa({ posts: recentes });
  const r = await coletar("GiraHub", "tk", undefined);
  const todos = [...r.posts, ...r.postsAnteriores];
  assert.ok(r.coleta.chamadas >= TETO_CHAMADAS && r.coleta.chamadas < TETO_CHAMADAS + 30, String(r.coleta.chamadas));
  const sobra = todos.filter((p) => !p.insightsEm);
  assert.ok(sobra.length > 0);
  assert.ok(sobra.every((p) => /teto de chamadas/.test(p.erroInsights)));
  assert.equal(r.coleta.limiteAtingido, false);
});

test("diária com falha passageira: fica o valor guardado e a próxima coleta do dia refaz a diária; recusa de métrica não refaz", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "metricas-diaria-"));
  const arquivoAgenda = path.join(dir, "agenda.json");
  const arquivoSaida = path.join(dir, "metricas.json");
  const pasta = path.join(dir, "chamadas");
  writeFileSync(arquivoAgenda, JSON.stringify({ contas: { GiraHub: { status: "ativa" } } }));
  const env = { ...process.env };
  process.env.IG_TOKEN_GIRAHUB = "tk-gira";
  const log = console.log;
  console.log = () => {};
  // API boa: online_followers e demografia com resposta (o padrão da API falsa recusa os dois).
  const boa = (rota, q) => {
    if (rota !== "/u1/insights") return undefined;
    if (q.metric === "online_followers") return { body: { data: [{ name: "online_followers", values: [{ end_time: "2026-12-09T08:00:00+0000", value: { 0: 3, 13: 8 } }] }] } };
    if (q.breakdown && q.breakdown !== "follow_type") return { body: { data: [] } };
    return undefined;
  };
  const ler = () => JSON.parse(readFileSync(arquivoSaida, "utf8"));
  const diaD = (n) => new Date(Date.parse("2026-12-10T15:00:00Z") + n * DIA);
  const diaSP = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d);
  const fezDiaria = (chamadas) => chamadas.some((c) => c.q.metric === "online_followers");
  try {
    apiFalsa({ trocar: boa });
    await main({ arquivoAgenda, arquivoSaida, pasta, agora: diaD(0) });
    const g1 = ler().contas.GiraHub;
    assert.equal(ler().coletas.diaria.GiraHub, diaSP(diaD(0)));
    assert.deepEqual(g1.online_followers, { dia: "2026-12-09", porHora: { 0: 3, 13: 8 } });
    const guardados = ["diario", "publico", "resumoAnterior", "online_followers"];
    const falhas = [
      ["HTTP 500 com código 2", () => erroApi(500, 2, "An unexpected error has occurred")],
      ["HTTP 502 sem código", () => ({ status: 502, body: {} })],
      ["limite (código 17)", () => erroApi(400, 17, "User request limit reached")],
      ["limite (código 80002)", () => erroApi(400, 80002, "There have been too many calls to this Instagram account")],
    ];
    for (const [i, [nome, falha]] of falhas.entries()) {
      const dia = diaD(i + 1);
      apiFalsa({ trocar: (rota, q) => (rota === "/u1/insights" ? falha() : boa(rota, q)) });
      await main({ arquivoAgenda, arquivoSaida, pasta, agora: dia });
      const a = ler();
      assert.equal(a.coletas.diaria.GiraHub, diaSP(diaD(i)), `${nome}: a diária não fica marcada`);
      for (const campo of guardados) assert.deepEqual(a.contas.GiraHub[campo], g1[campo], `${nome}: ${campo} fica o guardado`);
      const chamadas = apiFalsa({ trocar: boa });
      await main({ arquivoAgenda, arquivoSaida, pasta, agora: new Date(dia.getTime() + 3600_000) });
      const b = ler();
      assert.ok(fezDiaria(chamadas), `${nome}: a segunda coleta do dia refaz a diária`);
      assert.equal(b.coletas.diaria.GiraHub, diaSP(dia));
      assert.equal(b.coletas.vezes, 2);
      for (const campo of guardados) assert.deepEqual(b.contas.GiraHub[campo], g1[campo], `${nome}: ${campo}`);
    }
    // Recusa de métrica (código 100): não passa na próxima coleta, então a diária fica feita.
    const dia = diaD(falhas.length + 1);
    apiFalsa({ trocar: (rota, q) => (q.metric === "online_followers" ? erroApi(400, 100, "(#100) Not enough users") : boa(rota, q)) });
    await main({ arquivoAgenda, arquivoSaida, pasta, agora: dia });
    assert.equal(ler().coletas.diaria.GiraHub, diaSP(dia));
    assert.deepEqual(ler().contas.GiraHub.online_followers, g1.online_followers, "a recusa também não apaga o guardado");
    const chamadas = apiFalsa({ trocar: boa });
    await main({ arquivoAgenda, arquivoSaida, pasta, agora: new Date(dia.getTime() + 3600_000) });
    assert.equal(fezDiaria(chamadas), false, "a segunda coleta é a curta");
  } finally {
    console.log = log;
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("diária com falha passageira e nada bom guardado: fica o erro de agora, não o antigo", async () => {
  apiFalsa({ trocar: (rota) => (rota === "/u1/insights" ? erroApi(500, 2, "erro de agora") : undefined) });
  const velho = { erro: "erro antigo" };
  const anterior = { online_followers: velho, diario: { reach: velho }, resumoAnterior: { "7d": velho }, publico: { seguidores: velho } };
  const estado = {};
  const log = console.log;
  console.log = () => {};
  try {
    const r = await coletar("GiraHub", "tk", anterior, { diaria: true, estado });
    assert.equal(estado.refazerDiaria, true);
    assert.match(r.online_followers.erro, /erro de agora/);
    assert.match(r.diario.reach.erro, /erro de agora/);
    assert.match(r.resumoAnterior["7d"].erro, /erro de agora/);
    assert.match(r.publico.seguidores.erro, /erro de agora/);
  } finally {
    console.log = log;
  }
});

test("erroPassageiro: limite, rede, 5xx e códigos 1 e 2 sim; recusa de métrica e token não", () => {
  assert.equal(erroPassageiro({ limite: true, codigo: 17 }), true);
  assert.equal(erroPassageiro(new TypeError("fetch failed")), true);
  assert.equal(erroPassageiro({ codigo: null, message: "HTTP 502" }), true);
  assert.equal(erroPassageiro({ codigo: 1 }), true);
  assert.equal(erroPassageiro({ codigo: 2 }), true);
  assert.equal(erroPassageiro({ codigo: 100, message: "Not enough users" }), false);
  assert.equal(erroPassageiro({ codigo: 190 }), false);
  assert.equal(erroPassageiro({ codigo: 102 }), false);
  assert.equal(erroPassageiro(null), false);
});

test("main(): grava esquema 2 no topo, conexão por conta e lê a rodada anterior", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "metricas-main-"));
  const arquivoAgenda = path.join(dir, "agenda.json");
  const arquivoSaida = path.join(dir, "metricas.json");
  const pasta = path.join(dir, "chamadas");
  writeFileSync(arquivoAgenda, JSON.stringify({ contas: { GiraHub: { status: "ativa" }, leopontesrp: { status: "ativa" }, pontes_brain: { status: "ativa" } } }));
  const env = { ...process.env };
  process.env.IG_TOKEN_GIRAHUB = "tk-gira";
  process.env.IG_TOKEN_LEOPONTESRP = "tk-leo";
  delete process.env.IG_TOKEN_PONTES_BRAIN;
  const log = console.log;
  console.log = () => {};
  try {
    apiFalsa({ posts: gerarPosts(70, { passo: 0.5 }) });
    await main({ arquivoAgenda, arquivoSaida, pasta });
    const d1 = JSON.parse(readFileSync(arquivoSaida, "utf8"));
    assert.deepEqual(Object.keys(d1).slice(0, 3), ["geradoEm", "esquema", "coletas"]);
    assert.equal(d1.esquema, 2);
    assert.equal(d1.contas.GiraHub.conexao.ok, true);
    assert.equal(d1.contas.GiraHub.postsAnteriores.length, 20);
    assert.equal(d1.contas.leopontesrp.postsAnteriores, undefined);
    assert.equal(d1.contas.pontes_brain.conexao.ok, false, "sem token, a conta fica com o erro");
    await main({ arquivoAgenda, arquivoSaida, pasta });
    const d2 = JSON.parse(readFileSync(arquivoSaida, "utf8"));
    assert.equal(d2.contas.GiraHub.resumoHistorico.length, 1, "a segunda rodada junta à primeira, sem repetir o dia");
    assert.equal(d2.coletas.vezes, 2);
    assert.equal(d2.contas.GiraHub.coleta.diaria, false, "a segunda do dia é a curta");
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

test("limite numa métrica extra de um reel: a rodada para de ler insights e a métrica não vira recusa", async () => {
  const posts = gerarPosts(2, { reels: [0, 1] });
  let barrou = false;
  const chamadas = apiFalsa({
    posts,
    recusaReels: ["reels_skip_rate"],
    trocar: (rota, q) => (rota === "/m0000/insights" && q.metric === "likes" && !barrou ? ((barrou = true), LIMITE) : undefined),
  });
  const r = await coletar("pontes_brain", "tk", undefined);
  assert.ok(!chamadas.some((c) => c.rota === "/m0001/insights"), "depois do limite, nenhum insight de post");
  assert.ok(!r.limitesApi.some((l) => l.metrica === "likes"), "limite não é recusa");
  apiFalsa({ posts, recusaReels: ["reels_skip_rate"] });
  const r2 = await coletar("pontes_brain", "tk", r);
  assert.equal(r2.posts[1].insights.likes, 7, "na rodada seguinte a métrica volta");
});

test("página do meio que falha com o histórico fora de ordem: posts sai do mais novo para o mais velho", async () => {
  const posts = gerarPosts(120);
  apiFalsa({ posts, trocar: (rota, q) => (rota === "/me/media" && q.after === "50" ? erroApi(500, 2, "falha temporária") : undefined) });
  const conhecidos = posts.slice(50).map((p) => ({ id: p.id, quando: p.timestamp, insights: { reach: 1 } })).reverse();
  const r = await coletar("GiraHub", "tk", { postsAnteriores: conhecidos });
  assert.deepEqual([...r.posts, ...r.postsAnteriores].map((p) => p.id), posts.map((p) => p.id));
});

test("post já lido e barrado pelo limite mantém o insightsEm e os insights de antes", async () => {
  const posts = gerarPosts(20, { passo: 2 }); // 7 com até 14 dias, todos já lidos há 2 dias
  const lidoEm = new Date(Date.now() - 2 * DIA).toISOString();
  apiFalsa({ posts, trocar: (rota) => (Number(rota.split("/")[1]?.slice(1)) >= 3 && /\/insights$/.test(rota) ? LIMITE : undefined) });
  const anterior = { posts: posts.map((p) => ({ id: p.id, quando: p.timestamp, insights: { reach: 5 }, insightsEm: lidoEm })) };
  const r = await coletar("GiraHub", "tk", anterior);
  const barrados = r.posts.filter((p) => Number(p.id.slice(1)) >= 3);
  assert.equal(r.coleta.limiteAtingido, true);
  assert.equal(barrados.length, 17);
  for (const p of barrados) {
    assert.equal(p.insightsEm, lidoEm, `${p.id}: a leitura barrada não conta como leitura`);
    assert.equal(p.insights.reach, 5);
  }
});

for (const [nome, resposta] of [
  ["HTTP 429", { status: 429, body: {} }],
  ["código 17", erroApi(400, 17, "User request limit reached")],
  ["código 32", erroApi(400, 32, "Page request limit reached")],
  ["código 613", erroApi(400, 613, "Calls within one hour have exceeded the rate")],
  ["código 80002", erroApi(400, 80002, "There have been too many calls to this Instagram account")],
]) {
  test(`limite por ${nome}: conta como limite e nada vira recusa`, async () => {
    apiFalsa({ posts: gerarPosts(3), trocar: (rota) => (/\/insights$/.test(rota) ? resposta : undefined) });
    const r = await coletar("GiraHub", "tk", undefined);
    assert.equal(r.coleta.limiteAtingido, true);
    assert.deepEqual(r.limitesApi, []);
  });
}

// ---------- card cbGcY703: recusas sem chamadas a mais (teto de 33 chamadas por dia da GiraHub) ----------
// A API falsa recusa o que a Meta recusa hoje nos Reels: follows e profile_visits (código 100).
const RECUSA_META = ["follows", "profile_visits"];
const insightsDe = (chamadas, id) => chamadas.filter((c) => c.rota === `/${id}/insights`);
const insightsDePosts = (chamadas) => chamadas.filter((c) => /^\/m\d+\/insights$/.test(c.rota));
const diaAtras = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(Date.now() - d * DIA));
const vencida = (metrica = "reels_skip_rate") => ({ metrica, tipo: "REELS", mensagem: "não suportado", desde: "2026-10-01", data: diaAtras(DIAS_RECUSA + 1) });

test("Reels não pedem follows nem profile_visits: um pedido por Reel, sem cascata e sem recusa", async () => {
  const posts = gerarPosts(3, { reels: [0, 2] });
  for (const conta of ["GiraHub", "pontes_brain", "leopontesrp"]) {
    const chamadas = apiFalsa({ posts, recusaReels: RECUSA_META });
    const r = await coletar(conta, "tk", undefined);
    for (const id of ["m0000", "m0002"]) {
      const pedidos = insightsDe(chamadas, id);
      assert.equal(pedidos.length, 1, `${conta} ${id}: um pedido só`);
      assert.ok(!pedidos[0].q.metric.split(",").some((m) => RECUSA_META.includes(m)), `${conta} ${id}`);
    }
    assert.deepEqual((r.limitesApi ?? []).filter((l) => l.tipo === "REELS"), [], conta);
    const feed = insightsDe(chamadas, "m0001")[0].q.metric.split(",");
    assert.ok(RECUSA_META.every((m) => feed.includes(m)), `${conta}: o post comum continua pedindo as duas`);
  }
});

test("recusa vencida aceita: testada sozinha uma vez, volta ao pedido agrupado e sai de limitesApi", async () => {
  const posts = gerarPosts(3, { reels: [0, 1, 2] });
  const chamadas = apiFalsa({ posts });
  const r = await coletar("GiraHub", "tk", { limitesApi: [vencida()] });
  const m0 = insightsDe(chamadas, "m0000").map((c) => c.q.metric);
  assert.equal(m0.length, 2, "o teste e o pedido agrupado");
  assert.equal(m0[0], "reels_skip_rate", "primeiro o teste, sozinho");
  assert.ok(!m0[1].split(",").includes("reels_skip_rate"), "o agrupado do 1º Reel não repete a métrica");
  for (const id of ["m0001", "m0002"]) {
    const pedidos = insightsDe(chamadas, id);
    assert.equal(pedidos.length, 1, id);
    assert.ok(pedidos[0].q.metric.split(",").includes("reels_skip_rate"), `${id}: de volta ao agrupado`);
  }
  assert.equal(r.posts[0].insights.reels_skip_rate, 7, "o valor do teste entra no post");
  assert.equal(r.posts[0].insights.views, 7);
  assert.deepEqual(r.limitesApi.filter((l) => l.tipo === "REELS"), [], "aceita: sai de limitesApi");
});

test("recusa vencida recusada de novo: uma chamada a mais no dia, data nova e desde mantido", async () => {
  const posts = gerarPosts(3, { reels: [0, 1, 2] });
  const chamadas = apiFalsa({ posts, recusaReels: ["reels_skip_rate"] });
  const r = await coletar("GiraHub", "tk", { limitesApi: [vencida()] });
  assert.deepEqual(insightsDe(chamadas, "m0000").map((c) => c.q.metric.split(",").includes("reels_skip_rate")), [true, false]);
  assert.equal(insightsDe(chamadas, "m0000")[0].q.metric, "reels_skip_rate", "o teste vai sozinho");
  assert.equal(insightsDePosts(chamadas).length, 3 + 1, "um pedido por Reel e o teste");
  const skip = r.limitesApi.find((l) => l.tipo === "REELS" && l.metrica === "reels_skip_rate");
  assert.equal(skip.data, hojeSP(), "vale mais 30 dias");
  assert.equal(skip.desde, "2026-10-01");
  assert.equal(r.posts[0].insights.likes, 7, "as outras métricas do Reel continuam");
});

test("recusa vencida com erro passageiro no teste: fica como estava, fora do agrupado, e é testada na rodada seguinte", async () => {
  const posts = gerarPosts(2, { reels: [0, 1] });
  const antes = [vencida()];
  const chamadas = apiFalsa({ posts, trocar: (rota, q) => (q.metric === "reels_skip_rate" ? erroApi(500, 2, "Service temporarily unavailable") : undefined) });
  const r = await coletar("GiraHub", "tk", { limitesApi: antes });
  const pedidos = insightsDePosts(chamadas);
  assert.equal(pedidos.length, 3, "o teste e um pedido por Reel");
  assert.ok(pedidos.slice(1).every((c) => !c.q.metric.split(",").includes("reels_skip_rate")), "fora do agrupado nesta rodada");
  assert.deepEqual(r.limitesApi.filter((l) => l.tipo === "REELS"), antes, "a recusa fica como estava");
  assert.equal(r.posts[0].insights.views, 7, "o Reel é lido");
  const depois = apiFalsa({ posts });
  const r2 = await coletar("GiraHub", "tk", r);
  assert.equal(depois.filter((c) => c.q.metric === "reels_skip_rate").length, 1, "testada sozinha de novo");
  assert.deepEqual(r2.limitesApi.filter((l) => l.tipo === "REELS"), []);
});

test("recusa vencida com limite no teste: para de ler insights e a recusa fica como estava", async () => {
  const posts = gerarPosts(2, { reels: [0, 1] });
  const antes = [vencida()];
  const chamadas = apiFalsa({ posts, trocar: (rota, q) => (q.metric === "reels_skip_rate" ? LIMITE : undefined) });
  const r = await coletar("GiraHub", "tk", { limitesApi: antes, posts: [{ id: "m0000", insights: { reach: 4 }, insightsEm: "2026-12-01T00:00:00Z" }] });
  assert.equal(r.coleta.limiteAtingido, true);
  assert.equal(insightsDePosts(chamadas).length, 1, "só o teste: depois do limite, nenhum insight de post");
  assert.deepEqual(r.limitesApi.filter((l) => l.tipo === "REELS"), antes);
  assert.equal(r.posts[0].insights.reach, 4, "fica o número guardado");
  assert.equal(r.posts[0].insightsEm, "2026-12-01T00:00:00Z", "sem leitura, a data da última leitura não muda");
});

test("recusa vencida sem Reel na rodada: fica guardada até aparecer um Reel", async () => {
  const posts = gerarPosts(2);
  const antes = [vencida()];
  const chamadas = apiFalsa({ posts });
  const r = await coletar("GiraHub", "tk", { limitesApi: antes });
  assert.ok(!chamadas.some((c) => (c.q.metric ?? "").split(",").includes("reels_skip_rate")));
  assert.deepEqual(r.limitesApi.filter((l) => l.tipo === "REELS"), antes);
});

test("recusa de métrica que os Reels não pedem mais (follows): fica até vencer e depois sai, sem chamada", async () => {
  const posts = gerarPosts(1, { reels: [0] });
  for (const [dias, fica] of [[0, true], [DIAS_RECUSA - 1, true], [DIAS_RECUSA, true], [DIAS_RECUSA + 1, false], [400, false]]) {
    const antes = [{ metrica: "follows", tipo: "REELS", mensagem: "não suportado", desde: "2026-12-20", data: diaAtras(dias) }];
    const chamadas = apiFalsa({ posts, recusaReels: RECUSA_META });
    const r = await coletar("GiraHub", "tk", { limitesApi: antes });
    assert.equal(insightsDe(chamadas, "m0000").length, 1, `${dias} dias: um pedido só`);
    assert.ok(!insightsDe(chamadas, "m0000")[0].q.metric.split(",").includes("follows"), `${dias} dias`);
    assert.deepEqual(r.limitesApi.filter((l) => l.tipo === "REELS"), fica ? antes : [], `${dias} dias`);
  }
});

test("limitesApi estranho não quebra nem gera teste: tipo de outro objeto, data que não é texto, recusa repetida", async () => {
  const posts = gerarPosts(1, { reels: [0] });
  const velho = diaAtras(DIAS_RECUSA + 1);
  const antes = [
    { metrica: "toString", tipo: "constructor", mensagem: "x", desde: velho, data: velho },
    { metrica: "includes", tipo: "__proto__", mensagem: "x", desde: velho, data: velho },
    { metrica: "likes", tipo: "hasOwnProperty", mensagem: "x", desde: velho, data: velho },
    { metrica: "comments", tipo: "REELS", mensagem: "x", desde: velho, data: 20261101 },
    { metrica: "reels_skip_rate", tipo: "REELS", mensagem: "em vigor", desde: velho, data: hojeSP() },
    { metrica: "reels_skip_rate", tipo: "REELS", mensagem: "vencida", desde: velho, data: velho },
    null,
    "REELS:likes",
  ];
  const chamadas = apiFalsa({ posts });
  const r = await coletar("GiraHub", "tk", { limitesApi: antes });
  const pedidos = insightsDe(chamadas, "m0000");
  assert.equal(pedidos.length, 1, "nenhum teste sozinho");
  assert.ok(!pedidos[0].q.metric.split(",").includes("reels_skip_rate"), "a recusa em vigor vale");
  assert.ok(r.limitesApi.some((l) => l.metrica === "reels_skip_rate" && l.data === hojeSP()));
});

// Cada tipo de mídia pede a lista exata: o que entra ou sai de EXTRAS por engano muda o custo do dia.
const LISTA = {
  FEED: ["views", "reach", "saved", "shares", "total_interactions", "follows", "profile_visits", "likes", "comments"],
  REELS: ["views", "reach", "saved", "shares", "total_interactions", "ig_reels_avg_watch_time", "likes", "comments", "ig_reels_video_view_total_time", "reels_skip_rate"],
  STORY: ["views", "reach", "replies", "shares", "total_interactions", "follows", "profile_visits", "navigation"],
};
const story = (i) => ({ id: `s${i}`, media_type: "IMAGE", permalink: `https://www.instagram.com/stories/${i}/`, timestamp: iso(Date.now() - 3600_000) });

for (const [conta, diaria] of [["GiraHub", true], ["GiraHub", false], ["pontes_brain", true]]) {
  test(`${conta} ${diaria ? "completa" : "segunda coleta"}: Reel, post, carrossel e story pedem a lista exata, num pedido só`, async () => {
    const posts = gerarPosts(3, { reels: [0] });
    posts[2] = { ...posts[2], media_type: "CAROUSEL_ALBUM", media_product_type: "CAROUSEL_ALBUM" };
    const chamadas = apiFalsa({ posts, stories: [story(0)], recusaReels: RECUSA_META });
    const r = await coletar(conta, "tk", undefined, { diaria });
    for (const [id, tipo] of [["m0000", "REELS"], ["m0001", "FEED"], ["m0002", "FEED"], ["s0", "STORY"]]) {
      const pedidos = insightsDe(chamadas, id);
      assert.equal(pedidos.length, 1, `${id}: um pedido`);
      assert.deepEqual(pedidos[0].q.metric.split(",").sort(), [...LISTA[tipo]].sort(), `${id} (${tipo})`);
    }
    assert.equal(r.stories[0].insights.navigation, 7, "o story é lido com as extras");
  });
}

test("várias recusas vencidas (duas de Reels e uma de story): cada uma sozinha uma vez, só na 1ª mídia do tipo", async () => {
  const posts = gerarPosts(2, { reels: [0, 1] });
  const antes = [vencida("reels_skip_rate"), vencida("likes"), { ...vencida("navigation"), tipo: "STORY" }];
  const chamadas = apiFalsa({ posts, stories: [story(0), story(1)] });
  const r = await coletar("GiraHub", "tk", { limitesApi: antes });
  const sozinhas = chamadas.filter((c) => /^\/[ms]\d+\/insights$/.test(c.rota) && !c.q.metric.includes(","));
  assert.deepEqual(sozinhas.map((c) => `${c.rota} ${c.q.metric}`).sort(), ["/m0000/insights likes", "/m0000/insights reels_skip_rate", "/s0/insights navigation"]);
  for (const [id, tipo] of [["m0001", "REELS"], ["s1", "STORY"]]) {
    const pedidos = insightsDe(chamadas, id);
    assert.equal(pedidos.length, 1, id);
    assert.deepEqual(pedidos[0].q.metric.split(",").sort(), [...LISTA[tipo]].sort(), `${id}: de volta ao agrupado completo`);
  }
  assert.equal(r.posts[0].insights.likes, 7);
  assert.equal(r.stories[0].insights.navigation, 7, "o valor do teste entra no story");
  assert.deepEqual(r.limitesApi.filter((l) => l.tipo !== "CONTA"), [], "aceitas: todas saem");
});

test("recusa com exatamente DIAS_RECUSA dias ainda vale: sem teste, fora do pedido agrupado, guardada", async () => {
  const posts = gerarPosts(1, { reels: [0] });
  const antes = [{ ...vencida(), data: diaAtras(DIAS_RECUSA) }];
  const chamadas = apiFalsa({ posts });
  const r = await coletar("GiraHub", "tk", { limitesApi: antes });
  const pedidos = insightsDe(chamadas, "m0000");
  assert.equal(pedidos.length, 1, "sem teste sozinho");
  assert.ok(!pedidos[0].q.metric.split(",").includes("reels_skip_rate"));
  assert.deepEqual(r.limitesApi.filter((l) => l.tipo === "REELS"), antes);
});

test("recusa com campo estranho não vale: a métrica volta ao pedido agrupado, sem teste, e a entrada sai", async () => {
  const posts = gerarPosts(1, { reels: [0] });
  const casos = [
    ["data em lista", { metrica: "likes", tipo: "REELS", data: ["2099-01-01"] }],
    ["data que não é data", { metrica: "likes", tipo: "REELS", data: "abc" }],
    ["data vazia", { metrica: "likes", tipo: "REELS", data: "" }],
    ["data com hora", { metrica: "likes", tipo: "REELS", data: `${hojeSP()}T00:00` }],
    ["métrica em lista", { metrica: ["likes"], tipo: "REELS", data: hojeSP() }],
    ["tipo em lista", { metrica: "likes", tipo: ["REELS"], data: hojeSP() }],
  ];
  for (const [nome, l] of casos) {
    const chamadas = apiFalsa({ posts });
    const r = await coletar("GiraHub", "tk", { limitesApi: [{ mensagem: "x", desde: "2026-10-01", ...l }] });
    const pedidos = insightsDe(chamadas, "m0000");
    assert.equal(pedidos.length, 1, `${nome}: sem teste sozinho`);
    assert.ok(pedidos[0].q.metric.split(",").includes("likes"), `${nome}: likes de volta ao agrupado`);
    assert.deepEqual(r.limitesApi.filter((x) => x.tipo !== "CONTA"), [], `${nome}: sai`);
  }
});

test("limitesApi gravado sai só com tipo e métrica em texto, mesmo quando a entrada estranha vem antes da boa", async () => {
  const posts = gerarPosts(1, { reels: [0] });
  const boa = { metrica: "likes", tipo: "REELS", mensagem: "boa", desde: "2026-10-01", data: hojeSP() };
  const antes = [
    { metrica: ["likes"], tipo: "REELS", mensagem: "em lista", desde: "2026-10-01", data: hojeSP() },
    boa,
    { metrica: ["online_followers"], tipo: "CONTA", mensagem: "conta em lista", desde: "2026-10-01", data: hojeSP() },
  ];
  const chamadas = apiFalsa({ posts });
  const r = await coletar("GiraHub", "tk", { limitesApi: antes });
  assert.ok(!insightsDe(chamadas, "m0000")[0].q.metric.split(",").includes("likes"), "a recusa boa vale");
  assert.deepEqual(r.limitesApi.filter((l) => l.tipo === "REELS"), [boa]);
  assert.ok(r.limitesApi.every((l) => typeof l.tipo === "string" && typeof l.metrica === "string"), JSON.stringify(r.limitesApi));
});
