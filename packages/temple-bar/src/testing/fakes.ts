// In-memory fakes for every seam, for tests only. Excluded from the built
// package (tsconfig.build.json).

import type { Context } from "../context.ts";
import type { ClockSeam } from "../seams/clock.ts";
import type { GhResult, GhSeam } from "../seams/gh.ts";
import type { GitResult, GitSeam } from "../seams/git.ts";
import type { HttpResult, HttpSeam } from "../seams/http.ts";
import type { Writer } from "../seams/io.ts";
import type { ProcRunOptions, ProcSeam } from "../seams/proc.ts";
import type { ConfirmResult, PromptSeam } from "../seams/prompt.ts";
import { createFakeFs } from "./fake-fs.ts";

export { createFakeFs, type FakeFs } from "./fake-fs.ts";

interface RecordedCall {
  readonly args: readonly string[];
  readonly cwd: string;
}

type RecordedGitCall = RecordedCall & { readonly input?: string };

export interface FakeGit extends GitSeam {
  readonly calls: RecordedGitCall[];
}

export function createFakeGit(
  script: (args: readonly string[], cwd: string) => GitResult = () => ({
    code: 0,
    stdout: "",
    stderr: "",
  }),
): FakeGit {
  const calls: RecordedGitCall[] = [];
  return {
    calls,
    run(args, cwd, input) {
      calls.push(input === undefined ? { args, cwd } : { args, cwd, input });
      return Promise.resolve(script(args, cwd));
    },
  };
}

interface RecordedGhCall extends RecordedCall {
  readonly input?: string;
}

export interface FakeGh extends GhSeam {
  readonly calls: RecordedGhCall[];
}

export function createFakeGh(
  script: (args: readonly string[], cwd: string) => GhResult = () => ({
    code: 0,
    stdout: "",
    stderr: "",
    notFound: false,
  }),
): FakeGh {
  const calls: RecordedGhCall[] = [];
  return {
    calls,
    run(args, cwd, input) {
      calls.push(input === undefined ? { args, cwd } : { args, cwd, input });
      return Promise.resolve(script(args, cwd));
    },
  };
}

interface RecordedHttpCall {
  readonly url: string;
  readonly token: string | undefined;
}

export interface FakeHttp extends HttpSeam {
  readonly calls: RecordedHttpCall[];
}

/** By default every request is a network failure, so a test that reaches
 * the network without meaning to fails loudly instead of passing. */
export function createFakeHttp(
  script: (url: string, token: string | undefined) => HttpResult = () => ({
    kind: "network-error",
    message: "no network in tests",
  }),
): FakeHttp {
  const calls: RecordedHttpCall[] = [];
  return {
    calls,
    get(url, token) {
      calls.push({ url, token });
      return Promise.resolve(script(url, token));
    },
  };
}

export interface RecordedProcCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
}

export interface FakeProc extends ProcSeam {
  readonly calls: RecordedProcCall[];
}

/**
 * `script` decides the exit code for each call and may also write to the
 * call's stdout/stderr writers (`options.stdout`/`options.stderr`), the way
 * the real seam streams output.
 */
export function createFakeProc(
  script: (call: RecordedProcCall, options: ProcRunOptions) => number = () => 0,
): FakeProc {
  const calls: RecordedProcCall[] = [];
  return {
    calls,
    run(command, args, options) {
      const call: RecordedProcCall = {
        command,
        args,
        cwd: options.cwd,
        env: options.env,
      };
      calls.push(call);
      return Promise.resolve(script(call, options));
    },
  };
}

export function createFakeClock(
  date: Date = new Date("2026-09-28T00:00:00.000Z"),
): ClockSeam {
  return { now: () => date };
}

export function createFakePrompt(
  options: { interactive?: boolean; answer?: ConfirmResult } = {},
): PromptSeam {
  const interactive = options.interactive ?? false;
  const answer = options.answer ?? "no-terminal";
  return {
    isInteractive: () => interactive,
    confirm: () => Promise.resolve(answer),
  };
}

export interface FakeWriter extends Writer {
  readonly lines: string[];
}

export function createFakeWriter(): FakeWriter {
  const lines: string[] = [];
  return {
    lines,
    write(text) {
      lines.push(text);
    },
  };
}

export function createFakeContext(overrides: Partial<Context> = {}): Context {
  return {
    git: createFakeGit(),
    gh: createFakeGh(),
    http: createFakeHttp(),
    fs: createFakeFs(),
    clock: createFakeClock(),
    prompt: createFakePrompt(),
    proc: createFakeProc(),
    stdout: createFakeWriter(),
    stderr: createFakeWriter(),
    cwd: "/repo",
    env: {},
    ...overrides,
  };
}
