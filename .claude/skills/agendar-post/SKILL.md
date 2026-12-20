---
name: agendar-post
description: Agendar, trocar ou conferir posts do Instagram na agenda do insta_report (instagram/agenda.json e instagram/midia/), do arquivo ao PR e à confirmação depois de publicado.
---

# Agendar posts

Antes de começar, releia as regras de conta e de escopo no `CLAUDE.md`. O formato completo da
agenda e dos status está em [doc/agenda.md](../../../doc/agenda.md).

## Passo a passo

1. Crie uma branch a partir da `main` atualizada.
2. Grave as mídias em `instagram/midia/<pasta-da-conta>/`: imagem em **JPEG**, vídeo em **MP4**
   (H.264). PNG não publica. **Cada arquivo com no máximo 20 MB**: acima disso o jsDelivr recusa
   (403), o vídeo não abre no painel e o Instagram não consegue baixar. Para reduzir um vídeo:

   ```bash
   ffmpeg -i in.mp4 -c:v libx264 -crf 20 -maxrate 4800k -bufsize 9600k -c:a copy -movflags +faststart out.mp4
   ```

3. Acrescente os posts **no fim** de `posts` em `instagram/agenda.json`:

   ```json
   {
     "id": "lp-1104-1900",
     "conta": "leopontesrp",
     "quando": "2026-11-04T19:00:00-03:00",
     "formato": "carrossel",
     "status": "agendado",
     "titulo": "Resumo curto para o painel",
     "legenda": "Texto completo, com quebras de linha e #hashtags",
     "midia": ["midia/leopontesrp/lp-1104-1900-01.jpg", "midia/leopontesrp/lp-1104-1900-02.jpg"]
   }
   ```

4. Confira o JSON, a sintaxe dos scripts e a checagem de ids, contas, mídias e fuso de
   [doc/agenda.md](../../../doc/agenda.md#conferir-antes-do-pr):

   ```bash
   node -e "JSON.parse(require('fs').readFileSync('instagram/agenda.json'))"
   npm run check
   ```

5. Abra o PR e mostre ao Leonardo a lista do que vai sair: data, hora, conta, formato e título.
6. Depois do ok dele, traga a `main` com merge (os robôs mexem na agenda), resolva conflito mantendo
   as linhas dos outros e faça o merge. **A mídia precisa estar na `main` antes da hora do post.**
7. Depois do horário, confira na `main` se o `status` virou `publicado` e mande o `link`. Se virou
   `falhou`, leia o `erro` e explique o que fazer ([doc/operacao.md](../../../doc/operacao.md)).

## Campos

| Campo | Valores |
| --- | --- |
| `id` | Único. Prefixo da conta + mês + dia + hora: `pb-`, `gh-`, `lp-`. Sufixo se repetir |
| `conta` | `pontes_brain`, `GiraHub` ou `leopontesrp` |
| `quando` | Brasília, sempre com `-03:00` |
| `formato` | `post` (1 imagem) · `carrossel` (2 a 10 itens, imagem ou vídeo) · `reel` (1 MP4, `capa` opcional) · `story` (1 imagem) · `story-video` (1 MP4) |
| `status` | `agendado` (o publicador posta) ou `manual` (alguém posta à mão; o publicador ignora) |
| `titulo` | Uma linha para o painel e para o e-mail de alerta |
| `legenda` | O texto do post |
| `midia` | Caminhos relativos a `instagram/`, na ordem |
| `nota` | Instruções para quem posta à mão |
| `colaboradores` | Collab: até 3 @ sem arroba, ex. `["camilacgod"]`. Feed e reel; a pessoa precisa aceitar o convite |
| `marcacoes` | `[{ "usuario": "luiza_tp14", "foto": 2, "x": 0.5, "y": 0.3 }]`. Post, carrossel e reel (sem posição). Se a API recusar, sai sem a marcação |

Story com sticker, enquete, link ou música a API não aceita: vai como `manual`.

## Mídia

| Formato | Proporção | Tamanho |
| --- | --- | --- |
| Feed (post, carrossel) | 4:5 (melhor) até 1,91:1 | 1080×1350 |
| Reel, story | 9:16 | 1080×1920 |

## Testar sem publicar

- Actions → **Publicar** → Run workflow com o `id` e **simular** marcado: mostra o que faria e as
  URLs da mídia.
- **verificar** marcado: confere o token de cada conta e a cota do dia (100 por conta).
- Local: `AGORA=2026-11-04T19:05:00-03:00 SIMULAR=1 node scripts/publicar.mjs`.

## O que o publicador faz

| Situação | O que acontece |
| --- | --- |
| Chegou a hora | Sai na primeira rodada depois de `quando`: a publicação roda de hora em hora, no minuto 2 (desde 27/11/2026). Prefira horário cheio (HH:00) para sair na hora; um post às 19:30 só sai por volta das 20:02 |
| Erro da API | Tenta de novo na rodada seguinte, até 3 vezes; na 3ª vira `falhou` e manda e-mail |
| Passou de 6 h sem sair | `falhou` sem tentar, para não soltar post fora de hora |
| Legenda já está no perfil | Não posta de novo; só grava o link |
| Conta com `"publicador": "pausado"` ou `"status": "pausada"` | Ignorada, sem nenhuma chamada à API. Hoje só a GiraHub está `ativa` ([doc/chamadas.md](../../../doc/chamadas.md)) |
| Token recusado (erro 190) | Não conta tentativa: o post fica `agendado` até chegar um token novo; passou de 6 h, vira `falhou` |
