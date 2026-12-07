# CLAUDE.md

O insta_report agenda e publica posts no Instagram de três contas, coleta os números e mostra tudo
num painel (https://instagram.leopontes.com.br, com senha; a senha não é sua, nunca peça nem use).
O dono é o Leonardo.

- `instagram/agenda.json` na `main` é a fonte da verdade.
- O workflow **Publicar** roda a cada 10 min; **Métricas**, de hora em hora.
- Quase toda tarefa aqui é editar a agenda e as mídias, por PR. Para isso, siga a skill
  `agendar-post` (`.claude/skills/agendar-post/SKILL.md`): passo a passo, campos, tamanhos de mídia,
  checagem antes do PR e como testar sem publicar.

## Regras que não se quebram

1. **Escopo de conta.** Mexa só na conta que a tarefa pediu. Nunca crie, edite, mova ou apague posts
   ou mídias de outra conta, nem a entrada dela em `contas`. `GiraHub` só com o ok explícito do
   Leonardo.
2. **Tokens.** Nunca peça, leia, cole, grave ou imprima tokens e chaves. Ficam nos segredos do
   GitHub e só os workflows leem.
3. **Código.** Não altere `scripts/`, `.github/workflows/`, `api/`, `lib/` ou `src/` sem a tarefa
   pedir.
4. **Arquivos dos robôs.** Nunca edite `instagram/metricas.json` nem `instagram/perfil/`. Nunca
   escreva `publicado` ou `falhou` em `status`, nem `link`, `midiaId`, `publicadoEm`, `erro` e
   `tentativas`.
5. **Irreversível pede ok.** Apagar post publicado, substituir algo que o Leonardo aprovou ou
   publicar fora do horário combinado exige o ok dele antes.
6. **Git.** Nada de force-push nem rebase na `main`: os robôs commitam nela a cada 10 minutos. Antes
   do merge, traga a `main` com merge e mantenha as linhas dos outros nos conflitos.

## Regras de cada conta

| Conta | Regras |
| --- | --- |
| `pontes_brain` (@pontes_brain) | Toda legenda de feed e reel termina com CTA para **leopontes.com.br/mentoria-produto**. Vídeos levam a narração do Leo (voz de IA), com a música bem baixa. Stories são informativos, com CTA e sem sticker interativo, e saem pelo publicador (`agendado`); `manual` só para o que depende do Leonardo. Confira recortes do Leo sem falhas brancas (braço, cintura) |
| `GiraHub` (@girahuboficial) | Não mexa sem o ok do Leonardo |
| `leopontesrp` (@leopontesrp) | Conta pessoal de Criador. Posts de antes de ela virar profissional não têm insights |

## Mexer no código

Só quando a tarefa pedir. Leia [doc/arquitetura.md](doc/arquitetura.md) e o doc da peça
(publicador, métricas, painel, alertas em `doc/`).

```bash
npm ci && npm run build && npm run local   # painel local, senha senha-local-123
npm run check                              # sintaxe dos scripts
```

`npm run check`, `npm run validar:agenda` e `npm run build` passam antes do PR. O workflow "Validar agenda" roda sozinho no PR, no push e todo dia às 08:00: não faça merge com ele vermelho. Caminho de mídia começa em `midia/…`, nunca em `instagram/`. Scripts sem dependências externas (só Node e
`fetch`). Interface em React + shadcn/ui, paleta Papel & Marinho pelos tokens de `src/index.css`,
Roboto, monograma LP, textos em português em frase completa. Confira no navegador o que mudou na
tela.

## Fluxo de trabalho

- Branch a partir da `main` atualizada; merge só com o ok do Leonardo.
- Commits com a linha `Co-Authored-By` do modelo.
- Mudança de código ou de processo ganha card no Trello
  [LP_Mentoria](https://trello.com/b/573L2mAb/lpmentoria) (Contexto, Proposta, Critérios de aceite;
  mova conforme o status e comente no PR). Posts ficam no board Instagram, com o prefixo da conta
  (ex.: `[pontes_brain]`).
- Preferências pessoais vão no `CLAUDE.local.md` (fora do git).
