#!/usr/bin/env node
/**
 * Publicador do Instagram (roda no GitHub Actions de hora em hora, em
 * .github/workflows/publicar.yml). Substitui o Postiz: lê instagram/agenda.json, publica pela
 * API oficial do Instagram (login do Instagram, graph.instagram.com) os posts cuja hora chegou e
 * grava o resultado de volta na agenda (status, link do post, erro).
 *
 * Regras:
 * - Só publica contas com "publicador": "proprio" em agenda.json. Enquanto uma conta estiver em
 *   "postiz", o script não toca nela (evita post duplicado durante a migração).
 * - Stories com "status": "manual" são do Leonardo, postados à mão no app; o script ignora.
 * - Janela: publica posts com hora entre agora - JANELA_HORAS e agora. Mais velho que isso vira
 *   "falhou" com o motivo, para não soltar post atrasado de dias.
 * - Até 3 tentativas por post; na terceira falha, e-mail de alerta (Resend, como o monitor de
 *   disponibilidade).
 * - Imagens precisam estar numa URL pública em JPEG: usamos o arquivo do próprio repositório
 *   (jsDelivr no commit da rodada), então a mídia tem de estar commitada na main antes da hora.
 * - Menos chamadas (card hLMaEM8a, 20/12/2026): só chama a API quando há post vencido de conta com
 *   "status": "ativa" em agenda.json. Conta pausada não recebe chamada (nem no VERIFICAR nem no
 *   "Publicar agora"). Token recusado (erro 190) desconecta a conta: o post fica agendado, sem
 *   contar tentativa, e nenhuma chamada sai por ela até chegar um token novo (scripts/meta.mjs).
 *   As chamadas de cada rodada vão para instagram/chamadas/publicar.json.
 *
 * Variáveis: IG_TOKEN_<CONTA> (ex.: IG_TOKEN_PONTES_BRAIN), RESEND_API_KEY, ALERTA_EMAIL,
 * MIDIA_BASE (padrão: raw da main), AGORA (ISO, só para teste), SOMENTE (id de um post para
 * publicar já, ignorando a hora), SIMULAR=1 (não chama a API, só mostra o que faria),
 * VERIFICAR=1 (só confere o token de cada conta na API e a cota de publicação; não publica),
 * TESTAR_ALERTA=1 (só manda um e-mail de teste para ALERTA_EMAIL; não publica).
 */
import fs from "node:fs";
import path from "node:path";
import { enviarAlerta } from "./alerta.mjs";
import { GRAPH, CODIGOS_LIMITE, CODIGOS_TOKEN, contaAtiva, criarRegistro, PASTA_CHAMADAS } from "./meta.mjs";

const AGENDA = process.env.AGENDA_ARQUIVO ?? "instagram/agenda.json";
// Mídia no commit exato da rodada, que nunca fica presa em cache velho. A principal é o /m/ do
// painel (vercel.json): busca no raw do GitHub e devolve o tipo certo (video/mp4, image/jpeg).
// A reserva é o jsDelivr, usado na última tentativa; ele recusa às vezes repositório acima de 50 MB.
const REPO = process.env.GITHUB_REPOSITORY ?? "leonfpontes/insta_report";
const SITE = process.env.SITE_URL ?? "https://instagram.leopontes.com.br";
const BASES = process.env.GITHUB_SHA
  ? [`${SITE}/m/${process.env.GITHUB_SHA}/`, `https://cdn.jsdelivr.net/gh/${REPO}@${process.env.GITHUB_SHA}/instagram/`]
  : [`https://raw.githubusercontent.com/${REPO}/main/instagram/`];
let MIDIA_BASE = process.env.MIDIA_BASE ?? BASES[0];
const JANELA_HORAS = Number(process.env.JANELA_HORAS ?? 6);
const MAX_TENTATIVAS = 3;
const SIMULAR = process.env.SIMULAR === "1";
const SOMENTE = process.env.SOMENTE || "";
const agora = process.env.AGORA ? new Date(process.env.AGORA) : new Date();

export function tokenEnv(conta) {
  return "IG_TOKEN_" + conta.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

/** Posts que devem sair nesta rodada, em ordem de horário. Só de conta ativa no publicador próprio. */
export function devidos(agenda, now = agora, somente = SOMENTE) {
  const contas = agenda.contas ?? {};
  return (agenda.posts ?? [])
    .filter((p) => contas[p.conta]?.publicador === "proprio" && contaAtiva(agenda, p.conta))
    .filter((p) => (somente ? p.id === somente : p.status === "agendado"))
    .filter((p) => somente || new Date(p.quando) <= now)
    .sort((a, b) => a.quando.localeCompare(b.quando));
}

export function atrasado(post, now = agora) {
  return now - new Date(post.quando) > JANELA_HORAS * 3600_000;
}

// Registro das chamadas da rodada (scripts/meta.mjs): main() cria antes da primeira chamada.
let registro = null;
let dormir = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(metodo, rota, params, token) {
  // Fecha por padrão: sem o registro (que conta e barra conta pausada ou desconectada), não chama.
  if (!registro) throw Object.assign(new Error(`${rota}: chamada sem o registro de chamadas`), { semChamada: true, codigo: null });
  const url = new URL(GRAPH + rota);
  const opts = { method: metodo, signal: AbortSignal.timeout(60_000) };
  const corpo = new URLSearchParams({ ...params, access_token: token });
  if (metodo === "GET") url.search = corpo.toString();
  else opts.body = corpo;
  const resposta = await registro.fetch(url, opts);
  const json = await resposta.json().catch(() => ({}));
  if (!resposta.ok || json.error) {
    const e = json.error ?? {};
    const codigo = typeof e.code === "number" ? e.code : null;
    throw Object.assign(
      new Error(`${rota}: ${e.message ?? "HTTP " + resposta.status}${e.error_user_msg ? " (" + e.error_user_msg + ")" : ""}`),
      { codigo, limite: CODIGOS_LIMITE.has(codigo) || resposta.status === 429 },
    );
  }
  return json;
}

/**
 * Espera entre as consultas do container: 10, 20 e 30 s no começo (imagem costuma ficar pronta
 * na primeira), depois 1 min. Em 12 min são 15 consultas (antes: 72, uma a cada 10 s).
 */
export function esperaDoContainer(i) {
  return i < 3 ? (i + 1) * 10_000 : 60_000;
}
export const ESPERA_MAXIMA_CONTAINER = 12 * 60_000;

/** Espera o container ficar pronto (vídeo demora; imagem costuma ser imediata). */
async function aguardarContainer(id, token) {
  // Vídeo às vezes leva mais de 5 min no Instagram (Reels de 07/12): espera até 12 min.
  let esperado = 0;
  for (let i = 0; ; i++) {
    const { status_code } = await api("GET", `/${id}`, { fields: "status_code" }, token);
    if (status_code === "FINISHED" || status_code === undefined) return;
    if (status_code === "ERROR" || status_code === "EXPIRED")
      throw new Error(`container ${id} ficou ${status_code}`);
    if (esperado >= ESPERA_MAXIMA_CONTAINER) break;
    await dormir(esperaDoContainer(i));
    esperado += esperaDoContainer(i);
  }
  throw new Error(`container ${id} não ficou pronto em 12 minutos`);
}

const ehVideo = (arquivo) => /\.(mp4|mov)$/i.test(arquivo);
// A base já termina em instagram/: um caminho que repete "instagram/" daria 404 e container ERROR.
const urlMidia = (arquivo) => MIDIA_BASE + arquivo.replace(/^instagram\//, "").split("/").map(encodeURIComponent).join("/");

function midiaParams(arquivo) {
  return ehVideo(arquivo) ? { video_url: urlMidia(arquivo) } : { image_url: urlMidia(arquivo) };
}

/** Marcações da foto de índice `i` (0 = primeira), no formato de `user_tags` da API. Reel vai sem posição. */
function userTags(post, i, reel) {
  const tags = (post.marcacoes ?? [])
    .filter((m) => (m.foto ?? 1) === i + 1)
    .map((m) => (reel ? { username: m.usuario } : { username: m.usuario, x: m.x ?? 0.5, y: m.y ?? 0.5 }));
  return tags.length ? JSON.stringify(tags) : null;
}

/** Cria o container de uma imagem ou reel com as marcações; se a API recusar, cria sem elas para o post não falhar. */
async function criarComMarcacao(params, post, i, token) {
  const reel = params.media_type === "REELS";
  const tags = params.image_url || reel ? userTags(post, i, reel) : null;
  if (!tags) return api("POST", "/me/media", params, token);
  try {
    return await api("POST", "/me/media", { ...params, user_tags: tags }, token);
  } catch (e) {
    console.log(`${post.id}: marcação da foto ${i + 1} recusada (${e.message}); segue sem ela`);
    return api("POST", "/me/media", params, token);
  }
}

/** Cria os containers do formato do post e devolve o id do container final. */
async function montar(post, token) {
  const arquivos = post.midia;
  if (!arquivos?.length) throw new Error("post sem mídia");
  // Collab: convite para até 3 contas; o post só aparece no perfil delas depois do aceite.
  const colab = post.colaboradores?.length ? { collaborators: JSON.stringify(post.colaboradores) } : {};
  if (post.formato === "story" || post.formato === "story-video") {
    return (await api("POST", "/me/media", { media_type: "STORIES", ...midiaParams(arquivos[0]) }, token)).id;
  }
  if (post.formato === "reel") {
    const capa = post.capa ? { cover_url: urlMidia(post.capa) } : {};
    return (await criarComMarcacao({ media_type: "REELS", caption: post.legenda, ...colab, ...capa, ...midiaParams(arquivos[0]) }, post, 0, token)).id;
  }
  if (arquivos.length === 1) {
    return (await criarComMarcacao({ caption: post.legenda, ...colab, ...midiaParams(arquivos[0]) }, post, 0, token)).id;
  }
  if (arquivos.length > 20) throw new Error("carrossel com mais de 20 itens");
  const filhos = [];
  for (const arquivo of arquivos) {
    const extra = ehVideo(arquivo) ? { media_type: "VIDEO" } : {};
    const { id } = await criarComMarcacao({ is_carousel_item: "true", ...extra, ...midiaParams(arquivo) }, post, filhos.length, token);
    filhos.push(id);
  }
  for (const id of filhos) await aguardarContainer(id, token);
  return (await api("POST", "/me/media", { media_type: "CAROUSEL", children: filhos.join(","), caption: post.legenda, ...colab }, token)).id;
}

/** Já está no perfil? Evita post duplicado se outro publicador (ex.: Postiz) soltou antes. */
async function jaPublicado(post, token) {
  if (!post.legenda || post.formato?.startsWith("story")) return null;
  const inicio = post.legenda.trim().slice(0, 80);
  const { data = [] } = await api("GET", "/me/media", { fields: "id,caption,permalink,timestamp", limit: "15" }, token).catch(() => ({}));
  return data.find((m) => (m.caption ?? "").trim().startsWith(inicio)) ?? null;
}

async function publicar(post, token) {
  const existente = await jaPublicado(post, token);
  if (existente) return { midiaId: existente.id, link: existente.permalink ?? null, nota: "já estava no perfil" };
  const container = await montar(post, token);
  await aguardarContainer(container, token);
  const { id } = await api("POST", "/me/media_publish", { creation_id: container }, token);
  const { permalink } = await api("GET", `/${id}`, { fields: "permalink" }, token).catch(() => ({}));
  return { midiaId: id, link: permalink ?? null };
}

async function testarAlerta(alertar) {
  const ok = await alertar({
    assunto: "Instagram: alerta de teste",
    titulo: "Alerta de teste",
    resumo: "É assim que chega um aviso quando um post não sai. O post abaixo é só um exemplo: nada falhou.",
    itens: [{
      conta: "pontes_brain", id: "exemplo", quando: new Date().toISOString(), formato: "carrossel",
      titulo: "Exemplo: carrossel das 19h", tentativas: 3,
      erro: "/me/media: Media download has failed. The media URI doesn't meet our requirements.",
    }],
    tipo: "aviso",
  });
  console.log(ok ? `E-mail de teste enviado para ${process.env.ALERTA_EMAIL}.` : "O e-mail de teste não foi enviado.");
  if (!ok) process.exitCode = 1;
}

/** Confere o token de cada conta ativa da agenda sem publicar nada (2 chamadas por conta). */
async function verificar(agenda) {
  let ok = true;
  for (const conta of Object.keys(agenda.contas ?? {})) {
    if (!contaAtiva(agenda, conta)) { console.log(`${conta}: pausada em agenda.json, sem chamada à API`); continue; }
    const nome = tokenEnv(conta);
    const token = process.env[nome];
    if (!token) { console.log(`${conta}: sem o segredo ${nome}`); ok = false; continue; }
    registro.usar(conta, token);
    const marca = registro.desconexao(conta, token);
    if (marca) {
      console.log(`${conta}: desconectada desde ${marca.desde} (código ${marca.codigo}); sem chamada até chegar um token novo`);
      ok = false;
      continue;
    }
    try {
      const me = await api("GET", "/me", { fields: "user_id,username,account_type" }, token);
      const cota = await api("GET", `/${me.user_id}/content_publishing_limit`, { fields: "quota_usage,config" }, token)
        .then((r) => r.data?.[0]).catch(() => null);
      const usado = cota ? `, cota de hoje ${cota.quota_usage}/${cota.config?.quota_total ?? "?"}` : "";
      console.log(`${conta}: token OK, conta @${me.username} (${me.account_type})${usado}`);
    } catch (error) {
      console.log(`${conta}: token recusado (${error.message})`);
      ok = false;
    }
  }
  if (!ok) process.exitCode = 1;
}

const desconectou = (error) => CODIGOS_TOKEN.has(error?.codigo);

/**
 * Uma rodada do publicador. Os padrões vêm das variáveis de ambiente (como no Actions); os testes
 * passam os seus. `alertar` e `esperar` trocam o e-mail e a espera do container.
 */
export async function main({
  arquivoAgenda = AGENDA,
  somente = SOMENTE,
  simular = SIMULAR,
  soVerificar = process.env.VERIFICAR === "1",
  testar = process.env.TESTAR_ALERTA === "1",
  now = agora,
  pasta = PASTA_CHAMADAS,
  alertar = enviarAlerta,
  esperar,
} = {}) {
  const agenda = JSON.parse(fs.readFileSync(arquivoAgenda, "utf8"));
  if (testar) return testarAlerta(alertar);
  registro = criarRegistro({ script: "publicar", agenda, pasta });
  if (esperar) dormir = esperar;
  try {
    if (soVerificar) return await verificar(agenda);
    return await rodada(agenda, { arquivoAgenda, somente, simular, now, alertar });
  } finally {
    for (const linha of registro.linhas()) console.log(linha);
    registro.gravar();
    registro = null;
  }
}

async function rodada(agenda, { arquivoAgenda, somente, simular, now, alertar }) {
  const fila = devidos(agenda, now, somente);
  if (!fila.length) {
    const post = somente && (agenda.posts ?? []).find((p) => p.id === somente);
    if (post && !contaAtiva(agenda, post.conta)) return console.log(`${somente}: a conta ${post.conta} está pausada em agenda.json; nada publicado, nenhuma chamada à API.`);
    return console.log(`Nada para publicar (${now.toISOString()}).`);
  }
  let mudou = false;
  const falhas = [];
  const desconectadas = [];
  for (const post of fila) {
    const rotulo = `${post.id} [${post.conta}] ${post.quando}`;
    if (!somente && atrasado(post, now)) {
      Object.assign(post, { status: "falhou", erro: `passou mais de ${JANELA_HORAS} h da hora marcada sem publicar` });
      falhas.push({ ...post, erro: post.erro });
      mudou = true;
      continue;
    }
    const token = process.env[tokenEnv(post.conta)];
    if (!token && !simular) {
      falhas.push({ ...post, erro: `falta o segredo ${tokenEnv(post.conta)}` });
      continue;
    }
    // Reserva só na última tentativa normal; um post reenviado com "Publicar agora" volta ao /m/.
    if (!process.env.MIDIA_BASE) MIDIA_BASE = BASES[(post.tentativas ?? 0) === MAX_TENTATIVAS - 1 ? BASES.length - 1 : 0];
    if (simular) {
      console.log(`SIMULAR ${rotulo}: ${post.formato}, ${post.midia.map(urlMidia).join(" ")}`);
      continue;
    }
    registro.usar(post.conta, token);
    const marca = registro.desconexao(post.conta, token);
    if (marca) {
      // Desconectada (190) com o mesmo token: nenhuma chamada. O post fica agendado; se passar da
      // janela, vira "falhou" pelo atraso (e aí chega o e-mail).
      console.log(`${rotulo}: conta desconectada desde ${marca.desde} (código ${marca.codigo}); fica agendado, sem chamada até chegar um token novo`);
      continue;
    }
    if (registro.bloqueio(post.conta)) {
      console.log(`${rotulo}: limite de chamadas da API nesta rodada; fica para a próxima`);
      continue;
    }
    try {
      const r = await publicar(post, token);
      Object.assign(post, { status: "publicado", publicadoEm: new Date().toISOString(), ...r, erro: null });
      console.log(`OK ${rotulo} ${r.link ?? r.midiaId}`);
    } catch (error) {
      if (desconectou(error) || registro.desconexao(post.conta, token)) {
        // Token recusado: não é culpa do post e não conta tentativa. A conta fica desconectada.
        post.erro = `conta desconectada: o Instagram recusou o token (${error.message}). O post fica agendado até chegar um token novo.`;
        console.error(`ERRO ${rotulo}: ${post.erro}`);
        desconectadas.push({ ...post });
      } else if (error.limite || registro.bloqueio(post.conta)) {
        // Limite de chamadas: também não é culpa do post; tenta de novo na próxima rodada.
        post.erro = `limite de chamadas da API (${error.message}); tenta de novo na próxima rodada`;
        console.error(`ERRO ${rotulo}: ${post.erro}`);
      } else {
        post.tentativas = (post.tentativas ?? 0) + 1;
        post.erro = error.message;
        console.error(`ERRO ${rotulo} (tentativa ${post.tentativas}): ${error.message}`);
        if (post.tentativas >= MAX_TENTATIVAS) {
          post.status = "falhou";
          falhas.push({ ...post });
        }
      }
    }
    mudou = true;
  }
  if (mudou && !simular) fs.writeFileSync(arquivoAgenda, JSON.stringify(agenda, null, 1) + "\n");
  if (desconectadas.length) {
    const conta = desconectadas[0].conta;
    await alertar({
      assunto: `Instagram: a conta ${conta} foi desconectada (token recusado)`,
      titulo: "Conta desconectada",
      resumo: "O Instagram recusou o token desta conta. Nenhum script chama a API por ela até chegar um token novo (doc/contas-e-tokens.md, seção Token recusado). Os posts ficam agendados; os que passarem de 6 h da hora viram Falhou.",
      itens: desconectadas,
    });
    process.exitCode = 1;
  }
  if (falhas.length) {
    const um = falhas.length === 1;
    await alertar({
      assunto: um ? `Instagram: não saiu "${falhas[0].titulo ?? falhas[0].id}"` : `Instagram: ${falhas.length} posts não saíram`,
      titulo: um ? "Um post não foi publicado" : `${falhas.length} posts não foram publicados`,
      resumo: "O publicador tentou e desistiu. O post fica como Falhou na agenda até você publicar de novo pelo painel ou mudar o horário.",
      itens: falhas,
    });
    process.exitCode = 1;
  }
}

if (path.resolve(process.argv[1] ?? "") === path.resolve(new URL(import.meta.url).pathname)) {
  await main();
}
