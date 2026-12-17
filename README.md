# 🔦 Farol

Analisador de código próprio no estilo SonarQube, para projetos JS/TS (React, Angular, Vue, NestJS, Express...) e C#/.NET.
Ele orquestra ferramentas consolidadas, normaliza os achados, aplica um quality gate que olha **só para o código novo** e gera relatórios para você, para o GitLab e para o SonarQube.

## Instalação

```bash
npm install && npm run build && npm link     # dentro desta pasta
cd ../meu-projeto
farol init
```

## Comandos

| Comando | Para quê |
|---|---|
| `farol analyze` | Análise completa + gate. Abra `.farol/report.html` |
| `farol analyze --since origin/main` | Gate só no que mudou desde a main (no MR do GitLab isso é automático) |
| `farol baseline` | Aceita os problemas atuais; a partir daí o gate barra só os **novos** |
| `farol hook install` | Roda no pre-commit (só arquivos staged, em segundos) |
| `farol fix` | Correções automáticas (`eslint --fix`, `dotnet format`) |
| `farol explain` | Explica os achados com IA e sugere a correção |
| `farol stats` | Regras e arquivos que mais geram achados, para calibrar |
| `farol open` | Abre o último relatório no navegador |
| `farol report` | Regera o `report.html` |

Opções do `analyze`: `--only node|dotnet`, `--no-gate`, `--out <pasta>`, `--staged`, `--open` (abre o relatório no navegador ao terminar).

Para abrir sempre, coloque `"openReport": true` no `farol.config.json` (nunca abre no CI).

## O que ele analisa

| Stack | Coletor | O que encontra |
|---|---|---|
| JS/TS | `eslint` (+ typescript-eslint, sonarjs, react-hooks, react, angular-eslint) | Bugs, promises soltas, hooks errados, XSS, eval |
| JS/TS | `tsc` | Erros de tipo (o que quebraria o build) |
| JS/TS | `knip` | Arquivos, exports e dependências sem uso; imports quebrados |
| JS/TS | `audit` | Dependências npm vulneráveis |
| .NET | `dotnet-build` (analisadores .NET, SonarAnalyzer, Roslynator, Threading, Meziantou) | Null reference, deadlock async, IDisposable, SQL injection |
| .NET | `nuget-audit` | Pacotes NuGet vulneráveis |
| Ambos | `secrets` | Tokens, senhas e chaves no código (gitleaks se instalado, senão secretlint) |
| Ambos | `jscpd` | Código duplicado |
| Ambos | `semgrep` (opcional, `pip install semgrep`) | Regras de segurança extras + **regras próprias** em `farol-rules/` |
| Ambos | `coverage` | Lê `coverage/lcov.info` e `coverage.cobertura.xml`; aponta linhas novas sem teste |

Os plugins de framework ligam sozinhos conforme o `package.json` (React, Angular, NestJS...).

## Precisão: o gate só olha o que é novo

Um achado é **novo** quando não está no baseline e, havendo um diff, está numa linha alterada. Erros de compilação sempre contam, porque uma mudança pode quebrar outra linha.

- **Baseline:** rode `farol baseline` e faça commit do `farol.baseline.json`. Ideal para projetos antigos.
- **Código novo:** use `--since <ref>`. No MR do GitLab, o Farol usa a base do MR sozinho.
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
  "coverage": { "minPercent": null, "minNewCodePercent": 70 },
  "semgrep": { "configs": ["p/javascript", "p/owasp-top-ten"] },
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
src/collectors/*.ts    um arquivo por ferramenta → Finding[]
src/precision.ts       ignores, baseline, código novo, duplicatas
src/git.ts             diff e arquivos staged
src/ai.ts              cliente de IA (Anthropic / compatível com OpenAI)
src/commands/*.ts      explain, fix, hook, stats, report
src/report/*.ts        HTML, SARIF, GitLab, terminal
configs/ templates/    ESLint padrão, Directory.Build.props, globalconfig, CI
```
