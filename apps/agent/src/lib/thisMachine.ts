// The one way the agent tells an address on the machine it runs on from any
// other, for what may only be shared with this machine.

const THIS_MACHINE = ['localhost', '127.0.0.1', '[::1]'];

/** Whether a parsed http(s) URL names this machine: localhost, 127.0.0.1 or [::1]. */
export function isThisMachine(url: URL): boolean {
  return THIS_MACHINE.includes(url.hostname);
}
