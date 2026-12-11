# Métricas

`scripts/metricas.mjs`, chamado pelo workflow **Métricas** (`.github/workflows/metricas.yml`)
no minuto 7 de cada hora e pelo botão **Checar agora** do painel. Grava
`instagram/metricas.json` e a foto de cada perfil em `instagram/perfil/<conta>.jpg`.

O Instagram só devolve o valor de agora. Toda a parte de "como esse número evoluiu" vem das
coletas anteriores que o próprio script guarda no arquivo.

## O que coleta por conta

| Parte | Origem na API | Frequência |
| --- | --- | --- |
| Perfil: seguidores, seguindo, posts, bio, tipo de conta | `GET /me` | toda hora |
| Foto do perfil | `profile_picture_url`, baixada para o repositório porque o link expira | toda hora |
| Últimos 50 posts com curtidas e comentários | `GET /me/media` | toda hora |
| Posts do 51º em diante (`postsAnteriores`, só pontes_brain e GiraHub) | `GET /me/media`, paginado pelo cursor `after` até a última página | toda hora |
| Itens de cada carrossel (`filhos`) | campo `children{…}`, com recuo para só os ids se a API recusar | toda hora |
| Insights de post: views, alcance, salvos, compartilhamentos, interações (reel também tempo médio assistido) | `GET /{media}/insights` | toda hora até 30 dias de vida. Mais velhos: na leopontesrp, até 90 dias e uma vez por dia às 03:00; no pontes_brain e no GiraHub, todos os posts, em rodízio (no máximo 40 por rodada, cada um no máximo a cada 20 h) |
| Stories no ar e os insights deles | `GET /me/stories` | toda hora; guardados por 30 dias em `storiesRecentes`, porque somem da API em 24 h |
| Resumo da conta em 7 e 28 dias | `GET /{user}/insights` `metric_type=total_value` | toda hora |
| Alcance e seguidores por dia (30 dias) | `GET /{user}/insights period=day` | toda hora |
| Seguidores × não seguidores, demografia | `breakdown=follow_type`, `follower_demographics`, `engaged_audience_demographics` | toda hora |
| Histórico diário de seguidores e posts | um ponto por dia, guardado 400 dias | toda hora (sobrescreve o ponto do dia) |
| `diarioHistorico`: alcance e seguidores por dia, acumulados (até 1.100 dias) | o mesmo `diario`, juntado ao que já estava guardado | toda hora |
| `resumoAnterior`: o período imediatamente anterior ao de 7 e 28 dias | `GET /{user}/insights` com `since`/`until` recuados | toda hora |
| `resumoHistorico`: o resumo de 7 e 28 dias de cada dia (400 dias) | o próprio `resumo` | toda hora (sobrescreve o dia) |
| `online_followers`: seguidores online por hora | `GET /{user}/insights metric=online_followers period=lifetime` | toda hora |
| `limitesApi` e `coleta`: o que a API recusou e a medição da rodada | resultado da própria coleta | toda hora |
| Conexão (`conexao`) | resultado da própria coleta | toda hora |

## Formato de `metricas.json`

```jsonc
{
  "geradoEm": "2026-10-28T20:07:31.000Z",
  "contas": {
    "pontes_brain": {
      "coletadoEm": "…",
      "conexao": { "ok": true, "verificadoEm": "…", "usuario": "pontes_brain" },
      "perfil": { "username": "pontes_brain", "followers_count": 55, "media_count": 12, "foto": "perfil/pontes_brain.jpg" },
      "posts": [
        {
          "id": "1789…", "tipo": "CAROUSEL_ALBUM", "produto": "FEED", "quando": "…", "link": "https://www.instagram.com/p/…",
          "legenda": "primeiros 160 caracteres", "curtidas": 6, "comentarios": 0, "itens": 6,
          "filhos": [{ "img": "https://…cdninstagram.com/…" }],
          "insights": { "views": 43, "reach": 26, "saved": 0, "shares": 2, "total_interactions": 6 },
          "serie": [{ "t": "2026-10-28T16:07Z", "views": 12, "reach": 9, "…": "…" }]
        }
      ],
      "stories": [], "storiesRecentes": [],
      "resumo": { "7d": { "reach": 136, "…": "…" }, "28d": {} },
      "diario": { "reach": [{ "dia": "2026-10-27", "valor": 40 }], "follower_count": [] },
      "publico": { "porSeguidor": {}, "seguidores": {}, "engajados": {} },
      "historico": [{ "data": "2026-10-28", "seguidores": 55, "seguindo": 80, "posts": 12 }]
    }
  }
}
```

- `serie` de cada post: um ponto por coleta nas primeiras 48 h de vida, depois um por dia, até 60
  dias. É dela que sai a comparação "na mesma idade" do painel.
- Quando uma parte é recusada (falta de permissão, conta nova sem dados), ela fica com `erro` e o
  resto do arquivo sai normal.

## Campos da coleta completa (`esquema: 2`, desde 10/12/2026)

Só em `pontes_brain` e `GiraHub`; a `leopontesrp` continua com a coleta de antes. Todo campo que já
existia mantém o nome, o tipo e o significado. O contrato completo (tipos, unidades, regras de
acúmulo, teto de tamanho) está em [metricas-contrato.md](metricas-contrato.md), com um exemplo
inteiro em [metricas-exemplo-v2.json](metricas-exemplo-v2.json); o teste
`scripts/test/contrato-metricas.test.mjs` cobra tudo isso. Exemplo curto com dados fictícios:

```jsonc
{
  "geradoEm": "2026-12-10T12:41:00.000Z",
  "esquema": 2,
  "contas": {
    "GiraHub": {
      "posts": [{ "id": "1790…", "quando": "…", "insights": { "reach": 30 }, "insightsEm": "2026-12-10T12:40:31.000Z", "serie": [] }],
      "postsAnteriores": [
        { "id": "1780…", "tipo": "IMAGE", "produto": "FEED", "quando": "2026-08-02T14:00:00+0000", "link": "https://www.instagram.com/p/…",
          "legenda": "primeiros 160 caracteres", "curtidas": 12, "comentarios": 1, "itens": null,
          "insights": { "views": 210, "reach": 95, "saved": 2, "shares": 1, "total_interactions": 15 }, "insightsEm": "2026-12-10T12:40:40.000Z" },
        { "id": "1779…", "…": "…", "erroInsights": "insights ainda não lidos: a rodada chegou ao teto de chamadas; ficam para a próxima" }
      ],
      "diarioHistorico": { "reach": [{ "dia": "2026-11-12", "valor": 13 }, { "dia": "2026-12-10", "valor": 9 }], "follower_count": [] },
      "resumoAnterior": { "7d": { "reach": 31, "views": 160, "…": "…" }, "28d": { "erro": "mensagem da API" } },
      "resumoHistorico": [{ "data": "2026-12-10", "7d": { "reach": 28, "…": "…" }, "28d": { "reach": 145, "…": "…" } }],
      "online_followers": { "erro": "a API não devolveu valores" },
      "limitesApi": [
        { "metrica": "follows", "tipo": "REELS", "mensagem": "The Media Insights API does not support the follows metric for this media product type.", "desde": "2026-12-10", "data": "2026-12-10" }
      ],
      "coleta": { "chamadas": 117, "duracaoMs": 44800, "paginas": 3, "insightsLidos": 86, "usoApiPct": null, "limiteAtingido": false }
    }
  }
}
```

- `posts` continua com os 50 mais recentes (o painel manda todos na resposta do `/api/dados`). Do 51º
  em diante, os posts vão para `postsAnteriores`, na mesma ordem (do mais novo para o mais velho),
  sem `imagem`, `filhos` e `serie`. Post apagado no Instagram sai das duas listas.
- `insightsEm` é a última tentativa de ler os insights. Se ela falhou, o post fica com o último
  `insights` bom e com `erroInsights`. Um post que ainda não foi lido fica só com `erroInsights`
  ("insights ainda não lidos…") até a rodada seguinte.
- A `serie` de um post com mais de 90 dias não ganha pontos novos: só perde os que têm mais de 60
  dias.
- `diarioHistorico` junta o `diario` de cada rodada ao que já estava guardado. O dia é o rótulo da
  API, e a coleta nova vence, porque a API revisa os últimos dias. Um `null` novo não apaga um número
  e um erro da API não apaga nada.
- `resumoAnterior` cobre os dias 8 a 14 (`7d`) e 29 a 56 (`28d`) antes da coleta, com as mesmas
  métricas do `resumo`, ou `{ erro }`.
- `resumoHistorico` guarda um resumo por dia (o da última rodada). Uma janela com erro não entra e
  não apaga o valor bom do mesmo dia.
- `online_followers` é `{ dia, porHora: { "0": n, …, "23": n } }` ou `{ erro }`.
- `limitesApi` lista o que a API recusou, sem repetir (tipo, métrica): `desde` é a primeira data (em
  São Paulo) em que a recusa apareceu e `data`, a última. Uma métrica de mídia recusada só volta a
  ser pedida no dia seguinte. Quando a rodada bate no limite de chamadas, nenhum erro vira recusa e
  as recusas anteriores ficam como estavam; um post cuja leitura foi barrada pelo limite não ganha
  `insightsEm` e segue na frente da fila. Detalhes e datas dos testes em
  [limites-da-api.md](limites-da-api.md).
- `coleta` mede a rodada: chamadas, duração, páginas de posts, leituras de insights, uso da cota
  informado pela API (`null` quando ela não informa) e se o limite foi atingido. A coleta para os
  posts antigos com 150 chamadas na conta, quando a API responde com o código de limite ou quando o
  uso informado passa de 80%.
- Crescimento estimado do arquivo (medido nos dados de 10/12/2026): cerca de 660 bytes por post em
  `postsAnteriores` (uns 3 posts por dia saem dos 50 nas duas contas, cerca de 720 KB por ano, sem
  teto), cerca de 425 bytes por dia em `resumoHistorico` por conta (teto de 400 dias) e cerca de 44
  bytes por ponto em `diarioHistorico` (teto de 1.100 dias).

## Conexão

`conexao` é a luz verde ou vermelha ao lado de cada conta no painel.

| Valor | Significado |
| --- | --- |
| `{ ok: true }` | A coleta terminou com o token aceito |
| `{ ok: false, tipo: "token" }` | Token recusado (código 190 ou 102, sessão expirada) ou segredo ausente. Os posts desta conta não vão sair |
| `{ ok: false, tipo: "api" }` | A API falhou por outro motivo (instabilidade, limite). O token pode estar bom |

## Comparação "acima ou abaixo da média"

Calculada no navegador (`src/lib/model.ts`), não no script:

1. Para cada post, pega os **5 posts anteriores da mesma conta**.
2. Compara views, alcance e interações com a média desses 5 **na mesma idade** (horas desde a
   publicação), usando a `serie` de cada um.
3. Diferença de **+15% ou mais** é alta (▲), **−15% ou menos** é queda (▼), o resto é na média.
   Diferença absoluta menor que 2 conta como na média, para não piscar seta em número pequeno.
4. Sem anteriores suficientes, o post fica como "Sem comparação ainda".

Stories são comparados só com stories.

## Limites da API

- Contas com menos de 100 seguidores não recebem demografia nem algumas séries diárias. O
  histórico próprio do script cobre seguidores e posts.
- Posts feitos antes de a conta virar profissional não têm insights.
- Os links de imagem do Instagram (`*.cdninstagram.com`) expiram em dias. Por isso a coleta os
  renova a cada hora.
