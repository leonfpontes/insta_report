# Chamadas à API da Meta

A Meta vinha derrubando o acesso das contas, e a suspeita é chamada demais (card do Trello
hLMaEM8a, 20/12/2026). Desde então, toda chamada a `graph.instagram.com` passa por
`scripts/meta.mjs`, que conta, barra o que não deve sair e grava um relatório.

## As regras

| Regra | Onde |
| --- | --- |
| Só conta com `"status": "ativa"` em `instagram/agenda.json` recebe chamada. `"pausada"`, outro valor ou nenhum = zero chamadas em métricas, publicar, conversas e renovar-token | `contaAtiva()` em `meta.mjs` e em cada script |
| Erro 190 (ou 102): a conta fica **desconectada** com a impressão do token (sha256 truncado). Nenhum script chama a API por ela até o segredo mudar. Token novo = uma tentativa; se der certo, a marca sai | `registro.fetch` em `meta.mjs` |
| Limite (códigos 4, 17, 32, 613, 80002 ou HTTP 429): a conta para até o fim da rodada; no código 4, param todas. O 80002 é o limite da própria conta do Instagram | `CODIGOS_LIMITE` em `meta.mjs` |
| Métricas no máximo 2 vezes por dia (06:17 e 18:17 de Brasília). O botão do painel conta no mesmo limite | `COLETAS_POR_DIA` em `metricas.mjs` |
| Insights só dos posts com até 14 dias; os mais velhos mantêm o valor guardado | `DIAS_INSIGHTS` |
| A primeira coleta do dia é a completa (diário, público, período anterior, `online_followers`, foto); a segunda lê perfil, posts, insights recentes, stories e o resumo de 7 e 28 dias | `coletar(…, { diaria })` |
| Leitura da coleta completa que falha não apaga o número guardado. Se a falha é passageira (limite, rede, HTTP 5xx, códigos 1 e 2), a segunda coleta do dia faz a completa de novo; recusa da métrica (código 100) não refaz | `erroPassageiro()` |
| Conta com menos de 100 seguidores: não pede demografia, `follower_count` por dia nem `online_followers` (a API devolve vazio) | `SEGUIDORES_MINIMOS` |
| Métrica recusada pela API (código 100) fica 30 dias sem ser pedida (recusa com data que não é AAAA-MM-DD, ou tipo ou métrica que não é texto, não vale e sai). Vencida, é testada sozinha (uma chamada, uma vez por rodada) antes de voltar ao pedido agrupado: aceita, volta; recusada, mais 30 dias; erro passageiro, testa de novo na rodada seguinte | `DIAS_RECUSA` e `insightsMidia()` |
| Reels não pedem `follows` nem `profile_visits`: a API recusa as duas para Reels ([limites-da-api.md](limites-da-api.md)). Pedir custava 7 chamadas a mais a cada 30 dias | `EXTRAS` em `metricas.mjs` |
| Publicar só chama a API quando há post vencido de conta ativa. Container de vídeo: 15 consultas em 12 min (antes, 72) | `devidos()` e `esperaDoContainer()` em `publicar.mjs` |
| Pedidos extras agrupados: as métricas de um post saem num pedido só (`metric=a,b,c`); uma a uma só quando a API recusa uma delas | `insightsMidia()` |
| Métricas, publicar e renovar-token rodam só na `main` e leem a `main` atual (não o commit que disparou o run). Run disparado em outra branch não faz nada | `if:` e `ref: main` nos workflows |

## Quanto custa um dia

Conta completa ativa, num dia sem recusa nova (simulação de 20/12/2026 com a forma real da GiraHub:
112 posts, 9 com até 14 dias):

| Rodada | Perfil | Páginas de posts (50 por página) | Insights de posts (1 por post com até 14 dias) | Stories | Resumo da conta | Total |
| --- | --- | --- | --- | --- | --- | --- |
| Completa (06:17) | 1 | 3 | 9 | 1 | 6 | 20 |
| Segunda (18:17) | 1 | 1 | 9 | 1 | 2 | 14 |

O dia sobe 2 chamadas por post publicado nos últimos 14 dias, mais 1 por página de 50 posts. A
conferência do #80 previu 33 por dia com 152 posts (4 páginas) e 8 recentes; com 112 posts (3
páginas) e 9 recentes, são 34.

Sem o registro, os scripts não chamam a API (fecham por padrão). Se um relatório de
`instagram/chamadas/` existe mas não dá para ler (JSON quebrado, marcas de conflito, não é um
objeto), nenhum script chama a API até ele ser corrigido: ler como vazio apagaria a marca de
desconexão dele. Arquivo que não existe vale como vazio.

## O relatório

Cada script grava as próprias rodadas em `instagram/chamadas/<script>.json` (um escritor por
arquivo; todos leem a marca de desconexão de todos). As conversas rodam fora do Actions e gravam
em `chamadas-conversas.json`, ao lado do arquivo delas, fora do repositório.

Exemplo (valores ilustrativos):

```jsonc
{
  "esquema": 1,
  "desconectadas": {
    "GiraHub": { "desde": "2026-12-20T09:17:05.000Z", "codigo": 190, "erro": "Error validating access token…", "token": "sha256:1a2b3c4d5e6f" }
  },
  "rodadas": [
    {
      "script": "metricas", "inicio": "…", "fim": "…", "chamadas": 21, "vez": 1, "modos": { "GiraHub": "diaria", "pontes_brain": "pausada" },
      "contas": {
        "GiraHub": {
          "chamadas": 21,
          "rotas": { "GET /me": 1, "GET /me/media": 4, "GET /:id/insights": 9 },
          "erros": {},
          "xAppUsage": { "call_count": 3, "total_cputime": 1, "total_time": 2 },
          "xBusinessUseCaseUsage": [{ "type": "instagram", "call_count": 5, "total_cputime": 1, "total_time": 1 }],
          "usoMaxPct": 5
        }
      }
    }
  ]
}
```

- Rodada sem chamada não é gravada. Ficam 60 dias de rodadas.
- O relatório é regravado depois de cada chamada: se o Actions matar o processo no meio, as
  chamadas que saíram e a marca de um 190 já estão no arquivo (e o passo que faz o commit roda
  mesmo com falha). As conversas gravam só no fim, depois de conferir que o arquivo fica fora do
  repositório.
- Cada script apaga só a própria marca de desconexão. No relatório (`scripts/chamadas.mjs`), uma
  marca some quando outro script teve chamada aceita para a conta numa rodada que começou depois
  dela.
- Os ids viram `:id` nas rotas e o id da conta sai do cabeçalho de uso: o repositório é público.
- `xAppUsage` e `xBusinessUseCaseUsage` são `null` quando a Meta não manda os cabeçalhos (foi o
  caso em todas as respostas de 10/12/2026, veja [limites-da-api.md](limites-da-api.md)).

Para somar por dia, conta e script:

```sh
node scripts/chamadas.mjs                 # últimos 7 dias
node scripts/chamadas.mjs --dias 30 --json
node scripts/chamadas.mjs --conversas     # inclui as chamadas das conversas deste computador
```

## Pausar e reativar uma conta

1. Em `instagram/agenda.json`, troque `"status": "ativa"` por `"pausada"` (ou o contrário) e faça
   o merge. A validação da agenda recusa qualquer outro valor.
2. Pausada, a conta mantém no painel os números da última coleta, com a luz "Pausada". Os posts
   dela ficam `agendado` e não saem; ao reativar, os que passaram de 6 h da hora viram `falhou`
   sem chamada à API.
3. O token de conta pausada não é renovado. Se ela ficar pausada mais de 60 dias, gere um token
   novo antes de reativar ([contas-e-tokens.md](contas-e-tokens.md)).

## Conta desconectada

Depois de um 190, a luz da conta fica vermelha, chega um e-mail (publicar) e a renovação de
segunda lembra que falta o token novo. Troque o segredo `IG_TOKEN_<CHAVE>`; a próxima rodada tenta
uma vez com o token novo e, se a Meta aceitar, a marca sai sozinha. Ninguém precisa editar
`instagram/chamadas/`.

## Limites conhecidos

- As conversas rodam neste computador: a marca de um 190 delas fica em `chamadas-conversas.json`
  e não chega ao Actions, e as chamadas delas não entram em `instagram/chamadas/`.
- Conta reativada aparece como "Pausada" no painel até a próxima coleta.
- As imagens de post vêm do CDN da Meta com prazo: numa conta pausada, as miniaturas param de abrir.
