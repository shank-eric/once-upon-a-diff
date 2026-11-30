/*
 * The panel's one clock: the pulse poll that says which parts changed, each part's look at the bridge on the tick and when the tab
 * gets focus again, and the hidden tab's still-open keepalive. The overlay builds it before the parts and starts it after them.
 */
import { createPoll } from '@once-upon-a-diff/bridge-client/poll';
import { STILL_OPEN_MS } from '@once-upon-a-diff/terms/timing';
import type { Pulse } from '@once-upon-a-diff/contracts/types';
import type { PanelContext } from '../../host/context.ts';

// the panel's one clock (a createPoll): a tick every 5s while the tab shows, with one pulse call. Without a pulse, questions take
// every tick while one waits for its answer (else every 6th) and the status light every 6th (30s). Drafts, freshness
// and reads look every 12th tick (a minute) either way.
const TICK_MS = 5000;
const STATUS_EVERY = 6;
const SLOW_EVERY = 12;

/** A pulse, or {down: true} when the bridge didn't answer. */
type PulseLook = Partial<Pulse> & { down?: boolean };
/** The pulse's counters for the parts that look on their own look when it moves. */
type PartRev = 'questions_rev' | 'fixes_rev' | 'working_rev';

/** What the watcher remembers between ticks. */
interface Track {
  /**
   * the previous pulse. The parts' first loads go out when they are built, before the poll's first load, and a part that failed its
   * first look must not read as up to date, so the first pulse sets only the starting point and answeredTo stays empty until a good look.
   */
  last: PulseLook | null;
  /** per part, the counter its last good look answered to */
  answeredTo: Partial<Record<PartRev, string | number>>;
  ticks: number;
  asked: boolean;
  slowedOnFocus: boolean;
}

/**
 * Every part's look at the bridge, on the tick and when the tab gets focus again (a comment drafted or a session
 * started in the terminal shows up as soon as you come back). With opts.pulse, one cheap call a tick says which
 * parts changed; without it, each part looks on its own share of the ticks.
 */
function slow(context: PanelContext) {
  context.drafts.refresh(true); // GitHub's posted state isn't in the pulse
  if (!context.opts.pulse) {
    context.fixes.refresh();
    context.working.refresh();
  }
  context.freshness.refresh();
  context.reading.refresh();
}

/** The tick with no pulse to read: the parts that look on their own share of the ticks. */
function beatWithoutPulse(context: PanelContext, track: Track) {
  context.questions.poll(track.ticks);
  if (track.ticks % STATUS_EVERY === 0) {
    context.statusLight.refresh();
  }
}

/** A part looks again while the pulse's counter is not the one its last good look answered to (a failed look leaves it behind). */
function lookAt(track: Track, pulse: PulseLook, key: PartRev, look: () => Promise<boolean>) {
  if (pulse.down) {
    delete track.answeredTo[key]; // the bridge may come back reset: every part looks again then
  } else if (pulse[key] !== track.answeredTo[key]) {
    const seen = pulse[key];
    void look().then((ok) => {
      if (ok) {
        track.answeredTo[key] = seen;
      }
    });
  }
}

function beat(context: PanelContext, track: Track, pulse: PulseLook | null) {
  const { opts } = context;
  if (!pulse) {
    beatWithoutPulse(context, track);
    return;
  }
  const { last } = track;
  const moved = (key: keyof PulseLook) => !!last && pulse[key] !== last[key];
  if (opts.onPulse && !pulse.down) {
    opts.onPulse(pulse as Pulse);
  }
  lookAt(track, pulse, 'questions_rev', context.questions.refresh);
  if (moved('drafts_rev')) {
    context.drafts.refresh(true);
  }
  lookAt(track, pulse, 'fixes_rev', context.fixes.refresh);
  lookAt(track, pulse, 'working_rev', context.working.refresh);
  if (moved('listening') || moved('answering') || moved('agent') || moved('down')) {
    context.statusLight.refresh();
  }
  if (!pulse.down) {
    context.rebuild.update(pulse.rebuild);
    context.freshness.setRequest(pulse.request);
  }
  track.last = pulse;
}

/** The first load only sets the starting point; each one after it is a tick. */
function onPulseLoad(context: PanelContext, track: Track, data: PulseLook | null) {
  if (!track.asked) {
    track.asked = true;
    if (data && !data.down) {
      track.last = data;
      context.rebuild?.update(data.rebuild);
      context.freshness?.setRequest(data.request);
    }
    return;
  }
  track.ticks++;
  beat(context, track, data);
  // a focus just ran slow(): the tick its pulse counts as doesn't run it again
  if (track.ticks % SLOW_EVERY === 0 && !track.slowedOnFocus) {
    slow(context);
  }
  track.slowedOnFocus = false;
}

export function createPulseWatcher(context: PanelContext) {
  const { opts } = context;
  const track: Track = { last: null, answeredTo: {}, ticks: 0, asked: false, slowedOnFocus: false };
  const pulsePoll = createPoll<PulseLook | null>({
    everyMs: TICK_MS,
    // with no pulse there is nothing to load: the tick still runs, for the parts that look on their own share of them
    load: (signal) =>
      opts.pulse ? opts.pulse(signal).catch(() => ({ down: true })) : Promise.resolve(null),
    // a load the poll gave up on (timed out) has no pulse: it reads as down, like one the bridge didn't answer
    onChange: ({ data: pulse, error }) =>
      onPulseLoad(context, track, error ? { down: true } : pulse),
  });
  // a hidden tab doesn't tick, but its page is still open
  const stillOpenPoll = opts.stillOpen
    ? createPoll<void>({
        everyMs: STILL_OPEN_MS,
        whenHidden: true,
        load: async (signal) => void (await opts.stillOpen!(signal)),
        onChange: () => {},
      })
    : null;
  // the poll's own focus load is the pulse; the parts that don't hang on a pulse look here
  const onFocus = () => {
    if (!opts.pulse) {
      context.questions.refresh();
      context.statusLight.refresh();
    }
    slow(context);
    track.slowedOnFocus = true;
  };

  /** Starts the pulse poll: the parts are built (a constructor that throws leaves no poll behind), and their first loads are out. */
  const start = () => pulsePoll.start();
  /** Starts the hidden tab's keepalive and the look on focus. */
  function watchPage() {
    stillOpenPoll?.start();
    window.addEventListener('focus', onFocus);
  }
  function stop() {
    pulsePoll.stop();
    stillOpenPoll?.stop();
    window.removeEventListener('focus', onFocus);
  }

  return { start, watchPage, stop };
}
