// Carregado com "node --require" antes do ESLint: faz o typescript-eslint usar o TypeScript do projeto
// (pasta em FAROL_TS_DIR) em vez do que vem com o Farol. Sem a variável, não faz nada.
const Module = require('node:module');
const dir = process.env.FAROL_TS_DIR;
if (dir) {
  const original = Module._resolveFilename;
  Module._resolveFilename = function (request, parent, isMain, options) {
    if (request === 'typescript' || request.startsWith('typescript/')) {
      try { return original.call(this, request, parent, isMain, { ...options, paths: [dir] }); } catch { /* cai no do Farol */ }
    }
    return original.call(this, request, parent, isMain, options);
  };
}
