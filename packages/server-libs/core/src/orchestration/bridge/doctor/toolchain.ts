import { ALL_WINDOWS, windowText } from '@once-upon-a-diff/foundation/windows';
import { MIN_NODE_MAJOR, nodeVersionProblem } from '@once-upon-a-diff/foundation/node-version.mjs';
import { gitVersionProblem, MIN_GIT } from '@once-upon-a-diff/foundation/git-version';
import { type Check, type Finding } from './finding.ts';

/** Node: the CLI's entry stops an older one, but not a .ts file run directly with a type-stripping flag. */
export const nodeCheck: Check = ({ nodeVersion }) => {
  const problem = nodeVersionProblem(nodeVersion);
  return [
    {
      level: problem ? 'FAIL' : 'PASS',
      name: 'Node',
      detail: `v${nodeVersion} at ${process.execPath}${problem ? `, needs ${MIN_NODE_MAJOR} or newer` : ''}`,
      fix: problem
        ? `Run fnm use or nvm use in the once-upon-a-diff repo (.nvmrc says ${MIN_NODE_MAJOR}), or fnm exec --using=${MIN_NODE_MAJOR} once-upon doctor`
        : null,
    },
  ];
};

/** git: every outside ref is passed after --end-of-options, which rev-parse takes from 2.30. */
export const gitCheck: Check = ({ gitVersion }) => {
  const problem = gitVersionProblem(gitVersion);
  const found = gitVersion
    ? `${gitVersion}${problem ? `, ${problem}` : ''}`
    : 'git was not found to ask its version';
  return [
    {
      level: problem ? 'FAIL' : 'PASS',
      name: 'git',
      detail: found,
      fix: problem
        ? `Install git ${MIN_GIT.major}.${MIN_GIT.minor} or newer (brew install git, or your package manager)`
        : null,
    },
  ];
};

/** The one list of time windows (foundation's ALL_WINDOWS), as `name value` pairs on one INFO line, so a reader sees what counts as live. */
export function windowsCheck(): Finding[] {
  return [
    {
      level: 'INFO',
      name: 'Windows',
      detail: ALL_WINDOWS.map((row) => `${row.name} ${windowText(row.millis)}`).join(', '),
    },
  ];
}
