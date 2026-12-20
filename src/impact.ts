import type { Category, Severity } from './types.js';

/**
 * Régua de severidade das regras de ESLint, pelo impacto na aplicação (não pelo "error"/"warn" da config):
 *
 * - critical: quebra em tempo de execução (ReferenceError, TypeError...) ou falha de segurança. Barra o gate.
 * - major:    comportamento errado provável (estado perdido, promise que nunca resolve, lógica sempre verdadeira).
 * - minor:    manutenção, performance ou risco baixo (código morto, render extra, complexidade).
 * - info:     estilo.
 *
 * Ordem da decisão: segurança → padrão frágil → contexto do achado → tabela RULE_IMPACT → prefixos → meta.type da regra.
 * O meta.type ('problem' | 'suggestion' | 'layout') vem do próprio ESLint e vale para qualquer plugin, então uma
 * regra fora da tabela ainda cai num nível coerente. A tabela existe para corrigir onde o meta.type erra.
 */

export type RuleType = 'problem' | 'suggestion' | 'layout';
export interface Impact { severity: Severity; category: Category; why: string; fragile?: boolean }

const SECURITY_RULES = /^(react\/no-danger|react\/jsx-no-target-blank|react\/jsx-no-script-url|no-eval|no-implied-eval|no-new-func|sonarjs\/(no-hardcoded-(passwords|ip|secrets)|code-eval|insecure-|pseudo-random|no-clear-text-protocols|cookie-no-httponly|unverified-|weak-ssl|hashing|encryption|os-command|sql-queries|xss|disabled-auto-escaping|no-unsafe-unzip|content-security-policy|link-with-target-blank))/;

/**
 * Padrão frágil: funciona hoje e quebra com uma mudança pequena. Não é crítico (não barra o gate),
 * para que "crítico" continue significando "bug provável".
 * - Hook dentro de if/loop/depois de return antecipado: funciona enquanto a condição não muda entre renders.
 * - Hook em função com nome minúsculo: o React não reconhece como componente, mas roda.
 * Ficam críticos os casos que quebram sempre: hook em classe, fora de componente (topo do módulo) e em função async.
 */
function fragileVariant(ruleId: string, message: string): boolean {
  if (ruleId === 'react-hooks/rules-of-hooks') return !/class component|at the top level|async function/i.test(message);
  return ruleId === '@typescript-eslint/return-await';
}

/** Achados cuja gravidade depende do código em volta, não só da regra. */
function contextual(ruleId: string, message: string): Impact | null {
  // JSON.parse de localStorage/sessionStorage: valor corrompido ou de versão antiga trava o app em toda abertura
  // (a mensagem genérica da regra também cita "localStorage" como exemplo: o marcador é "dado salvo no navegador")
  if (ruleId === 'farol/json-parse-in-try' && message.includes('dado salvo no navegador')) {
    return { severity: 'critical', category: 'bug', why: 'dado salvo no navegador corrompido trava o app até limpar o cache' };
  }
  return null;
}

const table: Record<string, Impact> = {};
const rate = (severity: Severity, category: Category, why: string, ids: string[]) => {
  for (const id of ids) table[id] = { severity, category, why };
};

// ---------- critical: quebra em tempo de execução ----------
rate('critical', 'bug', 'ReferenceError quando o trecho roda', ['no-undef', 'no-this-before-super']);
rate('critical', 'bug', 'TypeError em tempo de execução', [
  'no-const-assign', 'no-class-assign', 'no-obj-calls', 'no-new-native-nonconstructor', 'constructor-super',
  'no-unsafe-optional-chaining', 'sonarjs/updated-const-var', 'sonarjs/null-dereference', 'sonarjs/no-literal-call',
]);
rate('critical', 'bug', 'regex inválida lança SyntaxError ao executar', ['no-invalid-regexp', 'sonarjs/no-invalid-regexp']);
rate('critical', 'bug', 'o React lança erro ao renderizar', ['react/void-dom-elements-no-children']);
rate('critical', 'bug', 'setState no corpo do componente: loop de render ("Too many re-renders")', ['react-hooks/set-state-in-render', 'sonarjs/no-hook-setter-in-body']);
rate('critical', 'bug', 'estado mutado direto: a tela não atualiza e o valor se perde', ['react/no-direct-mutation-state']);
rate('critical', 'bug', 'hook fora de componente quebra sempre', ['react-hooks/rules-of-hooks']);
rate('critical', 'bug', 'promise sem tratamento: erro some e a operação fica pela metade', [
  '@typescript-eslint/no-floating-promises', '@typescript-eslint/no-misused-promises', '@typescript-eslint/await-thenable',
]);
rate('critical', 'bug', 'lança algo que não é Error: perde stack e quebra quem trata', ['@typescript-eslint/only-throw-error']);
rate('critical', 'bug', 'resultado sempre o mesmo: a condição ou o valor está errado', [
  'no-self-compare', 'no-constant-binary-expression', 'use-isnan', 'valid-typeof', 'no-cond-assign',
  'sonarjs/no-identical-expressions', 'sonarjs/no-identical-conditions', 'sonarjs/no-all-duplicated-branches',
]);
rate('critical', 'bug', 'valor descartado sem aviso', [
  'no-dupe-keys', 'no-func-assign', 'no-import-assign', 'sonarjs/no-element-overwrite', 'sonarjs/no-ignored-return',
  'sonarjs/no-use-of-empty-return-value',
]);
rate('critical', 'bug', 'finally/loop que nunca se comporta como escrito', ['no-unsafe-finally', 'no-unreachable-loop']);

// ---------- major: comportamento errado provável ----------
rate('major', 'bug', 'Promise que nunca rejeita: a tela fica esperando para sempre', ['no-async-promise-executor', 'no-promise-executor-return']);
rate('major', 'bug', 'switch cai no próximo case sem querer', ['no-fallthrough', 'sonarjs/no-fallthrough']);
rate('major', 'bug', 'componente recriado a cada render: perde estado e foco', ['react/no-unstable-nested-components', 'react-hooks/static-components']);
rate('major', 'bug', 'lista sem key: itens trocam de estado entre si', ['react/jsx-key']);
rate('major', 'bug', 'mutação de props/estado: a tela não reflete o valor', ['react-hooks/immutability']);
rate('major', 'bug', 'try/catch em volta de JSX não captura erro de render', ['react-hooks/error-boundaries']);
rate('major', 'bug', 'requisição sem timeout fica pendente para sempre', ['farol/fetch-needs-timeout']);
rate('major', 'bug', 'texto inválido derruba a tela', ['farol/json-parse-in-try']);
rate('major', 'bug', 'erro engolido: a tela segue como se tivesse dado certo', ['farol/no-swallowed-error']);
rate('major', 'bug', 'lógica que não faz o que parece', [
  'sonarjs/no-collection-size-mischeck', 'sonarjs/no-in-misuse', 'sonarjs/no-array-delete', 'sonarjs/no-misleading-array-reverse',
  'sonarjs/no-alphabetical-sort', 'sonarjs/index-of-compare-to-positive-number', 'sonarjs/no-equals-in-for-termination',
  'sonarjs/updated-loop-counter', 'sonarjs/misplaced-loop-counter', 'sonarjs/no-same-line-conditional',
  'sonarjs/no-unenclosed-multiline-block', 'sonarjs/arguments-order', 'sonarjs/no-gratuitous-expressions',
  'sonarjs/no-empty-collection', 'sonarjs/no-unthrown-error', 'no-global-assign',
  '@typescript-eslint/no-base-to-string', '@typescript-eslint/switch-exhaustiveness-check',
]);
rate('major', 'bug', 'hook de ciclo de vida que o Angular não chama', ['@angular-eslint/no-lifecycle-call', '@angular-eslint/contextual-lifecycle', '@angular-eslint/no-output-native']);

// ---------- minor: manutenção, performance, risco baixo ----------
rate('minor', 'bug', 'dependência faltando às vezes lê valor velho; corrigir em massa pode criar loop. Revise no código novo', ['react-hooks/exhaustive-deps']);
rate('minor', 'bug', 'só afeta listas que reordenam ou removem itens', ['react/no-array-index-key']);
rate('minor', 'code-smell', 'render extra ou código incompatível com o React Compiler', [
  'react-hooks/set-state-in-effect', 'react-hooks/refs', 'react-hooks/purity',
]);
rate('minor', 'code-smell', 'performance: novo objeto a cada render re-renderiza quem consome o contexto', ['react/jsx-no-constructed-context-values']);
rate('minor', 'code-smell', 'código morto ou redundante', [
  'no-unused-vars', '@typescript-eslint/no-unused-vars', 'no-unused-private-class-members', 'no-empty-pattern', 'no-unused-labels',
  'sonarjs/no-dead-store', 'sonarjs/no-redundant-assignments', 'sonarjs/no-unused-collection', 'sonarjs/unused-import',
  'sonarjs/no-identical-functions', 'sonarjs/no-duplicated-branches', 'sonarjs/no-invariant-returns', 'sonarjs/no-useless-react-setstate',
]);
rate('minor', 'code-smell', 'risco baixo na prática', [
  'eqeqeq', 'no-prototype-builtins', 'no-control-regex', 'no-irregular-whitespace', 'no-useless-backreference', 'no-debugger',
  'no-case-declarations', 'no-redeclare', 'no-shadow-restricted-names', 'react/no-children-prop',
  '@typescript-eslint/ban-ts-comment', '@typescript-eslint/no-unsafe-function-type', '@typescript-eslint/no-wrapper-object-types',
  '@typescript-eslint/no-unnecessary-condition', '@typescript-eslint/prefer-promise-reject-errors',
  '@typescript-eslint/use-unknown-in-catch-callback-variable', '@angular-eslint/no-input-rename',
  'sonarjs/no-globals-shadowing', 'sonarjs/no-parameter-reassignment', 'sonarjs/bitwise-operators', 'sonarjs/no-delete-var',
]);
rate('minor', 'code-smell', 'tipo any se espalhando: perde a checagem de tipo, mas não quebra sozinho. A causa é o no-explicit-any', [
  '@typescript-eslint/no-unsafe-assignment', '@typescript-eslint/no-unsafe-member-access', '@typescript-eslint/no-unsafe-call',
  '@typescript-eslint/no-unsafe-argument', '@typescript-eslint/no-unsafe-return',
]);
rate('minor', 'vulnerability', 'ponto de atenção de segurança, depende do uso', ['sonarjs/no-os-command-from-path']);

// ---------- info: estilo ----------
rate('info', 'code-smell', 'estilo', [
  'no-extra-boolean-cast', 'no-useless-escape', 'no-regex-spaces', '@typescript-eslint/no-require-imports',
  'sonarjs/prefer-single-boolean-return', 'sonarjs/no-redundant-boolean', 'sonarjs/prefer-while', 'sonarjs/no-small-switch',
  'sonarjs/concise-regex', 'sonarjs/single-char-in-character-classes', 'sonarjs/single-character-alternation',
  'sonarjs/prefer-promise-shorthand', 'sonarjs/no-redundant-jump', 'sonarjs/use-type-alias', 'sonarjs/redundant-type-aliases',
  'sonarjs/prefer-regexp-exec', 'sonarjs/no-nested-template-literals',
]);

export const RULE_IMPACT: Readonly<Record<string, Impact>> = table;

/** Famílias inteiras de regras. */
const PREFIX_IMPACT: [string, Impact][] = [
  ['jsx-a11y/', { severity: 'minor', category: 'code-smell', why: 'acessibilidade' }],
  ['sonarjs/aws-', { severity: 'major', category: 'vulnerability', why: 'infraestrutura exposta ou sem criptografia' }],
];

const BY_TYPE: Record<RuleType, Impact> = {
  problem: { severity: 'major', category: 'bug', why: 'a regra se declara "problem": provável erro de execução ou lógica' },
  suggestion: { severity: 'minor', category: 'code-smell', why: 'a regra se declara "suggestion": melhoria de código' },
  layout: { severity: 'info', category: 'code-smell', why: 'formatação' },
};
const UNKNOWN: Impact = { severity: 'minor', category: 'code-smell', why: 'regra sem classificação' };

export function classifyEslint(ruleId: string, message = '', ruleType?: RuleType): Impact {
  if (SECURITY_RULES.test(ruleId)) {
    return { severity: ruleId.startsWith('react/') ? 'major' : 'critical', category: 'vulnerability', why: 'segurança' };
  }
  if (fragileVariant(ruleId, message)) {
    return { severity: 'major', category: 'bug', why: 'funciona hoje, mas quebra com uma mudança pequena', fragile: true };
  }
  const known = contextual(ruleId, message) ?? table[ruleId] ?? PREFIX_IMPACT.find(([p]) => ruleId.startsWith(p))?.[1];
  if (known) return { ...known };
  return { ...((ruleType && BY_TYPE[ruleType]) || UNKNOWN) };
}
