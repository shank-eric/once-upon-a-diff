import { existsSync } from 'node:fs';
import path from 'node:path';
import { modeOfFile, tokenFile } from '@once-upon-a-diff/foundation/settings';
import { listenerPid } from '@once-upon-a-diff/adapters/os';
import { LAUNCH_LABEL } from '@once-upon-a-diff/adapters/launch-agent';
import { readExtensionSeen } from '../bridge.ts';
import { type Check, type Env, type Finding, localTime, lookAt } from './finding.ts';

/** The config and the token file when both are there: the config's mode, the token's, and which of them is too open. */
function configFinding({ home, port }: Env): Finding {
  const cfgFile = path.join(home, 'config.json');
  const tokenPath = tokenFile(home);
  const mode = modeOfFile(cfgFile);
  const tokenMode = modeOfFile(tokenPath);
  const wide = [
    ...(mode && mode !== '600' ? [cfgFile] : []),
    ...(tokenMode && tokenMode !== '600' ? [tokenPath] : []),
  ];
  return {
    level: wide.length ? 'WARN' : 'PASS',
    name: 'Config and token',
    detail: `${tokenPath} (mode ${tokenMode}), ${cfgFile} (mode ${mode}), port ${port}`,
    fix: wide.length ? `chmod 600 ${wide.join(' ')}` : null,
  };
}

/** Config and token: the token is in its own file, config.json holds none. */
export const tokenCheck: Check = (env) => {
  if (env.cfg.token) {
    return [configFinding(env)];
  }
  const detail = `${tokenFile(env.home)} has no token`;
  return [{ level: 'FAIL', name: 'Token', detail, fix: 'Run: once-upon setup' }];
};

/** The bridge's health, asked again for `wait` seconds when it does not answer: a bridge just started may not be listening yet. */
async function bridgeHealth(
  fetchHealth: Env['fetchHealth'],
  port: number,
  token: string | undefined,
  wait: number,
) {
  let health = await fetchHealth(port, token);
  const deadline = Date.now() + wait * 1000;
  while (!health && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    health = await fetchHealth(port, token);
  }
  return health;
}

/** The bridge: process, port, token. */
export const bridgeCheck: Check = async ({ port, cfg, wait, fetchHealth }) => {
  const health = await bridgeHealth(fetchHealth, port, cfg.token, wait);
  const proc = listenerPid(port);
  if (!health) {
    return [
      {
        level: 'FAIL',
        name: 'Bridge',
        detail: proc
          ? `port ${port} is taken by pid ${proc.pid} (${proc.command}), which didn't answer`
          : `nothing is listening on 127.0.0.1:${port}`,
        fix: 'Start it: once-upon serve (leave it running, or run it with nohup)',
      },
    ];
  }
  if (health.status === 401) {
    return [
      {
        level: 'FAIL',
        name: 'Bridge token',
        detail: `the bridge on ${port} rejects this config's token${proc ? ` (pid ${proc.pid})` : ''}`,
        fix: 'Restart the bridge so it reads the token file again, and paste the same token into the extension options',
      },
    ];
  }
  if (health.body?.name === 'once-upon-bridge') {
    return [
      {
        level: 'PASS',
        name: 'Bridge',
        detail: `running on 127.0.0.1:${port}, version ${health.body.version}${proc ? `, pid ${proc.pid}` : ''}`,
      },
      // the bridge checks the board it last built (no rebuild); a bridge too old to say reports nothing
      ...(health.body.board_problems
        ? [
            lookAt(
              'Board invariants',
              health.body.board_problems,
              'every card shows once, a held card is On hold, every open run shows on its card, and its column is the one card status gives',
            ),
          ]
        : []),
    ];
  }
  return [
    {
      level: 'FAIL',
      name: 'Bridge',
      detail: `something else answers on port ${port} (HTTP ${health.status})`,
      fix: 'Pick another port: set "port" in config.json, restart the bridge, and change it in the extension options',
    },
  ];
};

/** Whether the bridge's LaunchAgent starts it at login, and still points at files that are there. */
export const launchAgentCheck: Check = async ({ port, launchAgent }) => {
  const facts = await launchAgent();
  if (!facts.available) {
    return [];
  }
  const name = 'Bridge at login';
  const reinstall = 'Run: once-upon install-launch-agent (on Node 24, from the main checkout)';
  if (!facts.fileExists) {
    return [
      {
        level: 'WARN',
        name,
        detail: `no LaunchAgent (${facts.file}): after a reboot nothing starts the bridge`,
        fix: 'Run: once-upon install-launch-agent',
      },
    ];
  }
  if (!facts.loaded) {
    return [
      {
        level: 'WARN',
        name,
        detail: `${facts.file} is there but launchd has not loaded it`,
        fix: `Run: launchctl bootstrap gui/${facts.uid} ${facts.file} (or ${reinstall})`,
      },
    ];
  }
  const gone = [facts.program, facts.workingDirectory].filter(
    (found): found is string => !!found && !existsSync(found),
  );
  if (gone.length > 0) {
    return [
      {
        level: 'WARN',
        name,
        detail: `the LaunchAgent runs ${gone.join(' and ')}, which is not there any more`,
        fix: reinstall,
      },
    ];
  }
  const listener = listenerPid(port);
  const handStarted = listener !== null && Number(listener.pid) !== facts.pid;
  if (handStarted) {
    return [
      {
        level: 'INFO',
        name,
        detail: `starts at login (${LAUNCH_LABEL}), but a bridge started by hand (pid ${listener.pid}) holds port ${port}; the next deploy restarts it under launchd`,
      },
    ];
  }
  if (facts.pid === null) {
    return [
      {
        level: 'WARN',
        name,
        detail: `launchd has ${LAUNCH_LABEL} loaded but it is not running, and nothing holds port ${port}`,
        fix: `Run: launchctl kickstart -k gui/${facts.uid}/${LAUNCH_LABEL} (or ${reinstall})`,
      },
    ];
  }
  return [
    {
      level: 'PASS',
      name,
      detail: `starts at login (${LAUNCH_LABEL}), loaded, pid ${facts.pid}`,
    },
  ];
};

/** The proxy in front of the bridge (puma-dev): the bridge refuses a client that is not this machine, but the proxy itself should not accept one either. */
export const proxyCheck: Check = ({ pumaDevLink, proxyListeners }) => {
  if (!existsSync(pumaDevLink)) {
    return [];
  }
  const open = [80, 443].flatMap((proxyPort) =>
    proxyListeners(proxyPort).map((host) => `${host}:${proxyPort}`),
  );
  return [
    {
      level: open.length ? 'INFO' : 'PASS',
      name: 'Proxy',
      detail: open.length
        ? `puma-dev listens on all interfaces (${open.join(', ')}); the bridge refuses non-loopback clients`
        : 'puma-dev listens on this machine only (or is not running)',
    },
  ];
};

/** The extension: the bridge records when it last heard from it. */
export const extensionCheck: Check = ({ home }) => {
  const seen = readExtensionSeen(home);
  if (seen) {
    return [
      {
        level: 'PASS',
        name: 'Extension',
        detail: `last talked to the bridge ${localTime(seen.at)} (${seen.origin})`,
      },
    ];
  }
  return [
    {
      level: 'WARN',
      name: 'Extension',
      detail: 'the bridge has never heard from the extension',
      fix: 'yarn build, then chrome://extensions → Load unpacked → packages/client/extension/.output/chrome-mv3, then in its options paste the port and token and click Test connection',
    },
  ];
};
