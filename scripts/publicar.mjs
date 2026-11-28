#!/usr/bin/env node
/**
 * Publicador do Instagram (roda no GitHub Actions a cada 10 minutos, em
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
 * - Imagens precisam estar numa URL pública em JPEG: o /m/ do painel (api/midia.js) lê o arquivo
 *   do repositório privado no commit da rodada, então a mídia tem de estar commitada na main
 *   antes da hora. Vídeos vão direto ao Instagram pelo envio retomável (rupload.facebook.com),
 *   lidos do repositório com o GITHUB_TOKEN do Actions, sem depender de URL pública.
 *
 * Variáveis: IG_TOKEN_<CONTA> (ex.: IG_TOKEN_PONTES_BRAIN), RESEND_API_KEY, ALERTA_EMAIL,
 * GITHUB_TOKEN (Actions; para ler os vídeos), MIDIA_BASE (padrão: /m/ do painel no commit), AGORA (ISO, só para teste), SOMENTE (id de um post para
 * publicar já, ignorando a hora), SIMULAR=1 (não chama a API, só mostra o que faria),
 * VERIFICAR=1 (só confere o token de cada conta na API e a cota de publicação; não publica),
 * TESTAR_ALERTA=1 (só manda um e-mail de teste para ALERTA_EMAIL; não publica).
 */
import fs from "node:fs";
import path from "node:path";
import { enviarAlerta } from "./alerta.mjs";

const AGENDA = process.env.AGENDA_ARQUIVO ?? "instagram/agenda.json";
// Mídia no commit exato da rodada, que nunca fica presa em cache velho, pelo /m/ do painel
// (vercel.json → api/midia.js). Desde 27/11/2026 o repositório é privado: o raw do GitHub e o
// jsDelivr respondem 404 e deixaram de servir.
const REPO = process.env.GITHUB_REPOSITORY ?? "leonfpontes/insta_report";
const SITE = process.env.SITE_URL ?? "https://instagram.leopontes.com.br";
const REF = process.env.GITHUB_SHA ?? "main";
const MIDIA_BASE = process.env.MIDIA_BASE ?? `${SITE}/m/${REF}/`;
const GRAPH = "https://graph.instagram.com/v23.0";
const JANELA_HORAS = Number(process.env.JANELA_HORAS ?? 6);
const MAX_TENTATIVAS = 3;
const SIMULAR = process.env.SIMULAR === "1";
const SOMENTE = process.env.SOMENTE || "";
const agora = process.env.AGORA ? new Date(process.env.AGORA) : new Date();

export function tokenEnv(conta) {
  return "IG_TOKEN_" + conta.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

/** Posts que devem sair nesta rodada, em ordem de horário. */
export function devidos(agenda, now = agora, somente = SOMENTE) {
  const contas = agenda.contas ?? {};
  return agenda.posts
    .filter((p) => contas[p.conta]?.publicador === "proprio")
    .filter((p) => (somente ? p.id === somente : p.status === "agendado"))
    .filter((p) => somente || new Date(p.quando) <= now)
    .sort((a, b) => a.quando.localeCompare(b.quando));
}

export function atrasado(post, now = agora) {
  return now - new Date(post.quando) > JANELA_HORAS * 3600_000;
}

async function api(metodo, rota, params, token) {
  const url = new URL(GRAPH + rota);
  const opts = { method: metodo, signal: AbortSignal.timeout(60_000) };
  const corpo = new URLSearchParams({ ...params, access_token: token });
  if (metodo === "GET") url.search = corpo.toString();
  else opts.body = corpo;
  const resposta = await fetch(url, opts);
  const json = await resposta.json().catch(() => ({}));
  if (!resposta.ok || json.error) {
    const e = json.error ?? {};
    throw new Error(
      `${rota}: ${e.message ?? "HTTP " + resposta.status}${e.error_user_msg ? " (" + e.error_user_msg + ")" : ""}`,
    );
  }
  return json;
}

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

/** Espera o container ficar pronto (vídeo demora; imagem costuma ser imediata). */
async function aguardarContainer(id, token) {
  for (let i = 0; i < 30; i++) {
    const { status_code } = await api("GET", `/${id}`, { fields: "status_code" }, token);
    if (status_code === "FINISHED" || status_code === undefined) return;
    if (status_code === "ERROR" || status_code === "EXPIRED")
      throw new Error(`container ${id} ficou ${status_code}`);
    await espera(10_000);
  }
  throw new Error(`container ${id} não ficou pronto em 5 minutos`);
}

const ehVideo = (arquivo) => /\.(mp4|mov)$/i.test(arquivo);
const caminhoUrl = (arquivo) => arquivo.split("/").map(encodeURIComponent).join("/");
const urlMidia = (arquivo) => MIDIA_BASE + caminhoUrl(arquivo);

/** Imagem vai por URL pública; vídeo, pelo envio retomável (o arquivo sobe depois do container). */
function midiaParams(arquivo) {
  return ehVideo(arquivo) ? { upload_type: "resumable" } : { image_url: urlMidia(arquivo) };
}

/** Bytes de um arquivo de instagram/: do disco, se estiver lá; senão, do repositório no commit da rodada. */
export async function lerArquivo(arquivo) {
  const local = path.join(path.dirname(AGENDA), arquivo);
  if (fs.existsSync(local)) return fs.readFileSync(local);
  if (!process.env.GITHUB_TOKEN) throw new Error(`não achei ${arquivo} no disco e falta GITHUB_TOKEN para baixar`);
  const r = await fetch(`https://api.github.com/repos/${REPO}/contents/instagram/${caminhoUrl(arquivo)}?ref=${REF}`, {
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github.raw",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "insta_report",
    },
    signal: AbortSignal.timeout(120_000),
  });
  if (!r.ok) throw new Error(`GitHub ${r.status} ao ler ${arquivo}`);
  return Buffer.from(await r.arrayBuffer());
}

/** Envio retomável: manda os bytes do vídeo para o container criado com upload_type=resumable. */
async function enviarVideo(container, arquivo, token) {
  const bytes = await lerArquivo(arquivo);
  const destino = container.uri ?? `https://rupload.facebook.com/ig-api-upload/v23.0/${container.id}`;
  const r = await fetch(destino, {
    method: "POST",
    headers: { Authorization: `OAuth ${token}`, offset: "0", file_size: String(bytes.length) },
    body: bytes,
    signal: AbortSignal.timeout(300_000),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok || json.success === false || json.error)
    throw new Error(`envio do vídeo ${arquivo}: ${json.error?.message ?? json.debug_info?.message ?? "HTTP " + r.status}`);
}

/** Cria um container; se for vídeo, sobe o arquivo em seguida. */
async function criar(params, arquivo, token) {
  const container = await api("POST", "/me/media", params, token);
  if (ehVideo(arquivo)) await enviarVideo(container, arquivo, token);
  return container;
}

/** Marcações da foto de índice `i` (0 = primeira), no formato de `user_tags` da API. Reel vai sem posição. */
function userTags(post, i, reel) {
  const tags = (post.marcacoes ?? [])
    .filter((m) => (m.foto ?? 1) === i + 1)
    .map((m) => (reel ? { username: m.usuario } : { username: m.usuario, x: m.x ?? 0.5, y: m.y ?? 0.5 }));
  return tags.length ? JSON.stringify(tags) : null;
}

/** Cria o container de uma imagem ou reel com as marcações; se a API recusar, cria sem elas para o post não falhar. */
async function criarComMarcacao(params, arquivo, post, i, token) {
  const reel = params.media_type === "REELS";
  const tags = params.image_url || reel ? userTags(post, i, reel) : null;
  if (!tags) return criar(params, arquivo, token);
  let container;
  try {
    container = await api("POST", "/me/media", { ...params, user_tags: tags }, token);
  } catch (e) {
    console.log(`${post.id}: marcação da foto ${i + 1} recusada (${e.message}); segue sem ela`);
    return criar(params, arquivo, token);
  }
  if (ehVideo(arquivo)) await enviarVideo(container, arquivo, token);
  return container;
}

/** Cria os containers do formato do post e devolve o id do container final. */
async function montar(post, token) {
  const arquivos = post.midia;
  if (!arquivos?.length) throw new Error("post sem mídia");
  // Collab: convite para até 3 contas; o post só aparece no perfil delas depois do aceite.
  const colab = post.colaboradores?.length ? { collaborators: JSON.stringify(post.colaboradores) } : {};
  if (post.formato === "story" || post.formato === "story-video") {
    return (await criar({ media_type: "STORIES", ...midiaParams(arquivos[0]) }, arquivos[0], token)).id;
  }
  if (post.formato === "reel") {
    const capa = post.capa ? { cover_url: urlMidia(post.capa) } : {};
    return (await criarComMarcacao({ media_type: "REELS", caption: post.legenda, ...colab, ...capa, ...midiaParams(arquivos[0]) }, arquivos[0], post, 0, token)).id;
  }
  if (arquivos.length === 1) {
    return (await criarComMarcacao({ caption: post.legenda, ...colab, ...midiaParams(arquivos[0]) }, arquivos[0], post, 0, token)).id;
  }
  if (arquivos.length > 20) throw new Error("carrossel com mais de 20 itens");
  const filhos = [];
  for (const arquivo of arquivos) {
    const extra = ehVideo(arquivo) ? { media_type: "VIDEO" } : {};
    const { id } = await criarComMarcacao({ is_carousel_item: "true", ...extra, ...midiaParams(arquivo) }, arquivo, post, filhos.length, token);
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

async function testarAlerta() {
  const ok = await enviarAlerta({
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

/** Confere o token de cada conta da agenda sem publicar nada. */
async function verificar(agenda) {
  let ok = true;
  for (const conta of Object.keys(agenda.contas ?? {})) {
    const nome = tokenEnv(conta);
    const token = process.env[nome];
    if (!token) { console.log(`${conta}: sem o segredo ${nome}`); ok = false; continue; }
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

async function main() {
  const agenda = JSON.parse(fs.readFileSync(AGENDA, "utf8"));
  if (process.env.VERIFICAR === "1") return verificar(agenda);
  if (process.env.TESTAR_ALERTA === "1") return testarAlerta();
  const fila = devidos(agenda);
  if (!fila.length) return console.log(`Nada para publicar (${agora.toISOString()}).`);
  let mudou = false;
  const falhas = [];
  for (const post of fila) {
    const rotulo = `${post.id} [${post.conta}] ${post.quando}`;
    if (!SOMENTE && atrasado(post)) {
      Object.assign(post, { status: "falhou", erro: `passou mais de ${JANELA_HORAS} h da hora marcada sem publicar` });
      falhas.push({ ...post, erro: post.erro });
      mudou = true;
      continue;
    }
    const token = process.env[tokenEnv(post.conta)];
    if (!token && !SIMULAR) {
      falhas.push({ ...post, erro: `falta o segredo ${tokenEnv(post.conta)}` });
      continue;
    }
    if (SIMULAR) {
      console.log(`SIMULAR ${rotulo}: ${post.formato}, ${post.midia.map((m) => (ehVideo(m) ? `${m} (envio direto)` : urlMidia(m))).join(" ")}`);
      continue;
    }
    try {
      const r = await publicar(post, token);
      Object.assign(post, { status: "publicado", publicadoEm: new Date().toISOString(), ...r, erro: null });
      console.log(`OK ${rotulo} ${r.link ?? r.midiaId}`);
    } catch (error) {
      post.tentativas = (post.tentativas ?? 0) + 1;
      post.erro = error.message;
      console.error(`ERRO ${rotulo} (tentativa ${post.tentativas}): ${error.message}`);
      if (post.tentativas >= MAX_TENTATIVAS) {
        post.status = "falhou";
        falhas.push({ ...post });
      }
    }
    mudou = true;
  }
  if (mudou && !SIMULAR) fs.writeFileSync(AGENDA, JSON.stringify(agenda, null, 1) + "\n");
  if (falhas.length) {
    const um = falhas.length === 1;
    await enviarAlerta({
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
