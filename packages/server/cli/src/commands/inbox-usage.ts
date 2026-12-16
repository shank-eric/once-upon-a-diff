export const INBOX_USAGE = [
  '  once-upon inbox   [--story ID] [--type question,note,...] [--unread] [--consumer NAME] [--json]',
];

export const WAIT_USAGE = [
  '  once-upon wait    [--repo OWNER/NAME | --story ID] [--type question,build_request,fix_request,approved] [--consumer NAME] [--timeout SECONDS] [--no-auto-stop] [--keep] [--json]',
  '                                                                 block until a question, build request, fix request or approval arrives (the default --type), print it, exit (for a background task);',
  "                                                                 --repo takes both for that repo's stories and PRs; --story (an id, owner/name#N, a PR URL",
  "                                                                 or a PR number here) takes one story's questions, and with build_request its Rebuild",
  "                                                                 requests, ahead of a --repo wait while it's live;",
  "                                                                 a consumer's first wait starts from now, but queued build requests are handed over whenever",
  '                                                                 they were asked; a --repo wait stops itself (printing "Stopped listening")',
  '                                                                 once no page has shown one of its stories for listen_idle_minutes (10; a background tab still counts);',
  '                                                                 a --story wait keeps waiting while the story is in review and stops once the story is approved or deleted;',
  '                                                                 run from the session that owns the agent that built a story (once-upon bind), a question on that story',
  '                                                                 is printed with the SendMessage to send the agent instead of to answer; --no-relay answers it here;',
  "                                                                 --keep (a listener you started by hand) skips a --repo wait's idle stop; the board's Stop listening still ends a --repo wait",
];

export const ASK_USAGE = [
  '  once-upon ask     --story ID --text "<question>" [--voice] [--step N]',
  "                                                                 file a question on a story, as the panel's Ask box does (--voice: it was asked aloud)",
];

export const ASKING_USAGE = [
  '  once-upon asking  --question ID --note "<few words>" [--consumer NAME]',
  '                                                                 say what you are doing on a question (reading a file, writing the answer);',
  '                                                                 the panel shows it live under the question until it is answered',
];

export const ANSWER_USAGE = [
  '  once-upon answer  --question ID (--text T | --file F) [--refs R] [--consumer NAME]',
  '                                                                 answer a question; the panel shows it, and who answered',
  '                                                                 --refs R: a JSON file of [{"id","path","side","start","end"}] the text links to as [text](ref:id)',
];
