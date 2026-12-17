export type Severity = 'blocker' | 'critical' | 'major' | 'minor' | 'info';
export type Category = 'bug' | 'vulnerability' | 'code-smell' | 'duplication' | 'dependency' | 'coverage';
/** node = qualquer projeto JS/TS (React, Vite, Angular, NestJS, Express...) */
export type Stack = 'node' | 'dotnet';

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
  /** Abre o report.html no navegador ao fim do analyze (fora do CI) */
  openReport?: boolean;
  ai: {
    provider: 'anthropic' | 'openai';
    baseUrl?: string;
    model?: string;
  };
}

export const SEVERITY_ORDER: Severity[] = ['blocker', 'critical', 'major', 'minor', 'info'];
