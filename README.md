# 🔦 Farol

Analisador de código próprio no estilo SonarQube, para projetos JS/TS (React, Angular, Vue, NestJS, Express...), C#/.NET, Python e Java, além de Dockerfiles.
Ele orquestra ferramentas consolidadas, normaliza os achados, aplica um quality gate que olha **só para o código novo** e gera relatórios para você, para o GitLab e para o SonarQube.

## Instalação

```bash
npm install && npm run build && npm link     # dentro desta pasta
cd ../meu-projeto
farol init
```

Use um Node **LTS** (22 ou 24). Versões ímpares (21, 23) e o 20 antes do 20.12 não rodam o dependency-cruiser: o Farol pula as regras de arquitetura e avisa o motivo. O `farol doctor` mostra se a sua versão atende tudo.

## Comandos

| Comando | Para quê |
|---|---|
| `farol analyze` | Análise completa + gate. Abra `.farol/report.html` |
| `farol analyze --since origin/main` | Gate só no que mudou desde a main (no MR do GitLab isso é automático) |
| `farol baseline` | Aceita os problemas atuais; a partir daí o gate barra só os **novos** |
| `farol doctor` | Mostra quais ferramentas o projeto precisa e se estão instaladas |
| `farol smoke` | Abre as rotas do front num navegador e procura quebras (ver abaixo) |
| `farol smoke --login` | Faz login uma vez e salva a sessão para os próximos smoke tests |
| `farol hook install` | Hooks: análise no pre-commit (só arquivos staged, em segundos) e chamado no commit-msg |
| `farol hotspots` | **Por onde começar**: arquivos que mais mudam, recebem correções e têm achados |
| `farol check-commits` | No CI: o MR cita o chamado (título, branch ou commit)? |
| `farol fix` | Correções automáticas (`eslint --fix`, `dotnet format`) |
| `farol explain` | Explica os achados com IA e sugere a correção |
| `farol stats` | Regras e arquivos que mais geram achados, para calibrar |
| `farol open` | Abre o último relatório no navegador (`farol open smoke` abre o do smoke) |
| `farol report` | Regera o `report.html` |

Opções do `analyze`: `--only node|dotnet|python|java`, `--no-gate`, `--out <pasta>`, `--staged`, `--open` (abre o relatório no navegador ao terminar).

Para abrir sempre, coloque `"openReport": true` no `farol.config.json` (nunca abre no CI).

## O que ele analisa

| Stack | Coletor | O que encontra |
|---|---|---|
| JS/TS | `eslint` (+ typescript-eslint, sonarjs, react-hooks, react, angular-eslint) | Bugs, promises soltas, hooks errados, XSS, eval |
| JS/TS | `tsc` | Erros de tipo (o que quebraria o build) |
| JS/TS | `knip` | Arquivos, exports e dependências sem uso; imports quebrados |
| JS/TS | `audit` | Dependências vulneráveis (npm, pnpm e yarn 1 ou 2+). Falha só em dependência de desenvolvimento/build desce de nível |
| .NET | `dotnet-build` (analisadores .NET, SonarAnalyzer, Roslynator, Threading, Meziantou) | Null reference, deadlock async, IDisposable, SQL injection |
| .NET | `nuget-audit` | Pacotes NuGet vulneráveis |
| .NET | `nuget-outdated` | Pacotes NuGet deprecados e muito desatualizados |
| .NET | `architecture-net` | Camadas pelas ProjectReference (Domain → Infrastructure, produção → teste) |
| JS/TS | `licenses` | Dependências de produção com licença proibida (GPL, AGPL...) |
| JS/TS | `eslint-farol` | Regras de estabilidade do Farol em projetos com ESLint próprio |
| JS/TS | `tsc-strict` | O que o modo estrito acusaria (barra só no código novo) |
| JS/TS | `outdated` | Pacotes deprecados e com 2+ versões major de atraso |
| JS/TS | `architecture` | Imports circulares, devDependency em produção, regras de camadas |
| Python | `ruff` (essencial, `pip install ruff`) | Bugs, segurança (regras do Bandit), `except` vazio, `print` |
| Python | `pyright` (vem com o Farol) | Erros de tipo |
| Python | `pip-audit` (`pip install pip-audit`) | Dependências vulneráveis |
| Java | `java-build` (Maven/Gradle ou wrapper) | Erros de compilação e avisos do javac |
| Java | `pmd` (recomendado) | Recurso não fechado, `catch` vazio, comparação errada, más práticas |
| Java | `osv` (opcional, osv-scanner) | Dependências Maven/Gradle vulneráveis |
| Docker | `hadolint` (opcional) | Boas práticas e erros no Dockerfile |
| Docker | `trivy` (opcional) | Configuração insegura (Dockerfile, K8s, Terraform) e vulnerabilidades da imagem |
| Ambos | `secrets` | Tokens, senhas e chaves no código (gitleaks se instalado, senão secretlint) |
| Ambos | `jscpd` | Código duplicado |
| Ambos | `semgrep` (opcional, `pip install semgrep`) | Regras de segurança extras + **regras próprias** em `farol-rules/` |
| Todas | `lifecycle` | .NET, .NET Framework e Node em fim de suporte (csproj, global.json, .nvmrc, engines, Dockerfile, CI) |
| Ambos | `coverage` | Lê `coverage/lcov.info` e `coverage.cobertura.xml`; aponta linhas novas sem teste. Sem relatório, avisa que a cobertura **não é medida** e quantos testes existem |

Os plugins de framework ligam sozinhos conforme o `package.json` (React, Angular, NestJS...). Em React, entram também as regras essenciais de acessibilidade (`jsx-a11y`).

Python e Java usam ferramentas que não são de Node: rode `farol doctor` para ver o que falta instalar. Ferramenta **essencial** ausente reprova o gate (análise incompleta não passa); recomendada ou opcional só gera aviso.

## Estabilidade (JS/TS e .NET)

**Regras de estabilidade.** Além das regras padrão, o Farol traz um plugin ESLint próprio:

- `farol/json-parse-in-try`: `JSON.parse` sem `try`;
- `farol/fetch-needs-timeout`: `fetch` ou `axios.create` sem timeout;
- `farol/no-swallowed-error`: `catch` ou `.catch()` que só faz `console`.

Ele também liga as regras estritas do typescript-eslint (`any` vazando, `throw` de algo que não é `Error`, `return await` em `try`) e as do React Compiler (`setState` no render, render impuro). Em projetos com ESLint próprio, as regras do Farol rodam numa passada extra (`eslint-farol`), sem mexer na sua config. No .NET, o `farol init` adiciona IDisposableAnalyzers, AsyncFixer e uma lista de APIs proibidas (`BannedSymbols.txt`: `.Result`, `.Wait()`, `Thread.Sleep`, `new HttpClient()`, `DateTime.Now`).

**Estrito no código novo.** O Farol checa o TypeScript com `--strict --noUncheckedIndexedAccess --noImplicitReturns --noFallthroughCasesInSwitch` e o C# com nullable ligado, sem mudar o `tsconfig` nem o `.csproj`. O que só aparece por causa do modo estrito:

- **com referência de código novo** (MR, `--since`, pre-commit): barra só nas linhas alteradas;
- **sem referência**: vira um resumo por arquivo, de severidade `info`.

Assim o time migra aos poucos. Para desligar, use `"strict": { "typescript": false, "dotnet": false }`; para só avisar, `"severity": "major"`.

**Fim de suporte.** As datas vêm do endoflife.date (com uma cópia embutida, de dez/2026, para quando não há rede). Hoje, **.NET 8 e 9 estão sem suporte desde 10/11/2026**, assim como o Node 20 desde 30/04/2026.

**Arquitetura.** Regras próprias no config:
```json
"architecture": {
  "rules": [{ "from": "src/components/**", "to": "src/api/**", "reason": "Componentes chamam a API pelos hooks" }],
  "dotnet": [{ "from": "*.Application", "to": "*.Infrastructure", "reason": "Application depende só de abstrações" }]
}
```
As regras padrão já cobrem: `Domain`/`Core` não referencia `Infrastructure`/`Api`; `Application` não referencia `Api`; produção não referencia projeto de teste.

## Smoke test do front

O `farol smoke` sobe o app, abre cada rota num navegador (o Chrome ou o Edge já instalados) e reprova o gate com:

- **critical:** tela em branco, erro JavaScript não tratado, overlay ou tela de erro do Next/Vite/React Router, página 5xx, **botão que abre um modal e ele fecha sozinho**;
- **major:** erro no console, chamada de API 5xx, requisição falhando, rota 404 (inclusive o "404 de SPA", que responde 200), **botão de modal que não abre nada**.

**Modais.** Em cada página, o smoke clica nos botões marcados com `aria-haspopup="dialog"` (o certo para acessibilidade) ou `data-farol-click`, recarregando a página entre um e outro. Depois de cada clique, ele confere se um modal (`role="dialog"`, `<dialog open>`, `aria-modal`) ficou aberto. Um observador no DOM separa "abriu e fechou sozinho" (típico de "fechar ao clicar fora" pegando o próprio clique) de "não abriu nada". Botões sem essas marcas vão em `"clicks": [{ "route": "/pedidos", "selector": "#novo-pedido" }]`.

As rotas vêm do código (Next app/pages, React Router, Vue Router, Angular) e dos links encontrados navegando. Cada página com problema ganha uma captura de tela em `.farol/smoke/shots/`.

```json
"smoke": {
  "url": "http://localhost:5173",
  "start": "pnpm dev",
  "params": { "id": "1" },
  "routes": ["/relatorios"],
  "ignoreConsole": ["Download the React DevTools"],
  "ignoreRequests": ["google-analytics", "hotjar"],
  "headers": { "Authorization": "Bearer ${FAROL_SMOKE_TOKEN}" },
  "clicks": [{ "route": "/pedidos", "selector": "#novo-pedido" }]
}
```

O projeto **farol-playground** tem um cenário de cada verificação (com `npm run verificar` para conferir) e serve como teste de regressão do Farol.

- **App com login:** rode `farol smoke --login` uma vez; a sessão fica em `.farol/smoke-auth.json`, fora do git. No CI, use `headers` com um token de teste numa variável protegida.
- **Junto da análise:** `"inAnalyze": true` roda o smoke também dentro do `farol analyze`.
- **No CI:** use o job `farol:smoke` do template, que faz o build e serve com `pnpm preview`.

## Precisão: o que o Farol faz para não gerar falso positivo

- **Versão do TypeScript.** As regras de tipo do ESLint usam o TypeScript **do projeto**, não o do Farol. Uma versão diferente não conhece as libs do projeto (ex.: `es2025`) nem os mesmos padrões de config, todo tipo vira "não resolvido" e as regras acusam código correto. Se o projeto está no TypeScript 7, que ainda não tem a API que o typescript-eslint usa, o Farol usa o TS 6.0 que vem com ele: é a versão "ponte" do 7, com os mesmos padrões. O relatório avisa qual versão foi usada, e também quando o `package.json` pede TypeScript mas ele não está instalado. Por isso rode `npm ci` (ou `pnpm install`) antes do Farol.
- **Dependência de produção × desenvolvimento.** A auditoria roda duas vezes, completa e só produção (`--omit=dev`, `--prod`, `--groups dependencies`). Falha que só existe em dependência de dev/build (vite, jest, eslint...) não vai para o usuário: bloqueante vira major, o resto vira minor, e o achado diz "só desenvolvimento/build". Pacote malicioso continua grave, porque roda na instalação.
- **Arquivo de configuração não é código morto.** Arquivos lidos por ferramentas pelo nome (`*.config.*`, `.*rc`, `*.setup.*`, `setupTests`, `setupProxy`, service worker...) e arquivos citados no `package.json` não aparecem como "arquivo não usado".

## Severidade: bug provável × padrão frágil

Crítico quer dizer **bug provável**: comportamento errado em tempo de execução. Se tudo é crítico, o time passa a ignorar os alertas, então o Farol separa:

- **Bug provável** (crítico, barra o gate): promise solta, setState no render, chave repetida com valor diferente, eval...
- **Padrão frágil** (major, não barra): funciona hoje, mas quebra com uma mudança pequena. Ex.: hook dentro de `if`/loop ou em função com nome minúsculo. Hook em classe, no topo do módulo ou em função async continua crítico, porque quebra sempre.
- **Redundante** (minor): chave repetida com **o mesmo valor** (ESLint `no-dupe-keys` ou TypeScript TS1117). Não muda nada em execução.

No relatório, cada achado mostra a marca `bug provável` ou `padrão frágil`. Para voltar uma regra a crítico: `"severityOverrides": { "react-hooks/rules-of-hooks": "critical" }`.

### A régua (JS/TS)

A severidade de um achado do ESLint vem do **impacto na aplicação**, não do `error`/`warn` da config (as configs "recommended" marcam quase tudo como `error`):

| Nível | Quer dizer | Exemplos |
|---|---|---|
| crítico | quebra em execução ou falha de segurança | variável que não existe (`no-undef`), `?.` que vira TypeError, `JSON.parse` do localStorage sem try/catch |
| alto | comportamento errado provável | Promise que nunca rejeita, componente recriado a cada render, lista sem `key`, `switch` sem `break` |
| baixo | manutenção, performance, risco baixo | `exhaustive-deps`, índice como `key`, código morto, complexidade |
| info | estilo | `!!x` redundante, `require` em JS |

A decisão segue esta ordem: segurança → padrão frágil → contexto do achado → tabela de regras (`src/impact.ts`) → `meta.type` que a própria regra declara (`problem` = alto, `suggestion` = baixo, `layout` = info). Uma regra de um plugin que o Farol não conhece ainda cai num nível coerente; a tabela corrige onde o `meta.type` erra (ex.: `no-unused-vars` se declara `problem`, mas é código morto).

Cada achado traz o motivo da severidade (campo `why`), que aparece no relatório ao passar o mouse na severidade e ao abrir o achado.

**Ambientes por arquivo.** Para `no-undef` poder ser crítico, o Farol aplica os globais certos por tipo de arquivo: Node em `scripts/`, `config/` e arquivos de config; Jest/Vitest/Mocha em testes; service worker em `sw.js`/`*-sw.js`; e `process.env` no front (o bundler substitui no build). O que sobra é variável que não existe.

**Para ajustar a régua:** mude a tabela em `src/impact.ts` (vale para todos os projetos) e acrescente um caso em `test/impact.test.js`. Para um projeto só, use `severityOverrides` no `farol.config.json`; o achado passa a mostrar que a severidade veio de lá.

## Por onde começar (hotspots)

`farol analyze` monta um ranking (e `farol hotspots` recalcula sem rodar as ferramentas) cruzando o **histórico do git** com os achados:

- quantas entregas mexeram no arquivo (cada MR mesclado conta uma vez; mudança recente pesa mais);
- quantas foram **correção**: branch `fix/`, `hotfix/`, `bugfix/` ou mensagem com fix, bug, corrige, correção, erro;
- quais **chamados** foram citados (ex.: `ADAM-123`, `#456`) e quantas pessoas mexeram;
- quantos achados o arquivo tem, pesando pela severidade.

Arquivo que muda muito, quebra muito e tem problemas vem primeiro. Código ruim que ninguém mexe há um ano fica no fim da fila. O resultado aparece no terminal e na seção **🎯 Por onde começar** do relatório.

No CI, o clone raso (`GIT_DEPTH`) deixa o histórico incompleto: o template usa `GIT_DEPTH: "0"`.

```json
"hotspots": { "months": 12, "top": 10, "fixPattern": "(fix|bug|hotfix|corrig\\w*)" }
```

### Padrão: citar o chamado

O ranking fica mais preciso quando o commit, a branch ou o título do MR cita o chamado. O Farol ajuda a tornar isso o padrão do time:

- `farol hook install` instala também o **commit-msg**, que confere o commit ou a branch (`feat/adam-12-tela` vale).
- `farol check-commits` faz o mesmo no MR (job `farol:chamado` no template do GitLab).
- O relatório mostra quantas entregas dos últimos 90 dias citam chamado.

```json
"tickets": { "pattern": "\\b[A-Z][A-Z0-9]+-\\d+\\b|#\\d+\\b", "mode": "warn" }
```

`mode`: `off` (não confere), `warn` (avisa, padrão) ou `block` (barra o commit e o MR). Merge, revert e `fixup!` são liberados. Para pular uma vez: `git commit --no-verify`.

## Velocidade

- Os coletores rodam **em paralelo** (2 por vez; ajuste com `"parallel": 4` em máquinas com mais núcleos).
- ESLint, tsc, Ruff e PMD guardam **cache** em `.farol/cache`: da segunda execução em diante só reanalisam o que mudou. Numa base de 428 arquivos JS, a análise caiu de 19s para 5s.
- No CI, o template mantém esse cache entre pipelines.

## Precisão: o gate só olha o que é novo

Um achado é **novo** quando não está no baseline e, havendo um diff, está numa linha alterada. Com baseline, erros de compilação novos contam mesmo fora do diff, porque uma mudança pode quebrar o tipo em outro arquivo.

- **Só código novo, sem baseline:** `"newCodeOnly": true`. O modelo é "não piore o que já existe": com milhares de achados no legado, travar o pipeline por tudo é inviável. O Farol compara sozinho com:
  1. a base do MR (no GitLab);
  2. o push anterior (`CI_COMMIT_BEFORE_SHA`), no pipeline da branch principal;
  3. o ponto em que a branch saiu da principal (`origin/HEAD`, main, master ou develop), localmente;
  4. na própria branch principal, sem push anterior: o que ainda não foi commitado.
- **Baseline:** rode `farol baseline` e faça commit do `farol.baseline.json`. É o mais preciso: separa o legado até de erros que surgem fora do diff.
- **Código novo manual:** `--since <ref>`.
- **Falso positivo no código:**
  ```ts
  // farol-ignore-next-line no-self-compare -- checagem de NaN proposital
  if (a === a) ...
  ```
  `farol-ignore` na mesma linha também funciona. Sem nome de regra, ignora qualquer regra naquela linha.
- **Falso positivo em lote** (`farol.ignore.json`). Todo ignore exige um motivo:
  ```json
  { "ignore": [
    { "rule": "knip/files", "path": "src/routes/**", "reason": "carregados dinamicamente pelo router" },
    { "fingerprint": "95004feb…", "reason": "aceito pelo time em 12/2026" }
  ] }
  ```
- Quando duas ferramentas acusam a mesma vulnerabilidade na mesma linha, vira um achado só.

## Configuração (`farol.config.json`)

```json
{
  "failOn": ["blocker", "critical"],
  "maxDuplicationPercent": 5,
  "ignore": ["src/legacy/**"],
  "collectors": { "knip": false, "semgrep": true },
  "severityOverrides": { "S3776": "major", "no-console": "info" },
  "dotnetSolution": "src/App.sln",
  "newCodeOnly": true,
  "coverage": { "minPercent": null, "minNewCodePercent": 70 },
  "semgrep": { "configs": ["p/javascript", "p/owasp-top-ten"] },
  "parallel": 4,
  "licenses": { "deny": ["GPL-*", "AGPL-*"], "warn": ["LGPL-*", "MPL-*"], "exceptions": { "pacote-x": "liberado pelo jurídico em 12/2026" } },
  "java": { "pmdRuleset": "config/pmd.xml" },
  "docker": { "image": "minha-api:latest" },
  "hotspots": { "months": 12, "top": 10 },
  "tickets": { "mode": "warn" },
  "ai": { "provider": "openai", "baseUrl": "http://localhost:11434/v1", "model": "qwen2.5-coder" }
}
```

`"semgrep": true` em `collectors` torna o Semgrep obrigatório (avisa se não estiver instalado) e o liga também no pre-commit.

## Explicação por IA (`farol explain`)

Funciona com qualquer IA. Configure por variáveis de ambiente (que têm prioridade sobre o config). A chave **nunca** vai no arquivo de config.

| Fornecedor | Variáveis |
|---|---|
| Anthropic (Claude) | `FAROL_AI_API_KEY=sk-ant-...` (padrão: `claude-sonnet-5-5`) |
| OpenAI | `FAROL_AI_PROVIDER=openai` `FAROL_AI_API_KEY=...` `FAROL_AI_MODEL=gpt-4.1-mini` |
| Gemini | `FAROL_AI_PROVIDER=openai` `FAROL_AI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai` `FAROL_AI_MODEL=gemini-2.5-flash` |
| OpenRouter, Groq, DeepSeek, Azure... | `FAROL_AI_PROVIDER=openai` + `FAROL_AI_BASE_URL` + chave + modelo |
| **Ollama (local, grátis)** | `FAROL_AI_PROVIDER=openai` `FAROL_AI_BASE_URL=http://localhost:11434/v1` `FAROL_AI_MODEL=qwen2.5-coder` |

Por padrão, ele explica até 10 achados novos de severidade major ou maior (`--max 20`, `--all`). As respostas ficam em cache e aparecem no `report.html` quando você clica no achado, além de no `explain.md`.

⚠️ O trecho de código de cada achado é enviado ao provedor configurado. Para código da empresa, confira a política interna ou use um modelo local (Ollama). Achados de segredos nunca são enviados.

## Regras próprias

- **Semgrep:** crie arquivos YAML em `farol-rules/` na raiz do projeto ([sintaxe](https://semgrep.dev/docs/writing-rules/overview)). Exemplo:
  ```yaml
  rules:
    - id: token-no-localstorage
      languages: [typescript, javascript]
      severity: ERROR
      message: Não guarde token no localStorage (XSS). Use cookie httpOnly.
      metadata: { category: security }
      pattern: localStorage.setItem("token", $X)
  ```
- **ESLint:** em um projeto com `eslint.config.*` próprio, o Farol usa a config do projeto.
- **C#:** analisador Roslyn próprio em um pacote NuGet, referenciado no `Directory.Build.props`.

## .NET

O `farol init` cria um `Directory.Build.props` que adiciona os analisadores a todos os projetos, e um `farol.globalconfig` com as severidades (sem mexer no seu `.editorconfig`).

- As versões usam curinga (`10.*`). Para builds reproduzíveis, fixe a versão depois do primeiro restore.
- **SDKs antigos:** se aparecer o aviso CS9057 (analisador ignorado), fixe uma versão mais antiga do pacote nesse repo.
- **Central Package Management:** declare os pacotes como `<GlobalPackageReference>` com versão fixa.
- O `nuget-audit` requer SDK 7.0.200+.

## GitLab CI

Use o template em `templates/gitlab-ci.yml`. Nos MRs, o gate considera só o código novo, os achados aparecem no widget de Code Quality, o `report.html` fica nos artifacts e o histórico é mantido por cache.

## SonarQube Community (opcional)

```bash
sonar-scanner -Dsonar.sarifReportPaths=.farol/farol.sarif
```

## Saídas (`.farol/`)

| Arquivo | Uso |
|---|---|
| `report.html` | Relatório navegável: filtros, evolução no tempo, explicações de IA |
| `gl-code-quality.json` | Widget de Code Quality do GitLab |
| `farol.sarif` | SonarQube, extensão SARIF Viewer do VS Code |
| `findings.json` | Tudo normalizado (para scripts) |
| `history.jsonl` | Uma linha por análise (alimenta o gráfico) |

## Estrutura

```
src/cli.ts             comandos
src/runner.ts          execução paralela dos coletores, com progresso
src/collectors/*.ts    um arquivo por ferramenta → Finding[]
src/precision.ts       ignores, baseline, código novo, duplicatas
src/git.ts             diff e arquivos staged
src/ai.ts              cliente de IA (Anthropic / compatível com OpenAI)
src/commands/*.ts      doctor, explain, fix, hook, stats, open, report
src/report/*.ts        HTML, SARIF, GitLab, terminal
configs/ templates/    ESLint padrão, Directory.Build.props, globalconfig, CI
```
