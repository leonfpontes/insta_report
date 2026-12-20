import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  CONTAS, anonimizar, caminhoPermitido, coletarConta, juntar, limparTexto, palavraChave, resumir, tipoMensagem, usarRegistro,
} from "../scripts/conversas.mjs";
import { criarRegistro } from "../scripts/meta.mjs";

// Dados de exemplo, todos fictícios.
const SAL = "sal-de-teste";

test("@leopontesrp fica de fora", () => {
  assert.deepEqual(CONTAS, ["pontes_brain", "GiraHub"]);
});

test("id anônimo é estável, curto e não contém o id real", () => {
  const a = anonimizar(SAL, "GiraHub", "17841400000000001");
  assert.equal(a, anonimizar(SAL, "GiraHub", "17841400000000001"));
  assert.match(a, /^a_[0-9a-f]{12}$/);
  assert.notEqual(a, anonimizar(SAL, "pontes_brain", "17841400000000001"));
  assert.notEqual(a, anonimizar("outro-sal", "GiraHub", "17841400000000001"));
  assert.equal(anonimizar(SAL, "GiraHub", undefined), null);
});

test("texto perde menções, e-mails, links e telefones", () => {
  const t = limparTexto("Fala com @maria.silva ou maria@exemplo.com, (11) 98765-4321, veja https://x.com/a e www.y.com");
  assert.equal(t, "Fala com [@perfil] ou [e-mail], [telefone], veja [link] e [link]");
  assert.equal(limparTexto("Gira dia 12 às 19h"), "Gira dia 12 às 19h");
  assert.equal(limparTexto("Gira em 2026-12-12 e 13/12/2026"), "Gira em 2026-12-12 e 13/12/2026");
  assert.equal(limparTexto("me liga 91234-5678"), "me liga [telefone]");
  assert.equal(
    limparTexto("me segue em instagram.com/fulana.silva, linktr.ee/fulana ou wa.me/5511987654321"),
    "me segue em [link] [link] ou [link]",
  );
  assert.equal(limparTexto(undefined), "");
});

test("palavra-chave GIRA vale como primeira palavra, sem caixa nem pontuação", () => {
  assert.equal(palavraChave("GIRA"), "GIRA");
  assert.equal(palavraChave("gira!"), "GIRA");
  assert.equal(palavraChave("  Gira por favor"), "GIRA");
  assert.equal(palavraChave("Quando é a próxima gira?"), null);
  assert.equal(palavraChave("girassol"), null);
});

test("tipo da mensagem: resposta a story, menção ou DM", () => {
  assert.equal(tipoMensagem({ story: { reply_to: { id: "1" } } }), "resposta_story");
  assert.equal(tipoMensagem({ story: { mention: { id: "1" } } }), "mencao_story");
  assert.equal(tipoMensagem({ message: "oi" }), "dm");
});

test("só grava fora de repositório git", () => {
  assert.equal(caminhoPermitido(path.resolve("instagram/conversas.json")), false);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "conversas-"));
  assert.equal(caminhoPermitido(path.join(tmp, "conversas.json")), true);
  fs.mkdirSync(path.join(tmp, ".git"));
  assert.equal(caminhoPermitido(path.join(tmp, "sub", "conversas.json")), false);
  // Um arquivo fora do repo que é link para dentro dele também é recusado.
  const fora = fs.mkdtempSync(path.join(os.tmpdir(), "conversas-"));
  fs.writeFileSync(path.join(tmp, "dentro.json"), "{}");
  fs.symlinkSync(path.join(tmp, "dentro.json"), path.join(fora, "conversas.json"));
  assert.equal(caminhoPermitido(path.join(fora, "conversas.json")), false);
});

test("juntar deduplica por id e descarta o que passou do prazo", () => {
  const agora = new Date("2026-12-04T12:00:00Z");
  const antigos = [{ id: "a", quando: "2026-12-01T00:00:00Z", texto: "velho" }, { id: "b", quando: "2026-08-01T00:00:00Z" }];
  const novos = [{ id: "a", quando: "2026-12-01T00:00:00Z", texto: "novo" }, { id: "c", quando: "2026-12-03T00:00:00Z" }];
  const r = juntar(antigos, novos, 90, agora);
  assert.deepEqual(r.map((x) => x.id), ["c", "a"]);
  assert.equal(r[1].texto, "novo");
});

test("resumo conta comentários, respostas e conversas esperando", () => {
  const comentarios = [
    { id: "c1", post: "p1", autor: "a_1", daConta: false, respostaDe: null },
    { id: "c2", post: "p1", autor: "a_2", daConta: false, respostaDe: null },
    { id: "c3", post: "p1", autor: "conta", daConta: true, respostaDe: "c1" },
    { id: "c4", post: "p2", autor: "a_1", daConta: false, respostaDe: null },
  ];
  const mensagens = [
    { conversa: "k1", quando: "1", daConta: false, tipo: "resposta_story", palavraChave: null },
    { conversa: "k1", quando: "2", daConta: true, tipo: "dm", palavraChave: null },
    { conversa: "k2", quando: "1", daConta: false, tipo: "dm", palavraChave: "GIRA" },
  ];
  assert.deepEqual(resumir(comentarios, mensagens), {
    comentarios: 3,
    comentariosSemResposta: 2,
    comentariosPorPost: { p1: 2, p2: 1 },
    pessoasQueComentaram: 2,
    conversas: 2,
    conversasEsperandoResposta: 1,
    mensagensRecebidas: 2,
    respostasAosStories: 1,
    mencoesEmStories: 0,
    mensagensComPalavraChave: 1,
  });
});

/** API falsa: devolve respostas por rota e guarda as rotas pedidas. */
function apiFalsa(rotas) {
  const pedidas = [];
  globalThis.fetch = async (url, opcoes = {}) => {
    const u = new URL(url);
    pedidas.push({ rota: u.pathname.replace("/v23.0", ""), metodo: opcoes.method ?? "GET" });
    const corpo = rotas[u.pathname.replace("/v23.0", "")];
    if (corpo instanceof Error) return new Response(JSON.stringify({ error: { message: corpo.message, code: 10 } }), { status: 403 });
    return new Response(JSON.stringify(corpo ?? { data: [] }), { status: 200 });
  };
  // Toda chamada passa pelo registro de scripts/meta.mjs (sem ele, nada sai).
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "conversas-chamadas-"));
  const registro = criarRegistro({ script: "conversas", pasta });
  registro.usar("GiraHub", "token-falso");
  usarRegistro(registro);
  return pedidas;
}

const ROTAS = {
  "/me": { id: "900", user_id: "901", username: "girahuboficial" },
  "/me/media": { data: [{ id: "p1", permalink: "https://www.instagram.com/p/exemplo/", media_product_type: "FEED", comments_count: 2 }] },
  "/p1/comments": {
    data: [{
      id: "c1", text: "Amei! fala comigo @fulano.teste 11 91234-5678", timestamp: "2026-12-03T10:00:00+0000",
      from: { id: "555", username: "fulano.teste" },
      replies: { data: [{ id: "c2", text: "Obrigado!", timestamp: "2026-12-03T11:00:00+0000", from: { id: "901", username: "girahuboficial" } }] },
    }],
  },
  "/me/conversations": { data: [{ id: "k1", updated_time: "2026-12-03T12:00:00+0000" }] },
  "/k1": {
    messages: {
      data: [
        { id: "m1", created_time: "2026-12-03T12:00:00+0000", from: { id: "777", username: "beltrana", name: "Beltrana Exemplo" }, message: "GIRA" },
        { id: "m2", created_time: "2026-12-03T11:00:00+0000", from: { id: "777", username: "beltrana" }, message: "Linda!", story: { reply_to: { id: "s1", link: "https://cdn.exemplo/s1" } } },
        { id: "m3", created_time: "2026-12-03T10:00:00+0000", from: { id: "778", username: "sicrana" }, message: "", story: { mention: { id: "s9876", link: "https://cdn.exemplo/s9876" } } },
      ],
    },
  },
};

test("coleta grava texto, data, post e id anônimo, sem nome nem id real de quem escreveu", async () => {
  const pedidas = apiFalsa(ROTAS);
  const r = await coletarConta("GiraHub", "token-falso", SAL);
  const json = JSON.stringify(r);
  for (const proibido of ["fulano", "beltrana", "Beltrana", "sicrana", "555", "777", "778", "s9876", "91234", "token-falso", "cdn.exemplo"]) {
    assert.ok(!json.includes(proibido), `não pode conter ${proibido}`);
  }
  assert.equal(r.comentarios.length, 2);
  const [resposta, comentario] = r.comentarios;
  assert.equal(comentario.texto, "Amei! fala comigo [@perfil] [telefone]");
  assert.equal(comentario.post, "p1");
  assert.equal(comentario.daConta, false);
  assert.equal(resposta.daConta, true);
  assert.equal(resposta.respostaDe, comentario.id);
  assert.equal(r.mensagens.find((m) => m.palavraChave === "GIRA")?.tipo, "dm");
  assert.equal(r.mensagens.find((m) => m.tipo === "resposta_story")?.story, "s1");
  assert.equal(r.resumo.respostasAosStories, 1);
  assert.match(r.mensagens.find((m) => m.tipo === "mencao_story")?.story ?? "", /^a_[0-9a-f]{12}$/);
  assert.equal(r.resumo.mencoesEmStories, 1);
  assert.equal(r.resumo.comentariosSemResposta, 0);
  assert.equal(r.erros.comentarios, null);
  // Só leitura: nenhuma rota de escrita (replies, hide, delete, messages POST).
  assert.ok(pedidas.every((p) => p.metodo === "GET" && !/\/replies$|\/messages$/.test(p.rota)));
});

test("sem a permissão de mensagens, os comentários saem e as conversas ficam com o erro", async () => {
  apiFalsa({ ...ROTAS, "/me/conversations": new Error("Application does not have permission for this action") });
  const r = await coletarConta("GiraHub", "token-falso", SAL, { mensagens: [{ id: "velha", quando: new Date().toISOString() }] });
  assert.equal(r.comentarios.length, 2);
  assert.match(r.erros.conversas, /instagram_business_manage_messages/);
  assert.deepEqual(r.mensagens.map((m) => m.id), ["velha"]);
});
