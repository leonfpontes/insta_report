# Conversas (comentários e mensagens), só leitura

`scripts/conversas.mjs` lê os comentários dos últimos posts e a caixa de mensagens (DMs, respostas
aos stories e menções em stories) de **@pontes_brain** e **@girahuboficial**. Os bots de Instagram
usam o resultado para medir conversa e rascunhar respostas para o Leonardo. **@leopontesrp fica
de fora.** Aprovado pelo Leonardo em 04/12/2026.

- **Só leitura.** O script não responde, não apaga e não oculta nada.
- **Fora do repositório.** Este repositório é público e o jsDelivr serve os arquivos dele. Texto de
  comentário e de DM é de outras pessoas e pode ter nome, telefone ou e-mail, então ele nunca entra
  aqui. O padrão é `~/.local/state/insta_report/conversas.json` (permissão 0600), e o script se
  recusa a gravar dentro de qualquer pasta de repositório git, também por um link simbólico.
- **Sem identificação.** Fica só texto, data, post e um id anônimo. O autor vira um id
  HMAC-SHA256 com um sal local (`.sal` ao lado da saída, ou `CONVERSAS_SAL`): o mesmo autor tem
  sempre o mesmo id, sem dar para voltar ao perfil. Nome de usuário, nome, foto e id real não são
  gravados. Menções (`@perfil`), e-mails, links (também sem `http`, como `instagram.com/perfil`)
  e telefones do texto viram marcadores. Nome escrito no texto ("sou a Maria") não tem como sair:
  por isso o arquivo fica só na máquina.
- **Prazo.** O arquivo guarda 90 dias (`CONVERSAS_DIAS`) e junta as rodadas por id.

## Rodar

```bash
node scripts/conversas.mjs --verificar   # só testa as permissões de cada conta, sem gravar texto
node scripts/conversas.mjs               # coleta e grava
npm test                                 # testes (node:test, sem dependências)
```

Os tokens vêm de `IG_TOKEN_PONTES_BRAIN` e `IG_TOKEN_GIRAHUB` no ambiente de quem roda. Os
workflows do GitHub **não** rodam este script, para o texto não passar pelo repositório público.

## Formato

```json
{
  "geradoEm": "2026-12-04T12:00:00.000Z",
  "contas": {
    "GiraHub": {
      "usuario": "@girahuboficial",
      "erros": { "comentarios": null, "conversas": null },
      "resumo": {
        "comentarios": 3, "comentariosSemResposta": 2, "comentariosPorPost": { "<post>": 2 },
        "pessoasQueComentaram": 2, "conversas": 2, "conversasEsperandoResposta": 1,
        "mensagensRecebidas": 2, "respostasAosStories": 1, "mencoesEmStories": 0,
        "mensagensComPalavraChave": 1
      },
      "comentarios": [{ "id": "a_…", "post": "<id do post>", "linkPost": "…", "tipoPost": "FEED",
        "quando": "…", "texto": "…", "autor": "a_…", "daConta": false, "respostaDe": null }],
      "mensagens": [{ "id": "a_…", "conversa": "a_…", "quando": "…", "tipo": "dm",
        "story": null, "texto": "GIRA", "autor": "a_…", "daConta": false, "palavraChave": "GIRA" }]
    }
  }
}
```

`tipo` é `dm`, `resposta_story` ou `mencao_story`. `story` é o id do story da conta numa
resposta, e um id anônimo numa menção (o story é de quem mencionou). `palavraChave` é `GIRA` quando a primeira
palavra da mensagem é GIRA (sem diferença de maiúscula e pontuação).

## Limites da API da Meta

- Cada conversa devolve só as **20 mensagens mais recentes**; o arquivo acumula entre rodadas.
- Conversas na pasta **Solicitações** paradas há mais de 30 dias não aparecem.
- Comentários: até 50 por página, sem filtro de data; o script lê os últimos 25 posts
  (`CONVERSAS_POSTS`).
- **Acesso padrão.** O app está no acesso padrão (sem análise do app), que cobre contas que o
  Leonardo tem e adicionou ao app. A documentação geral da Meta diz que dados de pessoas sem
  função no app pedem análise do app. Se o `--verificar` passar e mesmo assim vierem só as
  mensagens e comentários de quem é testador, a análise (App Review, com verificação da empresa)
  será necessária para ler o público em geral.

## Passos do Leonardo no painel da Meta

O login e os tokens são só dele. Os bots não fazem login nem leem tokens.

1. Em [developers.facebook.com/apps](https://developers.facebook.com/apps), abra o app do
   insta_report.
2. Em **Casos de uso** → **Gerenciar mensagens e conteúdo no Instagram** (API com login do
   Instagram) → **Permissões e recursos**, confira que `instagram_business_manage_comments` e
   `instagram_business_manage_messages` estão adicionadas. Se não estiverem, clique em
   **Adicionar**. No acesso padrão, isso não pede análise.
3. Em **Configuração da API com login do Instagram** → **Gerar tokens de acesso**, gere de novo o
   token de **@pontes_brain** e de **@girahuboficial**, aceitando as cinco permissões:
   `instagram_business_basic`, `instagram_business_content_publish`,
   `instagram_business_manage_insights`, `instagram_business_manage_comments` e
   `instagram_business_manage_messages`. Não gere o de @leopontesrp.
4. Na tela do Instagram que abrir, permita o acesso às **mensagens** (sem isso a caixa de DMs não
   aparece para o app). No app do Instagram, em Configurações → Mensagens e respostas aos stories →
   Ferramentas conectadas, deixe **Permitir acesso às mensagens** ligado.
5. Troque os segredos `IG_TOKEN_PONTES_BRAIN` e `IG_TOKEN_GIRAHUB` no GitHub (Settings → Secrets
   and variables → Actions). O publicador e as métricas continuam iguais.
6. Salve os mesmos dois tokens no cofre do OpenBot com os nomes `IG_TOKEN_PONTES_BRAIN` e
   `IG_TOKEN_GIRAHUB`, para os bots rodarem a leitura no computador dele.
7. Avise o time. Um bot roda `node scripts/conversas.mjs --verificar` e confirma "comentários OK;
   conversas OK" nas duas contas.

Quando o workflow Renovar token gravar um token novo no GitHub, troque também no cofre do OpenBot.
