// The git runner the composite actions' modules are given, so their tests can
// hand them another one.
import { execFile } from 'node:child_process';

/**
 * Runs git in `cwd`, resolving to its exit code and output rather than rejecting
 * on a non-zero exit. With `timeoutSeconds`, a command still running after it is
 * stopped and rejected, so a stalled fetch or push fails with its name.
 */
export function gitIn(cwd, { env = process.env, timeoutSeconds = 0 } = {}) {
  return (args) =>
    new Promise((resolve, reject) => {
      const options = { cwd, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: timeoutSeconds * 1000 };
      execFile('git', args, options, (error, stdout, stderr) => {
        if (error?.killed) reject(new Error(`git ${args[0]} gave no answer within ${timeoutSeconds}s`));
        else if (error && typeof error.code !== 'number') reject(error);
        else resolve({ code: error ? error.code : 0, stdout, stderr });
      });
    });
}
