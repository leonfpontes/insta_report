/**
 * Chamadas à API da Meta (graph.instagram.com) num lugar só, para os quatro scripts que falam com
 * ela (metricas, publicar, renovar-token e conversas). Card hLMaEM8a, 20/12/2026: a Meta vinha
 * derrubando o acesso das contas, e a suspeita é chamada demais.
 *
 * O que este módulo garante, para toda chamada feita por `registro.fetch`:
 * - Conta. Cada chamada é contada por conta, por rota (os ids viram ":id") e por código de erro,
 *   com os números dos cabeçalhos X-App-Usage e X-Business-Use-Case-Usage (null quando a API não
 *   manda). `registro.gravar()` acrescenta a rodada em instagram/chamadas/<script>.json.
 * - Status. Só conta com "status": "ativa" em agenda.json recebe chamada. Conta pausada, ou token
 *   sem conta registrada, para antes do fetch (fecha por padrão).
 * - Erro 190 (ou 102). O token foi recusado: a conta fica desconectada, gravada com a impressão do
 *   token (sha256 truncado, que não deixa voltar ao token). Enquanto o token for o mesmo, nenhum
 *   script chama a API por ela, nem nesta rodada nem nas próximas. Token novo = impressão nova =
 *   uma tentativa; se der certo, a marca sai.
 * - Limite de chamadas (códigos 4, 17, 32, 613, 80002 ou HTTP 429). A conta para até o fim da
 *   rodada; no código 4 (limite do app inteiro), param todas.
 * - Gravação a cada chamada. O relatório é regravado depois de cada chamada, então um processo
 *   morto no meio (tempo do workflow esgotado) deixa gravadas as chamadas e a marca de desconexão.
 * - Relatório ilegível (JSON quebrado, marcas de conflito do git): nenhuma chamada sai, porque a
 *   marca de desconexão dele não pode ser lida. O script para com o nome do arquivo.
 *
 * Cada script grava só o próprio arquivo (um escritor por arquivo, porque cada workflow tem o seu
 * grupo de concorrência), mas lê a marca de desconexão de todos.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const GRAPH = "https://graph.instagram.com/v23.0";
export const PASTA_CHAMADAS = process.env.CHAMADAS_PASTA ?? "instagram/chamadas";
/** Rodadas guardadas no relatório: 60 dias, e no máximo isto de rodadas por arquivo. */
export const DIAS_RODADAS = 60;
export const MAX_RODADAS = 1500;
/**
 * Códigos de limite de chamadas da Graph API. O 4 é do app inteiro (vale para todas as contas); o
 * 80002 é o limite de uso da conta do Instagram (X-Business-Use-Case-Usage).
 */
export const CODIGOS_LIMITE = new Set([4, 17, 32, 613, 80002]);
/** Token recusado: 190 (token inválido, vencido ou revogado) e 102 (sessão inválida). */
export const CODIGOS_TOKEN = new Set([190, 102]);
const ESQUEMA = 1;

/** Impressão do token: muda quando o token muda, sem dar para voltar ao token. */
export function impressao(token) {
  return "sha256:" + crypto.createHash("sha256").update(String(token ?? "")).digest("hex").slice(0, 12);
}

/** Conta ativa em agenda.json? Qualquer outro valor (ou nenhum) conta como pausada. */
export function contaAtiva(agenda, conta) {
  return agenda?.contas?.[conta]?.status === "ativa";
}

const numero = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const CAMPOS_USO = ["call_count", "total_cputime", "total_time", "estimated_time_to_regain_access"];
function soNumeros(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const out = {};
  for (const k of CAMPOS_USO) if (numero(o[k]) != null) out[k] = o[k];
  if (typeof o.type === "string") out.type = o.type.slice(0, 40);
  return Object.keys(out).length ? out : null;
}
function json(texto) {
  try {
    return JSON.parse(texto ?? "null");
  } catch {
    return null;
  }
}

/**
 * Números dos cabeçalhos de uso. O X-Business-Use-Case-Usage vem por id de conta; o id fica de
 * fora (o relatório é público) e sobra a lista de blocos {type, call_count, …}.
 */
export function lerUso(headers) {
  const app = soNumeros(json(headers?.get?.("x-app-usage")));
  const bruto = json(headers?.get?.("x-business-use-case-usage"));
  const blocos = bruto && typeof bruto === "object" ? (Array.isArray(bruto) ? bruto : Object.values(bruto).flat()) : [];
  const buc = blocos.map(soNumeros).filter(Boolean);
  let maxPct = null;
  for (const b of [app, ...buc]) {
    for (const k of ["call_count", "total_cputime", "total_time"]) if (numero(b?.[k]) != null) maxPct = Math.max(maxPct ?? 0, b[k]);
  }
  return { app, buc: buc.length ? buc : null, maxPct };
}

const PALAVRAS = new Set([
  "me", "media", "insights", "stories", "comments", "replies", "conversations", "messages", "children",
  "media_publish", "content_publishing_limit", "refresh_access_token",
]);
/** Rota sem versão e sem ids ("/:id/insights"), para o relatório não guardar ids. */
export function rotaDe(endereco) {
  const partes = new URL(endereco).pathname.split("/").filter(Boolean).filter((p) => !/^v\d+(\.\d+)?$/.test(p));
  return "/" + partes.map((p) => (PALAVRAS.has(p) ? p : ":id")).join("/");
}

function tokenDe(url, opts) {
  const naUrl = url.searchParams.get("access_token");
  if (naUrl) return naUrl;
  const corpo = opts?.body;
  if (corpo instanceof URLSearchParams) return corpo.get("access_token");
  if (typeof corpo === "string") return new URLSearchParams(corpo).get("access_token");
  return null;
}

/** Tira do texto de erro qualquer coisa com cara de token antes de gravar num arquivo público. */
export function semSegredo(texto) {
  return String(texto ?? "").replace(/[A-Za-z0-9_\-|.]{40,}/g, "[…]").slice(0, 300);
}

/** Relatório de um script. Só a falta do arquivo vale como vazio; um arquivo ilegível para tudo. */
function lerArquivo(arquivo) {
  let d;
  try {
    d = JSON.parse(fs.readFileSync(arquivo, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return { esquema: ESQUEMA, desconectadas: {}, rodadas: [] };
    throw new Error(`${arquivo} não pôde ser lido (${error.message}); nenhuma chamada à API até ele ser corrigido, porque a marca de desconexão dele ficaria de fora`);
  }
  if (!d || typeof d !== "object" || Array.isArray(d)) throw new Error(`${arquivo} não é um relatório de chamadas; nenhuma chamada à API até ele ser corrigido`);
  return {
    esquema: ESQUEMA,
    desconectadas: d.desconectadas && typeof d.desconectadas === "object" && !Array.isArray(d.desconectadas) ? d.desconectadas : {},
    rodadas: Array.isArray(d.rodadas) ? d.rodadas : [],
  };
}

/**
 * Registro de uma rodada de um script.
 * - `script`: nome do arquivo do relatório (metricas, publicar, renovar-token, conversas).
 * - `agenda`: agenda.json já lido (status das contas).
 * - `pasta`: onde ficam os relatórios do repositório (todos são lidos para a marca de desconexão).
 * - `arquivo`: o relatório deste script (padrão: <pasta>/<script>.json). As conversas gravam fora
 *   do repositório e passam o caminho aqui.
 * - `gravarACada`: regrava o relatório depois de cada chamada (padrão). As conversas desligam,
 *   porque conferem o caminho antes de gravar.
 */
export function criarRegistro({ script, agenda, pasta = PASTA_CHAMADAS, arquivo, agora = () => new Date(), gravarACada = true } = {}) {
  if (!script) throw new Error("criarRegistro: falta o nome do script");
  const meu = path.resolve(arquivo ?? path.join(pasta, `${script}.json`));
  const proprio = lerArquivo(meu);
  const outros = [];
  let nomes = [];
  try {
    nomes = fs.readdirSync(pasta);
  } catch (error) {
    // Pasta que não existe: só vale o arquivo deste script.
    if (error?.code !== "ENOENT") throw error;
  }
  for (const nome of nomes) {
    const caminho = path.resolve(pasta, nome);
    if (nome.endsWith(".json") && caminho !== meu) outros.push(lerArquivo(caminho).desconectadas);
  }
  const inicio = agora().toISOString();
  const porConta = new Map();
  const tokens = new Map();
  const bloqueios = new Map();
  let bloqueioGeral = null;
  let mudouEstado = false;
  const extra = {};

  const daConta = (conta) => {
    if (!porConta.has(conta)) porConta.set(conta, { chamadas: 0, rotas: {}, erros: {}, xAppUsage: null, xBusinessUseCaseUsage: null, usoMaxPct: null });
    return porConta.get(conta);
  };

  /** Marca de desconexão que vale para este token (de qualquer script), ou null. */
  function desconexao(conta, token) {
    const imp = impressao(token);
    for (const d of [proprio.desconectadas, ...outros]) {
      const m = d?.[conta];
      if (m && typeof m === "object" && m.token === imp) return m;
    }
    return null;
  }

  function desconectar(conta, token, codigo, mensagem) {
    proprio.desconectadas[conta] = { desde: agora().toISOString(), codigo, erro: semSegredo(mensagem), token: impressao(token) };
    mudouEstado = true;
  }

  /** O fetch de toda chamada à API da Meta. Erro com `semChamada: true` = nada saiu para a rede. */
  async function chamar(endereco, opts = {}) {
    const url = new URL(endereco);
    const token = tokenDe(url, opts);
    const conta = tokens.get(token);
    const parar = (texto, extras = {}) => {
      throw Object.assign(new Error(texto), { semChamada: true, codigo: null, limite: false, ...extras });
    };
    if (conta === undefined) parar("chamada recusada: token sem conta registrada (registro.usar)");
    if (agenda && !contaAtiva(agenda, conta)) parar(`${conta}: conta pausada, sem chamada à API`);
    const marca = desconexao(conta, token);
    if (marca) parar(`${conta}: desconectada desde ${marca.desde} (código ${marca.codigo}); sem chamada até chegar um token novo`, { codigo: marca.codigo });
    const bloqueio = bloqueioGeral ?? bloqueios.get(conta);
    if (bloqueio) parar(`${conta}: limite de chamadas atingido nesta rodada (código ${bloqueio}); sem mais chamadas`, { codigo: bloqueio, limite: true });

    const c = daConta(conta);
    c.chamadas++;
    const rota = `${String(opts.method ?? "GET").toUpperCase()} ${rotaDe(url)}`;
    c.rotas[rota] = (c.rotas[rota] ?? 0) + 1;
    let resposta;
    try {
      resposta = await globalThis.fetch(url, opts);
    } catch (error) {
      c.erros.rede = (c.erros.rede ?? 0) + 1;
      if (gravarACada) gravar();
      throw error;
    }
    const uso = lerUso(resposta.headers);
    if (uso.app) c.xAppUsage = uso.app;
    if (uso.buc) c.xBusinessUseCaseUsage = uso.buc;
    if (uso.maxPct != null) c.usoMaxPct = Math.max(c.usoMaxPct ?? 0, uso.maxPct);
    const corpo = await resposta.clone().json().catch(() => null);
    const erro = corpo?.error;
    if (!resposta.ok || erro) {
      const codigo = typeof erro?.code === "number" ? erro.code : null;
      const chave = codigo != null ? String(codigo) : `HTTP ${resposta.status}`;
      c.erros[chave] = (c.erros[chave] ?? 0) + 1;
      if (CODIGOS_TOKEN.has(codigo)) desconectar(conta, token, codigo, erro?.message ?? `HTTP ${resposta.status}`);
      else if (codigo === 4) bloqueioGeral = 4;
      else if (CODIGOS_LIMITE.has(codigo) || resposta.status === 429) bloqueios.set(conta, codigo ?? 429);
    } else if (proprio.desconectadas[conta]) {
      // Chamada aceita com um token que não é o da marca: token novo, a conta voltou.
      delete proprio.desconectadas[conta];
      mudouEstado = true;
    }
    if (gravarACada) gravar();
    return resposta;
  }

  function resumo() {
    const contas = Object.fromEntries([...porConta.entries()].sort(([a], [b]) => a.localeCompare(b)));
    const chamadas = [...porConta.values()].reduce((s, c) => s + c.chamadas, 0);
    return { script, inicio, fim: agora().toISOString(), chamadas, ...extra, contas };
  }

  /**
   * Grava a rodada no relatório deste script, se ela fez alguma chamada ou mudou a marca de
   * desconexão. Pode ser chamada várias vezes: a rodada entra uma vez só, com os números de agora.
   * Devolve o resumo gravado, ou null se não gravou nada.
   */
  function gravar() {
    const r = resumo();
    if (!r.chamadas && !mudouEstado) return null;
    const corte = agora().getTime() - DIAS_RODADAS * 86400_000;
    const rodadas = [...proprio.rodadas, ...(r.chamadas ? [r] : [])]
      .filter((x) => x && Date.parse(x.inicio) >= corte)
      .slice(-MAX_RODADAS);
    fs.mkdirSync(path.dirname(meu), { recursive: true });
    fs.writeFileSync(meu, JSON.stringify({ esquema: ESQUEMA, desconectadas: proprio.desconectadas, rodadas }, null, 1) + "\n");
    return r;
  }

  return {
    arquivo: meu,
    /** Diz de que conta é o token. Sem isto, a chamada não sai. */
    usar(conta, token) {
      if (token) tokens.set(token, conta);
    },
    desconexao,
    fetch: chamar,
    /** Bloqueio desta rodada (limite) ou null. */
    bloqueio: (conta) => bloqueioGeral ?? bloqueios.get(conta) ?? null,
    /** Campo extra da rodada (ex.: o modo da coleta). */
    anotar(chave, valor) {
      extra[chave] = valor;
    },
    chamadas: (conta) => (conta ? porConta.get(conta)?.chamadas ?? 0 : [...porConta.values()].reduce((s, c) => s + c.chamadas, 0)),
    resumo,
    gravar,
    /** Uma linha por conta para o log do Actions. */
    linhas() {
      return [...porConta.entries()].map(([conta, c]) => {
        const erros = Object.entries(c.erros).map(([k, n]) => `${k}×${n}`).join(", ");
        return `chamadas à API · ${conta}: ${c.chamadas}${erros ? ` (erros: ${erros})` : ""}, uso informado pela Meta: ${c.usoMaxPct ?? "não veio"}`;
      });
    },
  };
}
