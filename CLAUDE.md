# CLAUDE.md

O insta_report agenda e publica posts no Instagram de três contas, coleta as métricas e mostra
tudo num painel. O dono é o Leonardo. Quase toda tarefa aqui é editar `instagram/agenda.json` e
`instagram/midia/` por PR. O formato da agenda está em [doc/agenda.md](doc/agenda.md) e o
diagnóstico de falhas em [doc/operacao.md](doc/operacao.md).

# Comandos

- JSON válido: `node -e "JSON.parse(require('fs').readFileSync('instagram/agenda.json'))"`
- Ids, contas, mídia faltando e mídia acima de 20 MB: o trecho de [doc/agenda.md](doc/agenda.md#conferir-antes-do-pr)
- Sintaxe dos scripts: `npm run check`
- Simular uma rodada sem publicar: `AGORA=2026-11-04T19:05:00-03:00 SIMULAR=1 node scripts/publicar.mjs`
- Painel local (só se a tarefa for no código): `npm ci && npm run build && npm run local`, senha `senha-local-123`
- Reencodar vídeo grande: `ffmpeg -i in.mp4 -c:v libx264 -crf 20 -maxrate 4800k -bufsize 9600k -c:a copy -movflags +faststart out.mp4`

# Regras

- Mexa só na conta que a tarefa pediu: `pontes_brain`, `GiraHub` ou `leopontesrp`. Não crie, edite nem apague posts, mídias ou a entrada em `contas` de outra conta. A `GiraHub` só com o ok explícito do Leonardo.
- Nunca peça, leia, grave ou imprima tokens e chaves. Ficam nos segredos do GitHub e só os workflows leem. A senha do painel também não é sua.
- Não altere `scripts/`, `.github/workflows/`, `api/`, `lib/` ou `src/` sem a tarefa pedir.
- `instagram/metricas.json` e `instagram/perfil/` são dos robôs. Num post, nunca escreva `publicado` ou `falhou` em `status`, nem `link`, `midiaId`, `publicadoEm`, `erro` ou `tentativas`.
- Apagar um post publicado, trocar algo que o Leonardo aprovou ou publicar fora do horário combinado pede o ok dele antes.
- Os robôs commitam na `main` a cada 10 minutos (commits `[instagram]`). Nada de force-push ou rebase nela: traga a `main` com merge e, em conflito, mantenha as linhas dos outros.

# Fluxo de agendamento

1. Branch a partir da `main` atualizada.
2. Mídia em `instagram/midia/<conta>/`, nomes sem espaço nem acento.
3. Posts novos no fim de `posts`, com `quando` em Brasília (`-03:00`) e `status` `agendado` (ou `manual` para story com sticker, enquete, link ou música, com as instruções em `nota`).
4. Rode as três checagens de Comandos.
5. Abra o PR e mostre ao Leonardo a lista do que vai sair: data, hora, conta, formato e título. Espere o ok antes do merge.
6. Depois do horário, confira na `main` se o `status` virou `publicado` e mande o `link`. Se virou `falhou`, leia o `erro` e explique o que fazer.

# Pegadinhas

- PNG não publica: imagem em JPEG, vídeo em MP4 H.264.
- Arquivo acima de 20 MB: o jsDelivr recusa com 403, o painel não abre o vídeo e o post falha com "Media download has failed".
- A mídia precisa estar na `main` antes da hora do post. O merge atrasado faz o post falhar.
- O publicador desiste de um post que passou 6 h da hora marcada. Corrigir depois disso exige mudar o `quando` e voltar o `status` para `agendado`.
- Se a legenda já está no perfil, o publicador não posta de novo, só grava o link.
- Posts da `leopontesrp` anteriores a ela virar conta profissional não têm insights. Não é bug.
- Marcação recusada pela API sai sem a marcação, sem erro. Mantenha a menção na legenda também.

# Regras de cada conta

- `pontes_brain`: legenda de feed e reel termina com CTA para leopontes.com.br/mentoria-produto. Stories são `manual` (arte em `midia`, texto em `legenda`, sticker em `nota`), e vídeo de story vai sem som.
- `GiraHub`: não mexa sem o ok do Leonardo.
- `leopontesrp`: conta pessoal de Criador.
