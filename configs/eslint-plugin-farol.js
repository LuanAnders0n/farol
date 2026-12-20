// Regras próprias do Farol: padrões que derrubam aplicação em produção e que as ferramentas padrão não pegam.
// Só sintaxe (sem informação de tipo): rápidas e funcionam em JS e TS.

const isInsideTry = (node) => {
  for (let p = node.parent, child = node; p; child = p, p = p.parent) {
    // dentro do bloco "try" (não do catch/finally) de um try que tem catch
    if (p.type === 'TryStatement' && p.block === child && p.handler) return true;
    // a função foi passada para .then/.catch de uma promise: o erro vira rejeição tratável
    if (p.type === 'FunctionDeclaration' || p.type === 'FunctionExpression' || p.type === 'ArrowFunctionExpression') return false;
  }
  return false;
};

const isConsoleCall = (stmt) =>
  stmt.type === 'ExpressionStatement' && stmt.expression.type === 'CallExpression' &&
  stmt.expression.callee.type === 'MemberExpression' && stmt.expression.callee.object.type === 'Identifier' &&
  stmt.expression.callee.object.name === 'console';

const hasProp = (obj, name) => obj.type === 'ObjectExpression' && obj.properties.some((p) =>
  p.type === 'SpreadElement' || (p.type === 'Property' && ((p.key.type === 'Identifier' && p.key.name === name) || (p.key.type === 'Literal' && p.key.value === name))));

const BROWSER_STORAGE = /\b(localStorage|sessionStorage)\b/;

/**
 * O texto vem de localStorage/sessionStorage? Olha o próprio argumento e, a um passo de distância,
 * a variável ou a função do mesmo arquivo que o produz: JSON.parse(getUser()) com getUser() lendo o localStorage.
 */
const readsBrowserStorage = (context, arg) => {
  const sourceCode = context.sourceCode ?? context.getSourceCode();
  if (BROWSER_STORAGE.test(sourceCode.getText(arg))) return true;
  const name = arg.type === 'Identifier' ? arg.name
    : arg.type === 'CallExpression' && arg.callee.type === 'Identifier' ? arg.callee.name : null;
  if (!name) return false;
  let variable = null;
  for (let scope = sourceCode.getScope ? sourceCode.getScope(arg) : context.getScope(); scope && !variable; scope = scope.upper) {
    variable = scope.set.get(name) ?? null;
  }
  const def = variable?.defs[0];
  // parâmetro e import: a origem está em outro lugar
  if (!def || (def.type !== 'Variable' && def.type !== 'FunctionName')) return false;
  const origin = def.type === 'Variable' ? def.node.init : def.node;
  return !!origin && BROWSER_STORAGE.test(sourceCode.getText(origin));
};

export default {
  meta: { name: 'eslint-plugin-farol', version: '1.0.0' },
  rules: {
    'json-parse-in-try': {
      meta: { type: 'problem', docs: { description: 'JSON.parse lança exceção com texto inválido: precisa de try/catch' }, schema: [] },
      create(context) {
        return {
          CallExpression(node) {
            const c = node.callee;
            if (c.type === 'MemberExpression' && c.object.type === 'Identifier' && c.object.name === 'JSON' &&
                c.property.type === 'Identifier' && c.property.name === 'parse' && !isInsideTry(node)) {
              // a régua (src/impact.ts) reconhece "dado salvo no navegador" nesta mensagem e marca como crítico.
              // A mensagem genérica fica como era: mudar o texto mudaria o fingerprint dos achados já existentes.
              const message = node.arguments[0] && readsBrowserStorage(context, node.arguments[0])
                ? 'JSON.parse de dado salvo no navegador (localStorage/sessionStorage) fora de try/catch: um valor corrompido ou de uma versão antiga do app derruba a tela toda vez que ela abre, até o usuário limpar o navegador. Envolva em try/catch e descarte o valor inválido.'
                : 'JSON.parse fora de try/catch: um texto inválido (localStorage, resposta de API) derruba a tela. Envolva em try/catch ou valide antes.';
              context.report({ node, message });
            }
          },
        };
      },
    },
    'fetch-needs-timeout': {
      meta: { type: 'problem', docs: { description: 'fetch e axios sem timeout podem travar para sempre' }, schema: [] },
      create(context) {
        return {
          CallExpression(node) {
            const c = node.callee;
            if (c.type === 'Identifier' && c.name === 'fetch') {
              const opts = node.arguments[1];
              // sem segundo argumento, ou objeto literal sem "signal": sem como cancelar
              if (!opts || (opts.type === 'ObjectExpression' && !hasProp(opts, 'signal'))) {
                context.report({ node, message: 'fetch sem timeout: se a API não responder, a requisição fica pendente para sempre. Use { signal: AbortSignal.timeout(15000) }.' });
              }
            }
            if (c.type === 'MemberExpression' && c.object.type === 'Identifier' && c.object.name === 'axios' &&
                c.property.type === 'Identifier' && c.property.name === 'create') {
              const cfg = node.arguments[0];
              if (!cfg || (cfg.type === 'ObjectExpression' && !hasProp(cfg, 'timeout'))) {
                context.report({ node, message: 'axios.create sem timeout: o padrão do axios é esperar para sempre. Defina timeout (ex.: 15000).' });
              }
            }
          },
        };
      },
    },
    'no-swallowed-error': {
      meta: { type: 'problem', docs: { description: 'catch que só loga ou ignora esconde a falha' }, schema: [] },
      create(context) {
        const report = (node, what) => context.report({ node, message: `${what} engole o erro: a tela segue como se tivesse dado certo. Mostre um estado de erro, relance ou trate.` });
        return {
          CatchClause(node) {
            const body = node.body.body;
            // vazio já é pego pelo no-empty; aqui: só console.*
            if (body.length > 0 && body.every(isConsoleCall)) report(node, 'catch que só faz console');
          },
          CallExpression(node) {
            const c = node.callee;
            if (c.type !== 'MemberExpression' || c.property.type !== 'Identifier' || c.property.name !== 'catch') return;
            const fn = node.arguments[0];
            if (!fn || (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression')) return;
            const b = fn.body;
            const empty = b.type === 'BlockStatement' ? b.body.length === 0 || b.body.every(isConsoleCall)
              : (b.type === 'Identifier' && b.name === 'undefined') || (b.type === 'CallExpression' && isConsoleCall({ type: 'ExpressionStatement', expression: b }));
            if (empty) report(node, '.catch() vazio ou só com console');
          },
        };
      },
    },
  },
};
