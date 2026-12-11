# Orquestra

App desktop para Windows de chat e agente de código que junta o **Claude** e o **GPT (Codex)** num lugar só.
O Claude é o cérebro; as contas Codex fazem o trabalho pesado quando você quer poupar o limite do Claude.

> Projeto pessoal e experimental, sem vínculo com a Anthropic ou a OpenAI. Leia os [avisos](#avisos-importantes) antes de usar ou compartilhar.

![Conversa com o Claude dividindo a tarefa entre subagentes GPT e Claude](docs/screenshots/conversa.png)

| Nova conversa | Contas |
|---|---|
| ![Nova conversa com subagentes GPT](docs/screenshots/nova-conversa.png) | ![Contas Claude e Codex com o uso de cada uma](docs/screenshots/contas.png) |

<sub>Prints com dados de exemplo.</sub>

## O que faz

- **Conversa com Claude** pelo Claude Code (Claude Agent SDK): lê, edita e roda comandos na pasta do projeto, com as mesmas permissões do Claude Code (Ask permissions, Accept edits, Plan mode, Auto mode).
- **Conversa com GPT** por várias contas Codex/ChatGPT. Cada conta tem o próprio login, e o app troca de conta sozinho quando uma bate o limite.
- **Subagentes** no chat do Claude:
  - **Claude** (Ultracode): o próprio Claude Code divide a tarefa em vários agentes Claude. Gasta mais limite do Claude.
  - **GPT**: o Claude delega partes da tarefa para modelos GPT das suas contas Codex, escolhidos entre os que você liberar.
- **Workflows em segundo plano** aparecem com progresso ao vivo; quando terminam, o Claude responde sozinho.
- **Limites** de 5h e semanal do Claude e de cada conta Codex, sempre à vista.
- **Contexto** usado na conversa ao lado do botão Enviar (o auto compact segue o do Claude Code).
- **Lembra a última escolha**: conversas novas abrem com a pasta, o modelo e os subagentes que você usou por último.

## Instalar

Baixe na página de releases um dos dois:

- `Orquestra-Setup-<versão>.exe`: instalador (dá para escolher a pasta).
- `Orquestra-<versão>-x64.zip`: versão portátil. Descompacte e abra o `Orquestra.exe`.

O instalador não é assinado, então o Windows pode mostrar o aviso do SmartScreen ("Mais informações" → "Executar assim mesmo").

Requisitos: Windows 10 ou 11 (64 bits). Para o Claude, uma conta com acesso ao Claude Code. Para o GPT, contas ChatGPT com acesso ao Codex.

### Claude Code e Codex

Eles **não vêm dentro do app**. O Orquestra usa os que já estão no PC e escolhe a versão mais nova que achar:
o Claude Code instalado (instalador oficial, npm ou o que vem com o app Claude) e o Codex (app Codex ou npm).

Se faltar algum, o app avisa ao abrir e tem um botão **Baixar**: pega a versão mais recente do registro oficial do npm,
confere a integridade e guarda na pasta de dados do app. Essa cópia se atualiza sozinha quando sai versão nova.
O estado de cada um fica em Configurações → Claude Code e Codex.

## Privacidade

- O app **não contém nenhuma chave, token ou login**. Cada pessoa entra com as próprias contas.
- O login do Claude é o do próprio Claude Code (`%USERPROFILE%\.claude`). Os logins das contas Codex, as conversas e as configurações ficam na pasta de dados do app: `%APPDATA%\Orquestra` (ou `D:\Orquestra\dados` quando o app roda do disco D; dá para trocar com a variável `ORQUESTRA_DATA`).
- O app não tem servidor próprio e não envia nada a terceiros: só os clientes oficiais (Claude Code e Codex) falam com a Anthropic e a OpenAI.
  A única outra conexão é com o registro do npm (`registry.npmjs.org`), para baixar o Claude Code ou o Codex quando faltam.

## Se quebrar depois de um update

O Claude Code e o Codex mudam com frequência, e um update pode quebrar alguma coisa no app. Como o código é aberto, dá para consertar com o próprio Claude:

1. Na mensagem de erro, clique em **Copiar erro**. Copia o erro e as versões em uso (e as que o app foi testado).
2. Baixe o código deste repositório (`git clone` ou "Download ZIP") e rode `npm install` na pasta.
3. Abra o Claude Code nessa pasta (`claude`) e cole o texto. Ele acha a causa e conserta.
4. `npm run dev` para testar; `npm run dist` gera um exe novo.

Se o conserto servir para todo mundo, mande de volta num pull request.

## Avisos importantes

- **Login da assinatura do Claude em apps de terceiros.** A documentação do Claude Agent SDK diz que, sem aprovação prévia, a Anthropic não permite que desenvolvedores terceiros ofereçam o login do claude.ai ou os limites da assinatura nos seus produtos, e indica autenticação por chave de API. Este app usa o login do Claude Code de quem o roda. Use por sua conta e confira os termos antes de distribuir.
- **Várias contas ChatGPT/Codex** com troca automática: confira os termos da OpenAI. O uso é responsabilidade de quem roda o app.
- "Claude" e "Claude Code" são marcas da Anthropic; "ChatGPT", "Codex" e "GPT" são da OpenAI. Este projeto não é produto de nenhuma das duas.

## Desenvolvimento

Precisa do Node.js 22 ou mais novo. Em modo desenvolvimento o app também acha o Claude Code e o Codex que o `npm install` põe em `node_modules`.

```powershell
npm install
npm run dev          # app em modo desenvolvimento
npm run typecheck
npm run build        # compila para out/
npm run dist         # instalador .exe e .zip portátil em dist/
npm run gen:codex    # regenera os tipos do protocolo do codex app-server
```

`Orquestra.cmd` abre o app direto da pasta do projeto, sem instalar.

### Autoteste sem interface

Usa as contas logadas de verdade e aprova as permissões sozinho; use numa pasta de teste.

```powershell
$env:ORQUESTRA_SELFTEST = "claude"   # claude | codex | claude-gpt | fallback | switch | ultracode | background | ultracode-real | runtime
node_modules\electron\dist\electron.exe .
```

O resultado vai para `selftest-<tipo>.json` na pasta de dados (ou para `ORQUESTRA_SELFTEST_OUT`). `ultracode-real` gasta limite de verdade.
`runtime` mostra o Claude Code e o Codex encontrados e confere se abrem, sem gastar uso; com `ORQUESTRA_SELFTEST_DOWNLOAD=1` baixa os dois antes (use `ORQUESTRA_DATA` numa pasta de teste).
`login-business` confere que o "Login Business" prende o login no workspace da empresa, sem abrir o navegador.

### Modo demonstração (prints)

Com `ORQUESTRA_DEMO=1` e `ORQUESTRA_DATA` apontando para uma pasta com dados de exemplo (`accounts.json`, `conversations\`, `demo-claude-usage.json`),
o app abre sem ler logins nem limites de verdade. `ORQUESTRA_SNAPSHOT=arquivo.png` (com `ORQUESTRA_SNAPSHOT_JS` opcional) salva uma captura da janela.

## Arquitetura

- `src/main/runtime.ts`: acha o Claude Code e o Codex no PC, baixa do npm quando faltam e mantém a cópia baixada atualizada.
- `src/main/claude/`: sessão do Claude (Agent SDK em streaming, permissões, tarefas em segundo plano) e o servidor MCP interno `gpt` com as ferramentas dos subagentes GPT.
- `src/main/codex/`: cliente JSON-RPC do `codex app-server` (um processo por conta), contas e limites, troca automática de conta, sessão GPT.
- `src/shared/`: tipos e o reducer de eventos usados no processo principal e na interface.
- `src/renderer/`: interface em React + Tailwind.

## Licença

[MIT](LICENSE)
