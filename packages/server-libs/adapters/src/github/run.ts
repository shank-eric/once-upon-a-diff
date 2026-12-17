import { execFile } from 'node:child_process';

/** The gh binary: ONCE_UPON_GH when set (the tests' fake gh), else gh on PATH. */
const ghBinary = () => process.env.ONCE_UPON_GH || 'gh';

export interface GhOptions {
  timeout?: number;
  maxBuffer?: number;
  env?: NodeJS.ProcessEnv;
}

export function runGh(
  args: string[],
  { timeout = 20000, maxBuffer = 32 * 1024 * 1024, env = process.env }: GhOptions = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(ghBinary(), args, { env, timeout, maxBuffer }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error((stderr || err.message).trim().split('\n')[0]));
      } else {
        resolve(stdout);
      }
    });
  });
}

/** gh's stdout as JSON. Rejects with a short message when it isn't, never with the text itself. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("gh returned something that isn't JSON");
  }
}

const ghApi = (args: string[], options: GhOptions = {}): Promise<string> =>
  runGh(['api', ...args], options);

export async function ghApiJson<T = unknown>(
  path: string,
  { paginate = false, ...options }: GhOptions & { paginate?: boolean } = {},
): Promise<T> {
  const out = await ghApi(paginate ? [path, '--paginate'] : [path], options);
  return (
    paginate
      ? (parseJson(`[${out.trim().replace(/\]\s*\[/g, '],[')}]`) as unknown[]).flat()
      : parseJson(out)
  ) as T;
}

export async function ghGraphql<T = unknown>(
  query: string,
  variables: Record<string, string | number> = {},
  options: GhOptions = {},
): Promise<T> {
  const args = ['graphql', '-f', `query=${query}`];
  for (const [name, value] of Object.entries(variables)) {
    args.push(typeof value === 'number' ? '-F' : '-f', `${name}=${value}`);
  }
  return parseJson(await ghApi(args, options)) as T;
}

export function isGone(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /^no such (PR|repo)$|Could not resolve to a (PullRequest|Repository)/.test(text);
}

export type GraphqlErrors = { errors?: { message: string }[] };
/** The answer's error messages joined, or `fallback` when it has no data and says nothing: thrown by the call that finds the answer empty. */
export const failure = (out: GraphqlErrors, fallback: string) =>
  new Error(out.errors?.map((error) => error.message).join('; ') || fallback);

export interface Gh {
  api: <T>(path: string, options?: GhOptions & { paginate?: boolean }) => Promise<T>;
  graphql: <T>(
    query: string,
    variables?: Record<string, string | number>,
    options?: GhOptions,
  ) => Promise<T>;
  /** a GraphQL call whose errors are the call's: rejects with them, answers the data */
  graphqlData: <T>(
    query: string,
    variables: Record<string, string | number>,
    options: GhOptions,
  ) => Promise<T>;
  /** gh with these arguments (not `gh api`), stdout as text */
  run: (args: string[]) => Promise<string>;
}

/** `env` is read on every call (config.json can change what gh runs as while the bridge runs). */
export function ghThrough(env: () => NodeJS.ProcessEnv): Gh {
  const api: Gh['api'] = (path, options = {}) => ghApiJson(path, { ...options, env: env() });
  const graphql: Gh['graphql'] = (query, variables = {}, options = {}) =>
    ghGraphql(query, variables, { ...options, env: env() });
  return {
    api,
    graphql,
    graphqlData: async <T>(
      query: string,
      variables: Record<string, string | number>,
      options: GhOptions,
    ): Promise<T> => {
      const out = await graphql<GraphqlErrors & { data: T }>(query, variables, options);
      if (out.errors?.length) {
        throw failure(out, '');
      }
      return out.data;
    },
    run: (args) => runGh(args, { env: env() }),
  };
}
