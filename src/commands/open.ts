import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

/** Abre um arquivo no navegador padrão do sistema (sem esperar o navegador fechar). */
export function openInBrowser(file: string): boolean {
  if (!existsSync(file)) return false;
  const [cmd, args] =
    process.platform === 'win32' ? ['explorer.exe', [file]] :
    process.platform === 'darwin' ? ['open', [file]] :
    ['xdg-open', [file]];
  try {
    const child = spawn(cmd, args as string[], { detached: true, stdio: 'ignore' });
    child.on('error', () => { /* sem navegador (servidor/CI): ignora */ });
    child.unref();
    return true;
  } catch { return false; }
}

/** Não abre navegador em CI ou quando não há terminal interativo. */
export const canOpenBrowser = () => !process.env.CI && process.stdout.isTTY;
