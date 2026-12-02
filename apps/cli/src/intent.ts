// `factory intent create` — hand the factory a piece of work.
//
// Goes through the API with the stored token, so the intent is recorded with
// the caller's identity and authority like any other access-point action.
import { clientFor, loadCredentials, report, type AccessPointOptions, type CommandResult } from './tasks.js';

const INTENTS_PATH = '/v1/intents';

const usage: CommandResult = {
  lines: [
    'usage: factory intent create --repo <owner/name> (--issue <ref> | --title <t> --body <b>)',
    '                             [--workflow <id>] [--budget-usd-micros N]',
  ],
  exitCode: 2,
};

export const runIntentCommand = async (
  subcommand: string | undefined,
  flags: Readonly<Record<string, string | boolean>>,
  options: AccessPointOptions = {},
): Promise<CommandResult> => {
  if (subcommand !== 'create') {
    return usage;
  }
  const text = (name: string): string | undefined =>
    typeof flags[name] === 'string' && flags[name].trim() !== '' ? flags[name].trim() : undefined;

  const repo = text('repo');
  const issue = text('issue');
  const title = text('title');
  const body = text('body');
  if (repo === undefined || (issue === undefined && (title === undefined || body === undefined))) {
    return usage;
  }
  const budget = text('budget-usd-micros');
  if (budget !== undefined && !/^\d+$/.test(budget)) {
    return { lines: ['--budget-usd-micros must be a whole number of micro-USD'], exitCode: 2 };
  }
  const workflow = text('workflow');

  const loaded = await loadCredentials(options);
  if (!loaded.ok) {
    return { lines: [loaded.reason], exitCode: 2 };
  }
  const client = clientFor(loaded.credentials, options);

  const outcome = await client.post(INTENTS_PATH, {
    repo,
    source:
      issue === undefined
        ? { kind: 'manual', title, body }
        : { kind: 'github-issue', ref: issue },
    ...(workflow === undefined ? {} : { workflow }),
    ...(budget === undefined ? {} : { budgetUsdMicros: Number(budget) }),
  });

  const taskId =
    outcome.ok && typeof outcome.body === 'object' && outcome.body !== null
      ? (outcome.body as { readonly taskId?: unknown }).taskId
      : undefined;
  return report(outcome, [`recorded: task ${typeof taskId === 'string' ? taskId : '(unknown id)'}`]);
};
