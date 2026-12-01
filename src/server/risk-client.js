import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { InputError } from './config.js';

export function connectRiskService(directory) {
  const token = randomUUID();
  const service = fork(fileURLToPath(new URL('./risk-service.js', import.meta.url)), ['--workbench-worker'], {
    env: { ...process.env, COST_RISK_DIRECTORY: directory, COST_RISK_TOKEN: token },
    windowsHide: true,
  });
  let port;
  service.on('message', (message) => { port = message.port; });
  service.on('error', (error) => console.error('Risk service:', error.name));
  service.on('exit', () => { port = undefined; });
  return {
    close() { if (service.connected) service.disconnect(); },
    async call(path, options = {}) {
      if (!port) throw new InputError('历史风险服务暂不可用。', 503);
      try {
        const { headers, ...rest } = options;
        return await fetch(`http://127.0.0.1:${port}/${path}`, {
          signal: AbortSignal.timeout(path === 'import' ? 240000 : 5000),
          headers: { ...headers, Authorization: 'Bearer ' + token },
          ...rest,
        });
      } catch {
        throw new InputError('历史风险服务未返回结果。', 503);
      }
    },
  };
}
