# O que a API do Instagram não entrega

Lista das métricas que a coleta pede e a API do Instagram (Instagram API com login do Instagram,
Graph v23.0) recusa ou devolve vazia, para @pontes_brain e @girahuboficial. A coleta não quebra em
nenhum desses casos: o motivo fica em `limitesApi` de cada conta no `metricas.json` (veja
[metricas.md](metricas.md)), e esta página é o registro de quando cada caso foi testado.

Testes de 10/12/2026: execução real do workflow **Métricas** na branch `feat/metricas-historico`
(sem gravar), às 12:40 UTC. Nessa data, o pontes_brain tinha 74 seguidores e o GiraHub, 45.

| Métrica | Tipo de mídia ou parte | O que a API respondeu | Data do teste |
| --- | --- | --- | --- |
| `follows` | Reels (`REELS`) | Recusa: "The Media Insights API does not support the follows metric for this media product type." Vista de novo em 20/12/2026; com a correção do card cbGcY703, a coleta não pede mais essa métrica para Reels | 10/12/2026 e 20/12/2026 |
| `profile_visits` | Reels (`REELS`) | Recusa: "The Media Insights API does not support the profile_visits metric for this media product type." Vista de novo em 20/12/2026; com a correção do card cbGcY703, a coleta não pede mais essa métrica para Reels | 10/12/2026 e 20/12/2026 |
| `online_followers` | Conta | Sem erro, mas sem nenhum valor nas duas contas. A [referência de insights da conta](https://developers.facebook.com/docs/instagram-platform/api-reference/instagram-user/insights) diz que `follower_count` e `online_followers` não existem para contas com menos de 100 seguidores, e o [guia de insights](https://developers.facebook.com/docs/instagram-platform/insights) diz que dado indisponível volta vazio, não como 0 (páginas lidas em 10/12/2026). No JSON, aparece como `online_followers: { erro: "a API não devolveu valores" }`. | 10/12/2026 |
| `follower_count` por dia | Conta (série diária) | Sem erro, mas com a lista vazia nas duas contas (é o mesmo limite dos 100 seguidores). O `historico` do próprio script cobre seguidores por dia. | 10/12/2026 |
| `follower_demographics` e `engaged_audience_demographics` | Conta (idade, gênero, cidade, país) | Sem erro, mas com os cortes vazios nas duas contas (mesmo limite; visto no `metricas.json` da coleta de produção das 09:27 UTC) | 10/12/2026 |
| `follows_and_unfollows` | Conta (resumo de 7 e 28 dias) | A métrica não aparece na resposta das duas contas | 10/12/2026 |
| Lista de posts (`/me/media`) | Conta | A API listou 106 posts do GiraHub, e o perfil informa `media_count` 144. A última página veio sem link para a próxima e sem erro. A causa não está confirmada. | 10/12/2026 |
| Uso da cota | Cabeçalhos `x-app-usage` e `x-business-use-case-usage` | Não vieram em nenhuma resposta; a coleta controla a cota pelo próprio teto de chamadas. Desde 20/12/2026 todo script grava esses cabeçalhos, quando vierem, em `instagram/chamadas/` ([chamadas.md](chamadas.md)) | 10/12/2026 |
| `reposts` | Mídia (o tipo não foi registrado) | Recusa (a mensagem não foi guardada na época) | 30/10/2026 |
| Quebra `follow_type` | Post e Reels | Recusa; só existe na conta (`publico.porSeguidor`) | antes de 10/12/2026 (sem data registrada) |

## Medição da rodada de teste (10/12/2026)

| Conta | Chamadas | Tempo | Páginas de posts | Leituras de insights |
| --- | --- | --- | --- | --- |
| pontes_brain | 73 | 25,4 s | 1 (45 posts) | 45 |
| GiraHub | 117 | 44,8 s | 3 (106 posts) | 86 (16 posts antigos ficaram para a rodada seguinte, pelo teto de 40 por rodada) |
| leopontesrp (coleta de antes) | 16 | 8,2 s | 1 | — |

O passo "Coletar métricas" levou 1 min 18 s, contra um `timeout-minutes` de 10. O limite da API é de
200 chamadas por hora por conta, e a rodada de produção das 12:33 UTC caiu na mesma hora que este
teste. A coleta para os posts antigos em 150 chamadas, quando a API responde com o código de limite
(4, 17, 32, 613 ou 80002, ou HTTP 429) ou quando o uso informado passa de 80%.

## Como refazer o teste

1. No GitHub, rode o workflow **Métricas** (`workflow_dispatch`) na branch do PR. O passo "Gravar
   as métricas" só grava na `main`.
2. Leia no log do passo "Coletar métricas" as linhas "a API não permite …" e a contagem de chamadas
   de cada conta. O log não mostra token nem resposta crua da API.
3. Atualize esta tabela com a data do teste.
