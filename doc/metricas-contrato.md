# Contrato do `instagram/metricas.json` (esquema 2)

Regra única: **só acrescentar campos**. Nada do formato de antes some, muda de nome ou muda de tipo.
Quem lê o arquivo hoje (painel em `src/`, `lib/painel.mjs` e `api/`, e os agentes que analisam as
métricas) continua funcionando sem mudar uma linha.

| Arquivo | Para quê |
|---|---|
| `scripts/test/fixtures/metricas-formato-v1.json` | Formato de antes, congelado (coletor em e3120fe, conferido em 6 versões do arquivo de 29/11 a 10/12/2026). |
| `scripts/test/contrato-metricas.mjs` | Verificador: `conferir(doc, {bytes})` devolve a lista de problemas. Também roda sozinho: `node scripts/test/contrato-metricas.mjs [arquivo]` (sai com 1 se houver problema). |
| `scripts/test/contrato-metricas.test.mjs` | Testes do contrato (`npm test`), com falhas plantadas e a saída do coletor contra uma API falsa. |
| `doc/metricas-exemplo-v2.json` | Exemplo com dados fictícios (2 posts no lugar de 50). |

## Formato de antes: o que fica garantido

Notação do arquivo congelado: `contas.*.posts[].curtidas` = campo `curtidas` de cada post de cada
conta; `number|null!` = número ou null, obrigatório. Além dos tipos, o verificador cobra o sentido
que os leitores assumem:

- `posts`: no máximo 50, os mais recentes, do mais novo para o mais velho, sem id repetido.
- `posts[].serie`: `t` no formato `AAAA-MM-DDTHH:MMZ` (UTC), em ordem, sem repetir, só os últimos 60 dias.
- `storiesRecentes`: do mais novo para o mais velho, só os últimos 30 dias.
- `diario.reach` e `diario.follower_count`: a janela da API (até 31 dias), em ordem, sem dia repetido. Continua sendo só a janela atual; o acumulado vai em campo novo.
- `historico`: um item por dia, em ordem, no máximo 400.
- `resumo` tem `7d` e `28d`.
- Objeto com `erro` (ex.: `resumo.7d = {erro}`) não precisa ter os campos de sucesso. Conta nunca coletada (sem `coletadoEm`) só precisa de `conexao`.

## Campos novos

Só nas contas **pontes_brain** e **GiraHub**. A **leopontesrp** não ganha nenhum campo novo (o
verificador acusa se ganhar). Datas `AAAA-MM-DD` sem hora são dias de São Paulo
(`America/Sao_Paulo`), salvo onde está escrito "rótulo da API".

| Campo | Tipo | Unidade | Origem na API (graph.instagram.com v23.0) | Acúmulo, dedup e teto |
|---|---|---|---|---|
| `esquema` (topo do arquivo) | inteiro | versão | — | `2`. Sobe só quando entrar campo novo. |
| `posts[].insightsEm` | texto ISO (UTC) | instante | — | Hora da última **tentativa** de ler os insights. Se ela falhou, o post mantém o último `insights` bom e ganha `erroInsights`. |
| `postsAnteriores` | lista de post | — | `/me/media` paginado pelo cursor `after` | Do 51º post em diante, do mais novo para o mais velho, sem id que esteja em `posts`. Sem `imagem`, `filhos` e `serie` (links temporários e série não valem aqui). Campos: os de `posts` menos esses três, mais `insights`, `erroInsights` e `insightsEm`. Post apagado no Instagram sai. Só existe com `posts` cheio (50). Teto de paginação do coletor: 40 páginas = 2.000 posts. |
| `postsAnteriores[].insights` | objeto métrica → número | contagens; `ig_reels_avg_watch_time` e `ig_reels_video_view_total_time` em ms; `reels_skip_rate` em % | `/{media-id}/insights` | Lido em rodízio (até 40 por rodada, cada post no máximo a cada 20 h). Falha não apaga o último número bom. Post ainda nunca lido fica só com `erroInsights` = "insights ainda não lidos: …". |
| `diarioHistorico.reach` | lista `{dia, valor}` | contas alcançadas no dia | `/{ig-user-id}/insights?metric=reach&period=day` | Acumula a janela de `diario`. Chave = `dia`. O valor novo vence o guardado (a API revisa os últimos 1 a 3 dias, sempre para cima), mas um `null` novo não apaga um número guardado. Erro da API não apaga nada. Em ordem, sem dia repetido, até 1.100 dias. |
| `diarioHistorico.follower_count` | lista `{dia, valor}` | seguidores ganhos no dia | `metric=follower_count&period=day` | Igual ao `reach`. A API devolve vazio para conta com menos de 100 seguidores. |
| `resumoAnterior` | `{"7d": {...}, "28d": {...}}` | iguais às de `resumo` | `/{ig-user-id}/insights`, `metric_type=total_value`, com `since/until` recuados | Período imediatamente anterior (dias 8 a 14 e 29 a 56 antes da coleta). Não acumula: é refeito a cada rodada. Janela que falhou vira `{erro}`. |
| `resumoHistorico` | lista `{data, "7d"?, "28d"?}` | iguais às de `resumo` | a mesma chamada de `resumo` | Um item por dia de São Paulo: o resumo da última rodada do dia. Chave = `data`. Janela com erro não entra e não apaga um valor bom do mesmo dia. Item sem nenhuma janela boa não entra. Em ordem, até 400 dias. |
| `online_followers` | `{dia, porHora: {"0".."23": n}}` ou `{erro}` | seguidores online em cada hora | `metric=online_followers&period=lifetime` | Não acumula: o último dia com valores. Recusa (comum em conta com menos de 100 seguidores) vira `{erro}` com o motivo e entra em `limitesApi`. |
| `limitesApi` | lista `{metrica, tipo, mensagem, desde, data}` | — | mensagens de erro da API | O que a API recusou. `tipo` ∈ `FEED`, `REELS`, `STORY`, `CONTA`. Chave = (`tipo`, `metrica`), sem repetir. `desde` = primeiro dia em que a recusa apareceu; `data` = último. `mensagem` com até 300 caracteres. |
| `coleta` | `{chamadas, duracaoMs, paginas, insightsLidos, usoApiPct, limiteAtingido}` | contagens, ms, % | cabeçalhos `x-app-usage` e `x-business-use-case-usage` | Medição da última rodada da conta. Não acumula. `usoApiPct` é null quando a API não informa. |

⚠️ **Rótulo do dia.** `diario`, `diarioHistorico` e `online_followers.dia` usam a data do
`end_time` da API, não o dia de São Paulo. Na coleta das 06:27 de 10/12 o último ponto de `reach`
veio com `dia = 2026-12-10`: o rótulo marca o **fim** do dia medido. Para cruzar com `historico`
(dia de São Paulo), confira um dia conhecido antes de somar.

⚠️ **Fuso das horas de `online_followers`.** Ainda não confirmado: sai no teste real do coletor
(workflow_dispatch na branch).

⚠️ **Total de posts.** No teste real, o perfil da GiraHub dizia `media_count` 144 e `/me/media`
listou 106. A causa não está confirmada (ver `doc/limites-da-api.md`). Por isso
`posts` + `postsAnteriores` pode ficar abaixo de `perfil.media_count`, e o contrato não cobra a igualdade.

⚠️ **Revisão de valores.** Em 6 versões do arquivo, 5 de 82 valores diários mudaram depois de
gravados, sempre nos últimos 1 a 3 dias e para cima. Por isso o valor novo vence em
`diarioHistorico`.

## Tamanho

**Teto do arquivo: 5.000.000 bytes** (o teste falha acima disso). Hoje: 2.436.646 bytes
(pontes_brain 863 KB, GiraHub 853 KB, leopontesrp 518 KB).

Quanto os campos novos somam por conta, simulando a coleta a cada 3 h com o JSON indentado como o
coletor grava:

| Campo | Bytes por ano, por conta |
|---|---|
| `postsAnteriores` | 0,8 a 1,0 KB por post: pontes_brain (1 post/dia) cerca de 0,32 MB/ano; GiraHub cerca de 0,45 MB/ano a 1,6 post/dia e 0,75 MB/ano a 2,8 posts/dia |
| `diarioHistorico` | cerca de 36 KB/ano (para de crescer em 1.100 dias, cerca de 108 KB) |
| `resumoHistorico` | cerca de 170 KB no 1º ano; para em 400 dias (cerca de 186 KB) |
| `resumoAnterior`, `online_followers`, `limitesApi`, `coleta` | cerca de 2 KB, fixo |

Projeção do arquivo inteiro (a parte de antes fica estável: `posts` tem teto de 50 e a série, de 60 dias):

| Momento | GiraHub a 1,6 post/dia | GiraHub a 2,8 posts/dia |
|---|---|---|
| Hoje | 2,44 MB | 2,44 MB |
| Fim do 1º ano | cerca de 3,6 MB | cerca de 3,9 MB |
| Fim do 2º ano | cerca de 4,4 MB | cerca de 5,0 MB (no teto) |

`postsAnteriores` não tem teto de itens, de propósito: o pedido é guardar todos os posts, e cortar
os mais velhos apagaria justamente o que não se recupera de outro jeito. A trava é o teto do arquivo.
Quando passar de 4 MB, a saída é tirar `postsAnteriores` para um arquivo próprio
(`instagram/metricas-posts.json`). Isso já não é acréscimo: exige um contrato novo.

O painel não é afetado: `lib/painel.mjs` só manda `posts`, `storiesRecentes`, `resumo`, `historico`,
`diario`, `publico` e `conexao`. A resposta de `/api/dados` tem hoje 1,21 MB; o limite da Vercel é
4,5 MB. Se o painel quiser mostrar `postsAnteriores` ou os históricos, deve mandar números agregados,
não as listas inteiras.

## Como conferir

```sh
npm test                                              # contrato + coletor
node scripts/test/contrato-metricas.mjs               # o metricas.json do repositório
node scripts/test/contrato-metricas.mjs outro.json    # qualquer arquivo
```
