#!/usr/bin/env node
/**
 * Conversas do Instagram, só leitura. Lê os comentários dos últimos posts e as conversas da caixa
 * de mensagens (DMs e respostas aos stories) de @pontes_brain e @girahuboficial, e grava texto,
 * data, post e um id anônimo num arquivo FORA de qualquer repositório git. Os bots de Instagram
 * usam esse arquivo para medir conversa e rascunhar respostas para o Leonardo.
 *
 * Por que fora do repositório: este repositório é público e o jsDelivr serve os arquivos dele.
 * Texto de comentário e de DM é escrito por outras pessoas e pode conter nome, telefone ou
 * e-mail, então não há como garantir que ele fique anônimo dentro do repo. O script se recusa a
 * gravar dentro de uma pasta com `.git` acima dela.
 *
 * O que nunca é gravado: nome de usuário, nome, foto ou id real de quem escreveu. O autor vira um
 * id anônimo (HMAC-SHA256 com um sal local). Menções (@perfil), e-mails, telefones e links do
 * texto são trocados por marcadores. @leopontesrp fica de fora.
 *
 * Só leitura: nenhuma rota de escrita da API (responder, apagar, ocultar) é chamada.
 *
 * Permissões do token: instagram_business_basic, instagram_business_manage_comments (comentários)
 * e instagram_business_manage_messages (conversas). Sem uma delas, a parte fica com "erro" e o
 * resto sai normalmente. Veja doc/conversas.md.
 *
 * Uso:
 *   node scripts/conversas.mjs              coleta e grava
 *   node scripts/conversas.mjs --verificar  só testa as permissões, sem gravar texto
 *
 * Variáveis: IG_TOKEN_PONTES_BRAIN, IG_TOKEN_GIRAHUB (tokens), CONVERSAS_ARQUIVO (saída; padrão
 * ~/.local/state/insta_report/conversas.json), CONVERSAS_SAL (sal do id anônimo; sem ela, o sal
 * fica num arquivo ao lado da saída, criado na primeira rodada), CONVERSAS_POSTS (posts lidos,
 * padrão 25), CONVERSAS_DIAS (dias guardados, padrão 90), AGENDA_ARQUIVO (padrão: a agenda.json
 * deste repositório) e CHAMADAS_PASTA (padrão: instagram/chamadas deste repositório).
 *
 * Menos chamadas (card hLMaEM8a, 20/12/2026): só conta com "status": "ativa" em agenda.json recebe
 * chamada; sem agenda legível, o script não chama a API. Conta desconectada (erro 190 em qualquer
 * script, com o mesmo token) fica com o que já estava gravado. Toda chamada passa por
 * scripts/meta.mjs, que conta e grava a rodada em chamadas-conversas.json, ao lado da saída (fora
 * do repositório, como as conversas).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tokenEnv } from "./publicar.mjs";
import { GRAPH, contaAtiva, criarRegistro } from "./meta.mjs";

/** Contas lidas. @leopontesrp fica de fora por decisão do Leonardo (04/12/2026). */
export const CONTAS = ["pontes_brain", "GiraHub"];
export const PALAVRAS_CHAVE = ["GIRA"];

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SAIDA = process.env.CONVERSAS_ARQUIVO ?? path.join(os.homedir(), ".local/state/insta_report/conversas.json");
const MAX_POSTS = Number(process.env.CONVERSAS_POSTS ?? 25);
const DIAS = Number(process.env.CONVERSAS_DIAS ?? 90);
const MAX_PAGINAS = 4;

/** Falso quando o arquivo cairia dentro de um repositório git (há `.git` nesta pasta ou acima). */
export function caminhoPermitido(arquivo) {
  let alvo = path.resolve(arquivo);
  // Arquivo que já existe pode ser um link para dentro de um repo: vale o destino real.
  try {
    alvo = fs.realpathSync(alvo);
  } catch {
    // Ainda não existe: vale o caminho pedido.
  }
  let pasta = path.dirname(alvo);
  for (;;) {
    if (fs.existsSync(path.join(pasta, ".git"))) return false;
    const acima = path.dirname(pasta);
    if (acima === pasta) return true;
    pasta = acima;
  }
}

/** Id anônimo e estável: o mesmo autor tem o mesmo id na mesma conta, sem dar para voltar ao real. */
export function anonimizar(sal, conta, id) {
  if (id == null || id === "") return null;
  return "a_" + crypto.createHmac("sha256", sal).update(`${conta}:${id}`).digest("hex").slice(0, 12);
}

/** Tira do texto o que identifica alguém: menções, e-mails, links e telefones. */
export function limparTexto(texto) {
  return String(texto ?? "")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[e-mail]")
    .replace(/(^|[^\w])@[\w.]{1,30}/g, "$1[@perfil]")
    .replace(/\b(https?:\/\/|www\.)\S+/gi, "[link]")
    // Link sem http (instagram.com/fulana, linktr.ee/fulana, wa.me/55…): o caminho identifica alguém.
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\/\S*/gi, "[link]")
    // Telefone: 9 dígitos ou mais (celular sem DDD já conta); datas como 03/12/2026 ficam.
    .replace(/\+?\(?\d[\d\s().-]{6,}\d/g, (m) => (m.replace(/\D/g, "").length >= 9 ? "[telefone]" : m))
    .slice(0, 2000);
}

/** A mensagem é a palavra-chave (ex.: "GIRA", "gira!", "Gira por favor")? Vale a primeira palavra. */
export function palavraChave(texto, palavras = PALAVRAS_CHAVE) {
  const primeira = String(texto ?? "").trim().split(/\s+/)[0]?.normalize("NFD").replace(/[^\p{L}\p{N}]/gu, "").toUpperCase();
  return palavras.find((p) => p.toUpperCase() === primeira) ?? null;
}

/** Erro de permissão faltando no token (códigos 10 e 200 da Graph API)? */
export function erroDePermissao(error) {
  return error?.codigo === 10 || (error?.codigo >= 200 && error?.codigo < 300) || /permission|permiss/i.test(error?.message ?? "");
}

/** Registro de chamadas da rodada (scripts/meta.mjs). Sem ele, nenhuma chamada sai. */
let registro = null;
export function usarRegistro(r) {
  registro = r;
}

async function pedir(url) {
  if (!registro) throw Object.assign(new Error("chamada recusada: sem registro de chamadas"), { semChamada: true, codigo: null });
  const resposta = await registro.fetch(url, { signal: AbortSignal.timeout(30_000) });
  const json = await resposta.json().catch(() => ({}));
  if (!resposta.ok || json.error) {
    throw Object.assign(new Error(json.error?.message ?? `HTTP ${resposta.status}`), { codigo: json.error?.code ?? null });
  }
  return json;
}

function api(rota, params, token) {
  const url = new URL(GRAPH + rota);
  url.search = new URLSearchParams({ ...params, access_token: token }).toString();
  return pedir(url);
}

/** Lê todas as páginas (até MAX_PAGINAS) de uma lista da API. */
async function todas(rota, params, token) {
  let json = await api(rota, params, token);
  const itens = [...(json.data ?? [])];
  for (let i = 1; i < MAX_PAGINAS && json.paging?.next; i++) {
    json = await pedir(json.paging.next);
    itens.push(...(json.data ?? []));
  }
  return itens;
}

/** Comentários (e respostas a eles) dos últimos posts, já anônimos. */
export async function lerComentarios(conta, token, sal, eu) {
  const posts = await api("/me/media", { fields: "id,timestamp,permalink,media_product_type,comments_count", limit: String(MAX_POSTS) }, token);
  const saida = [];
  for (const post of posts.data ?? []) {
    if (!post.comments_count) continue;
    const campos = "id,text,timestamp,from,replies{id,text,timestamp,from}";
    const comentarios = await todas(`/${post.id}/comments`, { fields: campos, limit: "50" }, token);
    for (const c of comentarios) {
      const resumo = (x, respostaDe) => ({
        id: anonimizar(sal, conta, x.id),
        post: post.id,
        linkPost: post.permalink ?? null,
        tipoPost: post.media_product_type ?? null,
        quando: x.timestamp ?? null,
        texto: limparTexto(x.text),
        autor: eu.has(x.from?.id) ? "conta" : anonimizar(sal, conta, x.from?.id),
        daConta: eu.has(x.from?.id),
        respostaDe,
      });
      const pai = resumo(c, null);
      saida.push(pai);
      for (const r of c.replies?.data ?? []) saida.push(resumo(r, pai.id));
    }
  }
  return saida;
}

/** Tipo da mensagem: resposta a story, menção em story ou DM comum. */
export function tipoMensagem(m) {
  if (m.story?.mention) return "mencao_story";
  if (m.story) return "resposta_story";
  return "dm";
}

/** Mensagens das conversas da caixa (a API devolve as 20 mais recentes de cada), já anônimas. */
export async function lerConversas(conta, token, sal, eu) {
  const conversas = await todas("/me/conversations", { platform: "instagram", fields: "id,updated_time", limit: "25" }, token);
  const saida = [];
  for (const conversa of conversas) {
    const json = await api(`/${conversa.id}`, { fields: "messages{id,created_time,from,message,story,is_unsupported}" }, token);
    for (const m of json.messages?.data ?? []) {
      const daConta = eu.has(m.from?.id);
      saida.push({
        id: anonimizar(sal, conta, m.id),
        conversa: anonimizar(sal, conta, conversa.id),
        quando: m.created_time ?? null,
        tipo: tipoMensagem(m),
        // Resposta: o story é da conta (id real). Menção: o story é de quem mencionou, e o id dele
        // leva ao perfil dessa pessoa, então vira id anônimo.
        story: m.story?.mention
          ? anonimizar(sal, conta, m.story.mention.id)
          : (m.story?.reply_to?.id ?? m.story?.id ?? null),
        texto: m.is_unsupported ? "" : limparTexto(m.message),
        autor: daConta ? "conta" : anonimizar(sal, conta, m.from?.id),
        daConta,
        palavraChave: daConta ? null : palavraChave(m.message),
      });
    }
  }
  return saida;
}

/** Junta o que já estava gravado com o novo (por id), descarta o que passou de `dias` e ordena. */
export function juntar(antigos = [], novos = [], dias = DIAS, agora = new Date()) {
  const limite = agora.getTime() - dias * 86_400_000;
  const porId = new Map();
  for (const x of [...antigos, ...novos]) porId.set(x.id, x);
  return [...porId.values()]
    .filter((x) => !x.quando || new Date(x.quando).getTime() >= limite)
    .sort((a, b) => String(b.quando).localeCompare(String(a.quando)));
}

/** Números para medir conversa, sem texto. */
export function resumir(comentarios = [], mensagens = []) {
  const recebidos = comentarios.filter((c) => !c.daConta);
  const porPost = {};
  for (const c of recebidos) porPost[c.post] = (porPost[c.post] ?? 0) + 1;
  const respondidos = new Set(comentarios.filter((c) => c.daConta && c.respostaDe).map((c) => c.respostaDe));
  const recebidas = mensagens.filter((m) => !m.daConta);
  const ultimaPorConversa = new Map();
  for (const m of mensagens) {
    const atual = ultimaPorConversa.get(m.conversa);
    if (!atual || String(m.quando) > String(atual.quando)) ultimaPorConversa.set(m.conversa, m);
  }
  return {
    comentarios: recebidos.length,
    comentariosSemResposta: recebidos.filter((c) => !c.respostaDe && !respondidos.has(c.id)).length,
    comentariosPorPost: porPost,
    pessoasQueComentaram: new Set(recebidos.map((c) => c.autor)).size,
    conversas: ultimaPorConversa.size,
    conversasEsperandoResposta: [...ultimaPorConversa.values()].filter((m) => !m.daConta).length,
    mensagensRecebidas: recebidas.length,
    respostasAosStories: recebidas.filter((m) => m.tipo === "resposta_story").length,
    mencoesEmStories: recebidas.filter((m) => m.tipo === "mencao_story").length,
    mensagensComPalavraChave: recebidas.filter((m) => m.palavraChave).length,
  };
}

/** Sal do id anônimo: da variável ou de um arquivo local (0600) ao lado da saída. */
export function lerSal(saida = SAIDA) {
  if (process.env.CONVERSAS_SAL) return process.env.CONVERSAS_SAL;
  const arquivo = path.join(path.dirname(path.resolve(saida)), ".sal");
  if (!fs.existsSync(arquivo)) {
    fs.mkdirSync(path.dirname(arquivo), { recursive: true });
    fs.writeFileSync(arquivo, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
  }
  return fs.readFileSync(arquivo, "utf8").trim();
}

async function parte(nome, fn) {
  try {
    return { itens: await fn(), erro: null };
  } catch (error) {
    const falta = nome === "comentarios" ? "instagram_business_manage_comments" : "instagram_business_manage_messages";
    return { itens: null, erro: erroDePermissao(error) ? `Falta a permissão ${falta} no token: ${error.message}` : error.message };
  }
}

/** Coleta de uma conta. `anterior` é o que já estava gravado dela. */
export async function coletarConta(conta, token, sal, anterior = {}) {
  const me = await api("/me", { fields: "id,user_id,username" }, token);
  const eu = new Set([me.id, me.user_id].filter(Boolean).map(String));
  const c = await parte("comentarios", () => lerComentarios(conta, token, sal, eu));
  const m = await parte("conversas", () => lerConversas(conta, token, sal, eu));
  const comentarios = c.itens ? juntar(anterior.comentarios, c.itens) : anterior.comentarios ?? [];
  const mensagens = m.itens ? juntar(anterior.mensagens, m.itens) : anterior.mensagens ?? [];
  return {
    usuario: "@" + me.username,
    erros: { comentarios: c.erro, conversas: m.erro },
    resumo: resumir(comentarios, mensagens),
    comentarios,
    mensagens,
  };
}

/** Só testa as permissões: uma leitura de cada parte, sem gravar nada. */
async function verificar(conta, token) {
  const linha = async (nome, fn) => {
    try {
      await fn();
      return `${nome} OK`;
    } catch (error) {
      return `${nome} recusado (${erroDePermissao(error) ? "falta permissão" : error.message})`;
    }
  };
  const me = await api("/me", { fields: "username" }, token);
  const posts = await api("/me/media", { fields: "id", limit: "1" }, token);
  const post = posts.data?.[0]?.id;
  const comentarios = post ? await linha("comentários", () => api(`/${post}/comments`, { fields: "id", limit: "1" }, token)) : "comentários: sem posts para testar";
  const conversas = await linha("conversas", () => api("/me/conversations", { platform: "instagram", fields: "id", limit: "1" }, token));
  console.log(`${conta} (@${me.username}): ${comentarios}; ${conversas}.`);
}

/** Agenda (status das contas). Sem ela, null: o script não chama a API. */
function lerAgenda(arquivo) {
  try {
    return JSON.parse(fs.readFileSync(arquivo, "utf8"));
  } catch {
    return null;
  }
}

export async function main({
  soVerificar = process.argv.includes("--verificar"),
  saida: arquivoSaida = SAIDA,
  arquivoAgenda = process.env.AGENDA_ARQUIVO ?? path.join(RAIZ, "instagram/agenda.json"),
  pasta = process.env.CHAMADAS_PASTA ?? path.join(RAIZ, "instagram/chamadas"),
  env = process.env,
} = {}) {
  if (!soVerificar && !caminhoPermitido(arquivoSaida)) {
    console.error(`Recusado: ${arquivoSaida} fica dentro de um repositório git. Conversas só podem ser gravadas fora do repo público.`);
    process.exitCode = 1;
    return;
  }
  const agenda = lerAgenda(arquivoAgenda);
  if (!agenda) {
    console.error(`Recusado: não consegui ler ${arquivoAgenda}. Sem o status das contas, nenhuma chamada à API.`);
    process.exitCode = 1;
    return;
  }
  const reg = criarRegistro({
    script: "conversas", agenda, pasta,
    arquivo: path.join(path.dirname(path.resolve(arquivoSaida)), "chamadas-conversas.json"),
    // Grava só no fim, depois de conferir que o arquivo fica fora de um repositório git.
    gravarACada: false,
  });
  usarRegistro(reg);
  const anterior = !soVerificar && fs.existsSync(arquivoSaida) ? JSON.parse(fs.readFileSync(arquivoSaida, "utf8")) : { contas: {} };
  const saida = { geradoEm: new Date().toISOString(), contas: {} };
  try {
    const sal = soVerificar ? null : lerSal(arquivoSaida);
    for (const conta of CONTAS) {
      const manter = (extra = {}) => {
        if (anterior.contas?.[conta]) saida.contas[conta] = { ...anterior.contas[conta], ...extra };
      };
      if (!contaAtiva(agenda, conta)) {
        console.log(`${conta}: conta pausada em agenda.json, sem chamada à API.`);
        manter();
        continue;
      }
      const token = env[tokenEnv(conta)];
      if (!token) {
        console.log(`${conta}: sem ${tokenEnv(conta)}, pulando.`);
        manter();
        continue;
      }
      reg.usar(conta, token);
      const marca = reg.desconexao(conta, token);
      if (marca) {
        console.log(`${conta}: desconectada desde ${marca.desde} (código ${marca.codigo}); sem chamada até chegar um token novo.`);
        manter();
        continue;
      }
      try {
        if (soVerificar) await verificar(conta, token);
        else {
          const nova = await coletarConta(conta, token, sal, anterior.contas?.[conta]);
          // Token recusado no meio da coleta: o que já estava gravado vale mais que uma coleta pela metade.
          if (reg.desconexao(conta, token)) throw new Error("a Meta recusou o token (conta desconectada)");
          saida.contas[conta] = nova;
          const { resumo, erros } = nova;
          console.log(`${conta}: ${resumo.comentarios} comentários, ${resumo.mensagensRecebidas} mensagens recebidas.`, Object.values(erros).filter(Boolean).join(" | "));
        }
      } catch (error) {
        console.error(`${conta}: ${error.message}`);
        manter({ erro: error.message });
        process.exitCode = 1;
      }
    }
  } finally {
    usarRegistro(null);
    for (const linha of reg.linhas()) console.log(linha);
    if (caminhoPermitido(reg.arquivo)) reg.gravar();
    else console.error(`Relatório de chamadas não gravado: ${reg.arquivo} fica dentro de um repositório git.`);
  }
  if (soVerificar) return;
  fs.mkdirSync(path.dirname(path.resolve(arquivoSaida)), { recursive: true });
  fs.writeFileSync(arquivoSaida, JSON.stringify(saida, null, 2) + "\n", { mode: 0o600 });
  console.log(`Gravado em ${arquivoSaida}.`);
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  await main();
}
