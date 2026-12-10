// Contrato do instagram/metricas.json (doc/metricas-contrato.md): o formato de antes só ganha
// campos. Cada teste de "quebra" planta uma mudança proibida e exige que o contrato acuse.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { conferir, V1, TETO_BYTES } from "./contrato-metricas.mjs";

const ler = (arq) => JSON.parse(fs.readFileSync(arq, "utf8"));
const EXEMPLO = "doc/metricas-exemplo-v2.json";
const REAL = "instagram/metricas.json";
const copia = (x) => structuredClone(x);

/** Um metricas.json pequeno no formato de antes (uma conta, um post com série). */
function v1() {
  const agora = Date.parse("2026-12-10T12:17:00Z");
  const t = (h) => new Date(agora - h * 3600_000).toISOString().slice(0, 16) + "Z";
  const post = (id, horas) => ({
    id, tipo: "IMAGE", produto: "FEED", quando: new Date(agora - horas * 3600_000).toISOString().replace(".000Z", "+0000"),
    link: `https://example.com/p/${id}/`, legenda: "exemplo", curtidas: 3, comentarios: 1, itens: null, imagem: "https://example.com/x.jpg",
    insights: { views: 10, reach: 8, saved: 0, shares: 0, total_interactions: 4 },
    serie: [{ t: t(1), views: 10, reach: 8, curtidas: 3, comentarios: 1, saved: 0, shares: 0, total_interactions: 4, follows: null, profile_visits: null }],
  });
  const r = { reach: 1, views: 2, accounts_engaged: 1, total_interactions: 1, likes: 1, comments: 0, saves: 0, shares: 0, profile_links_taps: 0 };
  return {
    geradoEm: "2026-12-10T12:18:00.000Z",
    contas: {
      GiraHub: {
        coletadoEm: "2026-12-10T12:17:00.000Z",
        perfil: { username: "conta", followers_count: 10, follows_count: 2, media_count: 2 },
        posts: [post("b", 5), post("a", 30)],
        stories: [],
        storiesRecentes: [],
        diario: { reach: [{ dia: "2026-12-09", valor: 5 }, { dia: "2026-12-10", valor: 3 }], follower_count: [] },
        publico: { porSeguidor: {}, seguidores: {}, engajados: {} },
        resumo: { "7d": { ...r }, "28d": { ...r } },
        historico: [{ data: "2026-12-09", seguidores: 9, seguindo: 2, posts: 1 }, { data: "2026-12-10", seguidores: 10, seguindo: 2, posts: 2 }],
        conexao: { ok: true, verificadoEm: "2026-12-10T12:17:00.000Z", usuario: "conta" },
      },
    },
  };
}
const acusa = (doc, padrao, opcoes) => {
  const problemas = conferir(doc, opcoes);
  assert.ok(problemas.some((p) => padrao.test(p)), `esperava ${padrao}, veio: ${JSON.stringify(problemas)}`);
};

test("formato de antes passa e o exemplo do esquema 2 passa", () => {
  assert.deepEqual(conferir(v1()), []);
  assert.deepEqual(conferir(ler(EXEMPLO), { tetoPosts: 2 }), []);
});

test("o metricas.json do repositório cumpre o contrato e o teto de tamanho", { skip: !fs.existsSync(REAL) }, () => {
  const texto = fs.readFileSync(REAL, "utf8");
  assert.deepEqual(conferir(JSON.parse(texto), { bytes: Buffer.byteLength(texto) }), []);
});

test("o formato congelado cobre os campos que o painel e os leitores usam", () => {
  for (const c of ["contas.*.posts[].curtidas", "contas.*.posts[].serie[].t", "contas.*.resumo.7d.reach", "contas.*.historico[].seguidores", "contas.*.diario.reach[].dia", "contas.*.storiesRecentes[].quando", "contas.*.conexao.ok"]) {
    assert.ok(V1[c], c);
  }
});

test("quebra: campo apagado", () => {
  const d = v1();
  delete d.contas.GiraHub.posts[0].quando;
  acusa(d, /posts\[0\]\.quando: falta/);
  const e = v1();
  delete e.contas.GiraHub.resumo["28d"];
  acusa(e, /resumo\.28d: falta/);
});

test("quebra: campo renomeado", () => {
  const d = v1();
  const p = d.contas.GiraHub.posts[1];
  p.likes = p.curtidas;
  delete p.curtidas;
  acusa(d, /posts\[1\]\.curtidas: falta/);
  const e = v1();
  e.contas.GiraHub.historico = e.contas.GiraHub.historico.map(({ seguidores, ...h }) => ({ ...h, followers: seguidores }));
  acusa(e, /historico\[0\]\.seguidores: falta/);
});

test("quebra: tipo trocado", () => {
  const d = v1();
  d.contas.GiraHub.historico[0].seguidores = "9";
  acusa(d, /historico\[0\]\.seguidores: tipo string, esperado number\|null/);
  const e = v1();
  e.contas.GiraHub.posts[0].serie = {};
  acusa(e, /posts\[0\]\.serie: tipo object/);
  const f = v1();
  f.contas.GiraHub.posts[0].insights.reach = "8";
  acusa(f, /insights\.reach: tipo string/);
});

test("quebra: significado de antes mudou (posts, diario, ordem)", () => {
  const d = v1();
  const g = d.contas.GiraHub;
  g.posts = Array.from({ length: 51 }, (_, i) => ({ ...copia(g.posts[0]), id: `p${i}` }));
  acusa(d, /posts: 51 posts, teto 50/);
  const e = v1();
  e.contas.GiraHub.diario.reach = Array.from({ length: 60 }, (_, i) => ({ dia: new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), valor: i }));
  acusa(e, /diario\.reach: 60 itens, teto 31/);
  const f = v1();
  f.contas.GiraHub.posts.reverse();
  acusa(f, /fora de ordem/);
  const h = v1();
  h.contas.GiraHub.historico.reverse();
  acusa(h, /historico\[1\]\.data: fora de ordem/);
});

test("pai com erro e conta nunca coletada não cobram os campos de sucesso", () => {
  const d = v1();
  d.contas.GiraHub.resumo["7d"] = { erro: "(#2) falha" };
  d.contas.GiraHub.diario.reach = { erro: "(#100) recusa" };
  d.contas.nova = { erro: "sem o segredo", conexao: { ok: false, tipo: "token", erro: "sem o segredo", verificadoEm: "2026-12-10T12:17:00.000Z" } };
  assert.deepEqual(conferir(d), []);
});

test("acréscimo é permitido: campo novo desconhecido não quebra", () => {
  const d = v1();
  d.contas.GiraHub.novidade = { qualquer: 1 };
  d.contas.GiraHub.posts[0].outra = "x";
  assert.deepEqual(conferir(d), []);
});

test("esquema 2: tetos, ordem e regras dos campos novos", () => {
  const base = () => ler(EXEMPLO);
  const op = { tetoPosts: 2 };
  let d = base();
  d.contas.pontes_brain.postsAnteriores.push(copia(d.contas.pontes_brain.posts[0]));
  acusa(d, /postsAnteriores\[2\]\.id: também está em posts/, op);
  acusa(d, /postsAnteriores\[2\]\.(imagem|serie): não vai em postsAnteriores/, op);
  d = base();
  d.contas.pontes_brain.postsAnteriores.reverse();
  acusa(d, /postsAnteriores\[1\]: fora de ordem/, op);
  d = base();
  d.contas.pontes_brain.diarioHistorico.reach.push({ dia: "2026-12-10", valor: 1 });
  acusa(d, /diarioHistorico\.reach\[4\]\.dia: fora de ordem ou repetido/, op);
  d = base();
  d.contas.pontes_brain.resumoHistorico[0]["7d"] = { erro: "x" };
  acusa(d, /resumoHistorico\[0\]\.7d: janela com erro/, op);
  d = base();
  d.contas.GiraHub.online_followers.porHora["24"] = 1;
  acusa(d, /porHora\.24: hora fora/, op);
  d = base();
  d.contas.pontes_brain.limitesApi.push({ ...d.contas.pontes_brain.limitesApi[0], tipo: "CARROSSEL" });
  acusa(d, /tipo: "CARROSSEL" fora de/, op);
  d = base();
  d.contas.pontes_brain.limitesApi.push(copia(d.contas.pontes_brain.limitesApi[0]));
  acusa(d, /repetido \(REELS:follows\)/, op);
  d = base();
  d.contas.pontes_brain.coleta.chamadas = -1;
  acusa(d, /coleta\.chamadas: esperado inteiro/, op);
  d = base();
  d.contas.pontes_brain.postsAnteriores[0].curtidas = "9";
  acusa(d, /postsAnteriores\[0\]\.curtidas: tipo string/, op);
  d = base();
  d.esquema = "2";
  acusa(d, /esquema: tipo string/, op);
});

test("esquema 2: postsAnteriores só com posts cheio (posts continua com os 50 mais recentes)", () => {
  acusa(ler(EXEMPLO), /só existe com posts cheio \(50\); posts tem 2/);
});

test("nenhuma novidade para a leopontesrp", () => {
  const d = ler(EXEMPLO);
  d.contas.leopontesrp.diarioHistorico = { reach: [], follower_count: [] };
  acusa(d, /leopontesrp\.diarioHistorico: campo novo numa conta que não recebe novidade/, { tetoPosts: 2 });
});

test("teto de tamanho do arquivo", () => {
  assert.deepEqual(conferir(v1(), { bytes: TETO_BYTES }), []);
  acusa(v1(), /arquivo: \d+ bytes, teto/, { bytes: TETO_BYTES + 1 });
});

test("a saída do coletor (API falsa, sem rede) cumpre o contrato: 144 posts, duas rodadas e a leopontesrp", async (t) => {
  const { coletar, ESQUEMA } = await import("../metricas.mjs");
  const DIA = 86400_000;
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "+0000");
  const midia = Array.from({ length: 144 }, (_, i) => ({
    id: `m${String(i).padStart(4, "0")}`, caption: `post ${i}`, media_type: i % 5 ? "IMAGE" : "VIDEO", media_product_type: i % 5 ? "FEED" : "REELS",
    permalink: `https://example.com/p/${i}/`, timestamp: iso(Date.now() - (i * 0.7 + 0.2) * DIA), like_count: i, comments_count: 0, media_url: `https://example.com/${i}.jpg`,
  }));
  const porId = new Map(midia.map((p) => [p.id, p]));
  const fetchOriginal = globalThis.fetch;
  const logOriginal = console.log;
  t.after(() => {
    globalThis.fetch = fetchOriginal;
    console.log = logOriginal;
  });
  const resposta = (body, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = async (endereco) => {
    const url = new URL(endereco);
    const q = Object.fromEntries(url.searchParams);
    const rota = url.pathname.replace(/^\/v[\d.]+/, "");
    if (rota === "/me") return resposta({ user_id: "u1", username: "conta", followers_count: 150, follows_count: 9, media_count: midia.length });
    if (rota === "/me/media") {
      const ini = Number(q.after ?? 0);
      const fim = Math.min(ini + Number(q.limit), midia.length);
      return resposta({ data: midia.slice(ini, fim), ...(fim < midia.length ? { paging: { cursors: { after: String(fim) }, next: "https://example.com/next" } } : {}) });
    }
    if (rota === "/me/stories") return resposta({ data: [] });
    const id = rota.split("/")[1];
    if (porId.has(id)) {
      const metricas = q.metric.split(",");
      if (porId.get(id).media_product_type === "REELS" && metricas.includes("follows")) return resposta({ error: { code: 100, message: "(#100) metric not supported" } }, 400);
      return resposta({ data: metricas.map((name) => ({ name, values: [{ value: 7 }] })) });
    }
    if (q.metric === "online_followers") {
      return resposta({ data: [{ values: [{ end_time: iso(Date.now()).slice(0, 10) + "T08:00:00+0000", value: Object.fromEntries(Array.from({ length: 24 }, (_, h) => [h, h])) }] }] });
    }
    if (q.breakdown && q.breakdown !== "follow_type") return resposta({ error: { code: 100, message: "(#100) Not enough users" } }, 400);
    if (q.breakdown === "follow_type") return resposta({ data: [] });
    if (q.metric_type === "total_value") return resposta({ data: q.metric.split(",").map((name) => ({ name, total_value: { value: 5 } })) });
    return resposta({ data: [{ values: [3, 2, 1].map((d) => ({ end_time: iso(Date.now() - d * DIA).slice(0, 10) + "T08:00:00+0000", value: 10 * d })) }] });
  };
  console.log = () => {};
  const g1 = await coletar("GiraHub", "tk", undefined);
  const g2 = await coletar("GiraHub", "tk", g1);
  const leo = await coletar("leopontesrp", "tk", undefined);
  console.log = logOriginal;
  const conexao = (c) => ({ ...c, conexao: { ok: true, verificadoEm: c.coletadoEm, usuario: "conta" } });
  for (const g of [g1, g2]) {
    const doc = { geradoEm: new Date().toISOString(), esquema: ESQUEMA, contas: { GiraHub: conexao(g), leopontesrp: conexao(leo) } };
    assert.deepEqual(conferir(doc), []);
    assert.equal(g.posts.length + g.postsAnteriores.length, 144);
  }
});
