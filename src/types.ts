export type Severity = 'blocker' | 'critical' | 'major' | 'minor' | 'info';
export type Category = 'bug' | 'vulnerability' | 'code-smell' | 'duplication' | 'dependency' | 'coverage' | 'license';
/** node = qualquer projeto JS/TS (React, Vite, Angular, NestJS, Express...) */
export type Stack = 'node' | 'dotnet' | 'python' | 'java';

export interface Finding {
  tool: string;
  ruleId: string;
  message: string;
  severity: Severity;
  category: Category;
  /** Caminho relativo à raiz do repositório, com "/" */
  file: string;
  line: number;
  endLine?: number;
  column?: number;
  /** Hash estável (sem número de linha) para acompanhar a issue entre commits */
  fingerprint: string;
  helpUri?: string;
  /** Itens extras mostrados ao expandir o achado no relatório (ex.: lista de CVEs) */
  details?: string[];
  /** false = já existia (baseline) ou fora das linhas alteradas; undefined = sem referência, conta como novo */
  isNew?: boolean;
  /** Outras ferramentas que acusaram o mesmo problema na mesma linha */
  alsoReportedBy?: string[];
  /**
   * Padrão frágil: funciona hoje, mas quebra fácil com uma mudança (ex.: hook chamado dentro de if).
   * Fica como major (não barra o gate). Sem a marca, um bug crítico é "bug provável".
   */
  fragile?: boolean;
  /** Por que o achado tem essa severidade (régua de impacto). Fora do fingerprint. */
  why?: string;
}

export interface CollectorResult {
  tool: string;
  findings: Finding[];
  /** Problemas da própria ferramenta (não instalou, quebrou...). */
  warnings: string[];
  metrics?: Record<string, number>;
  /** Ferramenta essencial que não conseguiu rodar: reprova o gate (análise incompleta não pode passar) */
  failed?: boolean;
}

export interface Context {
  root: string;
  outDir: string;
  config: FarolConfig;
  /** Modo pre-commit: só estes arquivos (caminhos absolutos) */
  files?: string[];
  /** Linhas alteradas por arquivo (relativo à raiz), quando há referência de "código novo" */
  changed?: ChangedLines;
}

export type ChangedLines = Map<string, Set<number>>;

export interface IgnoreRule { rule?: string; path?: string; fingerprint?: string; reason: string }

export interface FarolConfig {
  /** Severidades que quebram o pipeline */
  failOn: Severity[];
  /** Percentual máximo de duplicação; null = só reporta */
  maxDuplicationPercent: number | null;
  /** Pastas/globs ignorados por todos os coletores */
  ignore: string[];
  /** Liga/desliga coletores individualmente */
  collectors: Partial<Record<string, boolean>>;
  /** Sobrescreve a severidade de uma regra: { "sonarjs/no-ignored-return": "critical" } */
  severityOverrides: Record<string, Severity>;
  /** Caminho da solução .NET (se houver mais de uma) */
  dotnetSolution?: string;
  coverage: {
    /** Arquivos lcov (JS). Padrão: coverage/lcov.info */
    lcov?: string[];
    /** Arquivos Cobertura (.NET/coverlet). Padrão: procura coverage.cobertura.xml */
    cobertura?: string[];
    /** Cobertura mínima geral (%), null = só reporta */
    minPercent: number | null;
    /** Cobertura mínima das linhas novas (%), null = só reporta */
    minNewCodePercent: number | null;
  };
  semgrep: {
    /** Configs do Semgrep. Padrão por stack: p/javascript, p/typescript, p/csharp */
    configs?: string[];
  };
  /** Quantos coletores rodam ao mesmo tempo (padrão: 2; 1 = em sequência) */
  parallel?: number;
  licenses: {
    /** Licenças proibidas (glob, ex.: "GPL-*"). Reprovam o gate. */
    deny: string[];
    /** Licenças que só geram aviso (copyleft fraco) */
    warn: string[];
    /** Pacotes liberados mesmo com licença proibida: { "nome": "motivo" } */
    exceptions: Record<string, string>;
  };
  /** Smoke test do front: abre as rotas num navegador e procura quebras */
  smoke: {
    /** Endereço base do app (ex.: http://localhost:5173) */
    url?: string;
    /** Comando para subir o app se ele não estiver no ar (ex.: "pnpm dev" ou "pnpm preview") */
    start?: string;
    /** Rotas extras (as do código e as encontradas navegando entram sozinhas) */
    routes?: string[];
    /** Valores para rotas dinâmicas: { "id": "1" } preenche /usuarios/[id] e /usuarios/:id */
    params?: Record<string, string>;
    /** Máximo de páginas visitadas (padrão 30) */
    maxPages?: number;
    /** Mensagens de console a ignorar (regex) */
    ignoreConsole?: string[];
    /** URLs de requisição cujas falhas ignorar (regex), ex.: analytics */
    ignoreRequests?: string[];
    /** Cabeçalhos extras; ${VAR} vira variável de ambiente (ex.: "Bearer ${FAROL_SMOKE_TOKEN}") */
    headers?: Record<string, string>;
    /** Botões extras que abrem modal, por rota: [{ "route": "/pedidos", "selector": "#novo-pedido" }] */
    clicks?: Array<{ route?: string; selector: string }>;
    /** Rodar também dentro do "farol analyze" (padrão: só no "farol smoke") */
    inAnalyze?: boolean;
  };
  /** Regras de arquitetura: quem não pode depender de quem */
  architecture: {
    /** JS/TS, por caminho (glob): { "from": "src/components/**", "to": "src/api/**", "reason": "..." } */
    rules: Array<{ from: string; to: string; reason: string }>;
    /** .NET, por nome de projeto (glob): { "from": "*.Domain", "to": "*.Infrastructure", "reason": "..." } */
    dotnet: Array<{ from: string; to: string; reason: string }>;
  };
  /** Modo estrito no código novo: problemas que o modo estrito acusaria barram só nas linhas alteradas */
  strict: {
    typescript: boolean;
    dotnet: boolean;
    /** Severidade dos achados estritos nas linhas novas (padrão: critical, ou seja, barra) */
    severity: Severity;
  };
  java: {
    /** Ruleset do PMD (padrão: rulesets/java/quickstart.xml) */
    pmdRuleset?: string;
  };
  docker: {
    /** Imagem para o Trivy varrer (ex.: "minha-api:latest"). Sem isso, só o Dockerfile é analisado. */
    image?: string;
  };
  /**
   * Gate só no código novo, mesmo sem baseline: compara com a base do MR, o push anterior (CI)
   * ou a branch principal. Na própria branch principal, sem push anterior, vale o que não foi commitado.
   */
  newCodeOnly?: boolean;
  /** Ranking "por onde começar": histórico do git × achados */
  hotspots: {
    /** Meses de histórico considerados (padrão 12) */
    months: number;
    /** Quantos arquivos mostrar (padrão 10) */
    top: number;
    /** Regex (sem diferenciar maiúsculas) que marca um commit/branch como correção */
    fixPattern: string;
  };
  /** Padrão de citar o chamado no commit, na branch ou no título do MR */
  tickets: {
    /** Regex do número do chamado (padrão: ADAM-123 ou #456) */
    pattern: string;
    /** off = não verifica · warn = avisa · block = barra o commit/MR sem chamado */
    mode: 'off' | 'warn' | 'block';
  };
  /** Abre o report.html no navegador ao fim do analyze (fora do CI) */
  openReport?: boolean;
  ai: {
    provider: 'anthropic' | 'openai';
    baseUrl?: string;
    model?: string;
  };
}

export const SEVERITY_ORDER: Severity[] = ['blocker', 'critical', 'major', 'minor', 'info'];
