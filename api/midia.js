// Mídia de um post para o Instagram baixar (rota /m/<commit>/<arquivo> do vercel.json).
//
// Com o repositório privado, nem o raw do GitHub nem o jsDelivr servem os arquivos: o Instagram
// recebia 404 e o post falhava com "The media could not be fetched from this URI". Esta função lê
// o arquivo pela API do GitHub com o GITHUB_TOKEN da Vercel (Contents: Read) e devolve só ele.
//
// O que fica de fora, de propósito: código, agenda, métricas e pedidos continuam privados. A rota
// só aceita um commit exato (40 caracteres, o GITHUB_SHA da rodada do publicador) e arquivos em
// instagram/midia/ com extensão de imagem ou vídeo. Vídeo acima do limite de resposta da Vercel
// (4,5 MB) devolve 413: o publicador manda vídeos direto ao Instagram (envio retomável), sem URL.
import { REPO } from "./_lib.js";

const SHA = /^[0-9a-f]{40}$/;
const ARQUIVO = /^midia\/(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.(jpe?g|png|mp4|mov)$/i;
const TIPOS = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", mp4: "video/mp4", mov: "video/quicktime" };
const MAXIMO = 4_400_000;

function erro(res, status, texto) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.status(status).end(texto);
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") return erro(res, 405, "Só GET.");
  const sha = String(req.query?.sha ?? "");
  const partes = req.query?.arquivo;
  const arquivo = Array.isArray(partes) ? partes.join("/") : String(partes ?? "");
  if (!SHA.test(sha) || !ARQUIVO.test(arquivo) || arquivo.includes(".."))
    return erro(res, 404, "Arquivo não encontrado.");

  const caminho = `instagram/${arquivo}`.split("/").map(encodeURIComponent).join("/");
  let resposta;
  try {
    resposta = await fetch(`https://api.github.com/repos/${REPO}/contents/${caminho}?ref=${sha}`, {
      headers: {
        Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
        Accept: "application/vnd.github.raw",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "insta_report",
      },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    console.error(`midia ${arquivo}: ${e.message}`);
    return erro(res, 502, "Não consegui buscar o arquivo no GitHub.");
  }
  if (resposta.status === 404) return erro(res, 404, "Arquivo não encontrado.");
  if (!resposta.ok) {
    // 401 = GITHUB_TOKEN da Vercel vencido ou sem Contents: Read (doc/operacao.md).
    console.error(`midia ${arquivo}: GitHub ${resposta.status}`);
    return erro(res, 502, `GitHub respondeu ${resposta.status}.`);
  }
  const conteudo = Buffer.from(await resposta.arrayBuffer());
  if (conteudo.length > MAXIMO) return erro(res, 413, "Arquivo grande demais para esta rota.");

  const ext = arquivo.split(".").pop().toLowerCase();
  res.setHeader("Content-Type", TIPOS[ext]);
  res.setHeader("Content-Length", String(conteudo.length));
  // O endereço tem o commit exato, então o conteúdo nunca muda.
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.status(200).end(req.method === "HEAD" ? undefined : conteudo);
}
