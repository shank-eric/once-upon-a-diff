/**
 * The skill's story helper: `story.mjs <verb> --dir D ...` runs `once-upon story <verb> --dir D ...`
 * (packages/server/cli/src/commands/story-verbs.ts), which has the Node version check and the usage capture.
 */
process.argv.splice(2, 0, 'story');
// The one edge from the skill into the checkout's packages (depcruise allows only this path): the plugin card
// (bl_mvudmcdy90c99f) replaces it, so a skill can ship without a `../../../packages` path.
await import('../../../packages/server/bridge/bin/once-upon.mjs');
