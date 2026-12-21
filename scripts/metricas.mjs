#!/usr/bin/env node
/**
 * Métricas do Instagram (roda 2 vezes por dia em .github/workflows/metricas.yml). Lê da API de
 * cada conta da agenda o perfil (seguidores, posts), os últimos posts com curtidas e comentários,
 * os insights de cada post (alcance, views, salvos, compartilhamentos), os stories das últimas
 * 24 h e o resumo da conta em 7 e 28 dias, e grava tudo em instagram/metricas.json. O painel
 * (api/dados.js) lê esse arquivo.
 *
 * Insights pedem a permissão instagram_business_manage_insights no token. Sem ela, cada parte
 * que falhar fica com o motivo em "erro" e o resto do arquivo sai normalmente.
 *
 * Cada rodada também grava a conexão de cada conta ("conexao": token aceito ou não, e quando foi
 * checado), que o painel mostra como a luz verde ou vermelha ao lado do perfil.
 *
 * Também guarda um histórico diário de seguidores e posts (um ponto por dia, o último da rodada),
 * que a API não devolve para contas com menos de 100 seguidores.
 *
 * Nas contas de CONTAS_COMPLETAS (não na leopontesrp, que segue a coleta de antes), a coleta também
 * pagina todos os posts, acumula o alcance e os seguidores por dia e o resumo de cada dia, guarda o
 * período anterior do resumo, o horário online dos seguidores, o que a API recusou (limitesApi) e a
 * medição da rodada (coleta).
 *
 * Menos chamadas (card hLMaEM8a, 20/12/2026):
 * - Só conta com "status": "ativa" em agenda.json é coletada; a pausada fica com o que já havia,
 *   sem nenhuma chamada. Conta desconectada (token recusado com 190) também (scripts/meta.mjs).
 * - No máximo COLETAS_POR_DIA rodadas por dia (dia de São Paulo), contando as manuais.
 * - Insights só dos posts com até DIAS_INSIGHTS dias; os mais velhos ficam com o número guardado.
 * - A primeira coleta do dia é a "diária": pagina todos os posts e lê série diária, público,
 *   período anterior e online_followers. A outra lê só a primeira página, os insights recentes,
 *   os stories e o resumo de 7 e 28 dias, e mantém o resto guardado.
 * - Conta com menos de 100 seguidores não pede o que a API só dá a partir de 100 (seguidores por
 *   dia, demografia e online_followers; doc/limites-da-api.md).
 * - Métrica que a API recusa fica DIAS_RECUSA dias sem ser pedida, para o pedido agrupado sair de
 *   primeira; só a recusa da métrica abre os pedidos um a um.
 *
 * Recusas sem chamadas a mais (card cbGcY703, 20/12/2026):
 * - Reels não pedem follows nem profile_visits, que a API não aceita para Reels
 *   (doc/limites-da-api.md). Pedir custava 7 chamadas a cada DIAS_RECUSA dias.
 * - Recusa vencida não volta direto ao pedido agrupado: a métrica é testada sozinha, uma vez por
 *   rodada (uma chamada). Aceita, volta ao agrupado; recusada, vale mais DIAS_RECUSA dias; erro
 *   passageiro ou limite, a recusa fica como estava e a métrica é testada de novo na rodada seguinte.
 */
import fs from "node:fs";
import path from "node:path";
import { tokenEnv } from "./publicar.mjs";
import { GRAPH, CODIGOS_LIMITE, CODIGOS_TOKEN, contaAtiva, criarRegistro, PASTA_CHAMADAS } from "./meta.mjs";

const AGENDA = process.env.AGENDA_ARQUIVO ?? "instagram/agenda.json";
const SAIDA = process.env.METRICAS_ARQUIVO ?? "instagram/metricas.json";
const PERFIS = "instagram/perfil";
const MAX_POSTS = 50;
const DIAS_HISTORICO = 400;

// Coleta completa (card CUwDCcZm, 10/12/2026): só nestas contas. A leopontesrp fica como estava.
export const CONTAS_COMPLETAS = new Set(["pontes_brain", "GiraHub"]);
// Trava contra laço sem fim na paginação: 40 páginas de 50 = 2.000 posts.
const MAX_PAGINAS = 40;
// Insights só dos posts com até 14 dias; os mais velhos mantêm o número guardado (card hLMaEM8a).
export const DIAS_INSIGHTS = 14;
// No máximo 2 coletas por dia (dia de São Paulo), contando as manuais (card hLMaEM8a).
export const COLETAS_POR_DIA = 2;
// Métrica recusada pela API: não é pedida de novo por 30 dias.
export const DIAS_RECUSA = 30;
// Abaixo disto de seguidores a API não informa seguidores por dia, demografia nem online_followers.
export const SEGUIDORES_MINIMOS = 100;
// Teto de chamadas por conta numa rodada; passou dele, os insights que faltam ficam com o guardado.
export const TETO_CHAMADAS = 150;
// Uso da cota informado pela API (cabeçalho x-app-usage ou x-business-use-case-usage), em %.
const USO_MAXIMO = 80;
// Teto do acumulado diário: 1.100 dias dão comparação ano a ano (contrato ZXAO3Mqv).
const DIAS_DIARIO_HISTORICO = 1100;
// Versão do formato do metricas.json (contrato ZXAO3Mqv). 2 = campos da coleta completa.
export const ESQUEMA = 2;

// Registro das chamadas da rodada (scripts/meta.mjs). main() cria; sem ele (testes de coletar),
// as chamadas vão direto ao fetch.
let registro = null;
export function usarRegistro(r) {
  registro = r;
}

/** Medição da conta da vez: chamadas, uso informado pela API e se o limite foi atingido. */
export const medicao = { chamadas: 0, usoPct: null, limite: false };
function zerarMedicao() {
  Object.assign(medicao, { chamadas: 0, usoPct: null, limite: false });
}

/** Maior % de uso nos cabeçalhos de cota da API (só os números; o resto é ignorado). */
export function usoDaCota(headers) {
  let maior = null;
  for (const nome of ["x-app-usage", "x-business-use-case-usage"]) {
    let valor;
    try {
      valor = JSON.parse(headers?.get?.(nome) ?? "null");
    } catch {
      continue;
    }
    const blocos = Array.isArray(valor) ? valor : valor && typeof valor === "object" ? (nome === "x-app-usage" ? [valor] : Object.values(valor).flat()) : [];
    for (const b of blocos) {
      for (const k of ["call_count", "total_cputime", "total_time"]) {
        if (typeof b?.[k] === "number" && Number.isFinite(b[k])) maior = Math.max(maior ?? 0, b[k]);
      }
    }
  }
  return maior;
}

const METRICAS = {
  FEED: "views,reach,saved,shares,total_interactions",
  REELS: "views,reach,saved,shares,total_interactions,ig_reels_avg_watch_time",
  STORY: "views,reach,replies,shares,total_interactions",
};

async function api(rota, params, token) {
  const url = new URL(GRAPH + rota);
  url.search = new URLSearchParams({ ...params, access_token: token }).toString();
  let resposta;
  try {
    const opts = { signal: AbortSignal.timeout(30_000) };
    resposta = await (registro ? registro.fetch(url, opts) : fetch(url, opts));
  } catch (error) {
    // Parada do registro (pausada, desconectada, limite) não saiu para a rede: não conta.
    if (!error.semChamada) medicao.chamadas++;
    if (error.limite) medicao.limite = true;
    throw error;
  }
  medicao.chamadas++;
  const uso = usoDaCota(resposta.headers);
  if (uso != null) medicao.usoPct = Math.max(medicao.usoPct ?? 0, uso);
  const json = await resposta.json().catch(() => ({}));
  if (!resposta.ok || json.error) {
    const codigo = json.error?.code ?? null;
    const limite = CODIGOS_LIMITE.has(codigo) || resposta.status === 429;
    if (limite) medicao.limite = true;
    throw Object.assign(new Error(json.error?.message ?? `HTTP ${resposta.status}`), { codigo, limite });
  }
  return json;
}

/** Ainda dá para gastar chamadas com o que pode esperar (posts antigos)? */
function temCota() {
  return !medicao.limite && medicao.chamadas < TETO_CHAMADAS && (medicao.usoPct ?? 0) < USO_MAXIMO;
}

/**
 * Erro que vale tentar de novo na próxima coleta: limite de chamadas, rede, resposta sem código
 * (HTTP 5xx) ou os códigos 1 e 2 da Graph API (erro desconhecido, serviço fora do ar). Recusa da
 * métrica ("Not enough users", código 100) não passa na próxima coleta e não conta.
 */
export function erroPassageiro(error) {
  if (!error || CODIGOS_TOKEN.has(error.codigo)) return false;
  return Boolean(error.limite) || error.codigo == null || error.codigo === 1 || error.codigo === 2;
}

/** Token recusado (código 190 da Graph API, sessão expirada ou token inválido)? */
export function erroDeToken(error) {
  return CODIGOS_TOKEN.has(error?.codigo) || /access token|oauth|session has expired/i.test(error?.message ?? "");
}

/**
 * A API recusou uma métrica (e não a chamada inteira)? Só isso abre os pedidos um a um. Erro
 * passageiro, limite, token e parada do registro não abrem: seriam chamadas jogadas fora.
 */
export function recusaDeMetrica(error) {
  if (!error || error.semChamada || error.limite || CODIGOS_TOKEN.has(error.codigo)) return false;
  return error.codigo === 100 || /metric|not support/i.test(error.message ?? "");
}

/** Converte a resposta de /insights em {metrica: valor}. */
function valores(json) {
  const out = {};
  for (const m of json.data ?? []) out[m.name] = m.total_value?.value ?? m.values?.[0]?.value ?? null;
  return out;
}

// Números extras, que nem todo tipo de post ou versão da API aceita: pedidos à parte, um a um,
// para que a recusa de um não apague os outros.
const EXTRAS = {
  FEED: ["follows", "profile_visits", "likes", "comments"],
  // reposts ficou de fora: a API de insights de mídia recusa (testado em 30/10/2026).
  // reels_skip_rate: taxa de reels pulados, estimada pela Meta (métrica ainda "em desenvolvimento").
  // follows e profile_visits ficam de fora: a API não aceita essas métricas para Reels
  // (doc/limites-da-api.md, recusa vista em 10/12 e 20/12/2026; card cbGcY703).
  REELS: ["likes", "comments", "ig_reels_video_view_total_time", "reels_skip_rate"],
  STORY: ["follows", "profile_visits", "navigation"],
};
/** Entrada de limitesApi lida do metricas.json com tipo e métrica em texto (o arquivo pode ter sido editado à mão). */
const recusaLegivel = (l) => typeof l?.tipo === "string" && l.tipo !== "" && typeof l.metrica === "string" && l.metrica !== "";
const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/;
/** A métrica ainda é pedida para esse tipo de mídia? (tipo vem do metricas.json: só chaves próprias). */
const pedeExtra = (tipo, metrica) => Object.hasOwn(EXTRAS, tipo) && EXTRAS[tipo].includes(metrica);
const recusadas = new Set();
export const avisos = [];

/** Quebra (ex.: seguidores × não seguidores) de uma métrica, quando a API aceita. */
function quebra(json) {
  const out = {};
  for (const m of json.data ?? []) {
    for (const r of m.total_value?.breakdowns?.[0]?.results ?? []) out[`${m.name}:${r.dimension_values?.join("/")}`] = r.value;
  }
  return out;
}

/**
 * Insights de um post ou story. `ctx` (coleta completa) traz as listas da conta: métricas já
 * recusadas, recusas vencidas a testar e onde anotar uma recusa nova. Sem ctx, é a coleta de antes.
 */
async function insightsMidia(m, token, ctx) {
  const tipo = m.media_product_type === "REELS" ? "REELS" : m.media_product_type === "STORY" ? "STORY" : "FEED";
  const jaRecusadas = ctx?.recusadas ?? recusadas;
  // Recusa vencida (card cbGcY703): a métrica é testada sozinha, uma vez por rodada, antes de voltar
  // ao pedido agrupado. O reteste custa uma chamada, e não a cascata de uma a uma.
  const retestadas = {};
  const testadasAqui = new Set();
  for (const metrica of EXTRAS[tipo]) {
    if (!ctx?.vencidas.delete(`${tipo}:${metrica}`)) continue;
    testadasAqui.add(metrica);
    try {
      Object.assign(retestadas, valores(await api(`/${m.id}/insights`, { metric: metrica }, token)));
    } catch (error) {
      // Fica fora desta rodada. Recusada de novo: vale mais DIAS_RECUSA dias. Outro erro: a recusa
      // antiga fica como estava e a métrica é testada de novo na próxima rodada.
      jaRecusadas.add(`${tipo}:${metrica}`);
      if (medicao.limite) return { erroInsights: error.message, limite: true };
      if (recusaDeMetrica(error)) {
        avisos.push(`${tipo}:${metrica} recusada: ${error.message}`);
        ctx.recusa({ metrica, tipo, mensagem: error.message });
      }
    }
  }
  // A testada sozinha não vai de novo no pedido agrupado desta mídia.
  const extras = EXTRAS[tipo].filter((x) => !jaRecusadas.has(`${tipo}:${x}`) && !testadasAqui.has(x));
  let insights;
  try {
    // Uma chamada só, no caso comum; se a API recusar alguma métrica, cai para uma a uma.
    insights = valores(await api(`/${m.id}/insights`, { metric: [METRICAS[tipo], ...extras].join(",") }, token));
  } catch (error) {
    // Erro que não é recusa de métrica (passageiro, limite, token): pedir uma a uma só gastaria
    // chamadas. Fica o número guardado, com o motivo.
    if (!extras.length || !recusaDeMetrica(error)) return { erroInsights: error.message, limite: Boolean(error.limite) };
    try {
      insights = valores(await api(`/${m.id}/insights`, { metric: METRICAS[tipo] }, token));
    } catch (error) {
      return { erroInsights: error.message, limite: Boolean(error.limite) };
    }
    for (const metrica of extras) {
      try {
        Object.assign(insights, valores(await api(`/${m.id}/insights`, { metric: metrica }, token)));
      } catch (error) {
        // Limite de chamadas (ou qualquer erro que não seja recusa) não é recusa da métrica: para
        // aqui, sem anotar.
        if (medicao.limite || !recusaDeMetrica(error)) break;
        jaRecusadas.add(`${tipo}:${metrica}`);
        avisos.push(`${tipo}:${metrica} recusada: ${error.message}`);
        ctx?.recusa({ metrica, tipo, mensagem: error.message });
      }
    }
  }
  Object.assign(insights, retestadas);
  // Seguidores × não seguidores por post: a API recusa follow_type na mídia; só há o da conta.
  return { insights };
}

function resumoMidia(m) {
  return {
    id: m.id,
    tipo: m.media_type,
    produto: m.media_product_type,
    quando: m.timestamp,
    link: m.permalink,
    legenda: (m.caption ?? "").slice(0, 160),
    curtidas: m.like_count ?? null,
    comentarios: m.comments_count ?? null,
    itens: m.children?.data?.length ?? null,
    // Cada imagem ou vídeo do carrossel (links temporários, renovados a cada coleta).
    ...(m.children?.data?.some((c) => c.media_url)
      ? { filhos: m.children.data.map((c) => (c.media_type === "VIDEO" ? { video: c.media_url, capa: c.thumbnail_url ?? null } : { img: c.media_url })) }
      : {}),
    // Link temporário (expira em dias): o painel copia a imagem para ele na sincronização.
    imagem: m.thumbnail_url ?? (m.media_type === "VIDEO" ? null : m.media_url) ?? null,
  };
}

/**
 * Linha do tempo dos números de um post: o Instagram só dá o valor de agora, então cada coleta
 * acrescenta um ponto. Um por coleta nas primeiras 48 h (quando o post mais cresce), depois um
 * ponto por dia, até 60 dias.
 */
function serie(anterior = [], item) {
  if (!item.insights && item.curtidas == null) return anterior;
  const agora = Date.now();
  const ponto = {
    t: new Date(agora).toISOString().slice(0, 16) + "Z",
    views: item.insights?.views ?? null,
    reach: item.insights?.reach ?? null,
    curtidas: item.curtidas,
    comentarios: item.comentarios,
    saved: item.insights?.saved ?? null,
    shares: item.insights?.shares ?? null,
    total_interactions: item.insights?.total_interactions ?? null,
    follows: item.insights?.follows ?? null,
    profile_visits: item.insights?.profile_visits ?? null,
  };
  const idade = (t) => new Date(t) - new Date(item.quando);
  const pontos = [...anterior.filter((p) => p.t !== ponto.t), ponto]
    .filter((p) => agora - new Date(p.t) < 60 * 86400_000);
  // Depois de 48 h de vida do post, fica só o último ponto de cada dia.
  const porDia = new Map();
  const saida = [];
  for (const p of pontos) {
    if (idade(p.t) < 48 * 3600_000) saida.push(p);
    else porDia.set(p.t.slice(0, 10), p);
  }
  return [...saida, ...porDia.values()].sort((a, b) => a.t.localeCompare(b.t));
}

/** Resumo da conta nos últimos `dias` dias; com `antes` = dias, o período imediatamente anterior. */
async function resumoConta(userId, token, dias, antes = 0) {
  const until = Math.floor(Date.now() / 1000) - antes * 86400;
  const since = until - dias * 86400;
  return valores(
    await api(`/${userId}/insights`, {
      metric: "reach,views,accounts_engaged,total_interactions,likes,comments,saves,shares,follows_and_unfollows,profile_links_taps",
      period: "day",
      metric_type: "total_value",
      since: String(since),
      until: String(until),
    }, token),
  );
}

const lista = (x) => (Array.isArray(x) ? x : []);
const diaSP = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d);

/**
 * Lista as mídias da conta. Na coleta completa, segue o cursor `after` até a última página.
 * Se uma página do meio falhar, para ali e devolve `incompleta: true` (o chamador mantém os posts
 * que já conhecia e não vieram). Sem `completa`, lê só a primeira página.
 */
export async function listarMidia(conta, token, completa) {
  const campos = "id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count,media_url,thumbnail_url";
  const pagina = (fields, after) => api("/me/media", { fields, limit: String(MAX_POSTS), ...(after ? { after } : {}) }, token);
  // Pede as mídias de cada carrossel; se a API recusar o campo aninhado, segue só com os ids.
  let fields = campos + ",children{id,media_type,media_url,thumbnail_url}";
  let json = await pagina(fields).catch((error) => {
    if (erroDeToken(error)) throw error;
    console.log(`${conta}: mídias do carrossel recusadas (${error.message})`);
    fields = campos + ",children{id}";
    return pagina(fields);
  });
  // Uma página só (coleta curta ou de antes): há mais posts depois dela se a API mandar `next`.
  if (!completa) return { midia: lista(json?.data), paginas: 1, incompleta: Boolean(json?.paging?.next) };
  const vistos = new Set();
  const midia = [];
  const juntar = (dados) => {
    for (const m of lista(dados)) {
      if (!m || typeof m.id !== "string" || vistos.has(m.id)) continue;
      vistos.add(m.id);
      midia.push(m);
    }
  };
  juntar(json?.data);
  let paginas = 1;
  let incompleta = false;
  while (json?.paging?.next && typeof json.paging.cursors?.after === "string" && json.paging.cursors.after) {
    if (paginas >= MAX_PAGINAS) {
      incompleta = true;
      break;
    }
    try {
      json = await pagina(fields, json.paging.cursors.after);
    } catch (error) {
      if (erroDeToken(error)) throw error;
      console.log(`${conta}: parei na página ${paginas + 1} dos posts (${error.message})`);
      incompleta = true;
      break;
    }
    paginas++;
    juntar(json?.data);
  }
  return { midia, paginas, incompleta };
}

/**
 * Junta séries diárias [{dia, valor}]: o novo vence no mesmo dia (a API revisa os últimos dias),
 * mas um null novo não apaga um número guardado. Sem dia repetido, em ordem.
 */
export function juntarDiario(antigo, novo, max = DIAS_DIARIO_HISTORICO) {
  const porDia = new Map();
  for (const x of [...lista(antigo), ...lista(novo)]) {
    if (!x || typeof x.dia !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(x.dia)) continue;
    const valor = typeof x.valor === "number" && Number.isFinite(x.valor) ? x.valor : null;
    if (valor == null && porDia.get(x.dia)?.valor != null) continue;
    porDia.set(x.dia, { dia: x.dia, valor });
  }
  return [...porDia.values()].sort((a, b) => a.dia.localeCompare(b.dia)).slice(-max);
}

/** Horário online dos seguidores: o último dia com valores ({"0": n, …, "23": n}). */
export function online(json) {
  for (const v of [...lista(json?.data?.[0]?.values)].reverse()) {
    const valor = v?.value;
    if (!valor || typeof valor !== "object" || Array.isArray(valor)) continue;
    const porHora = {};
    for (const [h, n] of Object.entries(valor)) if (/^([01]?\d|2[0-3])$/.test(h) && typeof n === "number") porHora[String(Number(h))] = n;
    if (Object.keys(porHora).length) return { dia: typeof v.end_time === "string" ? v.end_time.slice(0, 10) : null, porHora };
  }
  return { erro: "a API não devolveu valores" };
}


/** Post com até DIAS_INSIGHTS dias (os únicos que leem insights e ganham ponto na série). */
export function postRecente(timestamp, agora = Date.now()) {
  const t = new Date(timestamp).getTime();
  return Number.isFinite(t) && agora - t < DIAS_INSIGHTS * 86400_000;
}

/** Série guardada de um post que não lê insights nesta rodada: sem ponto novo, só o corte de 60 dias. */
const serieGuardada = (antes) => lista(antes?.serie).filter((p) => Date.now() - new Date(p?.t) < 60 * 86400_000);

/**
 * Coleta de uma conta. `diaria` (a primeira coleta do dia da conta) pagina todos os posts e lê
 * a série diária, o público, o período anterior e online_followers; sem ela, esses ficam com o
 * que já estava guardado.
 *
 * Na diária, uma leitura que falha não apaga o número guardado: fica o da última leitura boa.
 * Se a falha foi passageira (erroPassageiro), `estado.refazerDiaria` fica true e a próxima
 * coleta do dia faz a diária de novo, em vez de copiar o que está guardado.
 */
async function coletar(conta, token, anterior, { diaria = true, estado = {} } = {}) {
  zerarMedicao();
  const inicio = Date.now();
  const completa = CONTAS_COMPLETAS.has(conta);
  const r = { coletadoEm: new Date().toISOString() };
  const hojeSP = diaSP();
  const corteRecusa = diaSP(new Date(Date.now() - DIAS_RECUSA * 86400_000));
  // Coleta completa: recusas da conta nesta rodada; as de mídia dos últimos DIAS_RECUSA dias não
  // são pedidas de novo (o pedido agrupado sai de primeira).
  const limites = new Map();
  // Métricas da conta pedidas nesta rodada: a recusa antiga de uma que não foi pedida continua valendo.
  const pedidas = new Set();
  // Recusa de mídia com campo estranho (tipo ou métrica que não é texto, data que não é AAAA-MM-DD) não
  // vale: a métrica volta ao pedido agrupado e a entrada sai. Antes, "abc" ficava em vigor para sempre.
  const recusasMidia = lista(anterior?.limitesApi).filter((l) => recusaLegivel(l) && l.tipo !== "CONTA" && typeof l.data === "string" && DATA_ISO.test(l.data));
  const emVigor = new Set(recusasMidia.filter((l) => l.data >= corteRecusa).map((l) => `${l.tipo}:${l.metrica}`));
  const ctx = completa
    ? {
        recusadas: emVigor,
        // Recusas vencidas de métricas que ainda são pedidas: cada uma é testada sozinha (insightsMidia).
        vencidas: new Set(
          recusasMidia
            .filter((l) => l.data < corteRecusa && pedeExtra(l.tipo, l.metrica))
            .map((l) => `${l.tipo}:${l.metrica}`)
            .filter((chave) => !emVigor.has(chave)),
        ),
        // Limite de chamadas não é recusa da métrica: depois dele, nenhum erro vira "a API não permite".
        recusa: (l) => {
          if (!medicao.limite) limites.set(`${l.tipo}:${l.metrica}`, l);
        },
      }
    : null;
  const perfil = await api("/me", { fields: "user_id,username,name,account_type,biography,website,profile_picture_url,followers_count,follows_count,media_count" }, token);
  // O link da foto do perfil expira em poucos dias: guarda uma cópia no repositório (uma vez por
  // dia; não é chamada à API, é o arquivo da imagem).
  const { profile_picture_url: foto, ...resto } = perfil;
  r.perfil = resto;
  if (foto && (diaria || !anterior?.perfil?.foto)) {
    try {
      const resposta = await fetch(foto, { signal: AbortSignal.timeout(30_000) });
      if (resposta.ok) {
        fs.mkdirSync(PERFIS, { recursive: true });
        fs.writeFileSync(`${PERFIS}/${conta}.jpg`, Buffer.from(await resposta.arrayBuffer()));
        r.perfil.foto = `perfil/${conta}.jpg`;
      }
    } catch (error) {
      console.log(`${conta}: não baixei a foto do perfil (${error.message})`);
    }
  }
  if (!r.perfil.foto && typeof anterior?.perfil?.foto === "string") r.perfil.foto = anterior.perfil.foto;

  // Abaixo de SEGUIDORES_MINIMOS a API devolve vazio para seguidores por dia, demografia e
  // online_followers (doc/limites-da-api.md): não pede.
  const seguidores = perfil.followers_count;
  const poucos = !(typeof seguidores === "number" && seguidores >= SEGUIDORES_MINIMOS);
  const naoPedido = `não pedido: a API só informa com ${SEGUIDORES_MINIMOS} seguidores ou mais (a conta tem ${seguidores ?? "?"})`;
  // Leitura da diária que falhou: a próxima coleta refaz a diária se a falha foi passageira, e o
  // valor guardado (se era bom) fica no lugar do erro.
  const bom = (x) => x != null && typeof x === "object" && !x.erro;
  const falhaDiaria = (oQue, error, guardado) => {
    if (erroPassageiro(error)) estado.refazerDiaria = true;
    const fica = bom(guardado);
    console.log(`${conta}: ${oQue} falhou (${error.message})${fica ? "; fica o valor guardado" : ""}`);
    return fica ? guardado : null;
  };

  const { midia, paginas, incompleta } = await listarMidia(conta, token, completa && diaria);
  r.posts = [];
  let insightsLidos = 0;
  if (completa) {
    const antesPorId = new Map([...lista(anterior?.postsAnteriores), ...lista(anterior?.posts)].filter((p) => p && typeof p.id === "string").map((p) => [p.id, p]));
    for (const m of midia) {
      const item = resumoMidia(m);
      item.quando = m.timestamp;
      const antes = antesPorId.get(m.id);
      const recente = postRecente(m.timestamp);
      if (recente && temCota()) {
        const lido = await insightsMidia(m, token, ctx);
        insightsLidos++;
        // Leitura barrada pelo limite não conta como leitura.
        if (!lido.limite) item.insightsEm = new Date().toISOString();
        else if (antes?.insightsEm) item.insightsEm = antes.insightsEm;
        if (lido.insights) item.insights = lido.insights;
        else {
          // Falhou agora: fica o número da última leitura boa, com o motivo da falha.
          if (antes?.insights) item.insights = antes.insights;
          item.erroInsights = lido.erroInsights;
        }
      } else {
        // Post com mais de DIAS_INSIGHTS dias (ou rodada no teto): fica o que já estava guardado.
        if (antes?.insights) item.insights = antes.insights;
        if (antes?.erroInsights) item.erroInsights = antes.erroInsights;
        if (antes?.insightsEm) item.insightsEm = antes.insightsEm;
        if (!item.insights && !item.erroInsights) {
          item.erroInsights = recente
            ? "insights não lidos nesta rodada: teto de chamadas; ficam para a próxima"
            : `sem insights guardados: a coleta só lê posts com até ${DIAS_INSIGHTS} dias`;
        }
      }
      // A série serve para comparar posts na mesma idade: só ganha ponto enquanto os insights são lidos.
      item.serie = recente ? serie(lista(antes?.serie), item) : serieGuardada(antes);
      r.posts.push(item);
    }
    // Página do meio que falhou (ou a coleta curta, que só lê a primeira): mantém os posts já
    // conhecidos que ficaram depois do ponto da parada (mais velhos que o último listado). Um
    // conhecido mais novo que isso não veio porque foi apagado, e não volta.
    const quandoMs = (p) => {
      const t = Date.parse(String(p?.quando ?? "").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
      return Number.isNaN(t) ? -Infinity : t;
    };
    if (incompleta) {
      const vieram = new Set(r.posts.map((p) => p.id));
      const corte = r.posts.length ? Math.min(...r.posts.map(quandoMs)) : Infinity;
      for (const p of [...lista(anterior?.posts), ...lista(anterior?.postsAnteriores)]) {
        if (p?.id && !vieram.has(p.id) && quandoMs(p) < corte) {
          vieram.add(p.id);
          r.posts.push(p);
        }
      }
    }
    // Do mais novo para o mais velho, como a API devolve (garante a ordem quando há conhecidos).
    r.posts.sort((x, y) => quandoMs(y) - quandoMs(x));
    // `posts` fica com os 50 mais recentes, como sempre (o painel manda todos na resposta do
    // /api/dados). Os demais vão para `postsAnteriores`, sem links temporários e sem série.
    const anteriores = r.posts.splice(MAX_POSTS);
    r.postsAnteriores = anteriores.map(({ imagem, filhos, serie: _serie, ...resto }) => resto);
  } else for (const m of midia) {
    const item = resumoMidia(m);
    item.quando = m.timestamp;
    // Coleta de antes (leopontesrp): também só lê insights dos posts com até DIAS_INSIGHTS dias.
    const antes = anterior?.posts?.find((p) => p.id === m.id);
    const recente = postRecente(m.timestamp);
    if (recente) Object.assign(item, await insightsMidia(m, token));
    else if (antes?.insights) item.insights = antes.insights;
    item.serie = recente ? serie(antes?.serie, item) : serieGuardada(antes);
    r.posts.push(item);
  }

  try {
    const { data: stories = [] } = await api("/me/stories", { fields: "id,media_type,media_product_type,permalink,timestamp,media_url,thumbnail_url" }, token);
    r.stories = [];
    for (const s of stories) r.stories.push({ ...resumoMidia({ ...s, media_product_type: "STORY" }), ...(await insightsMidia({ ...s, media_product_type: "STORY" }, token, ctx)) });
  } catch (error) {
    r.stories = [];
    r.erroStories = error.message;
  }
  // Stories somem da API em 24 h: guarda os que já vimos para não perder os números.
  const vistos = new Map((anterior?.storiesRecentes ?? []).map((s) => [s.id, s]));
  for (const s of r.stories) vistos.set(s.id, s);
  r.storiesRecentes = [...vistos.values()]
    .filter((s) => Date.now() - new Date(s.quando) < 30 * 86400_000)
    .sort((a, b) => b.quando.localeCompare(a.quando));

  // Série diária da conta (o Instagram guarda até 30 dias por consulta): uma vez por dia.
  if (diaria) {
    r.diario = {};
    for (const metrica of ["reach", "follower_count"]) {
      if (metrica === "follower_count" && poucos) {
        r.diario[metrica] = { erro: naoPedido };
        continue;
      }
      pedidas.add(`CONTA:${metrica}`);
      try {
        const until = Math.floor(Date.now() / 1000);
        const json = await api(`/${perfil.user_id}/insights`, { metric: metrica, period: "day", since: String(until - 29 * 86400), until: String(until) }, token);
        r.diario[metrica] = (json.data?.[0]?.values ?? []).map((v) => ({ dia: v.end_time?.slice(0, 10), valor: v.value }));
      } catch (error) {
        r.diario[metrica] = falhaDiaria(`diário ${metrica}`, error, anterior?.diario?.[metrica]) ?? { erro: error.message };
        ctx?.recusa({ metrica, tipo: "CONTA", mensagem: error.message });
      }
    }
  } else {
    r.diario = anterior?.diario && typeof anterior.diario === "object" ? anterior.diario : {};
  }
  if (completa) {
    // Acumulado: os dias fora da janela da API ficam; um erro da API não apaga nada.
    r.diarioHistorico = {};
    for (const metrica of ["reach", "follower_count"]) {
      r.diarioHistorico[metrica] = juntarDiario(anterior?.diarioHistorico?.[metrica], r.diario[metrica]);
    }
  }

  // Público da conta: seguidores × não seguidores nos últimos 7 dias e perfil demográfico (uma vez por dia).
  if (diaria) {
    r.publico = {};
    pedidas.add("CONTA:reach,views por follow_type");
    try {
      const until = Math.floor(Date.now() / 1000);
      r.publico.porSeguidor = quebra(await api(`/${perfil.user_id}/insights`, {
        metric: "reach,views", period: "day", metric_type: "total_value", breakdown: "follow_type",
        since: String(until - 7 * 86400), until: String(until),
      }, token));
    } catch (error) {
      const guardado = falhaDiaria("seguidores × não seguidores", error, anterior?.publico?.porSeguidor);
      if (guardado) r.publico.porSeguidor = guardado;
      else r.publico.erroPorSeguidor = error.message;
      ctx?.recusa({ metrica: "reach,views por follow_type", tipo: "CONTA", mensagem: error.message });
    }
    for (const [nome, metrica] of [["seguidores", "follower_demographics"], ["engajados", "engaged_audience_demographics"]]) {
      if (poucos) {
        r.publico[nome] = { erro: naoPedido };
        continue;
      }
      pedidas.add(`CONTA:${metrica}`);
      r.publico[nome] = {};
      for (const corte of ["age", "gender", "city", "country"]) {
        try {
          r.publico[nome][corte] = quebra(await api(`/${perfil.user_id}/insights`, {
            metric: metrica, period: "lifetime", metric_type: "total_value", breakdown: corte,
            ...(nome === "engajados" ? { timeframe: "this_month" } : {}),
          }, token));
        } catch (error) {
          r.publico[nome] = falhaDiaria(`público ${metrica}`, error, anterior?.publico?.[nome]) ?? { ...r.publico[nome], erro: error.message };
          ctx?.recusa({ metrica, tipo: "CONTA", mensagem: error.message });
          break;
        }
      }
    }
  } else {
    r.publico = anterior?.publico && typeof anterior.publico === "object" ? anterior.publico : {};
  }

  r.resumo = {};
  for (const dias of [7, 28]) {
    try {
      r.resumo[`${dias}d`] = await resumoConta(perfil.user_id, token, dias);
    } catch (error) {
      r.resumo[`${dias}d`] = { erro: error.message };
    }
  }

  if (completa) {
    // Período imediatamente anterior (dias 8 a 14 e 29 a 56), com as mesmas métricas: uma vez por dia.
    if (diaria || !anterior?.resumoAnterior) {
      r.resumoAnterior = {};
      for (const dias of [7, 28]) {
        pedidas.add(`CONTA:resumo ${dias}d anterior`);
        try {
          r.resumoAnterior[`${dias}d`] = await resumoConta(perfil.user_id, token, dias, dias);
        } catch (error) {
          r.resumoAnterior[`${dias}d`] = falhaDiaria(`resumo ${dias}d anterior`, error, anterior?.resumoAnterior?.[`${dias}d`]) ?? { erro: error.message };
          ctx.recusa({ metrica: `resumo ${dias}d anterior`, tipo: "CONTA", mensagem: error.message });
        }
      }
    } else {
      r.resumoAnterior = anterior.resumoAnterior;
    }
    // Um resumo por dia (o da última rodada do dia). Dia com erro mantém o que já havia.
    const ok = (x) => x && typeof x === "object" && !x.erro;
    const resumos = lista(anterior?.resumoHistorico).filter((h) => h && typeof h.data === "string");
    const deHoje = resumos.find((h) => h.data === hojeSP);
    const novo = { data: hojeSP };
    for (const janela of ["7d", "28d"]) {
      const v = ok(r.resumo[janela]) ? r.resumo[janela] : ok(deHoje?.[janela]) ? deHoje[janela] : null;
      if (v) novo[janela] = v;
    }
    r.resumoHistorico = [...resumos.filter((h) => h.data !== hojeSP), ...(novo["7d"] || novo["28d"] ? [novo] : [])]
      .sort((a, b) => a.data.localeCompare(b.data))
      .slice(-DIAS_HISTORICO);

    // Horário online dos seguidores (a API devolve vazio em conta com menos de 100): uma vez por dia.
    if (!diaria && anterior?.online_followers && typeof anterior.online_followers === "object") {
      r.online_followers = anterior.online_followers;
    } else if (poucos) {
      r.online_followers = { erro: naoPedido };
    } else {
      pedidas.add("CONTA:online_followers");
      try {
        const until = Math.floor(Date.now() / 1000);
        r.online_followers = online(await api(`/${perfil.user_id}/insights`, { metric: "online_followers", period: "lifetime", since: String(until - 2 * 86400), until: String(until) }, token));
      } catch (error) {
        r.online_followers = falhaDiaria("online_followers", error, anterior?.online_followers) ?? { erro: error.message };
        if (!r.online_followers.erro) ctx.recusa({ metrica: "online_followers", tipo: "CONTA", mensagem: error.message });
      }
      if (r.online_followers.erro) ctx.recusa({ metrica: "online_followers", tipo: "CONTA", mensagem: r.online_followers.erro });
    }
  }

  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const historico = (anterior?.historico ?? []).filter((h) => h.data !== hoje);
  historico.push({ data: hoje, seguidores: perfil.followers_count ?? null, seguindo: perfil.follows_count ?? null, posts: perfil.media_count ?? null });
  r.historico = historico.slice(-DIAS_HISTORICO);

  if (completa) {
    // O que a API recusou: as recusas desta rodada, as de mídia dos últimos DIAS_RECUSA dias (que
    // por isso não foram pedidas de novo), as vencidas que não puderam ser testadas (nenhuma mídia
    // do tipo na rodada, ou erro passageiro no teste) e as da conta que não foram pedidas nesta rodada.
    const desde = new Map(lista(anterior?.limitesApi).filter(recusaLegivel).map((l) => [`${l.tipo}:${l.metrica}`, l]));
    for (const l of lista(anterior?.limitesApi)) {
      const chave = `${l?.tipo}:${l?.metrica}`;
      if (limites.has(chave) || !recusaLegivel(l)) continue;
      // Com o limite atingido, o que não deu para testar de novo fica como estava.
      const manter = medicao.limite
        || (l.tipo !== "CONTA" && (ctx.recusadas.has(chave) || ctx.vencidas.has(chave)))
        || (l.tipo === "CONTA" && !pedidas.has(chave));
      if (manter) limites.set(chave, l);
    }
    r.limitesApi = [...limites.entries()].map(([chave, l]) => ({
      metrica: l.metrica,
      tipo: l.tipo,
      mensagem: String(l.mensagem ?? "").slice(0, 300),
      desde: desde.get(chave)?.desde ?? l.desde ?? hojeSP,
      data: l.data ?? hojeSP,
    }));
    r.coleta = { chamadas: medicao.chamadas, duracaoMs: Date.now() - inicio, paginas, insightsLidos, usoApiPct: medicao.usoPct, limiteAtingido: medicao.limite, diaria };
  }
  return r;
}

/**
 * Uma rodada de coleta para todas as contas da agenda.
 * - Conta pausada (agenda.json, "status" diferente de "ativa"): fica com o que havia, sem chamada.
 * - Conta desconectada (token recusado com 190 e ainda o mesmo token): idem.
 * - Passou de COLETAS_POR_DIA rodadas no dia (São Paulo): não faz nada, nem grava.
 * Devolve { pulou, coletas, chamadas } (para os testes e o log).
 */
export async function main({ arquivoAgenda = AGENDA, arquivoSaida = SAIDA, pasta = PASTA_CHAMADAS, agora = new Date() } = {}) {
  const agenda = JSON.parse(fs.readFileSync(arquivoAgenda, "utf8"));
  const anterior = fs.existsSync(arquivoSaida) ? JSON.parse(fs.readFileSync(arquivoSaida, "utf8")) : { contas: {} };
  const hoje = diaSP(agora);
  const antes = anterior.coletas && typeof anterior.coletas === "object" ? anterior.coletas : {};
  const vezes = antes.dia === hoje && Number.isInteger(antes.vezes) && antes.vezes > 0 ? antes.vezes : 0;
  if (vezes >= COLETAS_POR_DIA) {
    console.log(`métricas: já foram ${vezes} coletas hoje (${hoje}); o máximo é ${COLETAS_POR_DIA} por dia. Nenhuma chamada à API, nada gravado.`);
    return { pulou: true, coletas: antes, chamadas: 0 };
  }
  // Dia da última coleta diária de cada conta: a primeira coleta boa do dia é a diária.
  const diarias = {};
  for (const [conta, dia] of Object.entries(antes.diaria && typeof antes.diaria === "object" ? antes.diaria : {})) {
    if (typeof dia === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dia)) diarias[conta] = dia;
  }
  const coletas = { dia: hoje, vezes: vezes + 1, diaria: diarias };
  const saida = { geradoEm: new Date().toISOString(), esquema: ESQUEMA, coletas, contas: {} };
  const reg = criarRegistro({ script: "metricas", agenda, pasta });
  usarRegistro(reg);
  const modos = {};
  try {
    for (const conta of Object.keys(agenda.contas ?? {})) {
      const ant = anterior.contas?.[conta];
      const token = process.env[tokenEnv(conta)];
      const verificadoEm = new Date().toISOString();
      zerarMedicao();
      const inicio = Date.now();
      if (!contaAtiva(agenda, conta)) {
        // Pausada: nenhuma chamada. Fica o que havia, com a conexão marcada como pausada.
        const erro = "conta pausada em agenda.json: nenhuma chamada à API até ela voltar a \"ativa\"";
        saida.contas[conta] = { ...ant, conexao: { ok: false, tipo: "pausada", erro, verificadoEm: typeof ant?.conexao?.verificadoEm === "string" ? ant.conexao.verificadoEm : verificadoEm } };
        modos[conta] = "pausada";
        console.log(`${conta}: pausada, sem chamada à API`);
        continue;
      }
      if (!token) {
        const erro = `sem o segredo ${tokenEnv(conta)}`;
        saida.contas[conta] = { ...ant, erro, conexao: { ok: false, tipo: "token", erro, verificadoEm } };
        modos[conta] = "sem token";
        continue;
      }
      reg.usar(conta, token);
      const marca = reg.desconexao(conta, token);
      if (marca) {
        const erro = `desconectada desde ${marca.desde} (código ${marca.codigo}: ${marca.erro}); sem chamada até chegar um token novo`;
        saida.contas[conta] = { ...ant, erro, conexao: { ok: false, tipo: "token", erro, verificadoEm: String(marca.desde ?? verificadoEm) } };
        modos[conta] = "desconectada";
        console.log(`${conta}: ${erro}`);
        continue;
      }
      const diaria = diarias[conta] !== hoje;
      modos[conta] = diaria ? "diaria" : "curta";
      const estado = {};
      try {
        const c = await coletar(conta, token, ant, { diaria, estado });
        // Um 190 no meio da coleta (o /me passou, um pedido depois não): a conta caiu nesta rodada.
        const caiu = reg.desconexao(conta, token);
        if (caiu) throw Object.assign(new Error(`token recusado no meio da coleta (código ${caiu.codigo}: ${caiu.erro})`), { codigo: caiu.codigo });
        saida.contas[conta] = c;
        // Diária com falha passageira (limite, rede, 5xx): a próxima coleta do dia faz a diária de novo.
        if (diaria && !estado.refazerDiaria) diarias[conta] = hoje;
        if (diaria && estado.refazerDiaria) {
          modos[conta] = "diaria incompleta";
          console.log(`${conta}: a diária teve falha passageira; a próxima coleta do dia faz a diária de novo`);
        }
        c.conexao = { ok: true, verificadoEm, usuario: c.perfil.username ?? null };
        const comInsights = c.posts.filter((p) => p.insights).length;
        console.log(`${conta}: coleta ${modos[conta]}, @${c.perfil.username}, ${c.perfil.followers_count} seguidores, ${c.posts.length} posts (${comInsights} com insights), ${c.stories.length} stories no ar`);
        if (c.postsAnteriores) console.log(`${conta}: mais ${c.postsAnteriores.length} posts anteriores (${c.postsAnteriores.filter((p) => p.insights).length} com insights)`);
        const erro = c.posts.find((p) => p.erroInsights && postRecente(p.quando))?.erroInsights;
        if (erro) console.log(`${conta}: insights de post recente recusados (${erro})`);
        for (const [k, v] of Object.entries(c.resumo)) console.log(`${conta} ${k}: ${JSON.stringify(v)}`);
        if (c.publico?.erroPorSeguidor) console.log(`${conta}: seguidores × não seguidores recusado (${c.publico.erroPorSeguidor})`);
        if (c.publico?.seguidores?.erro) console.log(`${conta}: demografia (${c.publico.seguidores.erro})`);
        for (const [k, v] of Object.entries(c.diario ?? {})) console.log(`${conta} diário ${k}: ${Array.isArray(v) ? v.length + " dias" : v?.erro}`);
        if (c.erroStories) console.log(`${conta}: stories recusados (${c.erroStories})`);
        if (c.coleta) {
          console.log(`${conta}: ${c.coleta.paginas} páginas de posts, ${c.posts.length + c.postsAnteriores.length} posts (o perfil diz ${c.perfil.media_count ?? "?"}), ${c.coleta.insightsLidos} leituras de insights (posts com até ${DIAS_INSIGHTS} dias)`);
          console.log(`${conta}: online_followers ${c.online_followers?.erro ? "(" + c.online_followers.erro + ")" : Object.keys(c.online_followers?.porHora ?? {}).length + " horas"}`);
          for (const l of c.limitesApi ?? []) console.log(`${conta}: a API não permite ${l.tipo}:${l.metrica} (${l.mensagem})`);
          console.log(`${conta}: diarioHistorico ${c.diarioHistorico?.reach?.length ?? 0} dias de alcance, resumoHistorico ${c.resumoHistorico?.length ?? 0} dias, ${Buffer.byteLength(JSON.stringify(c))} bytes`);
        }
      } catch (error) {
        const tipo = erroDeToken(error) ? "token" : "api";
        saida.contas[conta] = { ...ant, erro: error.message, conexao: { ok: false, tipo, erro: error.message, verificadoEm } };
        console.log(`${conta}: falhou (${error.message})`);
      }
      // Medição da rodada (todas as contas): chamadas à API, tempo e uso da cota informado pela API.
      console.log(`${conta}: ${medicao.chamadas} chamadas em ${((Date.now() - inicio) / 1000).toFixed(1)} s, uso da cota ${medicao.usoPct ?? "não informado"}${medicao.limite ? ", LIMITE ATINGIDO" : ""}`);
    }
  } finally {
    usarRegistro(null);
  }
  for (const aviso of new Set(avisos)) console.log(aviso);
  fs.writeFileSync(arquivoSaida, JSON.stringify(saida, null, 1) + "\n");
  console.log(`metricas.json: ${fs.statSync(arquivoSaida).size} bytes (coleta ${coletas.vezes} de ${COLETAS_POR_DIA} hoje)`);
  reg.anotar("vez", coletas.vezes);
  reg.anotar("modos", modos);
  for (const linha of reg.linhas()) console.log(linha);
  reg.gravar();
  return { pulou: false, coletas, chamadas: reg.chamadas() };
}

export { coletar };

// Roda só como script; importado (testes), não coleta nada.
if (path.resolve(process.argv[1] ?? "") === path.resolve(new URL(import.meta.url).pathname)) {
  await main();
}
